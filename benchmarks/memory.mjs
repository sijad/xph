// Measures the memory of each engine: the most that a process held while it only rendered the
// dashboard, over and over. Used by run.mjs --memory.
import { execFile } from 'node:child_process';
import { access, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { positive, root } from './cloudflare-shared.mjs';

const fixture = 'dashboard-nested';
const runs = 3;
// Reports the peak memory of a program: BSD's on macOS, GNU's on Linux.
const timeCommand = '/usr/bin/time';

/**
 * `php`, `rust` and `go` are the programs that render with those engines, with their first
 * arguments. `js` lists the engines of js.mjs with their paths.
 */
export async function measureMemory({ directory, fixtures, withSSR, php, rust, go, js }) {
	await access(timeCommand).catch(() => {
		throw new Error(`Install GNU time first: ${timeCommand} measures memory`);
	});
	// Milliseconds that an engine renders for: Node.js's memory takes seconds to stop growing.
	const memoryMs = positive('BENCH_MEMORY_MS', 8000);
	const fixtureFile = join(directory, 'memory-fixture.json');
	await writeFile(fixtureFile, JSON.stringify(fixtures.filter(({ name }) => name === fixture)));
	const run = (command, args) =>
		promisify(execFile)(command, args.map(String), {
			cwd: directory,
			env: { ...process.env, BENCH_RENDER_ONLY: '1' },
			maxBuffer: 10 * 1024 * 1024,
		});
	const peakMemory = async (command, args) => {
		const { stderr } = await run(timeCommand, [
			process.platform === 'darwin' ? '-l' : '-v',
			command,
			...args,
		]);
		const bytes = stderr.match(/(\d+)\s+maximum resident set size/)?.[1];
		const kilobytes = stderr.match(/Maximum resident set size \(kbytes\): (\d+)/)?.[1];
		if (!bytes && !kilobytes) throw new Error(`${timeCommand} reported no memory:\n${stderr}`);
		return bytes ? Number(bytes) : Number(kilobytes) * 1024;
	};
	const programArgs = (engine, url, ms) => [engine, fixtureFile, url, ms, 1, 1, 1, 1];
	// Blade and Twig compile a template on its first render, which is not to be measured. Blade
	// compiles it again if it is as new as the compiled one, to the second.
	await utimes(join(directory, `${fixture}.blade.php`), 0, 0);
	const [phpCommand, phpArgs] = php;
	const [blade] = await Promise.all(
		['blade', 'twig'].map((engine) =>
			run(phpCommand, [...phpArgs, ...programArgs(engine, '-', 1)]),
		),
	);
	const memory = {};
	const tasks = [];
	const measure = (key, once) => {
		memory[key] = [];
		tasks.push(async () => {
			memory[key] = await Promise.all(Array.from({ length: runs }, (_, i) => once(i)));
		});
	};
	for (const [[command, args], engines] of [
		[php, { xph: 'xph', blade: 'blade', twig: 'twig', inertia: 'inertia' }],
		[rust, { xph: 'xph-rust', minijinja: 'minijinja', inertia: 'inertia-rust' }],
		[go, { xph: 'xph-go', template: 'go-template', inertia: 'inertia-go' }],
	])
		for (const [engine, key] of Object.entries(engines))
			measure(key, async (i) => {
				const own = (url) => peakMemory(command, [...args, ...programArgs(engine, url, memoryMs)]);
				if (engine !== 'inertia') return own('-');
				// Inertia needs its SSR server's memory too.
				const serverFile = join(directory, `${key}-server-memory-${i}`);
				return (await withSSR(own, serverFile)) + Number(await readFile(serverFile, 'utf8'));
			});
	for (const [engine, path] of js)
		measure(engine === 'xph' ? 'xph-js' : engine, () =>
			peakMemory(process.execPath, [
				join(root, 'js.mjs'),
				engine,
				path,
				fixtureFile,
				memoryMs,
				1,
				1,
				1,
			]),
		);
	// Unlike times, memory is the same when processes run side by side.
	while (tasks.length) await Promise.all(tasks.splice(0, 2).map((task) => task()));
	return {
		environment: JSON.parse(blade.stdout).environment,
		settings: { memoryMs, runs },
		fixture,
		memory,
	};
}
