// Tests that edit the islands of a copy of examples/islands in development, open in the installed Google Chrome.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import config from '../examples/islands/xph.config.js';
import type { Config } from '../packages/xph/src/index.js';
import { develop, example, type Development } from './development.js';

let development: Development | undefined;
export let root: string;
export let page: Page;
export let updates: string[];
export let problems: string[];
export let edit: Development['edit'];
export let isKept: Development['isKept'];

beforeAll(async () => {
	development = await develop(example, config as Config);
	({ root, page, updates, problems, edit, isKept } = development);
	for (const id of ['react', 'preact', 'vue', 'svelte'])
		await page.locator(`#${id} [data-status="mounted"]`).waitFor();
	await development.keep();
}, 60_000);

afterAll(() => development?.close());

export const button = (id: string, text: string) =>
	expect.poll(() => page.locator(`#${id} button`).innerText(), { timeout: 5000 }).toBe(text);

export const count = async (id: string) =>
	Number((await page.locator(`#${id} button`).innerText()).match(/\d+/)![0]);

// The tests of a file share the page, and run in order.
export function updatesInPlace(id: string, name: string, file: string) {
	it(`updates ${id} without a reload, also when the edit is undone`, async () => {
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
}

export function startsOverWithHooks(id: string, name: string, hooks: string) {
	it(`starts a ${id} component over when its hooks change`, async () => {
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
}

export function keepsNestedState(id: string, name: string, file: string) {
	it(`keeps the state around a nested ${id} component`, async () => {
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
}

export function keepsSlots(id: string, file: string, closed: string, open: string) {
	it(`keeps the slots of an edited ${id} component`, async () => {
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
}

export function addsTailwindClass(id: string, file: string) {
	it(`generates a Tailwind class added to a ${id} island`, async () => {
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
}

export function updatesApply(id: string, file: string, update: string) {
	it(`updates \`@apply\` in the styles of a ${id} island`, async () => {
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
}

/** Last: the page had no uncaught errors in any of the tests. */
export function hasNoProblems() {
	it('has no uncaught errors', () => expect(problems).toEqual([]));
}
