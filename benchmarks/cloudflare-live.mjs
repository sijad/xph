// Measures the same Workers as cloudflare.mjs on Cloudflare itself, in the account of whoever
// runs it: deploys them, sends each a few hundred requests, reads the CPU time that Cloudflare
// recorded, and deletes them. Usage: node benchmarks/cloudflare-live.mjs [--yes] [--keep]
// --yes deploys without asking first; --keep leaves the Workers deployed.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
	bin,
	buildWorkers,
	compatibilityDate,
	directory,
	normalize,
	pages,
	positive,
	run,
	version,
	workers,
	writeDocument,
	writeResults,
} from './cloudflare-shared.mjs';

const unattended = process.argv.includes('--yes');
const keep = process.argv.includes('--keep');
// Few and slow enough for the Free plan, and for Cloudflare to sample most of them.
const requests = positive('BENCH_REQUESTS', 150);
const interval = positive('BENCH_INTERVAL', 100);
const rounds = 2;
const names = Object.keys(workers);

let interrupted = false;
process.on('SIGINT', () => {
	if (interrupted) process.exit(130);
	interrupted = true;
	console.log('\nStopping. The Workers are deleted first; press Ctrl+C again to leave them.');
});
const sleep = async (ms) => {
	for (const end = Date.now() + ms; Date.now() < end;) {
		if (interrupted) throw new Error('Interrupted');
		await new Promise((done) => setTimeout(done, Math.min(250, end - Date.now())));
	}
};

await buildWorkers();

// The login of whoever runs this: wrangler's own, or the token in CLOUDFLARE_API_TOKEN.
const wranglerEnv = { WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };
const credentials = await run(bin('wrangler'), ['auth', 'token', '--json'], directory, wranglerEnv)
	.then(({ stdout }) => JSON.parse(stdout.slice(stdout.indexOf('{'))))
	.catch(() => {
		// Not the original error: it could contain the credentials.
		throw new Error('Log in to your Cloudflare account first: npx wrangler login');
	});
const authorization =
	credentials.type === 'api_key'
		? { 'x-auth-key': credentials.key, 'x-auth-email': credentials.email }
		: { authorization: `Bearer ${credentials.token}` };
const api = async (path, body) => {
	const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
		method: body ? 'POST' : 'GET',
		headers: { ...authorization, 'content-type': 'application/json' },
		body: body && JSON.stringify(body),
	});
	const result = await response.json();
	if (result.errors?.length)
		throw new Error(`Cloudflare: ${result.errors.map((error) => error.message).join('; ')}`);
	return result;
};

const { result: accounts } = await api('/accounts?per_page=50');
const wanted = process.env.CLOUDFLARE_ACCOUNT_ID;
const account = wanted ? accounts.find(({ id }) => id === wanted) : accounts[0];
if (!account) throw new Error('Your Cloudflare login has no access to that account.');
if (!wanted && accounts.length > 1)
	throw new Error(
		`Your login has several accounts. Set CLOUDFLARE_ACCOUNT_ID to one of:\n${accounts.map(({ id, name }) => `  ${id}  ${name}`).join('\n')}`,
	);
const wrangler = (args, cwd = directory) =>
	run(bin('wrangler'), args, cwd, { ...wranglerEnv, CLOUDFLARE_ACCOUNT_ID: account.id });

// A new name every time, so that a run never replaces or deletes any other Worker.
const id = randomBytes(4).toString('hex');
const scripts = Object.fromEntries(names.map((name) => [name, `xph-bench-${name}-${id}`]));
const total = requests * names.length * Object.keys(pages).length;
console.log(`
Cloudflare account: ${account.name}
This deploys ${names.length} public Workers, sends them about ${total.toLocaleString('en-US')} requests${keep ? '' : ' and deletes them'}:
${Object.values(scripts)
	.map((script) => `  ${script}`)
	.join('\n')}
`);
if (!unattended) {
	if (!process.stdin.isTTY) throw new Error('Pass --yes to deploy without being asked.');
	const prompt = createInterface({ input: process.stdin, output: process.stdout });
	const answer = await prompt.question('Continue? [y/N] ');
	prompt.close();
	if (!/^y(es)?$/i.test(answer.trim())) process.exit(0);
}

const temporary = await mkdtemp(join(tmpdir(), 'xph-cloudflare-live-'));
const deploy = async (name) => {
	const { directory: bundle, assets, main } = workers[name];
	const cwd = join(temporary, name);
	await mkdir(cwd);
	await cp(bundle, join(cwd, 'bundle'), { recursive: true });
	await cp(assets, join(cwd, 'assets'), { recursive: true });
	await writeFile(
		join(cwd, 'wrangler.json'),
		JSON.stringify({
			name: scripts[name],
			main: `bundle/${main}`,
			base_dir: 'bundle',
			compatibility_date: compatibilityDate,
			// The files the local benchmark runs, unchanged.
			no_bundle: true,
			find_additional_modules: true,
			rules: [
				{ type: 'ESModule', globs: ['**/*.js', '**/*.mjs'] },
				{ type: 'CompiledWasm', globs: ['**/*.wasm'] },
			],
			assets: { directory: 'assets', binding: 'ASSETS' },
			workers_dev: true,
			preview_urls: false,
		}),
	);
	const { stdout } = await wrangler(['deploy'], cwd);
	const url = /https:\/\/\S+\.workers\.dev/.exec(stdout)?.[0];
	if (!url) throw new Error(`${scripts[name]} has no workers.dev address:\n${stdout}`);
	return url;
};

