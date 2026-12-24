// What e2e/styles should look like in the browser, whatever renders it.
import { expect } from 'vitest';
import type { Page } from 'playwright-core';
import preact from '../packages/xph-islands/src/preact.js';
import react from '../packages/xph-islands/src/react.js';
import svelte from '../packages/xph-islands/src/svelte.js';
import vue from '../packages/xph-islands/src/vue.js';

export const renderers = [
	react({ include: '**/react/*' }),
	preact({ include: '**/preact/*' }),
	vue(),
	svelte(),
];
export const islands = ['react', 'preact', 'vue', 'svelte'];
export const ink = 'rgb(10, 20, 30)';

/** Computed styles by selector. */
const expected: Record<string, Record<string, string>> = {
	// Imported .scss and .sass files are global.
	'.page': { borderTopWidth: '5px', borderTopColor: ink, borderLeftWidth: '3px' },
	'#title': { color: 'rgb(9, 9, 9)', animationName: 'none' },
	// Each module overrides what both compose, two files deep.
	'#one': { color: 'rgb(0, 0, 200)', fontWeight: '600', letterSpacing: '1px' },
	'#two': { color: 'rgb(0, 200, 0)', fontWeight: '600', letterSpacing: '1px' },
	// The same class and animation names in two modules.
	'#one-title': { color: 'rgb(0, 0, 100)', animationDuration: '1s' },
	'#two-title': { color: 'rgb(0, 100, 0)', animationDuration: '2s', fontSize: '8px' },
	// A Sass module: nesting, a partial, `@apply`, `:global`, and dynamic and conditional classes.
	'#small': { paddingLeft: '5px', fontSize: '11px' },
	'#large': { paddingLeft: '10px', fontSize: '22px' },
	'#small h2': { color: ink, textDecorationLine: 'underline' },
	'#small .raw': { color: 'rgb(3, 3, 3)' },
	// Scoped `<style lang>` blocks leave the same elements elsewhere alone.
	'#scoped b': { color: ink, paddingLeft: '5px' },
	'#scoped i': { color: 'rgb(4, 4, 4)' },
	'#merged': { color: 'rgb(7, 7, 7)', paddingLeft: '6px' },
	'#tag': { color: 'rgb(7, 7, 7)', paddingLeft: '0px' },
	'#tag-merged': { color: 'rgb(7, 7, 7)', paddingLeft: '6px' },
	// `:root` in a component is the page's, and <noscript> styles do not apply.
	'#outside': { paddingLeft: '0px', marginLeft: '7px', color: 'rgb(0, 0, 0)' },
	'#shadow b': { color: 'rgb(6, 6, 6)' },
	// Classes that a browser script and islands import.
	'#script-one': { color: 'rgb(0, 0, 200)', fontWeight: '600' },
	'#script-title': { color: 'rgb(0, 0, 100)', animationDuration: '1s' },
	'#script-card': { paddingLeft: '5px' },
	'#react button': { color: 'rgb(0, 200, 0)', fontWeight: '600', paddingLeft: '5px' },
	'#preact button': { color: 'rgb(0, 200, 0)', fontWeight: '600', paddingLeft: '5px' },
	'#vue button': { color: ink, fontWeight: '600', paddingLeft: '5px' },
	'#svelte button': { color: ink, fontWeight: '600', paddingLeft: '5px' },
};

export async function mounted(page: Page) {
	for (const id of islands) await page.locator(`#${id} button`).waitFor();
	await page.locator('#script-card').waitFor();
}

export const style = (page: Page, selector: string, property: string) =>
	page
		.locator(selector)
		.evaluate((element, name) => getComputedStyle(element)[name as 'color'], property);

/** The computed styles that differ from the expected ones, except those in `changes`. */
export async function checkStyles(page: Page, changes: typeof expected = {}) {
	const wanted = { ...expected };
	for (const [selector, styles] of Object.entries(changes))
		wanted[selector] = { ...wanted[selector], ...styles };
	const actual: typeof expected = {};
	for (const [selector, styles] of Object.entries(wanted)) {
		actual[selector] = {};
		for (const property of Object.keys(styles))
			actual[selector][property] = await style(page, selector, property);
	}
	expect(actual).toEqual(wanted);
}

/** What `one` and `two` animate to: their keyframes have the same name in the source. */
export const animatedTo = (page: Page, selector: string) =>
	page
		.locator(selector)
		.evaluate((element) =>
			element
				.getAnimations()
				.map((animation) => (animation.effect as KeyframeEffect).getKeyframes().at(-1)!.opacity),
		);
