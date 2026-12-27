// Components with htmx, Alpine, Turbo, Stimulus and Unpoly, in the installed Google Chrome.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from '../packages/xph/src/index.js';
import preact from '../packages/xph-islands/src/preact.js';
import react from '../packages/xph-islands/src/react.js';
import svelte from '../packages/xph-islands/src/svelte.js';
import vue from '../packages/xph-islands/src/vue.js';

const jsx = (hooks: string, name: string) => `import { useState } from '${hooks}';
export default ({ count, children }: { count: number; children?: any }) => {
	const [n, set] = useState(count);
	return <><button class="${name}" onClick={() => set(n + 1)}>{n}</button><p>{children}</p></>;
};`;
const slot = `publicClientData={{ count: props.count }}><b>slot {props.count}</b><i slot="fallback">wait</i>`;
const files: Record<string, string> = {
	'package.json': '{"type":"module"}',
	'src/react/Counter.tsx': jsx('react', 'react').replace('class=', 'className='),
	'src/preact/Counter.tsx': jsx('preact/hooks', 'preact'),
	'src/Counter.vue': `<script setup lang="ts">
import { ref } from 'vue';
const props = defineProps<{ count: number }>();
const n = ref(props.count);
</script>
<template><button class="vue" @click="n++">{{ n }}</button><p><slot /></p></template>`,
	'src/Counter.svelte': `<script lang="ts">
	let { count, children }: { count: number; children?: any } = $props();
	let n = $state(count);
</script>
<button class="svelte" onclick={() => n++}>{n}</button><p>{@render children?.()}</p>`,
	'src/Islands.xph': `---
import ReactCounter from './react/Counter.tsx';
import PreactCounter from './preact/Counter.tsx';
import VueCounter from './Counter.vue';
import SvelteCounter from './Counter.svelte';
export interface Props { count: number }
---
<h1>{props.count}</h1>
<ReactCounter ${slot}</ReactCounter>
<PreactCounter ${slot}</PreactCounter>
<VueCounter ${slot}</VueCounter>
<SvelteCounter client:visible ${slot}</SvelteCounter>`,
	'src/Htmx.xph': `---
export interface Props { count: number; boost: boolean }
---
<div hx-boost="true"><a id="plain" href="/htmx?count=9" hx-boost={props.boost}>plain</a></div>
<button id="load" hx-get={\`/islands?count=\${props.count + 1}\`} hx-target="#main" hx-on:click="window.clicked = true">load</button>
<main id="main"></main>
<script>
	import htmx from 'htmx.org';
	Object.assign(window, { htmx });
</script>`,
	'src/Htmx4.xph': `---
export interface Props { count: number }
---
<button id="load" hx-get={\`/islands?count=\${props.count + 1}\`} hx-target="#main" hx-swap="innerMorph">load</button>
<main id="main"><slot /></main>
<script>import 'htmx4';</script>`,
	'src/Alpine.xph': `---
export interface Props { count: number; items: string[] }
---
<div x-data={JSON.stringify({ open: props.count > 100 })}>
	<button id="toggle" @click.prevent="open = !open" :class="{ on: open }">toggle</button>
	<p id="shown" x-show="open" x-cloak>shown</p>
	<ul><template x-for="i in [1, 2]" :key="i"><li x-text="i"></li></template></ul>
</div>
<main id="main"><slot /></main>
<script>
	import Alpine from 'alpinejs';
	import morph from '@alpinejs/morph';
	Alpine.plugin(morph);
	Object.assign(window, { Alpine });
	Alpine.start();
</script>`,
	'src/Turbo.xph': `---
export interface Props { count: number }
---
<div data-controller="hello" data-hello-name-value={\`n\${props.count}\`}>
	<button id="greet" data-action="click->hello#greet">greet</button><output data-hello-target="out"></output>
</div>
<a id="next" href={\`/turbo?count=\${props.count + 1}\`}>next</a>
<turbo-frame id="frame"><a id="in-frame" href="/frame">frame</a></turbo-frame>
<main id="main"><slot /></main>
<script>
	import * as Turbo from '@hotwired/turbo';
	import { Application, Controller } from '@hotwired/stimulus';
	Object.assign(window, { Turbo });
	Application.start().register('hello', class extends Controller {
		static targets = ['out'];
		static values = { name: String };
		declare readonly outTarget: HTMLElement;
		declare readonly nameValue: string;
		greet() { this.outTarget.textContent = this.nameValue; }
	});
</script>`,
	'src/Kept.xph': `---
import Counter from './react/Counter.tsx';
export interface Props { count: number }
---
<h2>{props.count}</h2>
<div id="kept" hx-preserve data-turbo-permanent><Counter publicClientData={{ count: props.count }} /></div>`,
	'src/Frame.xph': `<turbo-frame id="frame"><em>framed</em></turbo-frame>`,
	'src/Stream.xph': `---
import Islands from './Islands.xph';
export interface Props { count: number }
---
<turbo-stream action="update" method="morph" target="main"><template><Islands count={props.count} /></template></turbo-stream>`,
	'src/Unpoly.xph': `---
export interface Props { count: number }
---
<a id="load" href={\`/islands-page?count=\${props.count + 1}\`} up-target="#main" up-follow>load</a>
<main id="main"><slot /></main>
<script>import 'unpoly';</script>`,
};

