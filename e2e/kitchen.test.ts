// Checks every card of examples/islands, served by its own server, in the installed Google Chrome.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import config from '../examples/islands/xph.config.js';
import { build, type Config } from '../packages/xph/src/index.js';

const root = resolve('examples/islands');
let server: ChildProcess | undefined;
let browser: Browser | undefined;
let page: Page;
let url: string;
const problems: string[] = [];

/** Cards that mount without scrolling or resizing, and what they show. */
const immediate: Record<string, string[]> = {
	react: ['React 7'],
	preact: ['Preact 7'],
	vue: ['Vue 7'],
	svelte: ['Svelte 7'],
	named: ['14'],
	async: ['awaited from the app entrypoint'],
	shared: ['Shared 0', 'Shared 0'],
	'react-slots': ['Open'],
	'preact-slots': ['Open'],
	'vue-slots': ['Open'],
	'svelte-slots': ['Open'],
	data: [
		'{"user":{"name":"Ann </script> \\"é\\" 😀","email":null},"tags":["a","b"],"none":[],"nested":{"on":true}}',
	],
	list: ['a', 'b'],
	load: ['load'],
	only: ['only'],
	idle: ['idle'],
	timeout: ['timeout'],
};
const failing = ['broken', 'invalid'];
/** In page order. */
const scrolled = ['visible', 'empty', 'hidden', 'nested', 'margin'];

beforeAll(async () => {
	const { diagnostics } = await build({ ...(config as Config), root });
	expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
	const child = spawn(process.execPath, ['server.ts'], {
		cwd: root,
		env: { ...process.env, PORT: '0' },
	});
	server = child;
	url = await new Promise((done, fail) => {
		let output = '';
		const read = (data: Buffer) => {
			output += data;
			const port = /http:\/\/localhost:(\d+)/.exec(output)?.[1];
			if (port) done(`http://127.0.0.1:${port}/`);
		};
		child.stdout.on('data', read);
		child.stderr.on('data', read);
		child.once('exit', () => fail(new Error(`The example's server stopped:\n${output}`)));
	});
	browser = await chromium.launch({ channel: 'chrome' });
	page = await browser.newPage({ viewport: { width: 800, height: 600 } });
	page.setDefaultTimeout(5000);
	page.on('pageerror', (error) => problems.push(String(error)));
	page.on('console', (message) => {
		if (message.type() === 'error') problems.push(message.text());
	});
	await page.goto(url);
}, 60_000);

afterAll(async () => {
	await browser?.close();
	server?.kill();
});

const status = (id: string, text: string) =>
	page.locator(`#${id} [data-status="${text}"]`).waitFor();
const shown = (id: string) => page.locator(`#${id} .island :is(button, output)`).allInnerTexts();
const statuses = () =>
	page
		.locator('[data-case]')
		.evaluateAll((cards) =>
			Object.fromEntries(
				cards.map((card) => [card.id, card.querySelector('[data-status]')!.textContent]),
			),
		);

// These tests share the page, and run in order.
it('mounts what should mount right away, and nothing else', async () => {
	for (const [id, text] of Object.entries(immediate)) {
		await status(id, 'mounted');
		expect(await shown(id), id).toEqual(text);
	}
	for (const id of failing) await status(id, 'failed');
	await page.waitForTimeout(200);
	// Also fails for a card that no test here knows.
	expect(await statuses()).toEqual({
		...Object.fromEntries(Object.keys(immediate).map((id) => [id, 'mounted'])),
		...Object.fromEntries(failing.map((id) => [id, 'failed'])),
		...Object.fromEntries(['media', ...scrolled].map((id) => [id, 'waiting'])),
	});
});