/** The CPU time Cloudflare recorded for a Worker during some periods. */
const cpuTime = async (name, periods) => {
	const { data } = await api('/graphql', {
		query: `query ($account: String!, $filter: AccountWorkersInvocationsAdaptiveFilter_InputObject!) {
			viewer {
				accounts(filter: { accountTag: $account }) {
					workersInvocationsAdaptive(limit: 1, filter: $filter) {
						sum { requests errors cpuTimeUs startupCpuTimeUs }
						avg { sampleInterval }
						quantiles { cpuTimeP50 cpuTimeP75 cpuTimeP99 }
					}
				}
			}
		}`,
		variables: {
			account: account.id,
			filter: {
				scriptName: scripts[name],
				OR: periods.map(([from, to]) => ({ datetime_geq: from, datetime_leq: to })),
			},
		},
	});
	return data.viewer.accounts[0].workersInvocationsAdaptive[0];
};

try {
	console.log('Deploying…');
	const deployed = await Promise.allSettled(names.map(deploy));
	const failure = deployed.find(({ status }) => status === 'rejected');
	if (failure) throw failure.reason;
	const urls = Object.fromEntries(names.map((name, i) => [name, deployed[i].value]));

	// A new workers.dev address can take a while to work.
	let clock = 0;
	for (const [page, path] of Object.entries(pages)) {
		const html = {};
		for (const name of names)
			for (let attempt = 0; ; attempt++) {
				const response = await fetch(urls[name] + path).catch(() => undefined);
				if (response?.ok) {
					html[name] = normalize(await response.text());
					// Periods are in Cloudflare's time, in case this machine's clock is off.
					clock = Date.parse(response.headers.get('date')) - Date.now();
					break;
				}
				if (attempt === 60) throw new Error(`${name} answered ${path}: ${response?.status}`);
				await sleep(2000);
			}
		for (const name of names)
			if (html[name] !== html.astro) throw new Error(`Output mismatch: ${page}, ${name}`);
	}
	console.log('Every Worker renders the same HTML.');

	const now = () => new Date(Date.now() + clock).toISOString();
	const periods = Object.fromEntries(Object.keys(pages).map((page) => [page, []]));
	const locations = new Set();
	let turn = 0;
	for (let round = 0; round < rounds; round++) {
		const order = Object.keys(pages);
		for (const page of round % 2 ? order.reverse() : order) {
			console.log(`Requesting ${page} (${round + 1}/${rounds})…`);
			await sleep(3000);
			const from = now();
			const pending = [];
			for (let i = 0; i < Math.ceil(requests / rounds); i++, turn++)
				for (let j = 0; j < names.length; j++) {
					const name = names[(turn + j) % names.length];
					pending.push(
						fetch(urls[name] + pages[page]).then(async (response) => {
							await response.arrayBuffer();
							if (!response.ok) throw new Error(`${name} answered ${page}: ${response.status}`);
							locations.add(response.headers.get('cf-ray')?.split('-')[1]);
						}),
					);
					pending.at(-1).catch(() => {});
					await sleep(interval);
				}
			await Promise.all(pending);
			await sleep(3000);
			periods[page].push([from, now()]);
		}
	}

	console.log('Waiting for Cloudflare’s analytics…');
	const read = async () => {
		const results = {};
		for (const page of Object.keys(pages))
			for (const name of names) (results[page] ??= {})[name] = await cpuTime(name, periods[page]);
		return results;
	};
	// Complete once the numbers have stopped changing.
	let results;
	for (let attempt = 0, last = ''; ; attempt++) {
		if (attempt === 30) throw new Error('Cloudflare’s analytics did not arrive in time.');
		await sleep(30_000);
		results = await read();
		const text = JSON.stringify(results);
		const complete = Object.values(results)
			.flatMap((page) => Object.values(page))
			.every((entry) => entry?.sum.requests > 0);
		if (complete && text === last) break;
		last = text;
	}

	await writeResults('cloudflare-live-results.json', {
		environment: {
			date: new Date().toISOString().slice(0, 10),
			locations: [...locations].filter(Boolean).sort(),
			astro: await version(join(directory, 'node_modules/astro/package.json')),
			adapter: await version(join(directory, 'node_modules/@astrojs/cloudflare/package.json')),
			rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8' }).split(' ')[1],
		},
		settings: { requests, interval, rounds, compatibilityDate },
		pages: Object.fromEntries(
			Object.entries(results).map(([page, entries]) => [
				page,
				Object.fromEntries(
					Object.entries(entries).map(([name, { sum, avg, quantiles }]) => [
						name,
						{
							cpuP50: quantiles.cpuTimeP50,
							cpuP75: quantiles.cpuTimeP75,
							cpuP99: quantiles.cpuTimeP99,
							cpuMean: sum.cpuTimeUs / sum.requests,
							startupCpu: sum.startupCpuTimeUs,
							requests: sum.requests,
							errors: sum.errors,
							sampleInterval: avg.sampleInterval,
						},
					]),
				),
			]),
		),
	});
	console.log(await writeDocument());
} finally {
	if (keep)
		console.log(
			`The Workers are still deployed. Delete them with:\n${Object.values(scripts)
				.map((script) => `  npx wrangler delete ${script}`)
				.join('\n')}`,
		);
	else {
		console.log('Deleting the Workers…');
		for (const script of Object.values(scripts))
			await wrangler(['delete', script, '--force']).catch(() =>
				console.error(`Could not delete ${script}. If it exists: npx wrangler delete ${script}`),
			);
	}
	await rm(temporary, { recursive: true, force: true });
}
