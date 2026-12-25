// Writes README.md from the saved results of run.mjs: results.json, and memory-results.json of its
// --memory.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { format } from 'prettier';
import { median, root } from './cloudflare-shared.mjs';

const stacks = [
	{
		title: 'PHP',
		engines: [
			['xph', 'xph'],
			['Blade', 'blade'],
			['Twig', 'twig'],
			['Inertia', 'inertia'],
		],
	},
	{
		title: 'Rust',
		engines: [
			['xph', 'xph-rust'],
			['MiniJinja', 'minijinja'],
			['Inertia', 'inertia-rust'],
		],
	},
	{
		title: 'Go',
		engines: [
			['xph', 'xph-go'],
			['html/template', 'go-template'],
			['Inertia', 'inertia-go'],
		],
	},
	{
		title: 'JavaScript',
		engines: [
			['xph', 'xph-js'],
			['React', 'react'],
			['Next.js', 'next'],
			['Astro', 'astro'],
			['Kita', 'kita'],
		],
	},
];
const table = (results, stage, engines) => {
	engines = engines.filter(([, key]) => results.fixtures[0][stage][key]);
	return [
		`| Fixture | ${engines.map(([label]) => label).join(' | ')} | Fastest | Less time than others |`,
		`| --- | ${engines.map(() => '---:').join(' | ')} | --- | --- |`,
		...results.fixtures.map((fixture) => {
			const timings = engines.map(([engine, key]) => ({
				engine,
				time: median(fixture[stage][key]),
			}));
			const fastest = timings.reduce((best, timing) => (timing.time < best.time ? timing : best));
			const savings = timings
				.filter((timing) => timing !== fastest)
				.map(
					(timing) =>
						`${(timing.time === 0 ? 0 : (1 - fastest.time / timing.time) * 100).toFixed(2)}% vs ${timing.engine}`,
				)
				.join('; ');
			return `| ${[fixture.name, ...timings.map((timing) => timing.time.toFixed(2)), fastest.engine, savings].join(' | ')} |`;
		}),
	].join('\n');
};
const megabytes = (bytes) => (bytes / 1e6).toFixed(1);
const memoryTable = (memory, engines) => {
	engines = engines.filter(([, key]) => memory[key]);
	const xph = median(memory[engines[0][1]]);
	return [
		'| Engine | Peak MB | Compared with xph |',
		'| --- | ---: | ---: |',
		...engines.map(([label, key], index) => {
			const bytes = median(memory[key]);
			return `| ${label} | ${megabytes(bytes)} | ${index === 0 ? '' : `${(bytes / xph).toFixed(2)}×`} |`;
		}),
	].join('\n');
};

/** The tables of compile and render times. */
export const timeTables = (results) =>
	['compile', 'render']
		.map((stage) =>
			[
				`## ${stage === 'compile' ? 'Compilation' : 'Rendering'}`,
				...stacks.flatMap(({ title, engines }) => [`### ${title}`, table(results, stage, engines)]),
			].join('\n\n'),
		)
		.join('\n\n');

/** The tables of memory. */
export const memoryTables = ({ fixture, settings, memory }) =>
	[
		'## Memory',
		`The most memory (resident set size) that a process held while rendering \`${fixture}\` repeatedly for ${settings.memoryMs / 1000} s; lower is better. Run with \`pnpm bench:memory\`.`,
		...stacks.flatMap(({ title, engines }) => [`### ${title}`, memoryTable(memory, engines)]),
	].join('\n\n');

const versions = (environment) =>
	`${environment.cpu} · PHP ${environment.php} · Node ${environment.node} · Rust ${environment.rustc} · Blade ${environment.blade} · Twig ${environment.twig} · MiniJinja ${environment.minijinja} · Inertia ${environment.inertia} (React ${environment.react}) · Next.js ${environment.next} · Astro ${environment.astro} · Kita ${environment.kita} · inertia-laravel-rust ${environment.inertiaRust} · Go ${environment.go} · Laravel Go ${environment.laravelGo}.`;

function memorySection(results, timesEnvironment) {
	const { environment, settings } = results;
	// The two benchmarks run apart, so their versions can differ.
	const own = versions(environment);
	return `${memoryTables(results)}

${own === versions(timesEnvironment) ? '' : `${own}\n\n`}[Raw results](memory-results.json)

Memory is that of the whole process, so it includes the language's runtime (PHP, Node.js or Go's), the engine and the benchmark itself, but not compiling templates. Each number is the median of ${settings.runs} processes. Inertia's adds its Node SSR server to the process that calls it. Node.js lets garbage pile up while there is memory to spare, so small differences between JavaScript engines say little. The Rust and Go programs contain every engine, and run one.

`;
}