let root: string;
let server: Server;
let browser: Browser;
let page: Page;
let url: string;
const problems: string[] = [];

beforeAll(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), 'xph-libraries-')));
	await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
	for (const [file, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, file)), { recursive: true });
		await writeFile(join(root, file), content);
	}
	const result = await build({
		target: 'js',
		root,
		srcDir: 'src',
		assetBase: '/assets/',
		renderers: [
			react({ include: '**/react/*' }),
			preact({ include: '**/preact/*' }),
			vue(),
			svelte(),
		],
	});
	expect(result.diagnostics).toEqual([]);
	const load = (file: string) => import(pathToFileURL(join(result.outDir, file)).href);
	const { renderer } = await load('xph.js');
	const component = async (name: string) => (await load(`components/${name}.js`)).default;
	const Islands = await component('Islands');
	let visits = 0;
	const respond = async (path: string, count: number) => {
		const output = renderer();
		const islands = () => output.render(Islands, { count });
		if (path === '/islands') return islands();
		if (path === '/frame') return output.render(await component('Frame'), {});
		if (path === '/kept') return output.render(await component('Kept'), { count });
		if (path === '/stream') return output.render(await component('Stream'), { count });
		const kept = path === '/turbo-kept';
		const name = kept
			? 'Turbo'
			: path === '/islands-page'
				? 'Unpoly'
				: path[1].toUpperCase() + path.slice(2);
		const content = kept
			? await output.render(await component('Kept'), { count: ++visits })
			: await islands();
		const body = await output.render(
			await component(name),
			{ count, boost: false, items: [] },
			{ default: () => content },
		);
		return `<!doctype html><html><head><title>${name}</title><meta name="turbo-refresh-method" content="morph">${output.styles()}${output.scripts()}</head><body>${body}</body></html>`;
	};
	server = createServer(async (request, response) => {
		const { pathname, searchParams } = new URL(request.url!, 'http://localhost');
		try {
			const asset = pathname.startsWith('/assets/');
			response.setHeader('Content-Type', asset ? 'text/javascript' : 'text/html; charset=utf-8');
			response.end(
				asset
					? await readFile(join(result.outDir, 'assets', basename(pathname)))
					: await respond(pathname, Number(searchParams.get('count') ?? 1)),
			);
		} catch (error) {
			response.statusCode = 404;
			response.end(String(error));
		}
	});
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	browser = await chromium.launch({ channel: 'chrome' });
	page = await browser.newPage();
	page.setDefaultTimeout(5000);
	page.on('pageerror', (error) => problems.push(String(error)));
}, 60_000);

afterAll(async () => {
	await browser?.close();
	server?.close();
	if (root) await rm(root, { recursive: true, force: true });
	expect(problems).toEqual([]);
});

