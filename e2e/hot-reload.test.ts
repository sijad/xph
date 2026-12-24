// Edits the islands of a copy of examples/islands in development, open in the installed Google Chrome.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { cp, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import config from '../examples/islands/xph.config.js';
import { dev, inside, type DevServer } from '../packages/xph-dev/src/index.js';
import {
	createBuilder,
	updateOf,
	type BuildResult,
	type Config,
} from '../packages/xph/src/index.js';

const example = resolve('examples/islands');
const updates: string[] = [];
const problems: string[] = [];
let root: string;
let development: DevServer | undefined;
let server: ChildProcess | undefined;
let browser: Browser | undefined;
let page: Page;

async function freePort(): Promise<number> {
	const probe = createServer();
	await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
	const { port } = probe.address() as AddressInfo;
	await new Promise((done) => probe.close(done));
	return port;
}

beforeAll(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), 'xph-hot-')));
	await cp(example, root, {
		recursive: true,
		filter: (file) => !['node_modules', 'dist'].includes(basename(file)),
	});
	await symlink(join(example, 'node_modules'), join(root, 'node_modules'), 'junction');
	const rebuild = createBuilder({ ...(config as Config), root });
	let previous: BuildResult | undefined;
	// As `xph dev` does.
	development = await dev({
		root,
		paths: [join(root, 'components')],
		ignore: (file) => inside(join(root, 'dist'), file),
		logger: { info() {}, warn() {}, error() {}, dim: String, bold: String },
		async build({ sourceOnly, changed, client, watch }) {
			const result = await rebuild({ sourceOnly, changed, client });
			watch(result.inputs);
			const errors = result.diagnostics.filter((d) => d.severity === 'error');
			if (errors.length) throw new Error(errors.map((d) => d.message).join('\n'));
			const update = updateOf(previous, result, changed);
			if (previous) updates.push(update);
			previous = result;
			return { update, build: result.build };
		},
	});
	const port = await freePort();
	server = spawn(process.execPath, ['--watch', 'server.ts'], {
		cwd: root,
		env: { ...process.env, PORT: String(port) },
		stdio: 'ignore',
	});
	const url = `http://127.0.0.1:${port}/`;
	for (let i = 0; i < 100 && !(await fetch(url).catch(() => undefined)); i++)
		await new Promise((done) => setTimeout(done, 100));
	browser = await chromium.launch({ channel: 'chrome' });
	page = await browser.newPage({ viewport: { width: 800, height: 600 } });
	page.setDefaultTimeout(5000);
	page.on('pageerror', (error) => problems.push(String(error)));
	await page.goto(url);
	for (const id of ['react', 'preact', 'vue', 'svelte'])
		await page.locator(`#${id} [data-status="mounted"]`).waitFor();
	// Gone after a reload.
	await page.evaluate(() => Object.assign(window, { kept: true }));
}, 60_000);

afterAll(async () => {
	await browser?.close();
	server?.kill();
	await development?.close();
	if (root) await rm(root, { recursive: true, force: true });
});

const isKept = () => page.evaluate(() => 'kept' in window);
const button = (id: string, text: string) =>
	expect.poll(() => page.locator(`#${id} button`).innerText(), { timeout: 5000 }).toBe(text);
async function edit(file: string, change: (source: string) => string) {
	const path = join(root, 'components', file);
	const source = await readFile(path, 'utf8');
	const next = change(source);
	expect(next).not.toBe(source);
	await writeFile(path, next);
	return () => writeFile(path, source);
}

const count = async (id: string) =>
	Number((await page.locator(`#${id} button`).innerText()).match(/\d+/)![0]);

// These tests share the page, and run in order.
it('builds islands for development', async () => {
	const scripts = await page.evaluate(() =>
		performance.getEntriesByType('resource').map((entry) => entry.name),
	);
	const reactDom = scripts.find((name) => /\/dev-react-dom-/.test(name))!;
	expect(await (await fetch(reactDom)).text()).toContain('react-dom-client.development.js');
});

