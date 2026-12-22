import { execFile, execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { access, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir, cpus } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { format } from 'prettier';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build as bundle } from 'rolldown';
import { build as buildXph } from '../packages/xph/dist/index.js';
import { phpLiteral } from '../packages/xph/dist/contracts.js';
import { compiler } from './compilers.mjs';
import { directory as astroRoot, installTools } from './cloudflare-shared.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
await access(join(root, 'vendor/autoload.php')).catch(() => {
	throw new Error('Install Blade and Twig first: composer install --working-dir=benchmarks');
});
const version = async (path) =>
	JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8')).version;
const xphVersion = await version('../packages/xph/package.json');
const inertiaVersion = await version('../node_modules/@inertiajs/react/package.json');
// Astro is the one that the Cloudflare benchmark installs.
await installTools();
const astroVersion = await version('./cloudflare/node_modules/astro/package.json');
const reactVersion = await version('../node_modules/react/package.json');
const kitaVersion = await version('../node_modules/@kitajs/html/package.json');
const iterations = Number(process.env.BENCH_ITERATIONS ?? 100);
const samples = Number(process.env.BENCH_SAMPLES ?? 7);
const renders = Number(process.env.BENCH_RENDERS ?? 1000);
// Milliseconds: long enough for just-in-time compilers and the CPU to reach full speed.
const warmup = Number(process.env.BENCH_WARMUP ?? 300);
// Milliseconds a sample takes at most: a slow engine is compiled and rendered fewer times.
const sampleMs = Number(process.env.BENCH_SAMPLE_MS ?? 50);
for (const value of [iterations, samples, renders, warmup, sampleMs]) {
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
		kita: 'export default function Page() { return <main><h1>Hello world</h1><p>A static page.</p></main>; }',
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
		kita: 'export default function Page({ title, body }) { return <article><h1 safe>{title}</h1><p safe>{body}</p></article>; }',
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
		kita: 'export default function Page({ items }) { return <ul>{items.map((item) => <li>{item.active ? <strong safe>{item.name}</strong> : <span safe>{item.name}</span>}</li>)}</ul>; }',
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
		kita: 'export default function Page({ items }) { return <ul>{items.map((item) => <li>{item.status === 0 ? <strong safe>{item.name}</strong> : item.status === 1 ? <span safe>{item.name}</span> : <em safe>{item.name}</em>}</li>)}</ul>; }',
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
		kita: "export default function Page({ title, groups }) { return <main><h1 safe>{title}</h1>{groups.map((group) => <section id={group.id}><h2 safe>{group.name}</h2>{group.items.length === 0 ? <p>No items</p> : <ul>{group.items.map((item) => <li class={item.active ? 'active' : 'inactive'}><a href={item.href} title={item.name}>{item.featured ? <strong safe>{item.name}</strong> : <span safe>{item.name}</span>}</a>{item.active ? <b>Available</b> : <i>Unavailable</i>}<div>{item.tags.map((tag) => <small safe>{tag}</small>)}</div></li>)}</ul>}</section>)}</main>; }",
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
// Astro's templates are xph's, with the props read from `Astro.props`.
for (const fixture of fixtures)
	fixture.astro =
		'---\nconst props = Astro.props;\n---\n' + fixture.xph.replace(/^---\n[\s\S]*?\n---\n/, '');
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
const run = promisify(execFile);
const directory = await mkdtemp(join(tmpdir(), 'xph-template-bench-'));
const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
try {
	const fixturesFile = join(directory, 'fixtures.json');
	await writeFile(fixturesFile, JSON.stringify(fixtures));
	// Engines that share a process can slow each other down: loading Astro does it to every
	// other JavaScript. So every compiler and every engine is timed in a process of its own.
	const timed = (command, args) =>
		JSON.parse(
			execFileSync(command, args.map(String), {
				cwd: directory,
				encoding: 'utf8',
				maxBuffer: 10 * 1024 * 1024,
			}),
		);
	const manifest = {};
	const compilePHP = await compiler('php');
	const compileAstro = await compiler('astro');
	for (const fixture of fixtures) {
		await writeFile(join(directory, `${fixture.name}.php`), (await compilePHP(fixture)).php);
		await writeFile(join(directory, `${fixture.name}.blade.php`), fixture.blade);
		await writeFile(join(directory, `${fixture.name}.html.twig`), fixture.twig);
		manifest[fixture.name] = {
			file: `${fixture.name}.php`,
			assets: [],
			dependencies: [],
		};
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
	const astroFile = join(directory, 'astro-ssr.mjs');
	const astroEntry = join(directory, 'astro-entry.js');
	for (const fixture of fixtures)
		await writeFile(join(directory, `${fixture.name}.astro.js`), compileAstro(fixture).code);
	await writeFile(
		astroEntry,
		`import { createRenderer } from '@astrojs/runtime/render';
${fixtures.map((f, i) => `import Page${i} from ${JSON.stringify(join(directory, `${f.name}.astro.js`))};`).join('\n')}
const pages = { ${fixtures.map((f, i) => `${JSON.stringify(f.name)}: Page${i}`).join(', ')} };
const renderer = createRenderer();
const request = new Request('http://localhost/');
export const render = (name, props) =>
	renderer.renderToString(pages[name], { props, request, partial: true });`,
	);
	const kitaFile = join(directory, 'kita-ssr.mjs');
	const kitaEntry = join(directory, 'kita-entry.js');
	for (const fixture of fixtures)
		await writeFile(join(directory, `${fixture.name}.kita.jsx`), fixture.kita);
	await writeFile(
		kitaEntry,
		`${fixtures.map((f, i) => `import Page${i} from ${JSON.stringify(join(directory, `${f.name}.kita.jsx`))};`).join('\n')}
const pages = { ${fixtures.map((f, i) => `${JSON.stringify(f.name)}: Page${i}`).join(', ')} };
export const render = (name, props) => pages[name](props);`,
	);
	const bundlePages = (input, file, importSource = 'react') =>
		bundle({
			input,
			// The fixtures live in a temporary directory; packages come from the workspace.
			resolve: {
				modules: ['node_modules', join(workspace, 'node_modules'), join(astroRoot, 'node_modules')],
			},
			platform: 'node',
			transform: {
				jsx: { runtime: 'automatic', importSource },
				define: { 'process.env.NODE_ENV': '"production"' },
			},
			logLevel: 'silent',
			// Rolldown gives bundled CommonJS (react-dom/server) a `require` for Node built-ins.
			output: { file, format: 'esm', codeSplitting: false },
		});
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
	const rustReady = run(cargo, ['build', '--release', '--quiet'], { cwd: rustCrate });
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
	const goReady = run(go, ['build', '-trimpath', '-o', goBinary, '.'], { cwd: goModule });
	// JavaScript: build the fixtures with the JavaScript target and render them.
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
	// Nothing is timed until all of these are done.
	await Promise.all([
		rustReady,
		goReady,
		bundlePages(ssrEntry, ssrFile),
		bundlePages(reactEntry, reactFile),
		bundlePages(astroEntry, astroFile),
		bundlePages(kitaEntry, kitaFile, '@kitajs/html'),
	]);
	const compilation = {};
	for (const engine of ['php', 'rust', 'go', 'js', 'jsx', 'astro', 'kita'])
		compilation[engine] = timed(process.execPath, [
			join(root, 'compile.mjs'),
			engine,
			fixturesFile,
			warmup,
			iterations,
			samples,
			sampleMs,
		]);
	// Inertia's rendering is timed from PHP, Rust and Go, each posting pages to the SSR server as
	// Laravel, Laravel for Rust and Laravel Go do. Each gets a new server, so that none finds it
	// warmed up by another.
	const withSSR = async (run) => {
		const port = await freePort();
		const url = `http://127.0.0.1:${port}`;
		const server = spawn(
			process.execPath,
			[
				'--input-type=module',
				'-e',
				`const ssr = await import(${JSON.stringify(pathToFileURL(ssrFile).href)}); ssr.createServer(ssr.render, { port: ${port}, host: '127.0.0.1' });`,
			],
			{ stdio: 'ignore' },
		);
		try {
			for (let attempt = 0; ; attempt++) {
				if ((await fetch(`${url}/health`).catch(() => undefined))?.ok) break;
				if (attempt === 100) throw new Error('The Inertia SSR server did not start');
				await new Promise((done) => setTimeout(done, 50));
			}
			return run(url);
		} finally {
			server.kill();
		}
	};
	/** Runs a benchmark program once for each engine. */
	const renderEach = async (engines, command, args = []) => {
		const results = {};
		for (const engine of engines) {
			const run = (url) =>
				timed(command, [
					...args,
					engine,
					fixturesFile,
					url,
					warmup,
					iterations,
					samples,
					renders,
					sampleMs,
				]);
			results[engine] = engine === 'inertia' ? await withSSR(run) : run('-');
		}
		return results;
	};
	const rust = await renderEach(
		['xph', 'minijinja', 'inertia'],
		join(rustCrate, 'target', 'release', 'xph-bench'),
	);
	const goResults = await renderEach(['xph', 'template', 'inertia'], goBinary);
	const js = {};
	for (const [engine, path] of [
		['xph', join(directory, 'js-views')],
		['react', reactFile],
		['astro', astroFile],
		['kita', kitaFile],
	])
		js[engine] = timed(process.execPath, [
			join(root, 'js.mjs'),
			engine,
			path,
			fixturesFile,
			warmup,
			samples,
			renders,
			sampleMs,
		]);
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
	const php = await renderEach(['xph', 'blade', 'twig', 'inertia'], process.env.PHP ?? 'php', [
		'-d',
		'opcache.enable_cli=1',
		'-d',
		'opcache.file_update_protection=0',
		join(root, 'run.php'),
		directory,
	]);
	const results = {
		environment: {
			node: process.version,
			xph: xphVersion,
			inertia: inertiaVersion,
			react: reactVersion,
			astro: astroVersion,
			kita: kitaVersion,
			rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8' }).split(' ')[1],
			minijinja: crateVersion('minijinja'),
			inertiaRust: crateVersion('inertia-laravel-rust'),
			go: execFileSync(go, ['env', 'GOVERSION'], { encoding: 'utf8' }).trim().replace(/^go/, ''),
			laravelGo,
			cpu: cpus()[0]?.model,
			...php.blade.environment,
		},
		settings: {
			iterations,
			samples,
			renders,
			warmupMs: warmup,
			sampleMs,
			debug: false,
			phpCheck: false,
		},
		fixtures: fixtures.map((f) => ({
			name: f.name,
			bytes: Buffer.byteLength(php.blade.results[f.name].html),
			compile: {
				xph: compilation.php[f.name],
				blade: php.blade.results[f.name].compile,
				twig: php.twig.results[f.name].compile,
				inertia: compilation.jsx[f.name],
				'xph-rust': compilation.rust[f.name],
				minijinja: rust.minijinja[f.name].compile,
				'xph-go': compilation.go[f.name],
				'go-template': goResults.template[f.name].compile,
				'xph-js': compilation.js[f.name],
				react: compilation.jsx[f.name],
				astro: compilation.astro[f.name],
				kita: compilation.kita[f.name],
			},
			render: {
				xph: php.xph.results[f.name].render,
				blade: php.blade.results[f.name].render,
				twig: php.twig.results[f.name].render,
				inertia: php.inertia.results[f.name].render,
				'xph-rust': rust.xph[f.name].render,
				minijinja: rust.minijinja[f.name].render,
				'inertia-rust': rust.inertia[f.name].render,
				'xph-go': goResults.xph[f.name].render,
				'go-template': goResults.template[f.name].render,
				'inertia-go': goResults.inertia[f.name].render,
				'xph-js': js.xph[f.name].render,
				react: js.react[f.name].render,
				astro: js.astro[f.name].render,
				kita: js.kita[f.name].render,
			},
		})),
	};
	for (const f of fixtures) {
		const expected = php.blade.results[f.name].html;
		const outputs = {
			xph: php.xph.results[f.name].html,
			twig: php.twig.results[f.name].html,
			inertia: php.inertia.results[f.name].html,
			'xph-rust': rust.xph[f.name].html.trim(),
			minijinja: rust.minijinja[f.name].html.trim(),
			'inertia-rust': rust.inertia[f.name].html.replaceAll('&#x27;', '&#039;'),
			'xph-go': goResults.xph[f.name].html.trim(),
			// html/template writes numeric entities for quotes.
			'go-template': goResults.template[f.name].html
				.replaceAll('&#39;', '&#039;')
				.replaceAll('&#34;', '&quot;'),
			'inertia-go': goResults.inertia[f.name].html.replaceAll('&#x27;', '&#039;'),
			'xph-js': js.xph[f.name].html.trim(),
			react: js.react[f.name].html.replaceAll('&#x27;', '&#039;'),
		};
		for (const [engine, actual] of Object.entries(outputs))
			if (actual !== expected)
				throw new Error(
					`Output mismatch: ${f.name} (${engine})\nBlade: ${expected}\nActual: ${actual}`,
				);
		// Astro leaves < and > in attributes as they are, which is valid HTML.
		const brackets = (html) => html.replaceAll('&lt;', '<').replaceAll('&gt;', '>');
		const astro = js.astro[f.name].html
			.trim()
			.replaceAll('&#39;', '&#039;')
			.replaceAll('&#34;', '&quot;');
		if (brackets(astro) !== brackets(expected))
			throw new Error(`Output mismatch: ${f.name} (astro)\nBlade: ${expected}\nActual: ${astro}`);
		// Kita leaves > as it is, and escapes only quotes in attributes, which is valid HTML.
		const expectedKita = expected
			.replaceAll('&gt;', '>')
			.replace(/="[^"]*"/g, (value) => value.replaceAll('&lt;', '<').replaceAll('&amp;', '&'));
		const kita = js.kita[f.name].html.replaceAll('&#39;', '&#039;').replaceAll('&#34;', '&quot;');
		if (kita !== expectedKita)
			throw new Error(
				`Output mismatch: ${f.name} (kita)\nExpected: ${expectedKita}\nActual: ${kita}`,
			);
	}
	console.log(JSON.stringify(results.environment));
	console.log(
		`Median microseconds/op; ${samples} samples of up to ${iterations} compiles or ${renders} renders, and ${sampleMs} ms. Lower is better.`,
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
				['Astro', 'astro'],
				['Kita', 'kita'],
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
	const readme = `# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React, Astro and Kita

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

${tables}

${environment.cpu} · PHP ${environment.php} · Node ${environment.node} · Rust ${environment.rustc} · Blade ${environment.blade} · Twig ${environment.twig} · MiniJinja ${environment.minijinja} · Inertia ${environment.inertia} (React ${environment.react}) · Astro ${environment.astro} · Kita ${environment.kita} · inertia-laravel-rust ${environment.inertiaRust} · Go ${environment.go} · Laravel Go ${environment.laravelGo}.

[Raw results](<${relative(root, output).split('\\').join('/')}>)

Every engine and compiler is timed in its own process, after ${warmup} ms of warming up, so that none affects another. Compilation includes xph's TypeScript checks; rendering uses warm caches and OPcache with debug instrumentation disabled.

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
- Astro is \`renderToString\` of Astro's own render API, \`@astrojs/runtime/render\`, which passes the HTML through a \`Response\`; that matters mostly for the small pages. Its compilation is Astro's compiler, without type checks. [Whole Astro sites are compared on Cloudflare Workers](CLOUDFLARE.md).
- Kita is [Kita Html](https://github.com/kitajs/html), whose JSX returns strings. It escapes text only in elements marked \`safe\`, so the templates mark every element with dynamic text. Its compilation is oxc's JSX transform, without type checks or Kita's check for missing \`safe\` attributes.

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
	await rm(directory, { recursive: true, force: true });
}
