// What cloudflare.mjs (on this machine) and cloudflare-live.mjs (on Cloudflare) share: the builds
// of the pages in cloudflare/, and CLOUDFLARE.md with the results of both.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { format } from 'prettier';

export const root = fileURLToPath(new URL('.', import.meta.url));
export const directory = join(root, 'cloudflare');
export const compatibilityDate = '2026-12-17';

export const positive = (name, fallback) => {
	const value = Number(process.env[name] ?? fallback);
	if (!(value > 0)) throw new Error(`${name} must be a positive number`);
	return value;
};
export const run = async (command, args, cwd, env = {}) => {
	try {
		return await promisify(execFile)(command, args, {
			cwd,
			env: { ...process.env, ...env },
			maxBuffer: 1 << 26,
		});
	} catch (error) {
		throw new Error(`${command} ${args.join(' ')} failed:\n${error.stdout}${error.stderr}`);
	}
};
export const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export const bin = (name) => join(directory, 'node_modules/.bin', name);
export const version = async (path) => JSON.parse(await readFile(path, 'utf8')).version;

const bundle = (cwd) =>
	run(bin('wrangler'), ['deploy', '--dry-run', '--outdir', 'out'], cwd, {
		WRANGLER_SEND_METRICS: 'false',
	});
const xphCloudflare = join(root, '../packages/xph-cloudflare/dist/cli.js');
const builds = {
	async astro(cwd) {
		// Astro needs a newer Node.js than xph does, so it runs on the one in its package.json.
		await run(bin('node'), [join(directory, 'node_modules/astro/bin/astro.mjs'), 'build'], cwd, {
			ASTRO_TELEMETRY_DISABLED: '1',
		});
	},
	async js(cwd) {
		await run(process.execPath, [xphCloudflare, 'build'], cwd);
		await rm(join(cwd, 'out'), { recursive: true, force: true });
		await bundle(cwd);
	},
	async rust(cwd) {
		await run(process.execPath, [xphCloudflare, 'build'], cwd);
		await run('cargo', ['install', '-q', '--root', 'target', 'worker-build@^0.9'], cwd);
		await run(join(cwd, 'target/bin/worker-build'), ['--release'], cwd);
		await rm(join(cwd, 'out'), { recursive: true, force: true });
		await bundle(cwd);
	},
};
/** Installs Astro and the Cloudflare tools, which have their own package.json. */
export async function installTools() {
	if (!existsSync(join(directory, 'node_modules')))
		await run('npm', ['ci', '--no-audit', '--no-fund'], directory);
}

/** Builds the Workers for production. */
export async function buildWorkers() {
	await installTools();
	console.log('Building the Workers…');
	await Promise.all(Object.entries(builds).map(([name, build]) => build(join(directory, name))));
}

/** The built Workers, and the static files that belong to them. */
export const workers = {
	astro: {
		label: 'Astro',
		directory: join(directory, 'astro/.cloudflare/output/v1/workers/default/bundle'),
		assets: join(directory, 'astro/.cloudflare/output/v1/workers/default/assets'),
		main: 'entry.mjs',
	},
	'xph-js': {
		label: 'xph (JavaScript)',
		directory: join(directory, 'js/out'),
		assets: join(directory, 'js/dist/client'),
		main: 'worker.js',
	},
	'xph-rust': {
		label: 'xph (Rust)',
		directory: join(directory, 'rust/out'),
		assets: join(directory, 'rust/dist/client'),
		main: 'index.js',
	},
};
export const pages = {
	static: '/static',
	dynamic: '/blog/hello-world',
	'list-100': '/list',
	'dashboard-nested': '/dashboard',
};

export const modules = async (path) => {
	const files = [];
	for (const entry of await readdir(path, { withFileTypes: true, recursive: true }))
		if (entry.isFile() && /\.(m?js|wasm)$/.test(entry.name))
			files.push(join(entry.parentPath, entry.name));
	return files;
};

