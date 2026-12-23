// Islands in a real browser: layout, scrolling, media queries and events that a simulated DOM
// lacks. Uses the installed Google Chrome.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build, renderComponent, type Config } from '../packages/xph/src/index.js';
import preact from '../packages/xph-islands/src/preact.js';
import react from '../packages/xph-islands/src/react.js';
import svelte from '../packages/xph-islands/src/svelte.js';
import vue from '../packages/xph-islands/src/vue.js';

const label = `import Label from './Label.vue';`;
const files: Record<string, string> = {
	'package.json': '{"type":"module"}',
	'src/react/Counter.tsx': `import { useEffect, useState } from 'react';
import './counter.css';
export default function Counter({ count }: { count: number }) {
	const [n, set] = useState(count);
	useEffect(() => () => { document.title += ' react'; }, []);
	return <button className="react" onClick={() => set(n + 1)}>{n}</button>;
}`,
	'src/react/counter.css': '.react { color: rgb(1, 0, 0); }',
	'src/Tiny.tsx': `import { useEffect, useState } from 'preact/hooks';
export const Tiny = ({ count }: { count: number }) => {
	const [n, set] = useState(count);
	useEffect(() => () => { document.title += ' preact'; }, []);
	return <button class="preact" onClick={() => set(n + 1)}>{n}</button>;
};`,
	'src/Clock.vue': `<script setup lang="ts">
import { inject, onUnmounted, ref } from 'vue';
import type { ClockProps } from './types';
const props = defineProps<ClockProps>();
const n = ref(props.count);
const unit = inject('unit');
onUnmounted(() => { document.title += ' vue'; });
</script>
<template><button class="vue" @click="n++">{{ n }}{{ unit }}</button></template>
<style scoped>.vue { color: rgb(2, 0, 0); }</style>`,
	'src/types.ts': 'export interface ClockProps { count: number }',
	'src/app.ts':
		"import type { App } from 'vue';\nexport default (app: App) => { app.provide('unit', 's'); };",
	'src/Meter.svelte': `<script lang="ts">
import { onDestroy } from 'svelte';
let { count }: { count: number } = $props();
let n = $state(count);
onDestroy(() => { document.title += ' svelte'; });
</script>
<button class="svelte" onclick={() => n++}>{n}</button>
<style>.svelte { color: rgb(3, 0, 0); }</style>`,
	'src/Label.vue':
		'<script setup>defineProps(["text"]);</script><template><b class="mounted">{{ text }}</b></template>',

	'src/Frameworks.xph': `---
import Counter from './react/Counter.tsx';
import { Tiny } from './Tiny.tsx';
import Clock from './Clock.vue';
import Meter from './Meter.svelte';
export interface Props { count: number }
---
<Counter publicClientData={{ count: props.count }}><p slot="fallback">Loading</p></Counter>
<Tiny client:load publicClientData={{ count: props.count }} />
<Clock client:idle publicClientData={{ count: props.count }} />
<Meter client:only="svelte" publicClientData={{ count: props.count }} />
`,
	// Far enough apart that scrolling to one leaves the next out of view.
	'src/Visible.xph': `---
${label}
---
<style>section { padding-top: 3000px; }</style>
<section id="shown"><Label client:visible publicClientData={{ text: 'shown' }}><p slot="fallback">Loading</p></Label></section>
<section id="empty"><Label client:visible publicClientData={{ text: 'empty' }} /></section>
<section id="hidden"><Label client:visible publicClientData={{ text: 'hidden' }}><p slot="fallback" hidden>Loading</p></Label></section>
<section id="nested"><Label client:visible publicClientData={{ text: 'nested' }}><Label slot="fallback" client:media="(min-width: 99999px)" /></Label></section>
<section id="margin"><Label client:visible={{ rootMargin: '400px' }} publicClientData={{ text: 'margin' }} /></section>
`,
	'src/Media.xph': `---
${label}
---
<Label client:media="(min-width: 900px)" publicClientData={{ text: 'wide' }}><p slot="fallback">Narrow</p></Label>
`,
	'src/Invalid.xph': `---
${label}
---
<div id="invalid"><Label client:visible={{ rootMargin: '200' }}><p slot="fallback">Loading</p></Label></div>
<div id="valid"><Label publicClientData={{ text: 'valid' }} /></div>
`,
};

