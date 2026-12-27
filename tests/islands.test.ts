import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LanguageServer } from '../packages/language-server/src/index.js';
import {
	build,
	createBuilder,
	renderComponent,
	updateOf,
	type Config,
} from '../packages/xph/src/index.js';
import preact from '../packages/xph-islands/src/preact.js';
import react from '../packages/xph-islands/src/react.js';
import svelte from '../packages/xph-islands/src/svelte.js';
import vue from '../packages/xph-islands/src/vue.js';

const roots: string[] = [];
afterAll(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

/** A project that can import the frameworks this repository installs. */
async function project(files: Record<string, string>) {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-islands-')));
	roots.push(root);
	await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
	for (const [file, content] of Object.entries({
		'package.json': '{"type":"module"}',
		...files,
	})) {
		await mkdir(dirname(join(root, file)), { recursive: true });
		await writeFile(join(root, file), content);
	}
	return root;
}
const errors = (result: { diagnostics: { severity: string; message: string }[] }) =>
	result.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message);

const Counter = `import { useState } from 'react';
export default function Counter({ count }: { count: number }) {
	const [n, set] = useState(count);
	return <button className="react" onClick={() => set(n + 1)}>{n}</button>;
}`;

/** The error messages of a template that can use `Counter` (React) and `Clock` (Vue). */
async function messages(template: string, config: Partial<Config> = {}, props = '') {
	const root = await project({
		'src/Counter.tsx': Counter,
		'src/Clock.vue': '<template><i>clock</i></template>',
		'src/Page.xph': `---\nimport Counter from './Counter.tsx';\nimport Clock from './Clock.vue';\nexport interface Props { count: number; ${props} }\n---\n<Clock />\n${template}`,
	});
	return errors(await build({ target: 'js', root, renderers: [react(), vue()], ...config }));
}