it('updates and styles every framework', async () => {
	for (const [id, name, color] of [
		['react', 'React', 'rgb(8, 126, 164)'],
		['preact', 'Preact'],
		['vue', 'Vue', 'rgb(24, 121, 78)'],
		['svelte', 'Svelte', 'rgb(194, 65, 12)'],
	]) {
		const button = page.locator(`#${id} button`);
		await button.click();
		await page.locator(`#${id} button:text-is("${name} 8")`).waitFor();
		if (color)
			expect(await button.evaluate((element) => getComputedStyle(element).color)).toBe(color);
	}
	await page.locator('#shared button').first().click();
	await page.locator('#shared button:text-is("Shared 1")').nth(1).waitFor();
});

it.each(['react', 'preact', 'vue', 'svelte'])(
	'places slots in %s, and keeps the state of islands in them while it renders again',
	async (id) => {
		const card = page.locator(`#${id}-slots .island`);
		const counter = card.locator('p button');
		expect(await card.innerText()).toBe('Open');
		await card.getByText('Open').click();
		expect(await card.locator('h4').innerText()).toBe('Hello Ann </script> "é" 😀');
		expect(await card.locator('small').innerText()).toBe('Note');
		await counter.click();
		await card.locator('button:text-is("Vue 8")').waitFor();
		await card.getByText('Wider').click();
		await card.getByText('Narrower').waitFor();
		expect(await counter.innerText()).toBe('Vue 8');
		// As in Astro, a slot that is taken away starts over.
		await card.getByText('Close').click();
		await card.getByText('Open').click();
		await card.locator('button:text-is("Vue 7")').waitFor();
		await card.getByText('Close').click();
	},
);

it('styles a template with a CSS module', async () => {
	const background = (id: string) =>
		page
			.locator(`#${id} [data-status]`)
			.evaluate((element) => getComputedStyle(element).backgroundColor);
	expect(await background('react')).toBe('rgb(201, 242, 213)');
	expect(await background('broken')).toBe('rgb(251, 208, 208)');
});

it('styles templates and every framework with Tailwind', async () => {
	const style = (selector: string, property: string) =>
		page
			.locator(selector)
			.first()
			.evaluate((e, name) => getComputedStyle(e).getPropertyValue(name), property);
	expect(await style('h1', 'font-size')).toBe('30px');
	for (const id of ['react', 'preact', 'vue', 'svelte']) {
		expect(await style(`#${id} button`, 'padding-left'), id).toBe('12px');
		expect(await style(`#${id} button`, 'border-top-left-radius'), id).toBe('6px');
	}
	// `@apply` in their own stylesheets.
	for (const id of ['react', 'vue', 'svelte'])
		expect(await style(`#${id} button`, 'font-weight'), id).toBe('600');
});

it('keeps undeclared data on the server', async () => {
	expect(await (await fetch(url)).text()).not.toContain('SECRET');
});

it('keeps the fallback of islands that fail', async () => {
	expect(await page.locator('#broken .island').innerText()).toBe('Fallback of a broken island');
	expect(await page.locator('#invalid .island').innerText()).toBe('Fallback of an invalid island');
	expect(problems.splice(0).sort()).toEqual([
		expect.stringMatching(/^\[xph\] Island react\/Broken\.tsx failed.*Broken on purpose/s),
		expect.stringMatching(/^\[xph\] Island vue\/Label\.vue failed.*rootMargin/s),
	]);
});

it('mounts the media island in a wide window', async () => {
	await page.setViewportSize({ width: 1100, height: 600 });
	await status('media', 'mounted');
	expect(await shown('media')).toEqual(['media']);
});

it('mounts each visible island only as it is reached', async () => {
	for (const [index, id] of scrolled.entries()) {
		// The last has a margin, and mounts while it is still 200px below the view.
		const below = id === 'margin' ? 200 : -300;
		await page.evaluate(
			([id, below]) => {
				const { top } = document.querySelector(`#${id} .island`)!.getBoundingClientRect();
				scrollBy(0, top - innerHeight - Number(below));
			},
			[id, below],
		);
		await status(id, 'mounted');
		expect(await shown(id)).toEqual([id]);
		const now = await statuses();
		for (const later of scrolled.slice(index + 1)) expect(now[later], later).toBe('waiting');
	}
	expect(
		await page.locator('#margin output').evaluate((e) => e.getBoundingClientRect().top),
	).toBeGreaterThan(600);
	expect(problems).toEqual([]);
});

