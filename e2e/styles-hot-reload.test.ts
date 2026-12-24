// Edits the Sass and CSS modules of e2e/styles in development, open in the installed Google Chrome.
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { resolve } from 'node:path';
import type { Page } from 'playwright-core';
import type { Config } from '../packages/xph/src/index.js';
import { develop, type Development } from './development.js';
import { checkStyles, ink, islands, mounted, renderers, style } from './styles.js';

let development: Development | undefined;
let page: Page;
let updates: string[];
let failures: string[];
let edit: Development['edit'];

beforeAll(async () => {
	const config = { srcDir: 'components', outDir: 'dist', assetBase: '/assets/' };
	development = await develop(resolve('e2e/styles'), {
		target: 'js',
		...config,
		renderers,
	} as Config);
	({ page, updates, failures, edit } = development);
	await mounted(page);
	await development.keep();
	// State that a reload or a remount would lose.
	for (const id of islands) await page.locator(`#${id} button`).click();
}, 60_000);
afterAll(() => development?.close());
beforeEach(() => {
	updates.length = failures.length = 0;
});

const becomes = (selector: string, property: string, value: string) =>
	expect.poll(() => style(page, selector, property), { timeout: 5000 }).toBe(value);
const keepsState = async () => {
	expect(await development!.isKept()).toBe(true);
	for (const id of islands) expect(await page.locator(`#${id} button`).innerText(), id).toBe('1');
};

// These tests share the page, and run in order.
it('styles the page as a production build does', async () => {
	await checkStyles(page);
	expect(development!.problems).toEqual([]);
});

it('updates everything that uses a Sass partial', async () => {
	const undo = await edit('_tokens.scss', (s) =>
		s.replace(ink, 'rgb(50, 60, 70)').replace('5px', '7px'),
	);
	await becomes('#small', 'paddingLeft', '7px');
	const color = 'rgb(50, 60, 70)';
	await checkStyles(page, {
		'.page': { borderTopWidth: '7px', borderTopColor: color },
		'#small': { paddingLeft: '7px' },
		'#large': { paddingLeft: '14px' },
		'#small h2': { color },
		'#scoped b': { color, paddingLeft: '7px' },
		'#script-card': { paddingLeft: '7px' },
		'#react button': { paddingLeft: '7px' },
		'#preact button': { paddingLeft: '7px' },
		'#vue button': { color, paddingLeft: '7px' },
		'#svelte button': { color, paddingLeft: '7px' },
	});
	await undo();
	await becomes('#small', 'paddingLeft', '5px');
	await checkStyles(page);
	expect(updates).toEqual(['styles', 'styles']);
	await keepsState();
});

it('updates a composed module, which stays before what composes it', async () => {
	const undo = await edit('base.module.css', (s) =>
		s.replace('font-semibold', 'font-black').replace('rgb(2, 2, 2)', 'rgb(5, 5, 5)'),
	);
	await becomes('#one', 'fontWeight', '900');
	const fontWeight = '900';
	await checkStyles(page, {
		'#one': { fontWeight },
		'#two': { fontWeight },
		'#script-one': { fontWeight },
		'#react button': { fontWeight },
		'#preact button': { fontWeight },
	});
	await undo();
	await becomes('#one', 'fontWeight', '600');
	await checkStyles(page);
	expect(updates).toEqual(['styles', 'styles']);
	await keepsState();
});

it('keeps the order of stylesheets when several files change at once', async () => {
	const undo = await Promise.all([
		edit('_tokens.scss', (s) => s.replace('5px', '6px')),
		edit('two.module.css', (s) => s.replace('rgb(0, 200, 0)', 'rgb(255, 120, 0)')),
	]);
	await becomes('#small', 'paddingLeft', '6px');
	await becomes('#two', 'color', 'rgb(255, 120, 0)');
	await becomes('#react button', 'color', 'rgb(255, 120, 0)');
	await Promise.all(undo.map((step) => step()));
	await becomes('#small', 'paddingLeft', '5px');
	await becomes('#two', 'color', 'rgb(0, 200, 0)');
	await checkStyles(page);
	await keepsState();
});

it('updates `@apply` in a Sass module', async () => {
	const undo = await edit('card.module.scss', (s) => s.replace('underline', 'line-through'));
	await becomes('#small h2', 'textDecorationLine', 'line-through');
	await undo();
	await becomes('#small h2', 'textDecorationLine', 'underline');
	expect(updates).toEqual(['styles', 'styles']);
	await keepsState();
});

it('keeps the page when Sass has an error, until it is fixed', async () => {
	const undo = await edit('_tokens.scss', (s) => s.replace('$gap: 5px;', '$gap: ;'));
	await expect.poll(() => failures.length, { timeout: 5000 }).toBeGreaterThan(0);
	expect(failures.join('\n')).toContain('_tokens.scss');
	await checkStyles(page);
	await undo();
	const redo = await edit('site.scss', (s) => s.replace('rgb(9, 9, 9)', 'rgb(8, 8, 8)'));
	await becomes('#title', 'color', 'rgb(8, 8, 8)');
	await redo();
	await becomes('#title', 'color', 'rgb(9, 9, 9)');
	await keepsState();
});

it('reports a class that a module loses, and uses one that it gains', async () => {
	const named = (name: string) =>
		expect
			.poll(() => page.locator('#one-title').getAttribute('class'), { timeout: 5000 })
			.toContain(name);
	const undo = await edit('one.module.css', (s) => s.replace('.title', '.heading'));
	await expect.poll(() => failures.join('\n'), { timeout: 5000 }).toContain('title');
	const restore = await edit('One.xph', (s) => s.replace('styles.title', 'styles.heading'));
	await named('_heading_');
	await becomes('#one-title', 'color', 'rgb(0, 0, 100)');
	await restore();
	await undo();
	await named('_title_');
	await mounted(page);
	await checkStyles(page);
	expect(development!.problems).toEqual([]);
});

it('adds and removes the style tags of a component', async () => {
	const undo = await edit('One.xph', (s) => s + '\n<style>\n\tp { margin-top: 13px }\n</style>\n');
	await becomes('#one', 'marginTop', '13px');
	expect(await style(page, '#two', 'marginTop')).toBe('0px');
	await undo();
	await becomes('#one', 'marginTop', '0px');
	await mounted(page);
	await checkStyles(page);
	expect(development!.problems).toEqual([]);
});