export async function writeReadme() {
	const read = async (name) =>
		existsSync(join(root, name)) ? JSON.parse(await readFile(join(root, name), 'utf8')) : undefined;
	const results = await read('results.json');
	if (!results) return;
	const memory = await read('memory-results.json');
	const { environment } = results;
	const readme = `# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React, Next.js, Astro and Kita

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

${timeTables(results)}

${versions(environment)}

[Raw results](results.json)

${memory ? memorySection(memory, environment) : ''}## Methodology

Every engine and compiler is timed in its own process, after ${results.settings.warmupMs} ms of warming up, so that none affects another. Compilation includes xph's TypeScript checks; rendering uses warm caches and OPcache with debug instrumentation disabled.

Inertia uses the React adapter with server-side rendering, through Inertia's Node SSR server with React's production build. Its compilation is oxc's JSX transform, without type checks. Its PHP rendering is what \`inertia-laravel\`'s HTTP gateway does for each request: it posts the page JSON to the SSR server over localhost and renders a Blade root view around the result. It uses PHP's curl with a kept-alive connection, which costs less than Laravel's HTTP client, so the timing favors Inertia slightly.

The Rust tables are for [Laravel for Rust](https://github.com/laravel/laravel-rust):

- xph uses the Rust target, rendering typed props in a release build. Its compilation is xph's code generation with TypeScript checks; \`rustc\` compiles the generated modules once per build and is not included.
- MiniJinja is Laravel for Rust's default HTML view engine, configured as Laravel configures it: HTML auto-escaping with Laravel's escaper and formatter, and semi-strict undefined values. Templates are compiled once and rendered with a prepared context.
- Inertia is \`inertia-laravel-rust\`, the adapter Laravel for Rust uses, with server-side rendering: each render builds the page, posts it to Inertia's Node SSR server for the same React pages over localhost HTTP, and renders the default root view around the result. It has no compilation step of its own.

The Go tables are for Laravel Go:

- xph uses the Go target, rendering typed props. Its compilation is xph's code generation with TypeScript checks; the Go compiler builds the generated package once per build and is not included.
- html/template is the engine behind Laravel Go's views, rendering the same typed props; Laravel Go's template helpers are not used. Its compilation is parsing the template; escaping is analyzed once, on the first render.
- Inertia is Laravel Go's \`go.laravel.com/inertia\`, the default for its starter's pages, with server-side rendering turned on (\`INERTIA_SSR=true\`). Each render is a request through a Laravel Go application whose only middleware is Inertia's: it builds the page, posts it to Inertia's Node SSR server for the same React pages over localhost HTTP, and renders an \`html/template\` root view around the result. It has no compilation step of its own.

The JavaScript tables compare rendering inside Node.js, without HTTP. Each render includes encoding the HTML as UTF-8, as sending it would:

- xph uses the JavaScript target. Rendering is asynchronous, so each render includes awaiting its promise. Its compilation is xph's code generation with TypeScript checks.
- React is \`renderToString\` with React's production build, rendering the same pages as Inertia. Its compilation is oxc's JSX transform, without type checks.
- Next.js is a production build of an App Router app whose pages are server components that render the same React pages on every request (\`force-dynamic\`). Its production request handler is called inside the process, without a network. Unlike the others, it does a framework's whole work for a request: routing, and a document with a root layout, scripts and the React Server Components payload that hydration needs, which repeats the page's content. It uses the React that Next.js bundles. It has no separate compilation step to time: \`next build\` builds the app once and is not included.
- Astro is \`renderToString\` of Astro's own render API, \`@astrojs/runtime/render\`, which passes the HTML through a \`Response\`; that matters mostly for the small pages. Its compilation is Astro's compiler, without type checks. [Whole Astro sites are compared on Cloudflare Workers](CLOUDFLARE.md).
- Kita is [Kita Html](https://github.com/kitajs/html), whose JSX returns strings. It escapes text only in elements marked \`safe\`, so the templates mark every element with dynamic text. Its compilation is oxc's JSX transform, without type checks or Kita's check for missing \`safe\` attributes.

Every engine's output is checked against Blade's; for Next.js, that is the page inside its document.

[xph and Astro on Cloudflare Workers](CLOUDFLARE.md) (run with \`pnpm bench:cloudflare\`).

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with \`pnpm bench:project\`).
`;
	await writeFile(
		join(root, 'README.md'),
		await format(readme, { parser: 'markdown', useTabs: true, printWidth: 100 }),
	);
}