// These have a page of their own.
it('keeps the state of islands that move, and unmounts removed ones', async () => {
	const page = await browser!.newPage();
	page.setDefaultTimeout(5000);
	try {
		await page.goto(url);
		const names = { react: 'React', preact: 'Preact', vue: 'Vue', svelte: 'Svelte' };
		for (const [id, name] of Object.entries(names)) {
			await page.locator(`#${id} button`).click();
			await page.locator(`#${id} button:text-is("${name} 8")`).waitFor();
		}
		const moved = await page.evaluateHandle((ids) => {
			const islands = ids.map((id) => document.querySelector(`#${id} xph-island`)!);
			const target = document.body.appendChild(document.createElement('div'));
			target.id = 'moved';
			target.append(...islands);
			return islands;
		}, Object.keys(names));
		for (const name of Object.values(names)) {
			await page.locator(`#moved button:text-is("${name} 8")`).click();
			await page.locator(`#moved button:text-is("${name} 9")`).waitFor();
		}
		await page.evaluate(() => document.getElementById('moved')!.remove());
		// Every framework empties the element that it unmounts from.
		await page.waitForFunction(
			(islands) => islands.every((island) => !island.querySelector('button')),
			moved,
		);
	} finally {
		await page.close();
	}
});

it('keeps the fallback and reports an error when a script cannot load', async () => {
	const page = await browser!.newPage({ viewport: { width: 1100, height: 600 } });
	page.setDefaultTimeout(5000);
	const logged: string[] = [];
	page.on('console', (message) => logged.push(message.text()));
	try {
		// Only what the page's scripts import up front loads, not the islands' own modules.
		const upFront = new Set<string>();
		await page.route('**/*.js', async (route) => {
			const url = route.request().url();
			if (!/\/entry-[^/]*$/.test(url) && !upFront.has(url)) return route.abort();
			const response = await route.fetch();
			for (const [, path] of (await response.text()).matchAll(
				/\b(?:from|import)\s*["']([^"']+)["']/g,
			))
				upFront.add(new URL(path, url).href);
			await route.fulfill({ response });
		});
		await page.goto(url);
		for (const id of ['react', 'preact', 'vue', 'svelte', 'media'])
			await page.locator(`#${id} [data-status="failed"]`).waitFor();
		expect(await page.locator('#media .island').innerText()).toBe('Make the window wider.');
		expect(logged.join('\n')).toMatch(
			/\[xph\] Island vue\/Label\.vue failed.*dynamically imported module/,
		);
	} finally {
		await page.close();
	}
});

it('tries again when a script cannot load at first', async () => {
	const page = await browser!.newPage({ viewport: { width: 1100, height: 600 } });
	page.setDefaultTimeout(5000);
	try {
		let isDown = true;
		let failed = 0;
		const upFront = new Set<string>();
		await page.route('**/*.js', async (route) => {
			const url = route.request().url();
			if (isDown && !/\/entry-[^/]*$/.test(url) && !upFront.has(url)) {
				failed++;
				return route.abort();
			}
			const response = await route.fetch();
			for (const [, path] of (await response.text()).matchAll(
				/\b(?:from|import)\s*["']([^"']+)["']/g,
			))
				upFront.add(new URL(path, url).href);
			await route.fulfill({ response });
		});
		await page.goto(url);
		for (let i = 0; i < 50 && !failed; i++) await page.waitForTimeout(10);
		isDown = false;
		expect(failed).toBeGreaterThan(0);
		for (const id of ['react', 'preact', 'vue', 'svelte', 'media'])
			await page.locator(`#${id} .island :is(button, output)`).first().waitFor();
	} finally {
		await page.close();
	}
});
