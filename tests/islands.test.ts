import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LanguageServer } from '../packages/language-server/src/index.js';
import { build, renderComponent, type Config } from '../packages/xph/src/index.js';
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
await until(() => islands.every((island) => !island.textContent));
log.push(islands.map((island) => island.textContent));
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
			['', '', '', '', ''],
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

it('sends only declared data', async () => {
	const root = await project({
		'src/Clock.vue': '<template><i>clock</i></template>',
		'src/Page.xph': `---
import Clock from './Clock.vue';
type Item = { a: string } | { b: string; c?: { d: number } };
export interface Props { user: { name: string }; items: Item[] }
---
<Clock publicClientData={{ user: props.user, items: props.items }} />`,
	});
	const config = { root, renderers: [vue()] };
	const js = await build({ ...config, target: 'js', outDir: 'js' });
	const php = await build({ ...config, target: 'php', outDir: 'php' });
	expect([...errors(js), ...errors(php)]).toEqual([]);
	const run = (props: unknown) => {
		const options = { cwd: root, input: JSON.stringify(props), encoding: 'utf8' as const };
		const module = `let text = ''; for await (const part of process.stdin) text += part;
const { default: page } = await import('./js/components/Page.js');
try { console.log(await page.render(JSON.parse(text))); } catch (e) { while (e.cause) e = e.cause; console.log('error ' + e.message); }`;
		const script = `require 'php/xph.php'; try { echo \\Xph\\render('Page', json_decode(stream_get_contents(STDIN), true)); } catch (\\Throwable $e) { while ($e->getPrevious()) $e = $e->getPrevious(); echo 'error ' . $e->getMessage(); }`;
		return [
			execFileSync(process.execPath, ['--input-type=module', '-e', module], options).trim(),
			execFileSync('php', ['-r', script], options).trim(),
		];
	};
	const secret = 'SECRET';
	const [first, second] = run({
		user: { name: 'Ann', secret },
		items: [
			{ a: 'A', secret },
			{ b: 'B', c: { d: 1, secret }, secret },
		],
	});
	expect(first).toContain(
		'props="{&quot;user&quot;:{&quot;name&quot;:&quot;Ann&quot;},&quot;items&quot;:[{&quot;a&quot;:&quot;A&quot;},{&quot;b&quot;:&quot;B&quot;,&quot;c&quot;:{&quot;d&quot;:1}}]}"',
	);
	expect(second).toBe(first);
	// Data that no declared alternative describes is an error, not a guess.
	for (const output of run({ user: { name: 'Ann' }, items: [{ secret }] })) {
		expect(output).toMatch(/^error /);
		expect(output).not.toContain(secret);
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
		[
			'children',
			'<Clock>text</Clock>',
			['An island can only contain a fallback, marked with slot="fallback".'],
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
