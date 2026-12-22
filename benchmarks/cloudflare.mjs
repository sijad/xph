// Compares xph on Cloudflare Workers with Astro: production builds of the same pages, served by
// workerd, Cloudflare's runtime, on this machine. cloudflare-live.mjs measures
// them on Cloudflare itself. Usage: node benchmarks/cloudflare.mjs [--check]
// --check builds the Workers and compares their HTML without timing them.
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { cpus, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { gzipSync } from 'node:zlib';
import {
	buildWorkers,
	compatibilityDate,
	directory,
	modules,
	normalize,
	pages,
	positive,
	root,
	version,
	workers as builtWorkers,
	writeDocument,
	writeResults,
} from './cloudflare-shared.mjs';

const checkOnly = process.argv.includes('--check');
const samples = positive('BENCH_SAMPLES', 3);
const seconds = positive('BENCH_SECONDS', 1);
const launches = positive('BENCH_LAUNCHES', 11);
const connections = 32;

await buildWorkers();

const temporary = await mkdtemp(join(tmpdir(), 'xph-cloudflare-bench-'));
await mkdir(join(temporary, 'empty'));
await writeFile(
	join(temporary, 'empty/worker.js'),
	`export default { fetch: () => new Response("<h1>Hello</h1>", { headers: { "content-type": "text/html; charset=utf-8" } }) };`,
);
const workers = {
	empty: { directory: join(temporary, 'empty'), main: 'worker.js' },
	...builtWorkers,
	astro: { ...builtWorkers.astro, bindings: ['ASSETS', 'SESSION', 'IMAGES'] },
};

const freePort = () =>
	new Promise((done, fail) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => done(port));
		});
		server.on('error', fail);
	});
const get = (port, path) =>
	new Promise((done, fail) => {
		http
			.get({ host: '127.0.0.1', port, path, agent: false }, (response) => {
				let body = '';
				response.setEncoding('utf8');
				response.on('data', (chunk) => (body += chunk));
				response.on('end', () => done({ status: response.statusCode, body }));
			})
			.on('error', fail);
	});

// The workerd binary itself, not the Node.js launcher, so that its CPU time can be read.
const require = createRequire(join(directory, 'package.json'));
const workerd = require('workerd').default;
const autocannon = require('autocannon');
const running = new Set();
process.on('exit', () => {
	for (const child of running) child.kill();
});

/** Starts a Worker in its own workerd and waits for its first response. */
const launch = async (worker) => {
	const start = performance.now();
	const child = spawn(workerd, ['serve', worker.config], { stdio: ['ignore', 'ignore', 'pipe'] });
	let log = '';
	child.stderr.on('data', (chunk) => (log += chunk));
	running.add(child);
	for (;;) {
		try {
			await get(worker.port, pages.static);
			return { child, time: performance.now() - start };
		} catch {
			if (child.exitCode !== null) throw new Error('workerd exited:\n' + log);
			await new Promise((done) => setTimeout(done, 1));
		}
	}
};
const stop = (child) =>
	new Promise((done) => {
		child.once('exit', () => {
			running.delete(child);
			done();
		});
		child.kill();
	});
/** The CPU time a process has used, in microseconds. */
const cpuTime = (pid) =>
	execFileSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' })
		.trim()
		.split(/[-:]/)
		.reduce((total, part) => total * 60 + Number(part), 0) * 1e6;

