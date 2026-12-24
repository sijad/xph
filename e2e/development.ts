// A copy of a project in development, as with `xph dev`, open in the installed Google Chrome.
import { expect } from 'vitest';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { dev, inside } from '../packages/xph-dev/src/index.js';
import {
	createBuilder,
	updateOf,
	type BuildResult,
	type Config,
} from '../packages/xph/src/index.js';

export const example = resolve('examples/islands');

/** Copy a project to a temporary directory, with the packages of examples/islands and Sass. */
export async function copyProject(from: string): Promise<string> {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-e2e-')));
	await cp(from, root, {
		recursive: true,
		filter: (file) => !['node_modules', 'dist'].includes(basename(file)),
	});
	const packages = join(root, 'node_modules');
	await mkdir(join(packages, '@tailwindcss'), { recursive: true });
	for (const name of [
		'@tailwindcss/postcss',
		'preact',
		'react',
		'react-dom',
		'svelte',
		'tailwindcss',
		'vue',
	])
		await symlink(join(example, 'node_modules', name), join(packages, name), 'junction');
	await symlink(resolve('node_modules/sass'), join(packages, 'sass'), 'junction');
	return root;
}

async function freePort(): Promise<number> {
	const probe = createServer();
	await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
	const { port } = probe.address() as AddressInfo;
	await new Promise((done) => probe.close(done));
	return port;
}

export interface Development {
	root: string;
	page: Page;
	/** How the page took each build after the first. */
	updates: string[];
	/** Messages of failed builds. */
	failures: string[];
	/** Uncaught errors in the page. */
	problems: string[];
	/** Change a file of the components directory; the result undoes it. */
	edit(file: string, change: (source: string) => string): Promise<() => Promise<void>>;
	/** Whether the page has not reloaded since it was opened, or since `keep`. */
	isKept(): Promise<boolean>;
	keep(): Promise<void>;
	close(): Promise<void>;
}

/** Develop a copy of a project, which its server.ts or that of examples/islands serves. */
export async function develop(from: string, config: Config): Promise<Development> {
	const closing: (() => unknown)[] = [];
	const close = async () => {
		for (const step of closing.splice(0).reverse()) await step();
	};
	try {
		const root = await copyProject(from);
		closing.push(() => rm(root, { recursive: true, force: true }));
		if (from !== example) await cp(join(example, 'server.ts'), join(root, 'server.ts'));
		const updates: string[] = [];
		const failures: string[] = [];
		const problems: string[] = [];
		const rebuild = createBuilder({ ...config, root });
		let previous: BuildResult | undefined;
		// As `xph dev` does.
		const development = await dev({
			root,
			paths: [join(root, 'components')],
			ignore: (file) => inside(join(root, 'dist'), file),
			logger: { info() {}, warn() {}, error() {}, dim: String, bold: String },
			onError: (message) => void failures.push(message),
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
		closing.push(() => development.close());
		expect(failures).toEqual([]);
		const port = await freePort();
		const server = spawn(process.execPath, ['--watch', 'server.ts'], {
			cwd: root,
			env: { ...process.env, PORT: String(port) },
			stdio: 'ignore',
		});
		closing.push(() => server.kill());
		const url = `http://127.0.0.1:${port}/`;
		for (let i = 0; i < 100 && !(await fetch(url).catch(() => undefined)); i++)
			await new Promise((done) => setTimeout(done, 100));
		const browser: Browser = await chromium.launch({ channel: 'chrome' });
		closing.push(() => browser.close());
		const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
		page.setDefaultTimeout(5000);
		page.on('pageerror', (error) => problems.push(String(error)));
		await page.goto(url);
		return {
			root,
			page,
			updates,
			failures,
			problems,
			async edit(file, change) {
				const path = join(root, 'components', file);
				const source = await readFile(path, 'utf8');
				const next = change(source);
				expect(next).not.toBe(source);
				await writeFile(path, next);
				return () => writeFile(path, source);
			},
			isKept: () => page.evaluate(() => 'kept' in window),
			// Gone after a reload.
			keep: () => page.evaluate(() => void Object.assign(window, { kept: true })),
			close,
		};
	} catch (error) {
		await close();
		throw error;
	}
}
