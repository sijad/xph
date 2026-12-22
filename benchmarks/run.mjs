import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { access, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir, cpus } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { format } from 'prettier';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { build as bundle } from 'rolldown';
import { transform } from 'oxc-transform';
import { build as buildXph, compile } from '../packages/xph/dist/index.js';
import { phpLiteral } from '../packages/xph/dist/contracts.js';

const root = fileURLToPath(new URL('.', import.meta.url));
await access(join(root, 'vendor/autoload.php')).catch(() => {
	throw new Error('Install Blade and Twig first: composer install --working-dir=benchmarks');
});
const version = async (path) =>
	JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8')).version;
const xphVersion = await version('../packages/xph/package.json');
const inertiaVersion = await version('../node_modules/@inertiajs/react/package.json');
const reactVersion = await version('../node_modules/react/package.json');
const iterations = Number(process.env.BENCH_ITERATIONS ?? 100);
const samples = Number(process.env.BENCH_SAMPLES ?? 7);
const renders = Number(process.env.BENCH_RENDERS ?? 1000);
for (const value of [iterations, samples, renders]) {
	if (!Number.isSafeInteger(value) || value < 1)
		throw new Error('Benchmark counts must be positive integers');
}
const fixtures = [
	{
		name: 'static',
		xph: '<main><h1>Hello world</h1><p>A static page.</p></main>',
		blade: '<main><h1>Hello world</h1><p>A static page.</p></main>',
		twig: '<main><h1>Hello world</h1><p>A static page.</p></main>',
		gotmpl: '<main><h1>Hello world</h1><p>A static page.</p></main>',
		react:
			'export default function Page() { return <main><h1>Hello world</h1><p>A static page.</p></main>; }',
		data: {},
	},
	{
		name: 'escaped',
		xph: '---\nexport interface Props { title: string; body: string; }\n---\n<article><h1>{props.title}</h1><p>{props.body}</p></article>',
		blade: '<article><h1>{{ $title }}</h1><p>{{ $body }}</p></article>',
		twig: '<article><h1>{{ title }}</h1><p>{{ body }}</p></article>',
		gotmpl: '<article><h1>{{.Title}}</h1><p>{{.Body}}</p></article>',
		react:
			'export default function Page({ title, body }) { return <article><h1>{title}</h1><p>{body}</p></article>; }',
		data: {
			title: 'Hello <world> & "friends"',
			body: "Text with <tags>, & and 'quotes'.",
		},
	},
	{
		name: 'list-100',
		xph: '---\nexport interface Props { items: { name: string; active: boolean }[]; }\n---\n<ul>{props.items.map(item => <li>{item.active ? <strong>{item.name}</strong> : <span>{item.name}</span>}</li>)}</ul>',
		blade:
			'<ul>@foreach ($items as $item)<li>@if ($item["active"])<strong>{{ $item["name"] }}</strong>@else<span>{{ $item["name"] }}</span>@endif</li>@endforeach</ul>',
		twig: '<ul>{% for item in items %}<li>{% if item.active %}<strong>{{ item.name }}</strong>{% else %}<span>{{ item.name }}</span>{% endif %}</li>{% endfor %}</ul>',
		gotmpl:
			'<ul>{{range .Items}}<li>{{if .Active}}<strong>{{.Name}}</strong>{{else}}<span>{{.Name}}</span>{{end}}</li>{{end}}</ul>',
		react:
			'export default function Page({ items }) { return <ul>{items.map((item, i) => <li key={i}>{item.active ? <strong>{item.name}</strong> : <span>{item.name}</span>}</li>)}</ul>; }',
		data: {
			items: Array.from({ length: 100 }, (_, i) => ({
				name: `Item <${i}> & value`,
				active: i % 2 === 0,
			})),
		},
	},
	{
		name: 'control-flow-100',
		xph: '---\nexport interface Props { items: { name: string; status: number }[]; }\n---\n<ul>{props.items.map(item => <li>{item.status === 0 ? <strong>{item.name}</strong> : item.status === 1 ? <span>{item.name}</span> : <em>{item.name}</em>}</li>)}</ul>',
		blade:
			'<ul>@foreach ($items as $item)<li>@if ($item["status"] === 0)<strong>{{ $item["name"] }}</strong>@elseif ($item["status"] === 1)<span>{{ $item["name"] }}</span>@else<em>{{ $item["name"] }}</em>@endif</li>@endforeach</ul>',
		gotmpl:
			'<ul>{{range .Items}}<li>{{if eq .Status 0.0}}<strong>{{.Name}}</strong>{{else if eq .Status 1.0}}<span>{{.Name}}</span>{{else}}<em>{{.Name}}</em>{{end}}</li>{{end}}</ul>',
		twig: '<ul>{% for item in items %}<li>{% if item.status == 0 %}<strong>{{ item.name }}</strong>{% elseif item.status == 1 %}<span>{{ item.name }}</span>{% else %}<em>{{ item.name }}</em>{% endif %}</li>{% endfor %}</ul>',
		react:
			'export default function Page({ items }) { return <ul>{items.map((item, i) => <li key={i}>{item.status === 0 ? <strong>{item.name}</strong> : item.status === 1 ? <span>{item.name}</span> : <em>{item.name}</em>}</li>)}</ul>; }',
		data: {
			items: Array.from({ length: 100 }, (_, i) => ({
				name: `Item <${i}> & value`,
				status: i % 3,
			})),
		},
	},
	{
		name: 'dashboard-nested',
		xph: '---\nexport interface Props {\n title: string;\n groups: { id: string; name: string; items: { name: string; href: string; active: boolean; featured: boolean; tags: string[] }[] }[];\n}\n---\n<main><h1>{props.title}</h1>{props.groups.map(group => <section id={group.id}><h2>{group.name}</h2>{group.items.length === 0 ? <p>No items</p> : <ul>{group.items.map(item => <li class={item.active ? "active" : "inactive"}><a href={item.href} title={item.name}>{item.featured ? <strong>{item.name}</strong> : <span>{item.name}</span>}</a>{item.active ? <b>Available</b> : <i>Unavailable</i>}<div>{item.tags.map(tag => <small>{tag}</small>)}</div></li>)}</ul>}</section>)}</main>',
		blade:
			"<main><h1>{{ $title }}</h1>@foreach ($groups as $group)<section id=\"{{ $group['id'] }}\"><h2>{{ $group['name'] }}</h2>@if (count($group['items']) === 0)<p>No items</p>@else<ul>@foreach ($group['items'] as $item)<li class=\"{{ $item['active'] ? 'active' : 'inactive' }}\"><a href=\"{{ $item['href'] }}\" title=\"{{ $item['name'] }}\">@if ($item['featured'])<strong>{{ $item['name'] }}</strong>@else<span>{{ $item['name'] }}</span>@endif</a>@if ($item['active'])<b>Available</b>@else<i>Unavailable</i>@endif<div>@foreach ($item['tags'] as $tag)<small>{{ $tag }}</small>@endforeach</div></li>@endforeach</ul>@endif</section>@endforeach</main>",
		react:
			"export default function Page({ title, groups }) { return <main><h1>{title}</h1>{groups.map((group) => <section key={group.id} id={group.id}><h2>{group.name}</h2>{group.items.length === 0 ? <p>No items</p> : <ul>{group.items.map((item, i) => <li key={i} className={item.active ? 'active' : 'inactive'}><a href={item.href} title={item.name}>{item.featured ? <strong>{item.name}</strong> : <span>{item.name}</span>}</a>{item.active ? <b>Available</b> : <i>Unavailable</i>}<div>{item.tags.map((tag, t) => <small key={t}>{tag}</small>)}</div></li>)}</ul>}</section>)}</main>; }",
		jinja:
			'<main><h1>{{ title }}</h1>{% for group in groups %}<section id="{{ group.id }}"><h2>{{ group.name }}</h2>{% if group.items|length == 0 %}<p>No items</p>{% else %}<ul>{% for item in group.items %}<li class="{{ \'active\' if item.active else \'inactive\' }}"><a href="{{ item.href }}" title="{{ item.name }}">{% if item.featured %}<strong>{{ item.name }}</strong>{% else %}<span>{{ item.name }}</span>{% endif %}</a>{% if item.active %}<b>Available</b>{% else %}<i>Unavailable</i>{% endif %}<div>{% for tag in item.tags %}<small>{{ tag }}</small>{% endfor %}</div></li>{% endfor %}</ul>{% endif %}</section>{% endfor %}</main>',
		gotmpl:
			'<main><h1>{{.Title}}</h1>{{range .Groups}}<section id="{{.ID}}"><h2>{{.Name}}</h2>{{if eq (len .Items) 0}}<p>No items</p>{{else}}<ul>{{range .Items}}<li class="{{if .Active}}active{{else}}inactive{{end}}"><a href="{{.Href}}" title="{{.Name}}">{{if .Featured}}<strong>{{.Name}}</strong>{{else}}<span>{{.Name}}</span>{{end}}</a>{{if .Active}}<b>Available</b>{{else}}<i>Unavailable</i>{{end}}<div>{{range .Tags}}<small>{{.}}</small>{{end}}</div></li>{{end}}</ul>{{end}}</section>{{end}}</main>',
		twig: '<main><h1>{{ title }}</h1>{% for group in groups %}<section id="{{ group.id }}"><h2>{{ group.name }}</h2>{% if group.items|length == 0 %}<p>No items</p>{% else %}<ul>{% for item in group.items %}<li class="{{ item.active ? \'active\' : \'inactive\' }}"><a href="{{ item.href }}" title="{{ item.name }}">{% if item.featured %}<strong>{{ item.name }}</strong>{% else %}<span>{{ item.name }}</span>{% endif %}</a>{% if item.active %}<b>Available</b>{% else %}<i>Unavailable</i>{% endif %}<div>{% for tag in item.tags %}<small>{{ tag }}</small>{% endfor %}</div></li>{% endfor %}</ul>{% endif %}</section>{% endfor %}</main>',
		data: {
			title: 'Dashboard <overview> & activity',
			groups: Array.from({ length: 10 }, (_, group) => ({
				id: `group-${group}`,
				name: `Group <${group}> & team`,
				items: Array.from({ length: group % 4 === 0 ? 0 : 20 }, (_, item) => ({
					name: `Item "${item}" <details> & notes`,
					href: `/items/${group}/${item}?view=full&sort=name`,
					active: item % 3 !== 0,
					featured: item % 5 === 0,
					tags: Array.from({ length: 3 }, (_, tag) => `Tag <${tag}> & label`),
				})),
			})),
		},
	},
];
// MiniJinja reads the Twig templates, except that it spells `elseif` as `elif`.
for (const fixture of fixtures) fixture.jinja ??= fixture.twig.replaceAll('{% elseif ', '{% elif ');
const cargo = process.env.CARGO ?? 'cargo';
const rustCrate = join(root, 'rust');
try {
	execFileSync(cargo, ['--version'], { stdio: 'ignore' });
} catch {
	throw new Error('Install Rust first (https://rustup.rs) or set CARGO');
}
const go = process.env.GO ?? 'go';
const goModule = join(root, 'go');
try {
	execFileSync(go, ['version'], { stdio: 'ignore' });
} catch {
	throw new Error('Install Go first (https://go.dev/dl/) or set GO');
}
const freePort = () =>
	new Promise((done, fail) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => done(port));
		});
		server.on('error', fail);
	});
