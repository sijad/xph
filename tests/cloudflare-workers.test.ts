/**
 * Runs the cloudflare-js and cloudflare-rust templates in local `wrangler dev` and requests every
 * kind of route. Slow, and it downloads wrangler, so it runs only with XPH_CLOUDFLARE_E2E=1. The
 * Rust template needs the wasm32-unknown-unknown target; worker-build is installed by its build.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import {
	chmod,
	cp,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	symlink,
	writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const enabled = !!process.env.XPH_CLOUDFLARE_E2E;
const repo = resolve(import.meta.dirname, '..');
const roots: string[] = [];
const servers: ChildProcess[] = [];
afterAll(async () => {
	for (const server of servers) if (server.pid) process.kill(-server.pid, 'SIGTERM');
	await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function files(directory: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) out.push(...(await files(path)));
		else out.push(path);
	}
	return out;
}

/** The template as `xph init` creates it, using this repository's packages. */
async function fromTemplate(name: string): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), `xph-${name}-`));
	roots.push(root);
	await cp(join(repo, 'templates', name), root, { recursive: true });
	await rm(join(root, 'template.json'));
	for (const file of await files(root)) {
		const text = await readFile(file, 'utf8');
		await writeFile(
			file,
			text
				.replaceAll('{{name}}', 'xph-e2e')
				// This repository's runtime crate, which may be newer than the published one.
				.replace(
					/^xph = "[^"]*"$/m,
					`xph = { path = ${JSON.stringify(join(repo, 'packages/xph-rust'))} }`,
				),
		);
	}
	await writeFile(join(root, 'package.json'), '{ "private": true, "type": "module" }');
	await mkdir(join(root, 'node_modules/.bin'), { recursive: true });
	for (const pkg of ['xph', 'xph-cloudflare'])
		await symlink(join(repo, 'packages', pkg), join(root, 'node_modules', pkg));
	const cli = join(repo, 'packages/xph-cloudflare/dist/cli.js');
	await chmod(cli, 0o755);
	await symlink(cli, join(root, 'node_modules/.bin/xph-cloudflare'));
	return root;
}

async function dev(root: string, port: number): Promise<string> {
	const server = spawn(
		'npx',
		['--yes', 'wrangler@4', 'dev', '--port', String(port), '--ip', '127.0.0.1'],
		{
			cwd: root,
			detached: true,
			env: { ...process.env, PATH: `${join(homedir(), '.cargo/bin')}:${process.env.PATH}` },
		},
	);
	servers.push(server);
	let log = '';
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error('wrangler dev did not start:\n' + log)),
			540_000,
		);
		const read = (chunk: Buffer) => {
			log += chunk;
			if (log.includes('Ready on')) {
				clearTimeout(timer);
				resolve();
			}
		};
		server.stdout.on('data', read);
		server.stderr.on('data', read);
		server.on('exit', () => reject(new Error('wrangler dev exited:\n' + log)));
	});
	return `http://127.0.0.1:${port}`;
}

const status = async (url: string) => (await fetch(url, { redirect: 'manual' })).status;

describe.skipIf(!enabled).each([
	['cloudflare-js', 8791],
	['cloudflare-rust', 8792],
])('%s in wrangler dev', (template, port) => {
	it('serves every kind of route', async () => {
		const base = await dev(await fromTemplate(template), port);
		const home = await (await fetch(base + '/')).text();
		expect(home).toContain('<h1>xph on Cloudflare Workers</h1>');
		expect(home).toMatch(/<link rel="stylesheet" href="\/assets\/\w+\.css"><\/head>/);
		const post = await fetch(base + '/blog/hello-world/');
		expect(post.status).toBe(200);
		expect(await post.text()).toContain('<h1>Hello, world</h1>');
		expect(await status(base + '/blog/missing')).toBe(404);
		expect(await (await fetch(base + '/no/such/page')).text()).toContain('<h1>Not found</h1>');
		expect(await status(base + '/404')).toBe(404);
		expect(await status(base + '/favicon.svg')).toBe(200);
		expect(await status(base + '/blog/%FF')).toBe(400);
		const redirect = await fetch(base + '/blog//?a=1', { redirect: 'manual' });
		expect([redirect.status, redirect.headers.get('location')]).toEqual([301, '/blog/?a=1']);
	}, 600_000);
});
