/**
 * Runs the cloudflare-js and cloudflare-rust templates in local `wrangler dev` and requests every
 * kind of route. Slow, and it downloads wrangler, so it runs only with XPH_CLOUDFLARE_E2E=1. The
 * Rust template needs Rust from rustup; its build installs worker-build.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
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
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const enabled = !!process.env.XPH_CLOUDFLARE_E2E;
const repo = resolve(import.meta.dirname, '..');
const roots: string[] = [];
const servers: ChildProcess[] = [];
afterAll(async () => {
	// One that failed has already exited, which must not keep the others running.
	for (const { pid, exitCode } of servers)
		if (pid && exitCode === null) process.kill(-pid, 'SIGTERM');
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

/** The template with the routes, middleware and Worker of `fixtures/cloudflare`. */
async function withFixtures(name: string): Promise<string> {
	const root = await fromTemplate(name);
	const fixture = name.slice('cloudflare-'.length);
	await cp(join(repo, 'tests/fixtures/cloudflare', fixture), root, { recursive: true });
	const worker = join(root, 'src/worker.rs');
	if (fixture === 'rust') {
		// Common crates, with the features they need to run on Workers.
		const manifest = join(root, 'Cargo.toml');
		await writeFile(
			manifest,
			(await readFile(manifest, 'utf8')).replace(
				'worker = "0.9"',
				`worker = { version = "0.9", features = ["http"] }
anyhow = "1"
axum = { version = "0.8", default-features = false, features = ["json"] }
chrono = { version = "0.4", default-features = false, features = ["alloc"] }
tower-service = "0.3"
uuid = "1"`,
			),
		);
		await writeFile(
			worker,
			(await readFile(worker, 'utf8')) +
				'\n#[event(scheduled)]\nasync fn scheduled(event: worker::ScheduledEvent, _env: Env, _ctx: worker::ScheduleContext) {\n    worker::console_log!("scheduled {}", event.cron());\n}\n',
		);
	} else await promisify(execFile)('npx', ['--yes', 'wrangler@4', 'types'], { cwd: root });
	return root;
}