/** What must be equal: the HTML without scoped-style markup, spacing and ways to escape. */
export const normalize = (html) =>
	html
		.replace(/<style[\s\S]*?<\/style>|<link rel="stylesheet"[^>]*>|<!doctype html>/gi, '')
		.replace(/ data-(?:astro-cid|xph)-\w+(="[^"]*")?/g, '')
		.replace(/&#34;|&quot;/g, '"')
		.replace(/&#0?39;/g, "'")
		.replace(/&gt;/g, '>')
		.replace(/&lt;/g, '<')
		.replace(/&#38;|&amp;/g, '&')
		.replace(/\s*\/>/g, '>')
		.replace(/>\s+/g, '>')
		.replace(/\s+</g, '<')
		.trim();

const formatting = { useTabs: true, printWidth: 100 };
export const writeResults = async (name, results) =>
	writeFile(
		join(root, name),
		await format(JSON.stringify(results), { ...formatting, parser: 'json' }),
	);

const columns = ['xph-rust', 'xph-js', 'astro'];
const table = (first, rows) =>
	[
		`| ${first} | ${columns.map((name) => workers[name].label).join(' | ')} |`,
		`| --- | ${columns.map(() => '---:').join(' | ')} |`,
		...rows.map(([label, value]) => `| ${label} | ${columns.map(value).join(' | ')} |`),
	].join('\n');
const pageTable = (results, value) =>
	table(
		'Page',
		Object.keys(pages).map((page) => [page, (name) => value(results.pages[page][name])]),
	);
const kilobytes = (size) => `${Math.round(size / 1000)} KB`;
const count = (value) => Math.round(value).toLocaleString('en-US');

function liveSection(live) {
	const { environment, settings } = live;
	const cpu = (key) => pageTable(live, (entry) => count(entry[key]));
	return `## On Cloudflare

CPU time per request in microseconds, as Cloudflare measured it; lower is better. Run with \`pnpm bench:cloudflare:live\`.

### Median

${cpu('cpuP50')}

### Mean

The mean includes the slow first requests of every new instance of a Worker.

${cpu('cpuMean')}

### 99th percentile

${cpu('cpuP99')}

Measured on ${environment.date} from ${environment.locations.join(', ')} · Astro ${environment.astro} · @astrojs/cloudflare ${environment.adapter} · Rust ${environment.rustc}. [Raw results](cloudflare-live-results.json)

- Each Worker got ${settings.requests} requests per page, one every ${settings.interval * columns.length} ms, taking turns with the others. This is light traffic, like a small site's. V8 probably optimizes the code less than under the constant load of the local benchmark.
- The numbers come from Cloudflare's analytics, which sample requests, so expect them to vary between runs.
- Astro runs without its adapter's KV and Images bindings, which these pages don't use.

### Run it yourself

It runs in your own Cloudflare account, and the Free plan is enough. Log in once with \`npx wrangler login\`, or set \`CLOUDFLARE_API_TOKEN\` to a token that can edit Workers and read account analytics. The script shows the account and asks before it deploys three temporary Workers to your workers.dev subdomain. It sends them about ${count(settings.requests * columns.length * Object.keys(pages).length)} requests, reads their CPU time and deletes them. With several accounts, choose one with \`CLOUDFLARE_ACCOUNT_ID\`.
`;
}

function localSection(local) {
	const { environment, settings, sizes, startup, emptyWorker, bytes } = local;
	const cpuTable = pageTable(local, (entry) => median(entry.cpu).toFixed(1));
	const requestTable = pageTable(local, (entry) => count(median(entry.requestsPerSecond)));
	const workerTable = table('Worker', [
		['Size', (name) => kilobytes(sizes[name].raw)],
		['Size, gzipped', (name) => kilobytes(sizes[name].gzip)],
		['Start to first response', (name) => `${median(startup[name]).toFixed(1)} ms`],
	]);
	return `## On one machine

The same builds, served by [workerd](https://github.com/cloudflare/workerd), the runtime of Cloudflare Workers, under constant load. Run with \`pnpm bench:cloudflare\`; it needs no account.

### CPU time per request

Median microseconds; lower is better.

${cpuTable}

A Worker that only returns a constant string takes ${median(emptyWorker.cpu).toFixed(1)} µs, so that much of every number is workerd and HTTP.

### Requests per second

${requestTable}

### The Worker

${workerTable}

The Worker that only returns a string starts in ${median(startup.empty).toFixed(1)} ms.

${environment.cpu} · workerd ${environment.workerd} · Astro ${environment.astro} · @astrojs/cloudflare ${environment.adapter} · Rust ${environment.rustc}. [Raw results](cloudflare-results.json)

- CPU time is what the workerd process used, divided by the requests it answered: ${settings.samples} samples of ${settings.seconds} s with ${settings.connections} connections, one Worker at a time. A Worker's isolate runs on one thread, so requests per second follow from it.
- The dashboard is about ${kilobytes(bytes['dashboard-nested'].astro)} of HTML.
`;
}

/** Writes CLOUDFLARE.md from the saved results of both benchmarks, and returns it. */
export async function writeDocument() {
	const read = async (name) =>
		existsSync(join(root, name)) ? JSON.parse(await readFile(join(root, name), 'utf8')) : undefined;
	const live = await read('cloudflare-live-results.json');
	const local = await read('cloudflare-results.json');
	const document = `# xph vs Astro on Cloudflare Workers

Production builds of the same four pages: a static page, a dynamic route, a list of 100 components, and a dashboard of nested components. Each one uses a layout with a slot and scoped styles, and builds its data on every request, as if it came from a database. [Sources](cloudflare)

Before timing, the pages' HTML is compared. It is the same except for spacing, how characters are escaped, and scoped styles: Astro puts the stylesheet in the page, and xph links to it. Astro uses its Cloudflare adapter's defaults, and the Rust Worker the build settings of the \`cloudflare-rust\` template.

${[live && liveSection(live), local && localSection(local)].filter(Boolean).join('\n')}`;
	const text = await format(document, { ...formatting, parser: 'markdown' });
	await writeFile(join(root, 'CLOUDFLARE.md'), text);
	return text;
}
