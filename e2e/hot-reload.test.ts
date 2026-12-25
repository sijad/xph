// Edits the islands of a copy of examples/islands in development, open in the installed Google Chrome.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import config from '../examples/islands/xph.config.js';
import type { Config } from '../packages/xph/src/index.js';
import { develop, example, type Development } from './development.js';

let development: Development | undefined;
let root: string;
let page: Page;
let updates: string[];
let problems: string[];
let edit: Development['edit'];
let isKept: Development['isKept'];

beforeAll(async () => {
	development = await develop(example, config as Config);
	({ root, page, updates, problems, edit, isKept } = development);
	for (const id of ['react', 'preact', 'vue', 'svelte'])
		await page.locator(`#${id} [data-status="mounted"]`).waitFor();
	await development.keep();
}, 60_000);

afterAll(() => development?.close());

const button = (id: string, text: string) =>
	expect.poll(() => page.locator(`#${id} button`).innerText(), { timeout: 5000 }).toBe(text);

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

it.each([
	['react', 'react/Dialog.tsx', 'useState(open)', 'useState(!open)'],
	['preact', 'preact/Dialog.tsx', 'useState(open)', 'useState(!open)'],
	['vue', 'vue/Dialog.vue', 'isOpen = ref(false)', 'isOpen = ref(true)'],
	['svelte', 'svelte/Dialog.svelte', 'isOpen = $state(false)', 'isOpen = $state(true)'],
])('keeps the slots of an edited %s component', async (id, file, closed, open) => {
	const card = page.locator(`#${id}-slots .island`);
	// Svelte starts its components over.
	if (id !== 'svelte') {
		await card.getByText('Open').click();
		await card.locator('p button').click();
		await card.locator('button:text-is("Vue 8")').waitFor();
		const undo = await edit(file, (source) => source.replace("'Close'", "'Shut'"));
		await card.getByText('Shut').waitFor();
		expect(await card.locator('p button').innerText()).toBe('Vue 8');
		await undo();
		await card.getByText('Close').click();
	}
	// Another script starts it over, and places the slots it had.
	const undo = await edit(file, (source) => source.replace(closed, open));
	await card.locator('button:text-is("Vue 7")').waitFor();
	expect(await card.locator('h4').innerText()).toContain('Hello');
	await undo();
	await card.getByText('Open').waitFor();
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