describe('islands in the browser', () => {
	const files = {
		'src/react/Counter.tsx': `import './counter.css';\n${Counter}`,
		'src/react/counter.css': '.react { color: red; }',
		'src/Tiny.tsx': `import { useState } from 'preact/hooks';
export const Tiny = ({ n }: { n: number }) => { const [v, set] = useState(n); return <em class="preact" onClick={() => set(v + 1)}>{v}</em>; };`,
		'src/Clock.vue': `<script setup lang="ts">
import { inject, ref } from 'vue';
const props = defineProps<{ start: number }>();
const n = ref(props.start);
const unit = inject('unit');
</script>
<template><b class="vue" @click="n++">{{ n }}{{ unit }}</b></template>
<style scoped>.vue { color: green; }</style>`,
		'src/Plain.vue': '<template><i class="plain">plain</i></template>',
		'src/app.ts':
			"import type { App } from 'vue';\nexport default (app: App) => { app.provide('unit', 's'); };",
		'src/Meter.svelte': `<script lang="ts">let { value }: { value: number } = $props(); let n = $state(value);</script>
<u class="svelte" onclick={() => n++}>{n}</u>
<style>.svelte { color: blue; }</style>`,
		'src/Page.xph': `---
import Counter from './react/Counter.tsx';
import { Tiny } from './Tiny.tsx';
import Clock from './Clock.vue';
import Plain from './Plain.vue';
import Meter from './Meter.svelte';
export interface Props { count: number }
---
<Counter client:visible publicClientData={{ count: props.count }}><p slot="fallback">Loading</p></Counter>
<Tiny client:load publicClientData={{ n: props.count }} />
<Clock client:idle publicClientData={{ start: props.count }} />
<Plain client:only="vue" />
<Meter client:media="(min-width: 1px)" publicClientData={{ value: props.count }} />
`,
	};
	const renderers = [
		react({ include: '**/react/*' }),
		preact({ include: 'src/*.tsx' }),
		vue({ appEntrypoint: 'src/app.ts' }),
		svelte(),
	];

	it('mounts, updates and unmounts every framework', async () => {
		const root = await project(files);
		const result = await build({ target: 'js', root, renderers });
		expect(errors(result)).toEqual([]);
		const assets = result.manifest.Page.assets;
		const css = await readFile(
			join(result.outDir, assets.find((a) => a.type === 'css')!.url),
			'utf8',
		);
		expect(css).toMatch(/\.react\{color:red\}/);
		expect(css).toMatch(/\.vue\[data-v-\w+\]\{color:green\}/);
		expect(css).toMatch(/\.svelte\.svelte-\w+\{color:#00f\}/);

		const { html } = await renderComponent({ target: 'js', root, renderers }, 'Page', {
			props: { count: 7 },
		});
		expect(html).toContain('<p>Loading</p>');
		// A real page loads the script; this one runs in Node with a DOM.
		await writeFile(
			join(root, 'page.mjs'),
			`import { Window } from ${JSON.stringify(pathToFileURL(resolve('node_modules/happy-dom/lib/index.js')).href)};
const window = new Window({ url: 'http://localhost/' });
let see;
const media = { matches: false, addEventListener: (_, run) => { media.change = run; }, removeEventListener() {} };
Object.assign(window, {
	matchMedia: () => media,
	IntersectionObserver: class { constructor(run) { see = () => run([{ isIntersecting: true }]); } observe() {} disconnect() {} },
});
for (const name of Object.getOwnPropertyNames(window))
	if (!(name in globalThis)) Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
Object.assign(globalThis, { window, document: window.document, Event: window.Event, CustomEvent: window.CustomEvent, matchMedia: window.matchMedia, IntersectionObserver: window.IntersectionObserver });
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
document.body.innerHTML = ${JSON.stringify(html)};
const text = () => [...document.querySelectorAll('xph-island')].map((island) => island.textContent.trim());
const until = async (done) => { for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => setTimeout(r, 10)); };
await import(${JSON.stringify(pathToFileURL(join(result.outDir, assets.find((a) => a.type === 'js')!.url)).href)});
await until(() => text()[1] && text()[2] && text()[3]);
const log = [text()];
see(); media.change();
await until(() => text()[0] === '7' && text()[4]);
log.push(text());
for (const name of ['react', 'preact', 'vue', 'svelte'])
	document.querySelector('.' + name).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await until(() => text().filter((t) => t.startsWith('8')).length === 4);
log.push(text());
const islands = [...document.querySelectorAll('xph-island')];
document.body.append(islands[0]);
await new Promise((r) => setTimeout(r, 20));
log.push(islands[0].textContent);
for (const island of islands) island.remove();
await until(() => islands.every((island) => !island.hasAttribute('mounted')));
log.push(islands.map((island) => island.textContent.trim()));
console.log(JSON.stringify(log));
process.exit();`,
		);
		const output = execFileSync(process.execPath, ['page.mjs'], { cwd: root, encoding: 'utf8' });
		expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual([
			['Loading', '7', '7s', 'plain', ''],
			['7', '7', '7s', 'plain', '7'],
			['8', '8', '8s', 'plain', '8'],
			// Moving it kept its state.
			'8',
			// Page caches, such as Turbo's, keep what the server sent.
			['Loading', '', '', '', ''],
		]);
	}, 60_000);

	it('writes the same files again, and watches what islands are made of', async () => {
		const root = await project(files);
		const first = await build({ target: 'php', root, renderers }, { check: false });
		const second = await build({ target: 'php', root, renderers }, { check: false });
		expect(errors(first)).toEqual([]);
		expect(second.build).toBe(first.build);
		for (const file of [
			'Clock.vue',
			'Meter.svelte',
			'react/Counter.tsx',
			'react/counter.css',
			'app.ts',
		])
			expect(first.inputs).toContain(join(root, 'src', file));
		expect(first.inputs.filter((file) => file.includes('?'))).toEqual([]);
	}, 60_000);
});

it('sends data as it is, and empty objects as objects', async () => {
	const root = await project({
		'src/Clock.vue': '<template><i>clock</i></template>',
		'src/Page.xph': `---
import Clock from './Clock.vue';
type Block = { kind: 'a'; tags: string[] } | { kind: 'b'; tags: Record<string, string> };
export interface Props {
	user: { name: string }; scores: Record<string, number>; options: { a?: number };
	groups: { on: boolean; by: Record<string, string[]> }[]; blocks: Block[];
	either: string[] | { by: Record<string, string> }; index: { ids: string[]; [key: string]: string[] | Record<string, string> };
	none?: string;
}
---
<Clock publicClientData={{ user: props.user, scores: props.scores, options: props.options, groups: props.groups, blocks: props.blocks, either: props.either, index: props.index, none: props.none, empty: {} }} />
<Clock publicClientData={{ either: props.either }} />`,
	});
	const config = { root, renderers: [vue()] };
	const js = await build({ ...config, target: 'js', outDir: 'js' });
	const php = await build({ ...config, target: 'php', outDir: 'php' });
	expect([...errors(js), ...errors(php)]).toEqual([]);
	const data = {
		// Types are not checked when rendering.
		user: { name: 'Ann', extra: { list: [1, null], on: true } },
		scores: {},
		options: {},
		groups: [
			{ on: true, by: {} },
			{ on: false, by: { 0: [], 1: ['x'] } },
		],
		blocks: [
			{ kind: 'a', tags: [] },
			{ kind: 'b', tags: {} },
		],
		either: { by: {} },
		index: { ids: [], other: [] },
	};
	for (const either of [data.either, [], ['x']]) {
		const props = { ...data, either };
		const input = JSON.stringify(props);
		const module = `let text = ''; for await (const part of process.stdin) text += part;
const { default: page } = await import('./js/components/Page.js');
console.log(await page.render(JSON.parse(text)));`;
		const script = `require 'php/xph.php'; echo \\Xph\\render('Page', json_decode(stream_get_contents(STDIN), true));`;
		const options = { cwd: root, input, encoding: 'utf8' as const };
		for (const html of [
			execFileSync(process.execPath, ['--input-type=module', '-e', module], options),
			execFileSync('php', ['-r', script], options),
		]) {
			const [first, second] = [...html.matchAll(/ props="(.*?)"/g)].map((match) =>
				match[1].replaceAll('&quot;', '"'),
			);
			expect(first).toBe(JSON.stringify({ ...props, empty: {} }));
			expect(second).toBe(JSON.stringify({ either }));
		}
	}
}, 30_000);

describe('island errors', () => {
	it.each([
		['valid', '<Counter publicClientData={{ count: props.count }} />', []],
		[
			'an ordinary attribute',
			'<Counter publicClientData={{ count: 1 }} count={1} />',
			['Islands take their props from publicClientData, not from count.'],
		],
		[
			'a spread',
			'<Counter publicClientData={{ count: 1 }} {...props} />',
			['Islands take their props from publicClientData, not from a spread.'],
		],
		[
			'an unknown directive',
			'<Counter client:soon publicClientData={{ count: 1 }} />',
			['Unknown island directive client:soon.'],
		],
		[
			'two directives',
			'<Counter client:load client:idle publicClientData={{ count: 1 }} />',
			['An island has one client directive, not also client:idle.'],
		],
		[
			'options that are not constant',
			'<Clock client:idle={{ timeout: props.count }} />',
			['client:idle requires a constant value.'],
		],
		['no media query', '<Clock client:media />', ['client:media requires a media query.']],
		[
			'another renderer',
			'<Clock client:only="react" />',
			['Clock is handled by the vue renderer.'],
		],
	])('reports %s', async (_, template, expected) => {
		expect(await messages(template)).toEqual(expected);
	});

	it('checks data against the props of React components', async () => {
		expect((await messages('<Counter publicClientData={{ count: "1" }} />')).join()).toContain(
			"Type 'string' is not assignable to type 'number'",
		);
		expect((await messages('<Counter />')).join()).toContain('publicClientData');
		expect(
			(await messages('<Counter publicClientData={{ count: 1, other: 2 }} />')).join(),
		).toContain("'other' does not exist");
	});

	it('rejects data that JSON cannot hold or whose type says nothing', async () => {
		const of = (value: string, props: string) =>
			messages(`<Clock publicClientData={{ value: ${value} }} />`, {}, props);
		expect(await of('props.any', 'any: any')).toContain(
			'Data for an island needs a declared type, not `any` or `unknown`.',
		);
		expect(await messages('<Clock publicClientData={props.count} />')).toContain(
			'publicClientData requires an object.',
		);
		expect(await of('<b>x</b>', '')).toEqual(['Islands cannot receive markup.']);
		expect((await of('props.on', 'on: () => void')).join()).toMatch(/function|\(\) => void/);
	});

	it('explains how to add a renderer', async () => {
		const root = await project({
			'src/Clock.vue': '<template><i>clock</i></template>',
			'src/Page.xph': "---\nimport Clock from './Clock.vue';\n---\n<Clock />",
		});
		const { diagnostics } = await build({ target: 'js', root });
		expect(diagnostics[0]).toMatchObject({
			message: 'No renderer handles ./Clock.vue.',
			code: 'island-renderer',
			hint: expect.stringContaining("import vue from 'xph/vue'"),
		});
		expect(await messages('', { renderers: [react(), preact(), vue()] })).toEqual([]);
		expect(
			await messages('<Counter publicClientData={{ count: 1 }} />', {
				renderers: [react(), preact(), vue()],
			}),
		).toContain('Several renderers handle ./Counter.tsx: react, preact. Give each an `include`.');
	});

	it('are the same in the editor', async () => {
		const root = await project({ 'src/Counter.tsx': Counter });
		const sent: any[] = [];
		const server = new LanguageServer((message) => sent.push(message), {
			target: 'js',
			root,
			renderers: [react()],
		} as Config);
		const published = async (name: string, text: string) => {
			const uri = pathToFileURL(join(root, 'src', name)).href;
			await server.handle({
				method: 'textDocument/didOpen',
				params: { textDocument: { uri, version: 1, text } },
			});
			for (let i = 0; i < 1000; i++) {
				const found = sent.find((m) => m.params?.uri === uri && m.params.diagnostics);
				if (found) return found.params.diagnostics.map((d: any) => d.message);
				await new Promise((r) => setTimeout(r, 20));
			}
		};
		const page = (data: string) =>
			`---\nimport Counter from './Counter.tsx';\n---\n<Counter client:idle publicClientData={${data}}><p slot="fallback">Hi</p></Counter>`;
		expect(await published('A.xph', page('{ count: 1 }'))).toEqual([]);
		expect((await published('B.xph', page('{ count: "1" }'))).join()).toContain("'string'");
	}, 30_000);
});

it('goes to the definition of islands, their imports and their data', async () => {
	const files: Record<string, string> = {
		'src/types.ts': 'export interface Props { count: number; user?: { name: string } }',
		'src/Counter.tsx': `import type { Props } from './types.ts';
export const Other = ({ count }: Props) => <i>{count}</i>;
export default function Counter({ count }: Props) { return <b>{count}</b>; }`,
		'src/helper.tsx': "export const helper = () => 'text';",
		'src/Clock.vue': '<template><i>clock</i></template>',
		'src/Lonely.tsx': 'export default () => <i>unused</i>;',
	};
	const root = await project(files);
	const text = `---
import Counter, { Other as Renamed } from './Counter.tsx';
import Clock from './Clock.vue';
import Lonely from './Lonely.tsx';
import Missing from './Missing.vue';
import { helper } from './helper.tsx';
---
<Counter client:load publicClientData={{ count: 1, user: { name: 'Ann' } }}><p slot="fallback">x</p></Counter>
{props && <Renamed publicClientData={{ count: 2 }} />}
<Clock publicClientData={{ start: 1 }}></Clock>
<p>{helper()}</p>`;
	const server = new LanguageServer(() => {}, {
		target: 'js',
		root,
		renderers: [react(), vue()],
	} as Config);
	const uri = pathToFileURL(join(root, 'src/Page.xph')).href;
	server.documents.set(uri, { text, version: 1 });
	/** The file and text that the definition of `marker`, at its `|`, leads to. */
	const definition = async (marker: string) => {
		const at = text.indexOf(marker.replace('|', ''));
		expect(at, marker).toBeGreaterThan(-1);
		const before = text.slice(0, at + marker.indexOf('|')).split('\n');
		const found: any = await server.query('textDocument/definition', {
			textDocument: { uri },
			position: { line: before.length - 1, character: before.at(-1)!.length },
		});
		return (
			found &&
			[found].flat().map(({ uri, range }: any) => {
				const file = relative(root, fileURLToPath(uri)).replaceAll('\\', '/');
				const line = (files[file] ?? text).split('\n')[range.start.line];
				return `${file}:${range.start.line}:${line.slice(range.start.character, range.end.character)}`;
			})
		);
	};
	try {
		for (const [marker, expected] of [
			['<Coun|ter', 'src/Counter.tsx:2:Counter'],
			['</Coun|ter', 'src/Counter.tsx:2:Counter'],
			['import Coun|ter', 'src/Counter.tsx:2:Counter'],
			["'./Coun|ter", 'src/Counter.tsx:0:'],
			['Other as Ren|amed', 'src/Counter.tsx:1:Other'],
			['<Ren|amed', 'src/Counter.tsx:1:Other'],
			['<Clo|ck', 'src/Clock.vue:0:'],
			['</Clo|ck', 'src/Clock.vue:0:'],
			['import Clo|ck', 'src/Clock.vue:0:'],
			['import Lon|ely', 'src/Lonely.tsx:0:'],
			['co|unt: 1', 'src/types.ts:0:count'],
			['co|unt: 2', 'src/types.ts:0:count'],
			['na|me:', 'src/types.ts:0:name'],
			['{hel|per()', 'src/helper.tsx:0:helper'],
			['import { hel|per', 'src/helper.tsx:0:helper'],
		])
			expect(await definition(marker), marker).toEqual([expected]);
		expect(await definition('import Miss|ing')).toBeNull();
		expect(await definition('client:lo|ad')).toBeNull();
		// Also in a file that is open, but not saved.
		const counter = pathToFileURL(join(root, 'src/Counter.tsx')).href;
		files['src/Counter.tsx'] = `\n\n${files['src/Counter.tsx']}`;
		server.documents.set(counter, { text: files['src/Counter.tsx'], version: 2 });
		expect(await definition('<Coun|ter')).toEqual(['src/Counter.tsx:4:Counter']);
	} finally {
		await server.handle({ id: 1, method: 'shutdown', params: {} });
	}
}, 30_000);

describe('island files', () => {
	const page = (imports: string, template: string) => `---\n${imports}\n---\n${template}`;
	const scripts = (result: Awaited<ReturnType<typeof build>>) =>
		[...result.components.values()]
			.flatMap((component) => component.assets)
			.map((asset) => asset.content)
			.join('\n');

	it('ignores a component whose tag is not written yet', async () => {
		const root = await project({
			'src/Clock.vue': '<template><i>clock</i></template>',
			'src/Counter.tsx': `import './counter.css';\n${Counter}`,
			'src/counter.css': '.react { color: red; }',
			'src/Meter.svelte': '<u>meter</u>',
			'src/Page.xph': page(
				"import Clock from './Clock.vue';\nimport Counter from './Counter.tsx';\nimport Meter from './Meter.svelte';",
				'<p title="Counter">Clock {"x"}</p><Meter />',
			),
		});
		const renderers = [react(), vue(), svelte()];
		expect(errors(await build({ target: 'js', root, renderers }))).toEqual([]);
	});

	it('still runs helpers from a file with a component extension', async () => {
		const root = await project({
			'src/util.tsx':
				"export const shout = (text: string) => text.toUpperCase();\nexport const attributes = { title: 'spread' };",
			'src/Page.xph': page("import { shout } from './util.tsx';", "<p>{shout('hi')}</p>"),
			'src/Spread.xph': page("import { attributes } from './util.tsx';", '<p {...attributes} />'),
		});
		const config = { target: 'js' as const, root, renderers: [react()] };
		expect((await renderComponent(config, 'Page', { props: {} })).html).toContain('HI');
		expect((await renderComponent(config, 'Spread', { props: {} })).html).toContain('spread');
	});

	it('uses `include` for the files of the project only, also through a symlink', async () => {
		const root = await project({
			'app/package.json': '{"type":"module"}',
			'app/node_modules/some-lib/package.json': '{"name":"some-lib","type":"module"}',
			'app/node_modules/some-lib/Lib.vue': '<template><i>from a package</i></template>',
			'app/src/Clock.vue':
				'<script setup>import Lib from \'some-lib/Lib.vue\';</script><template><Lib class="clock" /></template><style scoped>.clock { color: red; }</style>',
			'app/src/Page.xph': page(
				"import Lib from 'some-lib/Lib.vue';\nimport Clock from './Clock.vue';",
				'<Lib /><Clock />',
			),
		});
		await symlink(resolve('node_modules/vue'), join(root, 'app/node_modules/vue'), 'junction');
		await symlink(join(root, 'app'), join(root, 'link'), 'junction');
		const of = (name: string) =>
			build({
				target: 'js',
				root: join(root, name),
				renderers: [vue({ include: 'src/**' })],
			});
		const direct = await of('app');
		expect(errors(direct)).toEqual([]);
		expect(scripts(direct)).toContain('from a package');
		const linked = await of('link');
		expect(errors(linked)).toEqual([]);
		expect(linked.build).toBe(direct.build);
	});

	const typed = `export interface TProps { count: number }
export const title = 'title';
export const A = () => <i>a</i>;
export default function T({ count }: TProps) { return <b>{count}</b>; }`;
	it.each([
		['with a type', "import T, { TProps } from './T.tsx';\nconst d: TProps = { count: 1 };"],
		[
			'with an inline type',
			"import T, { type TProps } from './T.tsx';\nconst d: TProps = { count: 1 };",
		],
		[
			'with a renamed type',
			"import T, { TProps as P } from './T.tsx';\nconst d: P = { count: 1 };",
		],
		['with a namespace', "import T, * as N from './T.tsx';\nconst d: N.TProps = { count: 1 };"],
	])('imports an island %s', async (_, imports) => {
		const root = await project({
			'src/T.tsx': typed,
			'src/Page.xph': page(imports, '<T publicClientData={d} />'),
		});
		const of = () => build({ target: 'js', root, renderers: [react()] });
		expect(errors(await of())).toEqual([]);
		await writeFile(
			join(root, 'src/Page.xph'),
			page(imports.replace('count: 1', "count: '1'"), '<T publicClientData={d} />'),
		);
		expect(errors(await of()).join()).toContain("Type 'string' is not assignable");
	});

	it('reports a type that an island does not export where it is imported', async () => {
		const source = page(
			"import T, { type Missing } from './T.tsx';\nconst d: Missing = { count: 1 };",
			'<T publicClientData={{ count: 1 }} />',
		);
		const root = await project({ 'src/T.tsx': typed, 'src/Page.xph': source });
		const { diagnostics } = await build({ target: 'js', root, renderers: [react()] });
		const found = diagnostics.find((d) => d.message.includes('no exported member'))!;
		expect(source.slice(found.start, found.end)).toBe('Missing');
	});

	it('tells the use of an imported value from a property of the same name', async () => {
		const of = async (frontmatter: string, template: string) => {
			const root = await project({
				'src/T.tsx': typed,
				'src/Page.xph': page(`import { A, title } from './T.tsx';\n${frontmatter}`, template),
			});
			return errors(await build({ target: 'js', root, renderers: [react()] }));
		};
		expect(await of("const meta = { title: 'x' };", '<A /><p>{meta.title}</p>')).toEqual([]);
		expect(await of('', "<A /><p style={{ color: 'red', title: 'x' }} />")).not.toContain(
			'Import islands separately from values that the frontmatter uses.',
		);
		for (const [frontmatter, template] of [
			['const meta = { title };', '<A /><p>{meta.title}</p>'],
			['const meta = { a: title };', '<A /><p>{meta.a}</p>'],
			['', '<A /><p>{title}</p>'],
			['', "<A /><p>{1 > 0 ? title : 'b'}</p>"],
		])
			expect(await of(frontmatter, template)).toContain(
				'Import islands separately from values that the frontmatter uses.',
			);
	});

	it('tells a package from a folder of the same name', async () => {
		const root = await project({
			'app/package.json': '{"type":"module"}',
			'app/node_modules/ui/package.json': '{"name":"ui"}',
			'app/node_modules/ui/Button.vue': '<template><i>from a package</i></template>',
			'app/src/ui/Button.vue': '<template><i>from the project</i></template>',
			'app/src/Page.xph': page(
				"import Own from './ui/Button.vue';\nimport Other from 'ui/Button.vue';",
				'<Own /><Other />',
			),
		});
		await symlink(resolve('node_modules/vue'), join(root, 'app/node_modules/vue'), 'junction');
		const config = { target: 'js' as const, root: join(root, 'app'), renderers: [vue()] };
		const result = await build(config);
		expect(errors(result)).toEqual([]);
		expect(scripts(result)).toContain('from a package');
		expect(scripts(result)).toContain('from the project');
		const { html } = await renderComponent(config, 'Page', { props: {} });
		expect(html).toContain('"ui/Button.vue"');
		expect(html).toContain('"npm:ui/Button.vue"');
	});

	it.each(['jsx', 'tsx'])('rejects <script lang="%s"> in Vue components', async (lang) => {
		const root = await project({
			'src/Clock.vue': `<script lang="${lang}">export default { render() { return <b>hi</b>; } }</script>`,
			'src/Page.xph': page("import Clock from './Clock.vue';", '<Clock />'),
		});
		const result = await build({ target: 'js', root, renderers: [react(), vue()] });
		expect(errors(result).join()).toContain(
			`<script lang="${lang}"> is unsupported in Vue islands.`,
		);
	});

	it('reports syntax errors in `.svelte.ts` files', async () => {
		const root = await project({
			'src/bad.svelte.ts': 'export let x: number = = 2;',
			'src/Bad.svelte':
				'<script lang="ts">import { x } from \'./bad.svelte.ts\';</script><i>{x}</i>',
			'src/Page.xph': page("import Bad from './Bad.svelte';", '<Bad />'),
		});
		const message = errors(await build({ target: 'js', root, renderers: [svelte()] })).join();
		expect(message).toContain('bad.svelte.ts');
		expect(message).not.toContain('MISSING_EXPORT');
	});

	it('loads the compiler of an ES module package', async () => {
		const root = await project({
			'app/package.json': '{"type":"module"}',
			'app/node_modules/third/package.json':
				'{"name":"third","type":"module","exports":{"./compiler":{"import":"./c.js"},"./client":{"import":"./m.js"}}}',
			'app/node_modules/third/c.js':
				"export default ({ handles }) => [{ name: 'third', transform: (code, id) => handles(id) ? { code: 'export default ' + JSON.stringify('compiled ' + code), moduleType: 'js' } : undefined }];",
			'app/node_modules/third/m.js': 'export default () => () => {};',
			'app/src/A.third': 'text',
			'app/src/Page.xph': page("import A from './A.third';", '<A />'),
		});
		const third = { name: 'third', extensions: ['.third'], client: 'third/client' };
		const of = (compiler: string) =>
			build({ target: 'js', root: join(root, 'app'), renderers: [{ ...third, compiler }] });
		const result = await of('third/compiler');
		expect(errors(result)).toEqual([]);
		expect(scripts(result)).toContain('compiled text');
		expect(errors(await of('missing')).join()).toContain(
			'Cannot find "missing". Install it in your project.',
		);
		expect(errors(await of('third/other')).join()).toContain('Cannot resolve "third/other"');
	});

	it('rebuilds when an imported prop type changes', async () => {
		const root = await project({
			'src/types.ts': 'export interface P { first: string }',
			'src/Clock.vue':
				'<script setup lang="ts">import type { P } from "./types"; defineProps<P>();</script><template><i>x</i></template>',
			'src/Page.xph': page("import Clock from './Clock.vue';", '<Clock />'),
		});
		const rebuild = createBuilder({ target: 'js', root, renderers: [vue()] });
		const first = await rebuild();
		expect(errors(first)).toEqual([]);
		expect(first.inputs).toContain(join(root, 'src/types.ts'));
		await writeFile(join(root, 'src/types.ts'), 'export interface P { first: string; second: 1 }');
		const second = await rebuild({ changed: [join(root, 'src/types.ts')] });
		expect(scripts(first)).not.toContain('second');
		expect(scripts(second)).toContain('second');
	});

	it('explains prop types that Vue cannot read', async () => {
		const root = await project({
			'src/Clock.vue':
				'<script setup lang="ts">import type { App } from "vue"; defineProps<App>();</script><template><i>x</i></template>',
			'src/Page.xph': page("import Clock from './Clock.vue';", '<Clock />'),
		});
		const result = await build({ target: 'js', root, renderers: [vue()] });
		expect(errors(result).join()).toContain('Import them from a relative path');
	});
});

it.each(['js', 'php', 'rust', 'go'] as const)('sends empty lists from %s', async (target) => {
	const root = await project({
		'src/Clock.vue': '<template><i>clock</i></template>',
		'src/Page.xph':
			"---\nimport Clock from './Clock.vue';\n---\n<Clock publicClientData={{ items: [], nested: [{ list: [] }] }} />",
	});
	const result = await build({ target, root, renderers: [vue()] }, { check: false });
	expect(errors(result)).toEqual([]);
});

describe('island slots', () => {
	const Panel = `import { useState, type ReactNode } from 'react';
export interface PanelProps { count: number; myTitle: ReactNode; any: any; footer?: ReactNode; children: ReactNode }
export default function Panel({ count, myTitle, footer, children }: PanelProps) {
	const [n, set] = useState(count);
	return <section><button className="panel" onClick={() => set(n + 1)}>{n}</button>{myTitle}{n !== 3 && children}{footer}</section>;
}`;
	const page = (template: string) =>
		project({
			'src/Counter.tsx': Counter,
			'src/Panel.tsx': Panel,
			'src/Inner.xph': '<strong><slot /></strong>',
			'src/Page.xph': `---
import Counter from './Counter.tsx';
import Panel from './Panel.tsx';
import Inner from './Inner.xph';
export interface Props { count: number }
---
${template}`,
		});
	const config = (root: string) => ({ target: 'js' as const, root, renderers: [react()] });
	const data = 'publicClientData={{ count: 1, any: 1 }}';

	it('sends each slot in a template beside the fallback', async () => {
		const root = await page(`<Panel ${data}>
	<h2 slot="my-title">T</h2>
	<Fragment slot="footer">a<b>b</b></Fragment>
	<p slot="fallback">Wait</p>
	<Inner>x{props.count}</Inner>
	<h3 slot="my-title">U</h3>
</Panel>`);
		const { html } = await renderComponent(config(root), 'Page', { props: { count: 2 } });
		expect(html.replace(/>\s+</g, '><')).toMatch(
			/<p>Wait<\/p><template data-xph-slot(?:="")?><strong>x2<\/strong><\/template><template data-xph-slot="my-title"><h2>T<\/h2><h3>U<\/h3><\/template><template data-xph-slot="footer">a<b>b<\/b><\/template><\/xph-island>/,
		);
	});

	it.each([
		['both slots', `<Panel ${data}><i slot="my-title">T</i>text</Panel>`, []],
		[
			'text as data',
			'<Panel publicClientData={{ count: 1, any: 1, myTitle: "T" }}>text</Panel>',
			[],
		],
		[
			'a missing slot',
			`<Panel ${data}>text</Panel>`,
			['Panel needs `myTitle`, as a slot or in publicClientData.'],
		],
		[
			'missing children',
			`<Panel ${data}><i slot="my-title">T</i>\n</Panel>`,
			['Panel needs `children`, as a slot or in publicClientData.'],
		],
		[
			'a slot in an expression',
			`<Panel ${data}><i slot="my-title">T</i>{props.count && <b slot="footer">x</b>}</Panel>`,
			['Slot assignments must be direct children of an imported component.'],
		],
		[
			'a slot callback',
			`<Panel ${data}><i slot="my-title">T</i>{(n: number) => <b>{n}</b>}</Panel>`,
			['Slot callbacks must be direct children of a component or its slot Fragment.'],
		],
	])('checks %s', async (_, template, expected) => {
		expect(errors(await build(config(await page(template))))).toEqual(expected);
	});

	it.each([
		[
			'a required prop that may be undefined',
			'{ title: string | JSX.Element }',
			'<Panel publicClientData={{ title: props.at?.title }} />',
			/^Panel needs `title`/,
		],
		[
			'data with fields that elements have too',
			'{ item: { type: string }; id: { key: string; n?: number } }',
			'<Panel />',
			/publicClientData/,
		],
		[
			'a slot for one of several types of props',
			"{ kind: 'a'; title: ReactNode } | { kind: 'b' }",
			"<Panel publicClientData={{ kind: 'a' }} />",
			/^Panel needs `title`/,
		],
		[
			'a type of props that needs no slot',
			"{ kind: 'a'; title: ReactNode } | { kind: 'b' }",
			"<Panel publicClientData={{ kind: 'b' }} /><Panel publicClientData={{ kind: 'a' }}><b slot=\"title\">T</b></Panel>",
			undefined,
		],
		[
			'named props beside any others',
			'{ children: ReactNode; [name: string]: ReactNode }',
			'<Panel publicClientData={{ a: 1 }} />',
			/^Panel needs `children`/,
		],
		[
			'a slot that replaces data, as in Astro',
			'{ label: string }',
			'<Panel publicClientData={{ label: "x" }}><b slot="label">T</b></Panel>',
			undefined,
		],
	])('checks %s', async (_, type, template, expected) => {
		const root = await project({
			'src/Panel.tsx': `import type { JSX, ReactNode } from 'react';
export default function Panel(props: ${type}) { return <p>{Object.keys(props).length}</p>; }`,
			'src/Page.xph': `---
import Panel from './Panel.tsx';
export interface Props { at?: { title: string } }
---
${template}`,
		});
		const found = errors(await build(config(root)));
		expect(found).toEqual(expected ? [expect.stringMatching(expected)] : []);
		if (expected?.source === 'publicClientData') expect(found[0]).not.toContain('as a slot');
	});

	it.each(['where', 'class', 'attribute'] as const)(
		'keeps the slots of elements with dynamic classes and spreads, with the %s strategy',
		async (scopedStyleStrategy) => {
			const root = await page(`<Panel ${data}>
	<b slot="my-title" class={props.count > 1 ? 'on' : 'off'}>T</b>
	<i slot="footer" {...{ id: 'f' }}>F</i>
	<u slot="fallback" class:list={['w', { x: props.count > 1 }]}>W</u>
	text
</Panel>
<Named><b slot="a" class={props.count > 1 ? 'on' : 'off'}>A</b></Named>
<x-shadow><b slot="a" class={props.count > 1 ? 'on' : 'off'}>S</b></x-shadow>
<style>b { color: red; }</style>`);
			await writeFile(join(root, 'src/Named.xph'), '<p><slot name="a" /></p>');
			const file = join(root, 'src/Page.xph');
			const source = await readFile(file, 'utf8');
			await writeFile(file, source.replace('---\n', "---\nimport Named from './Named.xph';\n"));
			const { html, ...rest } = await renderComponent(
				{ ...config(root), scopedStyleStrategy },
				'Page',
				{
					props: { count: 2 },
				},
			);
			expect(rest.diagnostics).toEqual([]);
			expect(html).toMatch(/<template data-xph-slot="my-title"><b [^>]*on[^>]*>T<\/b><\/template>/);
			expect(html).toMatch(
				/<template data-xph-slot="footer"><i [^>]*id="f"[^>]*>F<\/i><\/template>/,
			);
			expect(html).toMatch(/<u [^>]*w x[^>]*>W<\/u>/);
			expect(html).toMatch(/<p[^>]*><b [^>]*on[^>]*>A<\/b><\/p>/);
			expect(html).toMatch(/<x-shadow[^>]*><b slot="a" [^>]*on[^>]*>S<\/b>/);
		},
	);

	it('checks the slots of Preact components', async () => {
		const root = await project({
			'src/Panel.tsx': `import type { ComponentChildren, JSX } from 'preact';
export default (props: { myTitle: JSX.Element; children: ComponentChildren; data: Record<string, string> }) => <p>{props.myTitle}{props.children}</p>;`,
			'src/Good.xph': `---
import Panel from './Panel.tsx';
---
<Panel publicClientData={{ data: {} }}><i slot="my-title">T</i>x</Panel>`,
			'src/Bad.xph': `---
import Panel from './Panel.tsx';
---
<Panel publicClientData={{ data: {} }} />`,
		});
		expect(errors(await build({ target: 'js', root, renderers: [preact()] })).sort()).toEqual([
			'Panel needs `children`, as a slot or in publicClientData.',
			'Panel needs `myTitle`, as a slot or in publicClientData.',
		]);
	});

	it('gives slots to Svelte components that use `<slot>`', async () => {
		const root = await project({
			'src/Old.svelte': `<b><slot name="my-title" /></b><i><slot /></i><u><slot name="none">unset</slot></u>`,
			'src/Page.xph': `---
import Old from './Old.svelte';
---
<Old><em slot="my-title">T</em>text</Old>`,
		});
		const config = { target: 'js' as const, root, renderers: [svelte()] };
		const result = await build(config);
		expect(errors(result)).toEqual([]);
		const { html } = await renderComponent(config, 'Page', { props: {} });
		const script = result.manifest.Page.assets.find((a) => a.type === 'js')!.url;
		await writeFile(
			join(root, 'page.mjs'),
			`import { Window } from ${JSON.stringify(pathToFileURL(resolve('node_modules/happy-dom/lib/index.js')).href)};
const window = new Window({ url: 'http://localhost/' });
for (const name of Object.getOwnPropertyNames(window))
	if (!(name in globalThis)) Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
Object.assign(globalThis, { window, document: window.document, Event: window.Event, CustomEvent: window.CustomEvent });
document.body.innerHTML = ${JSON.stringify(html)};
await import(${JSON.stringify(pathToFileURL(join(result.outDir, script)).href)});
const island = document.querySelector('xph-island');
for (let i = 0; i < 300 && !island.querySelector('u'); i++) await new Promise((r) => setTimeout(r, 10));
console.log(JSON.stringify(['b', 'i', 'u'].map((tag) => island.querySelector(tag)?.textContent)));
process.exit();`,
		);
		const output = execFileSync(process.execPath, ['page.mjs'], { cwd: root, encoding: 'utf8' });
		expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual(['T', 'text', 'unset']);
	}, 30_000);

	it('still requires data that is no slot, also of any type', async () => {
		const found = errors(
			await build(
				config(
					await page('<Panel publicClientData={{ count: 1 }}><i slot="my-title">T</i>x</Panel>'),
				),
			),
		);
		expect(found.join()).toContain("'any' is missing");
	});

	it('mounts islands in slots, which keep their state until their slot goes', async () => {
		const root = await page(`<Panel ${data}>
	<i slot="my-title" class="title">T</i>
	<Counter publicClientData={{ count: 7 }} />
	<Panel ${data}><u slot="my-title">inner</u>deep</Panel>
	{props.count > 5 && <p>never</p>}
</Panel>
<Panel ${data}><i slot="my-title">T</i>{props.count > 5 && <p>never</p>}</Panel>`);
		const result = await build(config(root));
		expect(errors(result)).toEqual([]);
		const { html } = await renderComponent(config(root), 'Page', { props: { count: 1 } });
		const script = result.manifest.Page.assets.find((a) => a.type === 'js')!.url;
		await writeFile(
			join(root, 'page.mjs'),
			`import { Window } from ${JSON.stringify(pathToFileURL(resolve('node_modules/happy-dom/lib/index.js')).href)};
const window = new Window({ url: 'http://localhost/' });
for (const name of Object.getOwnPropertyNames(window))
	if (!(name in globalThis)) Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
Object.assign(globalThis, { window, document: window.document, Event: window.Event, CustomEvent: window.CustomEvent });
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
document.body.innerHTML = ${JSON.stringify(html)};
const [island, empty] = document.querySelectorAll('xph-island');
const log = [document.querySelectorAll('xph-island').length];
const until = async (done) => { for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 10)); };
const click = (selector) => island.querySelector(selector).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const text = () => island.textContent.replace(/\\s+/g, ' ');
const has = (part) => until(() => text().includes(part));
await import(${JSON.stringify(pathToFileURL(join(result.outDir, script)).href)});
await has('deep');
await has('7');
log.push(text(), empty.querySelectorAll('xph-slot').length);
click('.react');
await has('8');
click('.panel');
await until(() => island.querySelector('.panel').textContent === '2');
log.push(text());
click('.panel');
await until(() => !island.querySelector('.react'));
log.push(text());
click('.panel');
await has('deep');
await has('7');
log.push(text());
island.remove();
await until(() => !island.textContent);
document.body.append(island);
await has('deep');
await has('7');
log.push(text());
const copy = island.cloneNode(true);
// Mounting renders it again.
copy.querySelector('.panel').textContent = '?';
document.body.append(copy);
await until(() => /^1.*7.*deep/.test(copy.textContent.replace(/\\s+/g, ' ')));
log.push(copy.textContent.replace(/\\s+/g, ' '));
console.log(JSON.stringify(log));
process.exit();`,
		);
		const output = execFileSync(process.execPath, ['page.mjs'], { cwd: root, encoding: 'utf8' });
		expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual([
			2,
			'1T 7 1innerdeep ',
			1,
			'2T 8 1innerdeep ',
			'3T',
			'4T 7 1innerdeep ',
			'1T 7 1innerdeep ',
			'1T 7 1innerdeep ',
		]);
	}, 30_000);
});

it('waits for a hidden fallback, and reports options the browser rejects', async () => {
	const root = await project({
		'src/Clock.vue': '<template><i>clock</i></template>',
		'src/Page.xph': `---
import Clock from './Clock.vue';
---
<Clock client:visible={{ rootMargin: '200' }} />
<Clock client:visible><p slot="fallback" hidden>Hidden</p></Clock>
<Clock client:visible><p slot="fallback">Shown</p></Clock>`,
	});
	const config = { target: 'js' as const, root, renderers: [vue()] };
	const result = await build(config);
	expect(errors(result)).toEqual([]);
	const { html } = await renderComponent(config, 'Page', { props: {} });
	const script = result.manifest.Page.assets.find((a) => a.type === 'js')!.url;
	await writeFile(
		join(root, 'page.mjs'),
		`import { Window } from ${JSON.stringify(pathToFileURL(resolve('node_modules/happy-dom/lib/index.js')).href)};
const window = new Window({ url: 'http://localhost/' });
for (const name of Object.getOwnPropertyNames(window))
	if (!(name in globalThis)) Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
const observed = [], failed = [];
Object.assign(globalThis, {
	window, document: window.document, Event: window.Event, CustomEvent: window.CustomEvent,
	IntersectionObserver: class {
		constructor(_, options) { if (options?.rootMargin === '200') throw new SyntaxError('rootMargin'); }
		observe(target) { observed.push(target.localName); }
		disconnect() {}
	},
});
// happy-dom has no layout.
window.HTMLElement.prototype.getClientRects = function () { return this.hidden ? [] : [{}]; };
document.addEventListener('xph:island-error', (event) => { event.preventDefault(); failed.push(event.detail.error.message); });
document.body.innerHTML = ${JSON.stringify(html)};
await import(${JSON.stringify(pathToFileURL(join(result.outDir, script)).href)});
console.log(JSON.stringify({ observed: observed.sort(), failed }));
process.exit();`,
	);
	const output = execFileSync(process.execPath, ['page.mjs'], { cwd: root, encoding: 'utf8' });
	expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual({
		observed: ['p', 'xph-island'],
		failed: ['rootMargin'],
	});
}, 30_000);

it('updates islands in place, unless the server or other scripts read what changed', async () => {
	const root = await project({
		'src/both.ts': "export const both = 'both';",
		// Without `allowJs`, TypeScript resolves this file but does not read it.
		'tsconfig.json':
			'{"compilerOptions":{"strict":false,"module":"esnext","moduleResolution":"bundler","jsx":"react-jsx"}}',
		'src/plain.js': "export const plain = 'plain';",
		'src/script.ts': "export const script = 'script';",
		'src/island.ts': "export const island = 'island';",
		'src/Label.tsx': `import { both } from './both.ts';
import { island } from './island.ts';
import { plain } from './plain.js';
import { script } from './script.ts';
export default () => <b>{both}{island}{plain}{script}</b>;`,
		'src/Page.xph': `---
import Label from './Label.tsx';
export interface Server { text: string }
---
<script is:server>
import { both } from './both.ts';
import { plain } from './plain.js';
return { text: both + plain };
</script>
<p>{server.text}</p>
<Label />
<script>import { script } from './script.ts'; console.log(script);</script>`,
	});
	const rebuild = createBuilder({ target: 'js', root, renderers: [react()] });
	let previous = await rebuild();
	expect(errors(previous)).toEqual([]);
	for (const [name, update] of [
		['island', 'islands'],
		['both', 'reload'],
		['plain', 'reload'],
		['script', 'reload'],
	]) {
		const file = join(root, `src/${name}.${name === 'plain' ? 'js' : 'ts'}`);
		await writeFile(file, `export const ${name} = 'changed';`);
		const next = await rebuild({ changed: [file] });
		expect(errors(next)).toEqual([]);
		expect(updateOf(previous, next, [file]), name).toBe(update);
		previous = next;
	}
});

it("reloads when the app's own server imports what an island uses", async () => {
	const root = await project({
		'server.ts':
			"import { direct } from './src/direct.js';\nimport { nested } from './src/between';\nimport { alias } from '@/alias';\nimport type { Own } from './src/own.ts';",
		'own.test.ts': "import { own } from './src/own.ts';",
		'src/direct.ts': "export const direct = 'direct';",
		'src/nested.ts': "export const nested = 'nested';",
		'src/between.ts': "export { nested } from './nested.ts';",
		'src/alias.ts': "export const alias = 'alias';",
		'src/own.ts': "export type Own = string;\nexport const own = 'own';",
		'src/Label.tsx': `import { direct } from './direct.ts';
import { nested } from './between.ts';
import { alias } from './alias.ts';
import { own } from './own.ts';
export default () => <b>{direct}{nested}{alias}{own}</b>;`,
		'src/Page.xph': "---\nimport Label from './Label.tsx';\n---\n<Label />",
	});
	const updates = async (target: 'js' | 'php') => {
		const rebuild = createBuilder({ target, root, renderers: [react()], outDir: `out-${target}` });
		let previous = await rebuild({ check: false });
		expect(errors(previous)).toEqual([]);
		const found: Record<string, string> = {};
		for (const name of ['direct', 'nested', 'alias', 'own']) {
			const file = join(root, `src/${name}.ts`);
			await writeFile(file, `export type Own = string;\nexport const ${name} = '${target}';`);
			const next = await rebuild({ check: false, changed: [file] });
			expect(errors(next)).toEqual([]);
			found[name] = updateOf(previous, next, [file]);
			previous = next;
		}
		return found;
	};
	expect(await updates('js')).toEqual({
		direct: 'reload',
		nested: 'reload',
		alias: 'reload',
		own: 'islands',
	});
	// A server in another language cannot import them.
	expect(new Set(Object.values(await updates('php')))).toEqual(new Set(['islands']));
}, 30_000);

it('keeps the files of frameworks in development, and gives undone edits new ones', async () => {
	const preactIsland = (extra: string, use: string) =>
		`${extra}import { useState } from 'preact/hooks';\nexport default () => { const [n] = useState(1); return <b>{n}${use}</b>; };`;
	const vueIsland = (names: string) =>
		`<script setup lang="ts">import { ${names} } from 'vue'; const n = ref(1);</script><template>{{ n }}</template>`;
	const root = await project({
		'src/react/A.tsx': Counter,
		'src/B.tsx': preactIsland('', ''),
		'src/C.vue': vueIsland('ref'),
		'src/Page.xph':
			"---\nimport A from './react/A.tsx';\nimport B from './B.tsx';\nimport C from './C.vue';\n---\n<A publicClientData={{ count: 1 }} /><B /><C />",
	});
	const config: Config = {
		target: 'js',
		root,
		renderers: [react({ include: '**/react/*' }), preact({ include: 'src/*' }), vue()],
	};
	const rebuild = createBuilder(config);
	const files = async () => {
		const result = await rebuild({ dev: true });
		expect(errors(result)).toEqual([]);
		const names = [...result.components.values()].flatMap((c) => c.assets.map((a) => a.filename));
		return {
			build: result.build,
			own: names.filter((name) => /^dev-[ABC]\./.test(name)).sort(),
			frameworks: names
				.filter((name) => /^dev-(?:react|preact|vue|-vue|-prefresh)/.test(name))
				.sort(),
		};
	};
	const first = await files();
	expect(first.own).toHaveLength(3);
	expect(first.frameworks.length).toBeGreaterThan(6);
	await writeFile(join(root, 'src/D.tsx'), 'export default () => <i>d</i>;');
	await writeFile(
		join(root, 'src/B.tsx'),
		preactIsland(
			"import D from './D.tsx';\nimport { Fragment } from 'preact';\n",
			'<Fragment><D /></Fragment>',
		),
	);
	await writeFile(join(root, 'src/C.vue'), vueIsland('ref, watch, Teleport'));
	const edited = await files();
	expect(edited.frameworks).toEqual(first.frameworks);
	await writeFile(join(root, 'src/B.tsx'), preactIsland('', ''));
	await writeFile(join(root, 'src/C.vue'), vueIsland('ref'));
	const undone = await files();
	expect(undone.frameworks).toEqual(first.frameworks);
	// A browser runs a file only once.
	expect(undone.own.filter((name) => first.own.includes(name))).toEqual([
		expect.stringMatching(/^dev-A/),
	]);
	// A Cargo build script did not see the edits, and has to agree on the build.
	expect(undone.build).toBe(first.build);
	expect((await build(config, { dev: true })).build).toBe(first.build);
	expect((await build(config)).build).not.toBe(first.build);
}, 30_000);

/** The islands of a page after its scripts ran in Node with a DOM, and what `log` returns there. */
async function mounted(config: Config, props: Record<string, unknown> = {}, log = 'null') {
	const result = await build(config);
	expect(errors(result)).toEqual([]);
	const { default: page } = await import(
		pathToFileURL(join(result.outDir, 'components/Page.js')).href
	);
	const html: string = await page.render(props);
	const scripts = result.manifest.Page.assets.filter((asset) => asset.type === 'js');
	await writeFile(
		join(config.root!, 'page.mjs'),
		`import { Window } from ${JSON.stringify(pathToFileURL(resolve('node_modules/happy-dom/lib/index.js')).href)};
const window = new Window({ url: 'http://localhost/' });
for (const name of Object.getOwnPropertyNames(window))
	if (!(name in globalThis)) Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
Object.assign(globalThis, { window, document: window.document, Event: window.Event, CustomEvent: window.CustomEvent });
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
document.body.innerHTML = ${JSON.stringify(html)};
${scripts.map(({ url }) => `await import(${JSON.stringify(pathToFileURL(join(result.outDir, url)).href)});`).join('\n')}
const islands = () => [...document.querySelectorAll('xph-island')].map((island) => island.innerHTML);
for (let i = 0; i < 300 && islands().some((html) => !html); i++) await new Promise((r) => setTimeout(r, 10));
process.stdout.write(JSON.stringify([islands(), ${log}]));
process.exit();`,
	);
	const output = execFileSync(process.execPath, ['page.mjs'], {
		cwd: config.root,
		encoding: 'utf8',
	});
	return { html, output: JSON.parse(output) as [string[], unknown] };
}

describe('islands as Astro runs them', () => {
	it('gives each Preact and Vue island ids of its own', async () => {
		const root = await project({
			'src/P.jsx':
				"import { useId } from 'preact/hooks';\nexport default () => <i>{useId()} {useId()}</i>;",
			'src/V.vue':
				"<script setup>import { useId } from 'vue'; const id = useId();</script><template><i>{{ id }}</i></template>",
			'src/Page.xph':
				"---\nimport P from './P.jsx';\nimport V from './V.vue';\n---\n<P /><P /><V /><V />",
		});
		const { output } = await mounted({ target: 'js', root, renderers: [preact(), vue()] });
		const ids = output[0].flatMap((html) => html.replace(/<.*?>/g, '').split(' '));
		expect(ids).toHaveLength(6);
		expect(new Set(ids).size).toBe(6);
	});

	it('sets up Vue apps from a module without a default export', async () => {
		const root = await project({
			'src/V.vue': '<template><i>vue</i></template>',
			'src/app.ts': 'document.title = "set up";',
			'src/Page.xph': "---\nimport V from './V.vue';\n---\n<V />",
		});
		for (const appEntrypoint of ['/src/app.ts', './src/app.ts', 'src/app']) {
			const { output } = await mounted(
				{ target: 'js', root, renderers: [vue({ appEntrypoint })] },
				{},
				'document.title',
			);
			expect(output).toEqual([['<i>vue</i>'], 'set up']);
		}
	});

	it('puts back what the server sent when removed while mounting', async () => {
		const root = await project({
			'src/V.vue': '<template><i>vue <slot /></i></template>',
			// The first app waits until the page lets it mount.
			'src/app.ts':
				'let first = true;\nexport default () => { if (!first) return; first = false; return new Promise<void>((done) => { (globalThis as any).finish = done; }); };',
			'src/Page.xph':
				'---\nimport V from \'./V.vue\';\n---\n<V><b>slot</b><p slot="fallback">Wait</p></V>',
		});
		const run = (steps: string) =>
			mounted(
				{ target: 'js', root, renderers: [vue({ appEntrypoint: 'src/app' })] },
				{},
				`await (async () => {
	const island = document.querySelector('xph-island');
	const tick = () => new Promise((r) => setTimeout(r, 20));
	for (let i = 0; i < 300 && !globalThis.finish; i++) await tick();
	const log = [];
	const add = () => log.push(island.innerHTML.replace(/<!--.*?-->| data-v-\\w+/g, ''), island.hasAttribute('mounted'));
	${steps}
	return log;
})()`,
			);
		const server = '<p>Wait</p><template data-xph-slot=""><b>slot</b></template>';
		const shown = '<i>vue <xph-slot style="display: contents;"><b>slot</b></xph-slot></i>';
		const plain = (log: unknown) =>
			(log as unknown[]).map((item) =>
				typeof item === 'string'
					? item.replace(/style="[^"]*"/g, 'style="display: contents;"')
					: item,
			);
		// Removed for longer than the mount takes, and put back.
		const removed = await run(
			'island.remove(); await tick(); add(); finish(); await tick(); add(); document.body.append(island); await tick(); add();',
		);
		expect(plain(removed.output[1])).toEqual([server, false, server, false, shown, true]);
		// Put back before the mount is done.
		const back = await run(
			'island.remove(); await tick(); document.body.append(island); await tick(); add(); finish(); await tick(); add();',
		);
		expect(plain(back.output[1])).toEqual([server, false, shown, true]);
		// Morphed into new HTML by Turbo, which keeps the element.
		const morphed = await run(
			`island.removeAttribute('mounted'); island.innerHTML = ${JSON.stringify(server.replace('<b>slot', '<b>new'))}; await tick(); finish(); await tick(); add();`,
		);
		expect(plain(morphed.output[1])).toEqual([shown.replace('<b>slot', '<b>new'), true]);
	}, 30_000);

	it('mounts components imported without an extension, and members of objects', async () => {
		const root = await project({
			'src/A.tsx':
				'export default ({ n }: { n: number }) => <b>{n}</b>;\nexport const Named = () => <b>named</b>;\nexport const menu = { Item: ({ n }: { n: number }) => <b>item {n}</b> };',
			'src/dir/index.tsx': 'export default () => <b>index</b>;',
			'src/Page.xph': `---
import A from './A';
import * as All from './A.tsx';
import { menu } from './A.tsx';
import Dir from './dir';
---
<A publicClientData={{ n: 1 }} /><All.default publicClientData={{ n: 2 }} /><All.Named /><menu.Item publicClientData={{ n: 3 }} /><Dir />
{[1].map((n) => <All.menu.Item publicClientData={{ n }} />)}`,
		});
		const config: Config = { target: 'js', root, renderers: [react()] };
		const { output } = await mounted(config);
		expect(output[0].map((html) => html.replace(/<.*?>/g, ''))).toEqual([
			'1',
			'2',
			'named',
			'item 3',
			'index',
			'item 1',
		]);
		await writeFile(
			join(root, 'src/Page.xph'),
			"---\nimport { menu } from './A.tsx';\n---\n<menu.Item publicClientData={{ n: 'x' }} />",
		);
		expect(errors(await build(config)).join()).toContain("'string' is not assignable");
	});

	it('sets up Vue apps from an absolute path outside the project', async () => {
		const shared = await project({ 'setup.ts': 'document.title = "shared";' });
		const root = await project({
			'src/V.vue': '<template><i>vue</i></template>',
			'src/Page.xph': "---\nimport V from './V.vue';\n---\n<V />",
		});
		for (const file of ['setup.ts', 'setup']) {
			const renderers = [vue({ appEntrypoint: join(shared, file) })];
			const { output } = await mounted({ target: 'js', root, renderers }, {}, 'document.title');
			expect(output).toEqual([['<i>vue</i>'], 'shared']);
		}
	});

	it('mounts a component beside its own members', async () => {
		const root = await project({
			'src/M.tsx': `const part = (name: string) => ({ n }: { n: number }) => <b>{name}{n}</b>;
export const Menu = Object.assign(part('menu'), {
	A: Object.assign(part('a'), { B: part('b'), default: Object.assign(part('d'), { C: part('c') }) }),
});`,
			'src/Page.xph': `---
import { Menu } from './M';
---
<Menu publicClientData={{ n: 1 }} /><Menu.A.B publicClientData={{ n: 2 }} /><Menu.A publicClientData={{ n: 3 }} /><Menu.A.default.C publicClientData={{ n: 4 }} /><Menu.A.default publicClientData={{ n: 5 }} />`,
		});
		const config: Config = { target: 'js', root, renderers: [react()] };
		const { output } = await mounted(config);
		expect(output[0].map((html) => html.replace(/<.*?>/g, ''))).toEqual([
			'menu1',
			'b2',
			'a3',
			'c4',
			'd5',
		]);
		await writeFile(
			join(root, 'src/Page.xph'),
			"---\nimport { Menu } from './M';\n---\n<Menu.A publicClientData={{ n: 1 }} /><Menu.A.B publicClientData={{ n: 'x' }} />",
		);
		expect(errors(await build(config)).join()).toContain("'string' is not assignable");
	});

	it('says why a tag from another module is no component', async () => {
		const root = await project({
			'src/A.tsx': 'export const A = () => <b>a</b>;',
			'src/all.ts': "export { A } from './A';",
			'src/Page.xph': "---\nimport { A } from './all';\n---\n<A />",
		});
		expect(errors(await build({ target: 'js', root, renderers: [react()] })).join()).toContain(
			'<A> is not a component: "./all" is not a file that a renderer handles.',
		);
	});

	it('gives islands and scripts the place and size of SVG files', async () => {
		const root = await project({
			'src/logo.svg': '<svg viewBox="0 0 24 12" width="48"><path /></svg>',
			'src/A.tsx':
				"import logo from './logo.svg';\nexport default () => <img src={logo.src} width={logo.width} height={logo.height} alt={logo.format} />;",
			'src/Page.xph':
				"---\nimport A from './A.tsx';\n---\n<A /><script>import logo from './logo.svg'; const { src, width }: { src: string; width: number } = logo; document.title = src + width;</script>",
		});
		const { output } = await mounted(
			{ target: 'js', root, renderers: [react()] },
			{},
			'document.title',
		);
		expect(output[0][0]).toMatch(/ src="[^"]+logo-[^"/]+\.svg"/);
		for (const part of ['width="48"', 'height="24"', 'alt="svg"'])
			expect(output[0][0]).toContain(part);
		const file = String(output[1]).replace(/48$/, '');
		expect(await readFile(fileURLToPath(file), 'utf8')).toContain('viewBox="0 0 24 12"');
	});
});

describe('dates, maps and infinity in island data', () => {
	const files = {
		'src/Show.tsx': `const show = (value: unknown): string =>
	value instanceof Date ? 'Date ' + value.toISOString()
	: value instanceof Map ? 'Map {' + [...value].map(([k, v]) => typeof k + ' ' + k + ': ' + show(v)).join(', ') + '}'
	: Array.isArray(value) ? '[' + value.map(show).join(', ') + ']'
	: typeof value === 'object' && value ? '{' + Object.entries(value).map(([k, v]) => k + ': ' + show(v)).join(', ') + '}'
	: JSON.stringify(value) === 'null' ? String(value) : JSON.stringify(value);
export default (props: Record<string, any>) => <pre>{show(props)}</pre>;`,
		'src/Page.xph': `---
import Show from './Show.tsx';
export interface Props {
	at: Date; none?: Date; list: { on: Date; 'a"b:': string }[];
	names: Map<number, string>; nested: ReadonlyMap<string, Date[]>; record: Record<string, Date>;
	item: { kind: 'day'; day: Date } | { kind: 'text'; text: string };
	n: number;
}
---
<Show publicClientData={{ at: props.at, none: props.none, list: props.list, names: props.names, nested: props.nested, record: props.record, item: props.item, limits: [1 / props.n, -1 / props.n, props.n / props.n] }} />`,
	};
	const at = '2024-01-02T03:04:05.006Z';

	it('restores them in the browser', async () => {
		const root = await project(files);
		const date = new Date(at);
		const { output } = await mounted(
			{ target: 'js', root, renderers: [react()] },
			{
				at: date,
				list: [{ on: date, 'a"b:': '"x": 1' }],
				// A plain object would put 2 before 10.
				names: new Map([
					[10, 'ten'],
					[2, 'two'],
				]),
				nested: new Map([['a', [date]]]),
				record: { 1: date },
				item: { kind: 'day', day: date },
				n: 0,
			},
		);
		const text = output[0][0].replace(/<\/?pre>/g, '').replaceAll('&quot;', '"');
		const day = `Date ${at}`;
		expect(text).toBe(
			`{at: ${day}, list: [{on: ${day}, a"b:: ${JSON.stringify('"x": 1')}}], names: Map {number 10: "ten", number 2: "two"}, nested: Map {string a: [${day}]}, record: {1: ${day}}, item: {kind: "day", day: ${day}}, limits: [Infinity, -Infinity, null]}`,
		);
	});

	it('leaves declared fields alone beside other keys that are dates', async () => {
		const root = await project({
			...files,
			'src/Page.xph': `---
import Show from './Show.tsx';
type Dates = { [key: string]: Date };
export interface Props {
	x: { id: string } & Dates;
	y: ({ kind: 'a'; id: string } & Dates) | { kind: 'b' };
}
---
<Show publicClientData={{ x: props.x, y: props.y }} />`,
		});
		const date = new Date(at);
		const { output } = await mounted(
			{ target: 'js', root, renderers: [react()] },
			{ x: { id: 'hello', on: date }, y: { kind: 'a', id: 'hello', on: date } },
		);
		expect(output[0][0].replace(/<\/?pre>/g, '').replaceAll('&quot;', '"')).toBe(
			`{x: {id: "hello", on: Date ${at}}, y: {kind: "a", id: "hello", on: Date ${at}}}`,
		);
	});

	it('writes years in PHP as JavaScript reads them', () => {
		const years = [-1, 0, 9999, 10000];
		const php = `require ${JSON.stringify(resolve('packages/xph/runtime/runtime.php'))};
echo \\Xph\\publicJson(array_map(fn ($year) => (new DateTime('2000-01-01T00:00:00Z'))->setDate($year, 1, 1), ${JSON.stringify(years)}));`;
		const texts: string[] = JSON.parse(
			execFileSync('php', ['-r', php.replaceAll('\\\\', '\\')], { encoding: 'utf8' }),
		);
		expect(texts.map((text) => new Date(text).getUTCFullYear())).toEqual(years);
		expect(texts.map((text) => new Date(text).toISOString())).toEqual(texts);
	});

	it('writes DateTime objects in PHP', () => {
		const php = `require ${JSON.stringify(resolve('packages/xph/runtime/runtime.php'))};
echo \\Xph\\publicJson([new DateTime('2024-01-01T01:30:00.0059+01:30'), new DateTimeImmutable('@0'), '${at}']);`;
		expect(execFileSync('php', ['-r', php.replaceAll('\\\\', '\\')], { encoding: 'utf8' })).toBe(
			`["2024-01-01T00:00:00.005Z","1970-01-01T00:00:00.000Z","${at}"]`,
		);
	});

	it('rejects what it cannot restore, and other uses in templates', async () => {
		const report = (template: string) =>
			messages(template, {}, 'date: Date; either: Date | string; map: Map<string, string>;');
		expect((await report('<Clock publicClientData={{ a: props.either }} />')).join()).toContain(
			'Islands cannot tell a Date or Map apart from the other types of a union.',
		);
		expect((await report('<Clock publicClientData={props.map} />')).join()).toContain(
			'publicClientData requires an object.',
		);
		expect((await report('{props.date}')).join()).toContain('Only scalar values can be rendered');
		expect((await report('{props.map.size}')).join()).toContain(
			'Templates can only pass a Date or Map on',
		);
		expect((await report('<p {...props.map} />')).join()).toContain(
			'Spread attributes require an object.',
		);
		expect((await report('<p class:list={props.map} />')).join()).toContain('class:list takes');
	});
});
