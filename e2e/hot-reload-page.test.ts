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

it('updates a page that was opened just before a build', async () => {
	const late = await page.context().browser()!.newPage();
	try {
		// The page connects only after the update was sent.
		let connect = () => {};
		const built = new Promise<void>((done) => (connect = done));
		await late.route('**/events', async (route) => {
			await built;
			await route.continue();
		});
		await late.goto(page.url(), { waitUntil: 'commit' });
		await late.locator('#react button').waitFor();
		updates.length = 0;
		const undo = await edit('react/Counter.tsx', (source) => source.replaceAll('React', 'Edited'));
		await expect.poll(() => updates.length, { timeout: 5000 }).toBe(1);
		await expect
			.poll(() => page.locator('#react button').innerText(), { timeout: 5000 })
			.toContain('Edited');
		expect(await late.locator('#react button').innerText()).toContain('React');
		connect();
		await expect
			.poll(() => late.locator('#react button').innerText(), { timeout: 5000 })
			.toContain('Edited');
		await undo();
		await expect
			.poll(() => late.locator('#react button').innerText(), { timeout: 5000 })
			.toContain('React');
	} finally {
		await late.close();
	}
});