async function dev(root: string, port: number): Promise<string> {
	const server = spawn(
		'npx',
		['--yes', 'wrangler@4', 'dev', '--port', String(port), '--ip', '127.0.0.1'],
		{
			cwd: root,
			detached: true,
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
		const base = await dev(await withFixtures(template), port);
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

		const get = async (path: string, init: RequestInit = {}) => {
			const response = await fetch(base + path, { redirect: 'manual', ...init });
			const { status, headers } = response;
			return { status, headers, body: await response.text() };
		};
		// Endpoints, with what the request sent and what middleware added.
		const headers = { cookie: 'a=b; user=J%C3%B6', 'x-test': 'yes' };
		const echo = await get('/api/echo?q=a+b%26', { headers });
		expect(JSON.parse(echo.body)).toEqual({ q: 'a b&', user: 'Jö', cookie: 'b', header: 'yes' });
		expect(echo.headers.get('x-middleware')).toBe('200');
		expect(await get('/api/echo', { method: 'POST', body: 'sent' })).toMatchObject({
			status: 201,
			body: 'sent',
		});
		const head = await get('/api/echo', { method: 'HEAD' });
		expect([head.status, head.body]).toEqual([200, '']);
		const put = await get('/api/echo', { method: 'PUT' });
		expect([put.status, put.headers.get('allow')]).toEqual([405, 'GET, HEAD, POST']);
		expect((await get('/api/other', { method: 'DELETE' })).body).toBe('DELETE other');
		expect(JSON.parse((await get('/.well-known/app.json')).body)).toEqual({ app: true });
		expect((await get('/.well-known/app.json/')).status).toBe(404);
		const missing = await get('/api/echo?missing');
		expect(missing.status).toBe(404);
		expect(missing.body).toContain('<h1>Not found</h1>');

		// Destructured, re-exported and generic handlers.
		expect((await get('/api/shared')).body).toBe('got');
		expect((await get('/api/shared', { method: 'POST' })).body).toBe('posted');
		const shared = await get('/api/shared', { method: 'DELETE' });
		expect([shared.status, shared.headers.get('allow')]).toEqual([405, 'GET, HEAD, POST']);

		// Pages.
		const post405 = await get('/', { method: 'POST' });
		expect([post405.status, post405.headers.get('allow')]).toEqual([405, 'GET, HEAD']);
		expect((await get('/no/such/page', { method: 'POST' })).status).toBe(404);
		const page = await get('/request?q=1', { headers });
		expect(page.status).toBe(203);
		expect(page.body).toContain('<p>1:Jö</p>');
		expect(page.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
		expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
		const old = await get('/old');
		expect([old.status, old.headers.get('location')]).toEqual([301, '/new?a=1']);
		const bounce = await get('/bounce');
		expect([bounce.status, bounce.headers.get('x-bounce'), bounce.body]).toEqual([
			401,
			'1',
			'bounce',
		]);
		const first = await get('/first');
		expect([first.status, first.headers.get('location')]).toEqual([302, '/login']);
		const fail = await get('/fail');
		// An error page has the headers that middleware set, not those of the page that failed.
		expect([fail.headers.get('x-before'), fail.headers.get('x-failed')]).toEqual(['yes', null]);
		expect(fail.headers.getSetCookie()).toEqual(['before=1', 'seen=1']);
		expect(fail.status).toBe(500);
		expect(fail.body).toContain('500: Render failed for component pages/fail.xph');

		// Requests answered at the same time keep their own context.
		const waits = [300, 100, 200, 0];
		const pages = await Promise.all(waits.map((ms) => get(`/request?wait=${ms}&q=${ms}`)));
		pages.forEach(({ body }, i) => expect(body).toContain(`<p>${waits[i]}:</p>`));

		// Middleware that answers by itself.
		const login = await get('/private');
		expect([login.status, login.headers.get('location')]).toEqual([302, '/login']);
		expect((await get('/hidden')).body).toContain('<h1>Not found</h1>');
		const broken = await get('/broken');
		expect(broken.status).toBe(500);
		expect(broken.body).toContain('500: Internal server error');

		// Every spelling of a path gets the same checks.
		for (const path of ['/admin', '/admin/', '/%61dmin', '/%2561dmin', '/%25%36%31dmin'])
			expect([path, (await get(path)).status]).toEqual([path, 403]);
		for (const path of ['/réservé', '/r%C3%A9serv%C3%A9/', '/r%25C3%25A9serv%25C3%25A9'])
			expect([path, (await get(path)).status]).toEqual([path, 403]);
		expect((await get('/x/%252e%252e/admin')).status).toBe(400);
		expect((await get('/%75sers/jo')).status).toBe(401);
		expect((await get('/users/jo', { headers })).body).toContain('user jo');

		// Forms of other sites.
		const form = (path: string, more: Record<string, string>) =>
			get(path, {
				method: 'POST',
				body: 'a=1',
				headers: { 'content-type': 'application/x-www-form-urlencoded', ...more },
			});
		expect((await form('/api/echo', { origin: 'https://evil.test' })).status).toBe(403);
		expect((await form('/api/echo', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
		expect((await form('/api/echo', { origin: base })).status).toBe(201);
		expect((await form('/api/callback', { origin: 'https://evil.test' })).body).toBe('called back');

		// Headers: cookies stay apart, and middleware can change those of a fetched response.
		expect(page.headers.getSetCookie()).toEqual(['before=1', 'a=1', 'b=2', 'seen=1']);
		expect(page.headers.get('x-before')).toBe('yes');
		const proxied = await get('/api/proxy');
		expect([proxied.status, proxied.headers.get('x-middleware')]).toEqual([200, '200']);
		expect(proxied.body).toContain('<svg');
		const [stylesheet] = /\/assets\/\w+\.css/.exec(home)!;
		expect((await get(stylesheet)).headers.get('cache-control')).toBe(
			'public, max-age=31536000, immutable',
		);

		if (template === 'cloudflare-rust') {
			// Handlers with the error types and responses of other crates.
			expect((await get('/api/anyhow?id=7')).body).toBe(
				'00000000-0000-0000-0000-000000000007 1970-01-01T00:00:00+00:00',
			);
			expect((await get('/api/anyhow?id=10')).status).toBe(404);
			expect((await get('/api/anyhow?id=x')).status).toBe(500);
			const user = await get('/axum/users/4');
			expect([user.status, user.body, user.headers.get('content-type')]).toEqual([
				200,
				'5',
				'application/json',
			]);
			expect((await get('/axum/echo', { method: 'POST', body: 'sent' })).body).toBe('sent');
			expect((await get('/axum/echo')).status).toBe(405);
		}

		// Work that continues after the response, with the context of its request.
		for (const q of ['1', '2'])
			expect((await get('/api/background?q=' + q, { method: 'POST' })).status).toBe(202);
		expect((await get('/api/background')).body).toBe('[]');
		await vi.waitFor(async () => expect((await get('/api/background')).body).toBe('["1","2"]'), {
			timeout: 5000,
			interval: 100,
		});

		expect((await get('/cdn-cgi/handler/scheduled?cron=*+*+*+*+*')).body).toBe('ok');
	}, 600_000);
});
