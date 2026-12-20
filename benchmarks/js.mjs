// Times the JavaScript target against React's server rendering of the same pages, in one process.
// Usage: node js.mjs <views directory> <React bundle> <fixtures.json> <samples> <renders>
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const [views, reactFile, fixturesFile, samples, renders] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(file).href);
const react = await load(reactFile);
const results = {};
for (const { name, data } of JSON.parse(await readFile(fixturesFile, 'utf8'))) {
	const { default: component } = await load(join(views, 'components', `${name}.js`));
	const engines = {
		// Rendering with xph is asynchronous, so its time includes the promise.
		xph: () => component.render(data),
		react: () => react.render(name, data),
	};
	const render = {};
	const html = {};
	for (const [engine, operation] of Object.entries(engines)) {
		html[engine] = await operation();
		for (let i = 0; i < Number(renders); i++) await operation();
		render[engine] = [];
		for (let sample = 0; sample < Number(samples); sample++) {
			const start = performance.now();
			for (let i = 0; i < Number(renders); i++) await operation();
			render[engine].push(((performance.now() - start) * 1000) / Number(renders));
		}
	}
	results[name] = { render, html };
}
console.log(JSON.stringify(results));
