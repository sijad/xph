// Times the server rendering of one JavaScript engine: the JavaScript target, React or Astro.
// Usage: node js.mjs <xph|react|astro> <views directory or bundle> <fixtures.json> <warmup ms> <samples> <renders> <sample ms>
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const [engine, path, fixturesFile, warmup, samples, renders, sampleMs] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(file).href);
const bundle = engine === 'xph' ? undefined : await load(path);
const results = {};
for (const { name, data } of JSON.parse(await readFile(fixturesFile, 'utf8'))) {
	const component =
		engine === 'xph' ? (await load(join(path, 'components', `${name}.js`))).default : undefined;
	// Rendering with xph and Astro is asynchronous, so their times include the promise.
	const operation = component ? () => component.render(data) : () => bundle.render(name, data);
	const html = await operation();
	let warmed = 0;
	for (const end = performance.now() + Number(warmup); performance.now() < end; warmed++)
		await operation();
	// At most the given renders, and fewer of a slow operation, which needs no more.
	const count = Math.min(renders, Math.ceil((warmed * sampleMs) / warmup));
	const render = [];
	for (let sample = 0; sample < Number(samples); sample++) {
		const start = performance.now();
		for (let i = 0; i < count; i++) await operation();
		render.push(((performance.now() - start) * 1000) / count);
	}
	results[name] = { render, html };
}
console.log(JSON.stringify(results));