/** Inertia's SSR server, shared by the PHP, Rust and Go benchmarks. */
let ssrServer;
const directory = await mkdtemp(join(tmpdir(), 'xph-template-bench-'));
const measure = async (operation, count) => {
	const start = performance.now();
	for (let i = 0; i < count; i++) await operation();
	return ((performance.now() - start) * 1000) / count;
};
const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
try {
	const manifest = {};
	const compilation = {};
	const rustCompilation = {};
	const goCompilation = {};
	const jsCompilation = {};
	for (const fixture of fixtures) {
		const options = {
			target: 'php',
			debug: false,
			filename: resolve(directory, `${fixture.name}.xph`),
		};
		const compileChecked = async () => {
			const result = await compile(fixture.xph, options);
			if (result.diagnostics.some((d) => d.severity === 'error'))
				throw new Error(JSON.stringify(result.diagnostics));
			return result;
		};
		const result = await compileChecked();
		await writeFile(join(directory, `${fixture.name}.php`), result.php);
		await writeFile(join(directory, `${fixture.name}.blade.php`), fixture.blade);
		await writeFile(join(directory, `${fixture.name}.html.twig`), fixture.twig);
		manifest[fixture.name] = {
			file: `${fixture.name}.php`,
			assets: [],
			dependencies: [],
		};
		for (let i = 0; i < 10; i++) await compileChecked();
		const times = [];
		for (let s = 0; s < samples; s++) {
			const start = performance.now();
			for (let i = 0; i < iterations; i++) await compileChecked();
			times.push(((performance.now() - start) * 1000) / iterations);
		}
		compilation[fixture.name] = times;
		// The Rust target: xph's code generation only; rustc compiles once per build.
		const rustOptions = { ...options, target: 'rust' };
		const compileRust = async () => {
			const result = await compile(fixture.xph, rustOptions);
			if (result.diagnostics.some((d) => d.severity === 'error'))
				throw new Error(JSON.stringify(result.diagnostics));
		};
		for (let i = 0; i < 10; i++) await compileRust();
		const rustTimes = [];
		for (let s = 0; s < samples; s++) rustTimes.push(await measure(compileRust, iterations));
		rustCompilation[fixture.name] = rustTimes;
		// The Go target: xph's code generation only; the Go compiler builds it once per build.
		const goOptions = { ...options, target: 'go' };
		const compileGo = async () => {
			const result = await compile(fixture.xph, goOptions);
			if (result.diagnostics.some((d) => d.severity === 'error'))
				throw new Error(JSON.stringify(result.diagnostics));
		};
		for (let i = 0; i < 10; i++) await compileGo();
		const goTimes = [];
		for (let s = 0; s < samples; s++) goTimes.push(await measure(compileGo, iterations));
		goCompilation[fixture.name] = goTimes;
		const jsOptions = { ...options, target: 'js' };
		const compileJS = async () => {
			const result = await compile(fixture.xph, jsOptions);
			if (result.diagnostics.some((d) => d.severity === 'error'))
				throw new Error(JSON.stringify(result.diagnostics));
		};
		for (let i = 0; i < 10; i++) await compileJS();
		const jsTimes = [];
		for (let s = 0; s < samples; s++) jsTimes.push(await measure(compileJS, iterations));
		jsCompilation[fixture.name] = jsTimes;
	}
	// Inertia: one SSR bundle of every page, built once as an SSR server would be.
	const workspace = resolve(root, '..');
	const ssrFile = join(directory, 'inertia-ssr.mjs');
	for (const fixture of fixtures)
		await writeFile(join(directory, `${fixture.name}.jsx`), fixture.react);
	const ssrEntry = join(directory, 'inertia-entry.jsx');
	await writeFile(
		ssrEntry,
		`import { createInertiaApp } from '@inertiajs/react';
import { renderToString } from 'react-dom/server';
${fixtures.map((f, i) => `import Page${i} from ${JSON.stringify(join(directory, `${f.name}.jsx`))};`).join('\n')}
const pages = { ${fixtures.map((f, i) => `${JSON.stringify(f.name)}: Page${i}`).join(', ')} };
const app = await createInertiaApp({ resolve: (name) => pages[name] });
export const render = (page) => app(page, renderToString);
export { default as createServer } from '@inertiajs/react/server';`,
	);
	// The same pages rendered by React alone, for the JavaScript benchmark.
	const reactFile = join(directory, 'react-ssr.mjs');
	const reactEntry = join(directory, 'react-entry.jsx');
	await writeFile(
		reactEntry,
		`import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
${fixtures.map((f, i) => `import Page${i} from ${JSON.stringify(join(directory, `${f.name}.jsx`))};`).join('\n')}
const pages = { ${fixtures.map((f, i) => `${JSON.stringify(f.name)}: Page${i}`).join(', ')} };
export const render = (name, props) => renderToString(createElement(pages[name], props));`,
	);
	const bundleReact = (input, file) =>
		bundle({
			input,
			// The fixtures live in a temporary directory; packages come from the workspace.
			resolve: { modules: ['node_modules', join(workspace, 'node_modules')] },
			platform: 'node',
			transform: {
				jsx: { runtime: 'automatic' },
				define: { 'process.env.NODE_ENV': '"production"' },
			},
			logLevel: 'silent',
			// Rolldown gives bundled CommonJS (react-dom/server) a `require` for Node built-ins.
			output: { file, format: 'esm', codeSplitting: false },
		});
	await bundleReact(ssrEntry, ssrFile);
	await bundleReact(reactEntry, reactFile);
	// Inertia's compilation is the JSX transform. Its rendering is timed from PHP, Rust and Go,
	// each posting pages to the SSR server as Laravel, Laravel for Rust and Laravel Go do.
	const inertiaCompilation = {};
	for (const fixture of fixtures) {
		const compileJSX = () =>
			transform(fixture.name + '.jsx', fixture.react, {
				jsx: { runtime: 'automatic' },
			});
		for (let i = 0; i < 10; i++) await compileJSX();
		const compileTimes = [];
		for (let s = 0; s < samples; s++) compileTimes.push(await measure(compileJSX, iterations));
		inertiaCompilation[fixture.name] = compileTimes;
	}
	const ssrPort = await freePort();
	ssrServer = spawn(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			`const ssr = await import(${JSON.stringify(pathToFileURL(ssrFile).href)}); ssr.createServer(ssr.render, { port: ${ssrPort}, host: '127.0.0.1' });`,
		],
		{ stdio: 'ignore' },
	);
	const ssrURL = `http://127.0.0.1:${ssrPort}`;
	for (let attempt = 0; ; attempt++) {
		if ((await fetch(`${ssrURL}/health`).catch(() => undefined))?.ok) break;
		if (attempt === 100) throw new Error('The Inertia SSR server did not start');
		await new Promise((done) => setTimeout(done, 50));
	}
	// Rust: build the fixtures with the Rust target into the benchmark crate and run it.
	await mkdir(join(directory, 'rust'));
	for (const fixture of fixtures)
		await writeFile(join(directory, 'rust', `${fixture.name}.xph`), fixture.xph);
	const rustBuild = await buildXph({
		target: 'rust',
		root: directory,
		srcDir: 'rust',
		outDir: relative(directory, join(rustCrate, 'src', 'views')),
		debug: false,
	});
	if (rustBuild.diagnostics.some((d) => d.severity === 'error'))
		throw new Error(JSON.stringify(rustBuild.diagnostics));
	execFileSync(cargo, ['build', '--release', '--quiet'], {
		cwd: rustCrate,
		stdio: 'inherit',
	});
	await writeFile(
		join(directory, 'rust-fixtures.json'),
		JSON.stringify(fixtures.map(({ name, data, jinja }) => ({ name, data, jinja }))),
	);
	const rust = JSON.parse(
		execFileSync(
			join(rustCrate, 'target', 'release', 'xph-bench'),
			[
				join(directory, 'rust-fixtures.json'),
				ssrURL,
				String(iterations),
				String(samples),
				String(renders),
			],
			{ encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
		),
	);
	// Go: build the fixtures with the Go target into the benchmark module and run it.
	await mkdir(join(directory, 'go'));
	for (const fixture of fixtures)
		await writeFile(join(directory, 'go', `${fixture.name}.xph`), fixture.xph);
	const goBuild = await buildXph({
		target: 'go',
		root: directory,
		srcDir: 'go',
		outDir: relative(directory, join(goModule, 'views')),
		debug: false,
	});
	if (goBuild.diagnostics.some((d) => d.severity === 'error'))
		throw new Error(JSON.stringify(goBuild.diagnostics));
	const goBinary = join(directory, 'xph-bench-go');
	execFileSync(go, ['build', '-trimpath', '-o', goBinary, '.'], {
		cwd: goModule,
		stdio: 'inherit',
	});
	await writeFile(
		join(directory, 'go-fixtures.json'),
		JSON.stringify(fixtures.map(({ name, data, gotmpl }) => ({ name, data, gotmpl }))),
	);
	const goResults = JSON.parse(
		execFileSync(
			goBinary,
			[
				join(directory, 'go-fixtures.json'),
				ssrURL,
				String(iterations),
				String(samples),
				String(renders),
			],
			{ encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
		),
	);
	// JavaScript: build the fixtures with the JavaScript target and render them in a fresh process.
	await mkdir(join(directory, 'js'));
	for (const fixture of fixtures)
		await writeFile(join(directory, 'js', `${fixture.name}.xph`), fixture.xph);
	// The output is ES modules.
	await writeFile(join(directory, 'package.json'), '{"type":"module"}');
	const jsBuild = await buildXph({
		target: 'js',
		root: directory,
		srcDir: 'js',
		outDir: 'js-views',
		debug: false,
	});
	if (jsBuild.diagnostics.some((d) => d.severity === 'error'))
		throw new Error(JSON.stringify(jsBuild.diagnostics));
	await writeFile(
		join(directory, 'js-fixtures.json'),
		JSON.stringify(fixtures.map(({ name, data }) => ({ name, data }))),
	);
	const js = JSON.parse(
		execFileSync(
			process.execPath,
			[
				join(root, 'js.mjs'),
				join(directory, 'js-views'),
				reactFile,
				join(directory, 'js-fixtures.json'),
				String(samples),
				String(renders),
			],
			{ encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
		),
	);
	const lock = await readFile(join(rustCrate, 'Cargo.lock'), 'utf8');
	const crateVersion = (crate) =>
		lock.match(new RegExp(`name = "${crate}"\\nversion = "([^"]+)"`))?.[1];
	const laravelGo = (await readFile(join(goModule, 'go.mod'), 'utf8')).match(
		/^\s*go\.laravel\.com v(\S+)/m,
	)?.[1];
	await writeFile(
		join(directory, 'manifest.php'),
		'<?php return ' +
			phpLiteral({
				components: manifest,
				assets: Object.fromEntries(Object.keys(manifest).map((id) => [id, []])),
			}) +
			';\n',
	);
	await writeFile(join(directory, 'fixtures.json'), JSON.stringify(fixtures));
	const php = JSON.parse(
		execFileSync(
			process.env.PHP ?? 'php',
			[
				'-d',
				'opcache.enable_cli=1',
				'-d',
				'opcache.file_update_protection=0',
				join(root, 'run.php'),
				directory,
				ssrURL,
				String(iterations),
				String(samples),
				String(renders),
			],
			{ encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
		),
	);
	const results = {
		environment: {
			node: process.version,
			xph: xphVersion,
			inertia: inertiaVersion,
			react: reactVersion,
			rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8' }).split(' ')[1],
			minijinja: crateVersion('minijinja'),
			inertiaRust: crateVersion('inertia-laravel-rust'),
			go: execFileSync(go, ['env', 'GOVERSION'], { encoding: 'utf8' }).trim().replace(/^go/, ''),
			laravelGo,
			cpu: cpus()[0]?.model,
			...php.environment,
		},
		settings: {
			iterations,
			samples,
			renders,
			warmup: 10,
			debug: false,
			phpCheck: false,
		},
		fixtures: fixtures.map((f) => ({
			name: f.name,
			bytes: php.results[f.name].bytes,
			compile: {
				xph: compilation[f.name],
				...php.results[f.name].compile,
				inertia: inertiaCompilation[f.name],
				'xph-rust': rustCompilation[f.name],
				minijinja: rust[f.name].compile.minijinja,
				'xph-go': goCompilation[f.name],
				'go-template': goResults[f.name].compile.template,
				'xph-js': jsCompilation[f.name],
				react: inertiaCompilation[f.name],
			},
			render: {
				...php.results[f.name].render,
				'xph-rust': rust[f.name].render.xph,
				minijinja: rust[f.name].render.minijinja,
				'inertia-rust': rust[f.name].render.inertia,
				'xph-go': goResults[f.name].render.xph,
				'go-template': goResults[f.name].render.template,
				'inertia-go': goResults[f.name].render.inertia,
				'xph-js': js[f.name].render.xph,
				react: js[f.name].render.react,
			},
		})),
	};
	for (const f of fixtures) {
		const expected = php.results[f.name].expected;
		const outputs = {
			inertia: php.results[f.name].html.inertia,
			'xph-rust': rust[f.name].html.xph.trim(),
			minijinja: rust[f.name].html.minijinja.trim(),
			'inertia-rust': rust[f.name].html.inertia.replaceAll('&#x27;', '&#039;'),
			'xph-go': goResults[f.name].html.xph.trim(),
			// html/template writes numeric entities for quotes.
			'go-template': goResults[f.name].html.template
				.replaceAll('&#39;', '&#039;')
				.replaceAll('&#34;', '&quot;'),
			'inertia-go': goResults[f.name].html.inertia.replaceAll('&#x27;', '&#039;'),
			'xph-js': js[f.name].html.xph.trim(),
			react: js[f.name].html.react.replaceAll('&#x27;', '&#039;'),
		};
		for (const [engine, actual] of Object.entries(outputs))
			if (actual !== expected)
				throw new Error(
					`Output mismatch: ${f.name} (${engine})\nBlade: ${expected}\nActual: ${actual}`,
				);
	}
	console.log(JSON.stringify(results.environment));
	console.log(
		`Median microseconds/op; ${samples} samples, ${iterations} compiles, ${renders} renders per sample. Lower is better.`,
	);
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
			],
		},
	];
	const table = (stage, engines) => {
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
	const tables = ['compile', 'render']
		.map((stage) =>
			[
				`## ${stage === 'compile' ? 'Compilation' : 'Rendering'}`,
				...stacks.flatMap(({ title, engines }) => [`### ${title}`, table(stage, engines)]),
			].join('\n\n'),
		)
		.join('\n\n');
	console.log(tables);
	const output = resolve(process.env.BENCH_OUTPUT ?? join(root, 'results.json'));
	const environment = results.environment;
	const readme = `# xph vs Blade, Twig, MiniJinja, html/template, Inertia and React

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

${tables}

${environment.cpu} · PHP ${environment.php} · Node ${environment.node} · Rust ${environment.rustc} · Blade ${environment.blade} · Twig ${environment.twig} · MiniJinja ${environment.minijinja} · Inertia ${environment.inertia} (React ${environment.react}) · inertia-laravel-rust ${environment.inertiaRust} · Go ${environment.go} · Laravel Go ${environment.laravelGo}.

[Raw results](<${relative(root, output).split('\\').join('/')}>)

Compilation includes xph's TypeScript checks; rendering uses warm caches and OPcache with debug instrumentation disabled.

Inertia uses the React adapter with server-side rendering, through Inertia's Node SSR server with React's production build. Its compilation is oxc's JSX transform, without type checks. Its PHP rendering is what \`inertia-laravel\`'s HTTP gateway does for each request: it posts the page JSON to the SSR server over localhost and renders a Blade root view around the result. It uses PHP's curl with a kept-alive connection, which costs less than Laravel's HTTP client, so the timing favors Inertia slightly.

The Rust tables are for [Laravel for Rust](https://github.com/laravel/laravel-rust):

- xph uses the Rust target, rendering typed props in a release build. Its compilation is xph's code generation with TypeScript checks; \`rustc\` compiles the generated modules once per build and is not included.
- MiniJinja is Laravel for Rust's default HTML view engine, configured as Laravel configures it: HTML auto-escaping with Laravel's escaper and formatter, and semi-strict undefined values. Templates are compiled once and rendered with a prepared context.
- Inertia is \`inertia-laravel-rust\`, the adapter Laravel for Rust uses, with server-side rendering: each render builds the page, posts it to Inertia's Node SSR server for the same React pages over localhost HTTP, and renders the default root view around the result. It has no compilation step of its own.

The Go tables are for Laravel Go:

- xph uses the Go target, rendering typed props. Its compilation is xph's code generation with TypeScript checks; the Go compiler builds the generated package once per build and is not included.
- html/template is the engine behind Laravel Go's views, rendering the same typed props; Laravel Go's template helpers are not used. Its compilation is parsing the template; escaping is analyzed once, on the first render.
- Inertia is Laravel Go's \`go.laravel.com/inertia\`, the default for its starter's pages, with server-side rendering turned on (\`INERTIA_SSR=true\`). Each render is a request through a Laravel Go application whose only middleware is Inertia's: it builds the page, posts it to Inertia's Node SSR server for the same React pages over localhost HTTP, and renders an \`html/template\` root view around the result. It has no compilation step of its own.

The JavaScript tables compare code that runs in one Node.js process, without HTTP:

- xph uses the JavaScript target. Rendering is asynchronous, so each render includes awaiting its promise. Its compilation is xph's code generation with TypeScript checks.
- React is \`renderToString\` with React's production build, rendering the same pages as Inertia. Its compilation is oxc's JSX transform, without type checks.

Every engine's output is checked against Blade's before timing.

[xph and Astro on Cloudflare Workers](CLOUDFLARE.md) (run with \`pnpm bench:cloudflare\`).

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with \`pnpm bench:project\`).
`;
	const formatting = { useTabs: true, printWidth: 100 };
	await writeFile(output, await format(JSON.stringify(results), { ...formatting, parser: 'json' }));
	if (!process.env.BENCH_OUTPUT)
		await writeFile(
			join(root, 'README.md'),
			await format(readme, { ...formatting, parser: 'markdown' }),
		);
} finally {
	ssrServer?.kill();
	await rm(directory, { recursive: true, force: true });
}
