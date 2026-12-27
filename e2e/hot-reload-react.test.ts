import { expect, it } from 'vitest';
import {
	addsTailwindClass,
	button,
	edit,
	hasNoProblems,
	isKept,
	keepsNestedState,
	keepsSlots,
	page,
	startsOverWithHooks,
	updatesApply,
	updatesInPlace,
} from './hot-reload.js';

// These tests share the page, and run in order.
updatesInPlace('react', 'React', 'react/Counter.tsx');
startsOverWithHooks('react', 'React', 'react');
keepsNestedState('react', 'React', 'react/Counter.tsx');
keepsSlots('react', 'react/Dialog.tsx', 'useState(open)', 'useState(!open)');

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

addsTailwindClass('react', 'react/Counter.tsx');
updatesApply('react', 'react/counter.module.css', 'styles');
hasNoProblems();