let root: string | undefined;
let server: Server | undefined;
let browser: Browser | undefined;
let origin: string;

beforeAll(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), 'xph-e2e-')));
	await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
	for (const [file, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, file)), { recursive: true });
		await writeFile(join(root, file), content);
	}
	const config: Config = {
		target: 'js',
		root,
		renderers: [
			react({ include: '**/react/*' }),
			preact({ include: 'src/*.tsx' }),
			vue({ appEntrypoint: 'src/app.ts' }),
			svelte(),
		],
	};
	const { diagnostics, manifest, outDir } = await build(config);
	expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

	const responses = new Map<string, string>();
	for (const [name, { assets }] of Object.entries(manifest)) {
		const rendered = await renderComponent(config, name, {
			props: name === 'Frameworks' ? { count: 7 } : {},
		});
		expect(rendered.diagnostics).toEqual([]);
		const tags = assets.map(({ type, url }) =>
			type === 'css'
				? `<link rel="stylesheet" href="${url}">`
				: `<script type="module" src="${url}"></script>`,
		);
		responses.set(
			`/${name}`,
			`<!doctype html><title>unmounted:</title><link rel="icon" href="data:,">
<script>window.failures = []; addEventListener('xph:island-error', (event) => failures.push(String(event.detail.error)));</script>
${tags.join('\n')}\n${rendered.html}`,
		);
	}
	const types: Record<string, string> = { '.css': 'text/css', '.js': 'text/javascript' };
	server = createServer(async (request, response) => {
		const path = new URL(request.url!, 'http://localhost').pathname;
		const page = responses.get(path);
		try {
			const body = page ?? (await readFile(join(outDir, path)));
			response.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'text/html' }).end(body);
		} catch {
			response.writeHead(404).end();
		}
	}).listen(0, '127.0.0.1');
	await once(server, 'listening');
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	browser = await chromium.launch({ channel: 'chrome' });
}, 60_000);

afterAll(async () => {
	await browser?.close();
	server?.close();
	if (root) await rm(root, { recursive: true, force: true });
});

/** Run a test on a page of its own, which must not log errors that the test does not expect. */
async function visit(
	name: string,
	test: (page: Page) => Promise<void>,
	{ prepare, logged = [] }: { prepare?: (page: Page) => Promise<unknown>; logged?: RegExp[] } = {},
) {
	const page = await browser!.newPage({ viewport: { width: 800, height: 600 } });
	page.setDefaultTimeout(5000);
	const problems: string[] = [];
	page.on('pageerror', (error) => problems.push(String(error)));
	page.on('console', (message) => {
		if (message.type() === 'error') problems.push(message.text());
	});
	try {
		await prepare?.(page);
		await page.goto(`${origin}/${name}`);
		await test(page);
		expect(problems.filter((text) => !logged.some((pattern) => pattern.test(text)))).toEqual([]);
	} catch (error) {
		if (problems.length) (error as Error).message += `\nThe page logged:\n${problems.join('\n')}`;
		throw error;
	} finally {
		await page.close();
	}
}
const failures = (page: Page) => page.evaluate(() => (window as any).failures as string[]);