it.each([
	['react', 'React', 'react/Counter.tsx'],
	['preact', 'Preact', 'preact/Counter.tsx'],
	['vue', 'Vue', 'vue/Counter.vue'],
	['svelte', 'Svelte', 'svelte/Counter.svelte'],
])('updates %s without a reload, also when the edit is undone', async (id, name, file) => {
	const other = id === 'react' ? 'vue' : 'react';
	const otherText = await page.locator(`#${other} button`).innerText();
	await page.locator(`#${id} button`).click();
	await button(id, `${name} 8`);
	// Svelte starts its components over.
	const kept8 = id === 'svelte' ? 7 : 8;
	updates.length = 0;
	const undo = await edit(file, (source) => source.replaceAll(name, 'Edited'));
	await button(id, `Edited ${kept8}`);
	// It still runs, and the other islands did not change.
	await page.locator(`#${id} button`).click();
	await button(id, `Edited ${kept8 + 1}`);
	await undo();
	await button(id, `${name} ${id === 'svelte' ? 7 : 9}`);
	const redo = await edit(file, (source) => source.replaceAll(name, 'Edited'));
	await button(id, `Edited ${id === 'svelte' ? 7 : 9}`);
	await redo();
	await button(id, `${name} ${id === 'svelte' ? 7 : 9}`);
	expect(await page.locator(`#${other} button`).innerText()).toBe(otherText);
	expect(updates).toEqual(['islands', 'islands', 'islands', 'islands']);
	expect(await isKept()).toBe(true);
});

it.each([
	['react', 'React', 'react'],
	['preact', 'Preact', 'preact/hooks'],
])('starts a %s component over when its hooks change', async (id, name, hooks) => {
	const file = `${id}/Counter.tsx`;
	const undo = await edit(file, (source) =>
		source
			.replace('import { useState }', 'import { useMemo, useState }')
			.replace(/(const \[n, set\].*\n)/, "$1\tconst memo = useMemo(() => 'Memo', []);\n")
			.replace(new RegExp(`${name} \\{n\\}`), '{memo} {n}'),
	);
	expect(await readFile(join(root, 'components', file), 'utf8')).toContain(`from '${hooks}'`);
	await button(id, 'Memo 7');
	await undo();
	await button(id, `${name} 7`);
	expect(await isKept()).toBe(true);
});

it('starts a Vue component over when its script changes, also in a new import', async () => {
	await page.locator('#vue button').click();
	const before = await count('vue');
	expect(before).toBeGreaterThan(7);
	await writeFile(join(root, 'components/vue/step.ts'), 'export const step = 2;\n');
	const undo = await edit('vue/Counter.vue', (source) =>
		source
			.replace(
				"import { ref } from 'vue';",
				"import { computed, ref } from 'vue';\nimport { step } from './step';",
			)
			.replace('const n = ref(props.count);', '$&\nconst twice = computed(() => n.value * step);')
			.replace('Vue {{ n }}', 'Vue {{ twice }}'),
	);
	await button('vue', 'Vue 14');
	await writeFile(join(root, 'components/vue/step.ts'), 'export const step = 3;\n');
	await button('vue', 'Vue 21');
	await undo();
	await button('vue', 'Vue 7');
	expect(await isKept()).toBe(true);
});

it.each([
	['react', 'React', 'react', 'react/Counter.tsx'],
	['preact', 'Preact', 'preact', 'preact/Counter.tsx'],
])('keeps the state around a nested %s component', async (id, name, _, file) => {
	const folder = file.slice(0, file.indexOf('/'));
	const child = join(root, `components/${folder}/Child.tsx`);
	const helper = join(root, `components/${folder}/useWord.ts`);
	await writeFile(helper, "export const useWord = () => 'one';\n");
	const memo = id === 'react' ? "import { memo } from 'react';\n" : '';
	const source = (text: string) =>
		`${memo}import { useWord } from './useWord';\nexport default ${memo ? 'memo(' : ''}function Child() { return <i>${text} {useWord()}</i>; }${memo ? ')' : ''}\n`;
	await writeFile(child, source('child'));
	const undo = await edit(file, (text) =>
		`import Child from './Child';\n${text}`.replace(`${name} {n}`, `${name} {n} <Child />`),
	);
	await button(id, `${name} 7 child one`);
	await page.locator(`#${id} button`).click();
	await button(id, `${name} 8 child one`);
	await writeFile(child, source('grown'));
	await button(id, `${name} 8 grown one`);
	await writeFile(helper, "export const useWord = () => 'two';\n");
	await button(id, `${name} 8 grown two`);
	await undo();
	await button(id, `${name} 8`);
	expect(await isKept()).toBe(true);
});

it('keeps state when a syntax error is fixed', async () => {
	await page.locator('#react button').click();
	const before = await page.locator('#react button').innerText();
	const undo = await edit('react/Counter.tsx', (source) => source.replace('return (', 'return (('));
	const overlay = page.locator('body > pre[title="Click to dismiss"]');
	await overlay.waitFor();
	expect(await page.locator('#react button').innerText()).toBe(before);
	await undo();
	await overlay.waitFor({ state: 'detached' });
	await edit('react/Counter.tsx', (source) => source.replace('React {n}', 'Fixed {n}'));
	await button('react', before.replace('React', 'Fixed'));
	expect(await isKept()).toBe(true);
});

