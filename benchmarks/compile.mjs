// Times one compiler in its own process.
// Usage: node compile.mjs <php|rust|go|js|jsx|astro|kita> <fixtures.json> <warmup ms> <iterations> <samples> <sample ms>
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { compiler } from './compilers.mjs';

const [engine, fixturesFile, warmup, iterations, samples, sampleMs] = process.argv.slice(2);
const compile = await compiler(engine);
const results = {};
for (const fixture of JSON.parse(await readFile(fixturesFile, 'utf8'))) {
	let warmed = 0;
	for (const end = performance.now() + Number(warmup); performance.now() < end; warmed++)
		await compile(fixture);
	// At most the given iterations, and fewer of a slow operation, which needs no more.
	const count = Math.min(iterations, Math.ceil((warmed * sampleMs) / warmup));
	results[fixture.name] = [];
	for (let sample = 0; sample < Number(samples); sample++) {
		const start = performance.now();
		for (let i = 0; i < count; i++) await compile(fixture);
		results[fixture.name].push(((performance.now() - start) * 1000) / count);
	}
}
console.log(JSON.stringify(results));