it('mounts, styles, updates, moves and unmounts every framework', () =>
	visit('Frameworks', async (page) => {
		for (const [name, unit, color] of [
			['react', '', 'rgb(1, 0, 0)'],
			['preact', '', 'rgb(0, 0, 0)'],
			['vue', 's', 'rgb(2, 0, 0)'],
			['svelte', '', 'rgb(3, 0, 0)'],
		]) {
			const button = page.locator(`button.${name}`);
			await page.locator(`button.${name}:text-is("7${unit}")`).waitFor();
			if (name !== 'preact')
				expect(await button.evaluate((element) => getComputedStyle(element).color)).toBe(color);
			await button.click();
			await page.locator(`button.${name}:text-is("8${unit}")`).waitFor();
		}
		expect(await page.getByText('Loading').count()).toBe(0);

		// Moving islands keeps their state, and they still work.
		await page.evaluate(() => {
			const main = document.body.appendChild(document.createElement('main'));
			main.append(...document.querySelectorAll('xph-island'));
		});
		await page.locator('main button.vue').click();
		await page.locator('main button.vue:text-is("9s")').waitFor();
		expect(await page.title()).toBe('unmounted:');

		await page.evaluate(() => document.querySelector('main')!.remove());
		await page.waitForFunction(() =>
			['react', 'preact', 'vue', 'svelte'].every((name) =>
				document.title.split(' ').includes(name),
			),
		);
	}));

it('loads client:visible islands as they scroll into view, whatever their fallback', () =>
	visit('Visible', async (page) => {
		// Nothing is loaded before it is needed.
		await page.waitForFunction(() => customElements.get('xph-island'));
		await page.waitForTimeout(200);
		expect(await page.locator('.mounted').count()).toBe(0);
		for (const [index, name] of ['shown', 'empty', 'hidden', 'nested'].entries()) {
			await page.evaluate((id) => {
				const { bottom } = document.getElementById(id)!.getBoundingClientRect();
				scrollBy(0, bottom - innerHeight / 2);
			}, name);
			await page.locator(`#${name} .mounted:text-is("${name}")`).waitFor();
			expect(await page.locator('.mounted').count()).toBe(index + 1);
		}
		// `rootMargin` loads it while it is still below the view.
		await page.evaluate(() => {
			const { bottom } = document.getElementById('margin')!.getBoundingClientRect();
			scrollBy(0, bottom - innerHeight - 200);
		});
		const margin = page.locator('#margin .mounted');
		await margin.waitFor();
		expect((await margin.boundingBox())!.y).toBeGreaterThan(600);
	}));

it('loads a client:media island once the query matches', () =>
	visit('Media', async (page) => {
		await page.waitForFunction(() => customElements.get('xph-island'));
		await page.waitForTimeout(200);
		expect(await page.locator('xph-island').innerText()).toBe('Narrow');
		await page.setViewportSize({ width: 1000, height: 600 });
		await page.locator('.mounted:text-is("wide")').waitFor();
		expect(await page.getByText('Narrow').count()).toBe(0);
	}));

it('reports options the browser rejects, and still starts the other islands', () =>
	visit(
		'Invalid',
		async (page) => {
			await page.locator('#valid .mounted:text-is("valid")').waitFor();
			expect(await failures(page)).toEqual([expect.stringContaining('rootMargin')]);
			expect(await page.locator('#invalid').innerText()).toBe('Loading');
		},
		{ logged: [/^\[xph\] Island Label\.vue failed/] },
	));

it('keeps the fallback and reports an error when an island cannot load', () =>
	visit(
		'Frameworks',
		async (page) => {
			await page.waitForFunction(() => (window as any).failures.length === 4);
			expect((await failures(page)).join()).toContain('dynamically imported module');
			expect(await page.getByText('Loading').isVisible()).toBe(true);
		},
		{
			// Only what the page's script imports up front loads, not the islands' own modules.
			prepare: (page) => {
				const upFront = new Set<string>();
				return page.route('**/*.js', async (route) => {
					const url = route.request().url();
					if (!/\/entry-[^/]*$/.test(url) && !upFront.has(url)) return route.abort();
					const response = await route.fetch();
					for (const [, path] of (await response.text()).matchAll(
						/\b(?:from|import)\s*["']([^"']+)["']/g,
					))
						upFront.add(new URL(path, url).href);
					await route.fulfill({ response });
				});
			},
			logged: [/^\[xph\] Island \S+ failed/, /^Failed to load resource/],
		},
	));