it('gives islands that have not loaded yet their new code', async () => {
	expect(await page.locator('#visible [data-status]').innerText()).toBe('waiting');
	const undo = await edit('vue/Label.vue', (s) => s.replace('</output>', '!</output>'));
	await page.locator('#load output:text-is("load!")').waitFor();
	expect(await page.locator('#visible [data-status]').innerText()).toBe('waiting');
	await page.locator('#visible .island').scrollIntoViewIfNeeded();
	await page.locator('#visible output:text-is("visible!")').waitFor();
	await undo();
	await page.locator('#load output:text-is("load")').waitFor();
	expect(await isKept()).toBe(true);
});

it('swaps the styles of an island and keeps its state', async () => {
	await page.locator('#vue button').click();
	const text = await page.locator('#vue button').innerText();
	updates.length = 0;
	await edit('vue/Counter.vue', (s) =>
		s.replace(/(<style[^>]*>)/, '$1\nbutton { color: rgb(1, 2, 3) !important; }'),
	);
	await page.waitForFunction(
		() => getComputedStyle(document.querySelector('#vue button')!).color === 'rgb(1, 2, 3)',
	);
	expect(await page.locator('#vue button').innerText()).toBe(text);
	expect(updates).toEqual(['styles']);
	expect(await isKept()).toBe(true);
});

it.each([
	['react', 'react/Counter.tsx'],
	['preact', 'preact/Counter.tsx'],
	['vue', 'vue/Counter.vue'],
	['svelte', 'svelte/Counter.svelte'],
])('generates a Tailwind class added to a %s island', async (id, file) => {
	await page.locator(`#${id} button`).click();
	const text = await page.locator(`#${id} button`).innerText();
	const padding = () =>
		page.locator(`#${id} button`).evaluate((e) => getComputedStyle(e).paddingLeft);
	expect(await padding()).toBe('12px');
	updates.length = 0;
	// Each its own class, which no earlier build has generated.
	const width = 40 + id.length;
	const undo = await edit(file, (source) => source.replace('px-3', `px-[${width}px]`));
	await expect.poll(padding, { timeout: 5000 }).toBe(`${width}px`);
	if (id !== 'svelte') expect(await page.locator(`#${id} button`).innerText()).toBe(text);
	await undo();
	await expect.poll(padding, { timeout: 5000 }).toBe('12px');
	expect(updates).toEqual(['islands', 'islands']);
	expect(await isKept()).toBe(true);
});

it.each([
	['react', 'react/counter.module.css', 'styles'],
	['vue', 'vue/Counter.vue', 'styles'],
	['svelte', 'svelte/Counter.svelte', 'styles'],
])('updates `@apply` in the styles of a %s island', async (id, file, update) => {
	await page.locator(`#${id} button`).click();
	const text = await page.locator(`#${id} button`).innerText();
	const weight = () =>
		page.locator(`#${id} button`).evaluate((e) => getComputedStyle(e).fontWeight);
	expect(await weight()).toBe('600');
	updates.length = 0;
	const undo = await edit(file, (source) => source.replace('font-semibold', 'font-black'));
	await expect.poll(weight, { timeout: 5000 }).toBe('900');
	await undo();
	await expect.poll(weight, { timeout: 5000 }).toBe('600');
	expect(await page.locator(`#${id} button`).innerText()).toBe(text);
	expect(updates).toEqual([update, update]);
	expect(await isKept()).toBe(true);
});

it('updates the CSS module of a template', async () => {
	const radius = () => page.locator('#react').evaluate((e) => getComputedStyle(e).borderRadius);
	expect(await radius()).toBe('8px');
	updates.length = 0;
	await edit('case.module.css', (source) => source.replace('8px', '9px'));
	await expect.poll(radius, { timeout: 5000 }).toBe('9px');
	expect(updates).toEqual(['styles']);
	expect(await isKept()).toBe(true);
});

it('reloads for other scripts and for templates', async () => {
	updates.length = 0;
	await edit('status.ts', (source) => source + '\nconsole.log("changed");\n');
	await page.waitForFunction(() => !('kept' in window));
	await page.evaluate(() => Object.assign(window, { kept: true }));
	await edit('Page.xph', (source) => source.replace('<h1 ', '<h1 id="changed" '));
	await page.locator('#changed').waitFor();
	expect(await isKept()).toBe(false);
	expect(updates).toEqual(['reload', 'reload']);
	expect(problems).toEqual([]);
});
