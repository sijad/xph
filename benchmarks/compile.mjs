// Times one compiler in its own process.
// Usage: node compile.mjs <php|rust|go|js|jsx|astro> <fixtures.json> <warmup ms> <iterations> <samples>
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { compiler } from './compilers.mjs';

const [engine, fixturesFile, warmup, iterations, samples] = process.argv.slice(2);
const compile = await compiler(engine);
const results = {};
for (const fixture of JSON.parse(await readFile(fixturesFile, 'utf8'))) {
	for (const end = performance.now() + Number(warmup); performance.now() < end;)
		await compile(fixture);
	results[fixture.name] = [];
	for (let sample = 0; sample < Number(samples); sample++) {
		const start = performance.now();
		for (let i = 0; i < Number(iterations); i++) await compile(fixture);
		results[fixture.name].push(((performance.now() - start) * 1000) / Number(iterations));
	}
}
console.log(JSON.stringify(results));
