// Checks in the installed Google Chrome that data keys cannot run scripts through a Vue island.
import { afterAll, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { build, renderComponent } from '../packages/xph/src/index.js';
import vue from '../packages/xph-islands/src/vue.js';

let root: string | undefined;
let browser: Browser | undefined;
afterAll(async () => {
	await browser?.close();
	if (root) await rm(root, { recursive: true, force: true });
});

it('passes a Vue component only declared props and safe attributes', async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), 'xph-vue-props-')));
	await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
	await mkdir(join(root, 'src'));
	const files = {
		'package.json': '{"type":"module"}',
		'src/app.ts':
			"import type { App } from 'vue';\nexport default (app: App) => { app.mixin({ props: ['fromApp'] }); };",
		'src/Box.vue': `<script lang="ts">
export default {
	extends: { props: { fromBase: String } },
	mixins: [{ props: ['from-mixin'] }],
	props: { ownProp: String },
};
</script>
<template><a>{{ [ownProp, fromBase, fromMixin, fromApp].join() }}</a></template>`,
		'src/Page.xph': `---
import Box from './Box.vue';
export interface Props { values: Record<string, string> }
---
<Box publicClientData={props.values} />`,
	};
	for (const [file, content] of Object.entries(files)) await writeFile(join(root, file), content);
	const config = {
		target: 'js' as const,
		root,
		assetBase: '/assets/',
		renderers: [vue({ appEntrypoint: 'src/app.ts' })],
	};
	const result = await build(config);
	expect(result.diagnostics).toEqual([]);

	const attack = 'window.hacked = true';
	const image = `<img src=x onerror="${attack}">`;
	const unsafe = {
		innerHTML: image,
		'.innerHTML': image,
		'inner-html': image,
		outerHTML: image,
		srcdoc: image,
		onclick: attack,
		'^onclick': attack,
		onClick: attack,
		href: `javascript:${attack}`,
		style: 'position:fixed',
		title: 'x',
		'data-x onclick': attack,
	};
	const values = {
		'own-prop': 'own',
		fromBase: 'base',
		fromMixin: 'mixin',
		fromApp: 'app',
		class: 'c',
		id: 'i',
		'data-x': 'd',
		'aria-label': 'l',
		...unsafe,
	};
	const { html } = await renderComponent(config, 'Page', {
		// Parsed, so that `__proto__` is a key of its own, as in data from a request.
		props: { values: JSON.parse(JSON.stringify(values).replace('{', `{"__proto__":"x",`)) },
	});
	const script = result.manifest.Page.assets.find((asset) => asset.type === 'js')!.url;

	browser = await chromium.launch({ channel: 'chrome' });
	const page = await browser.newPage();
	page.setDefaultTimeout(5000);
	const logged: string[] = [];
	page.on('console', (message) => logged.push(message.text()));
	page.on('pageerror', (error) => logged.push(String(error)));
	await page.route('**/*', async (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname === '/')
			return route.fulfill({
				contentType: 'text/html',
				body: `<!doctype html><link rel="icon" href="data:,">${html}<script type="module" src="${script}"></script>`,
			});
		return route.fulfill({
			contentType: 'text/javascript',
			body: await readFile(join(result.outDir, pathname)),
		});
	});
	await page.goto('http://localhost/');
	const link = page.locator('xph-island a');
	await link.click();
	expect(await link.innerText()).toBe('own,base,mixin,app');
	expect(
		await link.evaluate((element) =>
			Object.fromEntries([...element.attributes].map(({ name, value }) => [name, value])),
		),
	).toEqual({ class: 'c', id: 'i', 'data-x': 'd', 'aria-label': 'l' });
	await page.waitForTimeout(200);
	expect(await page.evaluate(() => 'hacked' in window)).toBe(false);
	expect(logged).toEqual([]);
}, 60_000);
