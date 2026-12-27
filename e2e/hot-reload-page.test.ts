import { expect, it } from 'vitest';
import { edit, isKept, page, problems, updates } from './hot-reload.js';

// These tests share the page, and run in order.
it('builds islands for development', async () => {
	const scripts = await page.evaluate(() =>
		performance.getEntriesByType('resource').map((entry) => entry.name),
	);
	const reactDom = scripts.find((name) => /\/dev-react-dom-/.test(name))!;
	expect(await (await fetch(reactDom)).text()).toContain('react-dom-client.development.js');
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