try {
	const sizes = {};
	for (const [name, worker] of Object.entries(workers)) {
		const files = await modules(worker.directory);
		const contents = await Promise.all(files.map((file) => readFile(file)));
		if (name !== 'empty')
			sizes[name] = {
				raw: contents.reduce((sum, content) => sum + content.length, 0),
				gzip: contents.reduce((sum, content) => sum + gzipSync(content).length, 0),
			};
		const names = files.map((file) => relative(worker.directory, file));
		const order = files
			.map((_, i) => i)
			.sort((a, b) => (names[b] === worker.main) - (names[a] === worker.main));
		const embed = (i) =>
			`(name=${JSON.stringify(names[i])}, ${names[i].endsWith('.wasm') ? 'wasm' : 'esModule'}=embed ${JSON.stringify(relative(temporary, files[i]))})`;
		const bindings = (worker.bindings ?? []).map(
			(binding) =>
				`(name="${binding}", ${binding === 'SESSION' ? 'kvNamespace' : 'service'}="unused")`,
		);
		worker.port = await freePort();
		worker.config = join(temporary, `${name}.capnp`);
		await writeFile(
			worker.config,
			`using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
	services = [
		(name="main", worker=(modules=[${order.map(embed).join(', ')}], compatibilityDate="${compatibilityDate}", bindings=[${bindings.join(', ')}])),
		(name="unused", worker=(modules=[(name="unused.js", esModule="export default { fetch: () => new Response(null, { status: 404 }) };")], compatibilityDate="${compatibilityDate}")),
	],
	sockets = [(name="http", address="127.0.0.1:${worker.port}", http=(), service="main")],
);
`,
		);
	}

	const startup = Object.fromEntries(Object.keys(workers).map((name) => [name, []]));
	if (!checkOnly)
		for (let i = 0; i < launches; i++)
			for (const [name, worker] of Object.entries(workers)) {
				const { child, time } = await launch(worker);
				startup[name].push(time);
				await stop(child);
			}

	for (const worker of Object.values(workers)) worker.child = (await launch(worker)).child;
	const engines = Object.keys(sizes);
	const bytes = {};
	for (const [page, path] of Object.entries(pages)) {
		const html = {};
		for (const name of engines) {
			const response = await get(workers[name].port, path);
			if (response.status !== 200) throw new Error(`${name} answered ${path}: ${response.status}`);
			html[name] = normalize(response.body);
			(bytes[page] ??= {})[name] = Buffer.byteLength(response.body);
		}
		for (const name of engines)
			if (html[name] !== html.astro)
				throw new Error(`Output mismatch: ${page}\nastro: ${html.astro}\n${name}: ${html[name]}`);
	}
	console.log('Every Worker renders the same HTML.');

	if (!checkOnly) {
		const load = (worker, path, duration) =>
			autocannon({ url: `http://127.0.0.1:${worker.port}${path}`, connections, duration });
		const cases = [
			['empty', 'static'],
			...Object.keys(pages).flatMap((page) => engines.map((name) => [name, page])),
		];
		// One Worker at a time, so that they don't compete for the CPU.
		for (const [name, page] of cases) await load(workers[name], pages[page], 0.5);
		const results = {};
		for (let sample = 0; sample < samples; sample++)
			for (const [name, page] of sample % 2 ? cases.toReversed() : cases) {
				const worker = workers[name];
				const before = cpuTime(worker.child.pid);
				const result = await load(worker, pages[page], seconds);
				const used = cpuTime(worker.child.pid) - before;
				const requests = result['2xx'];
				if (result.non2xx || result.errors || !requests)
					throw new Error(`${name} failed requests for ${page}`);
				const entry = ((results[page] ??= {})[name] ??= { cpu: [], requestsPerSecond: [] });
				entry.cpu.push(used / requests);
				entry.requestsPerSecond.push(requests / result.duration);
			}
		const emptyWorker = results.static.empty;
		delete results.static.empty;

		const environment = {
			cpu: cpus()[0]?.model,
			astro: await version(join(directory, 'node_modules/astro/package.json')),
			adapter: await version(join(directory, 'node_modules/@astrojs/cloudflare/package.json')),
			workerd: await version(join(directory, 'node_modules/workerd/package.json')),
			xph: await version(join(root, '../packages/xph/package.json')),
			rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8' }).split(' ')[1],
		};
		const settings = { samples, seconds, connections, launches, compatibilityDate };
		const raw = { environment, settings, pages: results, emptyWorker, startup, sizes, bytes };
		await writeResults('cloudflare-results.json', raw);
		console.log(await writeDocument());
	}
	await Promise.all(Object.values(workers).map(({ child }) => stop(child)));
} finally {
	await rm(temporary, { recursive: true, force: true });
}