const frameworks = ['react', 'preact', 'vue', 'svelte'];
/** Every island shows its data and its slot, and counts. */
async function counts(count: number) {
	const state = () =>
		page.$$eval('#main xph-island', (all) => all.map((e) => e.textContent!.replace(/\s+/g, ' ')));
	await expect.poll(state).toEqual(frameworks.map(() => `${count}slot ${count}`));
	for (const name of frameworks) await page.click(`#main .${name}`);
	await expect.poll(state).toEqual(frameworks.map(() => `${count + 1}slot ${count}`));
}

it('htmx swaps in islands, and `hx-boost={false}` overrides a parent', async () => {
	await page.goto(url + '/htmx');
	// The page has the script of Islands, as it rendered them.
	await page.click('#load');
	await counts(2);
	expect(await page.evaluate(() => (window as any).clicked)).toBe(true);
	await page.click('#plain');
	await expect.poll(() => page.url()).toContain('count=9');
	expect(await page.evaluate(() => 'clicked' in window)).toBe(false);
});

it('htmx 4 morphs islands', async () => {
	await page.goto(url + '/htmx4');
	await counts(1);
	await page.click('#load');
	await counts(2);
});

it('Alpine runs in components, and morphs islands as Livewire does', async () => {
	await page.goto(url + '/alpine');
	await counts(1);
	await expect.poll(() => page.locator('li').allTextContents()).toEqual(['1', '2']);
	expect(await page.locator('#shown').isVisible()).toBe(false);
	await page.click('#toggle');
	await page.waitForSelector('#shown', { state: 'visible' });
	expect(await page.getAttribute('#toggle', 'class')).toBe('on');
	for (const count of [5, 5, 7]) {
		await page.evaluate(async (path) => {
			const html = await (await fetch(path)).text();
			const main = document.querySelector('#main')!;
			(window as any).Alpine.morph(main, `<main id="main">${html}</main>`);
		}, `/islands?count=${count}`);
		await counts(count);
	}
});

it('Turbo visits, restores and morphs pages with islands, frames and Stimulus', async () => {
	await page.goto(url + '/turbo');
	await counts(1);
	await page.evaluate(() => Object.assign(window, { kept: true }));
	await page.click('#in-frame');
	await page.waitForSelector('#frame em');
	await page.click('#next');
	await counts(2);
	await page.click('#greet');
	await expect.poll(() => page.textContent('output')).toBe('n2');
	await page.goBack();
	await counts(1);
	await page.evaluate(async () =>
		(window as any).Turbo.renderStreamMessage(await (await fetch('/stream?count=6')).text()),
	);
	await counts(6);
	expect(await page.evaluate(() => 'kept' in window)).toBe(true);
});

it('Unpoly updates fragments with islands', async () => {
	await page.goto(url + '/unpoly');
	await counts(1);
	await page.click('#load');
	await counts(2);
});

it('keeps the state of islands that htmx and Turbo preserve', async () => {
	const counted = () => page.textContent('#kept .react');
	const heading = () => page.textContent('h2');
	await page.goto(url + '/htmx');
	const swap = (count: number) =>
		page.evaluate(
			(path) => (window as any).htmx.ajax('GET', path, '#main'),
			`/kept?count=${count}`,
		);
	await swap(1);
	await page.click('#kept .react');
	await expect.poll(counted).toBe('2');
	await swap(8);
	await expect.poll(heading).toBe('8');
	expect(await counted()).toBe('2');

	await page.goto(url + '/turbo-kept');
	await page.click('#kept .react');
	await expect.poll(counted).toBe('2');
	// A refresh, which morphs the page, and a visit.
	for (const path of ['/turbo-kept', '/turbo-kept?other']) {
		const before = await heading();
		await page.evaluate((to) => (window as any).Turbo.visit(to, { action: 'replace' }), path);
		await expect.poll(heading).not.toBe(before);
		expect(await counted()).toBe('2');
	}
});
