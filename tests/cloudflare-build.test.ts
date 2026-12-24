import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build, type Config } from '../packages/xph-cloudflare/src/build.js';
import { rustMatcher } from '../packages/xph-cloudflare/src/rust.js';
import {
	cookieOf,
	createWorker,
	documentOf,
	handle,
	isCrossSite,
	routePath,
	type MiddlewareHandler,
	type RouteEntry,
} from '../packages/xph-cloudflare/src/runtime.js';

const roots: string[] = [];
afterAll(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

async function project(files: Record<string, string>, target: 'js' | 'rust' = 'js') {
	const root = await mkdtemp(join(tmpdir(), 'xph-cf-build-'));
	roots.push(root);
	for (const [path, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, path)), { recursive: true });
		await writeFile(join(root, path), content);
	}
	const config: Config = {
		target,
		root,
		srcDir: 'src',
		outDir: target === 'js' ? 'dist/server' : 'src/views',
	};
	return { root, config };
}

const messages = (result: Awaited<ReturnType<typeof build>>) =>
	result.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message);

describe('props', () => {
	it('checks that the URL provides every required prop', async () => {
		const { config } = await project({
			'src/pages/blog/[slug].xph':
				'---\nexport interface Props { slug: string; title: string; note?: string }\n---\n<h1>{props.title}</h1>',
		});
		const result = await build(config, { write: false });
		expect(messages(result)).toEqual([
			'pages/blog/[slug].xph needs the prop title, which its URL does not provide.',
		]);
		expect(result.diagnostics[0].hint).toContain('Its URL provides slug');
	});

	it('requires rest parameters to be optional, and parameters to be strings', async () => {
		const { config } = await project({
			'src/pages/docs/[...path].xph':
				'---\nexport interface Props { path: string }\n---\n<p>{props.path}</p>',
			'src/pages/items/[id].xph':
				'---\nexport interface Props { id: number }\n---\n<p>{props.id}</p>',
			'src/pages/ok/[...path].xph':
				'---\nexport interface Props { path?: string }\n---\n<p>{props.path}</p>',
		});
		expect(messages(await build(config, { write: false }))).toEqual([
			'pages/docs/[...path].xph declares path as required, but it is undefined when the rest parameter matches no segments.',
			'pages/items/[id].xph declares id as another type than string, but route parameters are strings.',
		]);
	});

	it('lets the 500 page take the error', async () => {
		const { config } = await project({
			'src/pages/index.xph': '<p>home</p>',
			'src/pages/500.xph':
				'---\nexport interface Props { error?: string }\n---\n<p>{props.error}</p>',
		});
		expect(messages(await build(config, { write: false }))).toEqual([]);
	});

	it('reports invalid routes and unsupported targets', async () => {
		const { config } = await project({
			'src/pages/a.xph': '<p>a</p>',
			'src/pages/a/index.xph': '<p>a</p>',
		});
		expect(messages(await build(config, { write: false }))).toEqual([
			'pages/a/index.xph and pages/a.xph both serve /a. Remove or rename one of them.',
		]);
		await expect(build({ ...config, target: 'php' })).rejects.toThrow(
			"Cloudflare Workers run the js and rust targets, not 'php'",
		);
	});
});

describe('output', () => {
	it('writes worker.js and the static files for JavaScript', async () => {
		const { root, config } = await project({
			'public/robots.txt': 'User-agent: *',
			'src/components/Box.xph': '<div><slot /></div><style>div { color: red }</style>',
			'src/pages/index.xph': '---\nimport Box from "../components/Box.xph";\n---\n<Box>home</Box>',
			'src/pages/_draft.xph': '<p>draft</p>',
		});
		const result = await build(config);
		expect(messages(result)).toEqual([]);
		const worker = await readFile(join(root, 'dist/server/worker.js'), 'utf8');
		expect(worker).toContain(`import page0 from "./components/pages/index.js";`);
		expect(worker).not.toContain('_draft');
		expect(await readdir(join(root, 'dist/client'))).toEqual(['_headers', 'assets', 'robots.txt']);
		expect((await readdir(join(root, 'dist/client/assets')))[0]).toMatch(/\.css$/);
	});

	it('writes router.rs beside outDir for Rust', async () => {
		const { root, config } = await project(
			{
				'src/pages/index.xph': '<p>home</p>',
				'src/pages/blog/[slug].xph':
					'---\nexport interface Props { slug: string }\nexport interface Server { title: string }\n---\n<script is:server>\n  let _store = crate::router::env();\n  Server { title: props.slug.clone() }\n</script>\n<h1>{server.title}</h1>',
			},
			'rust',
		);
		const result = await build(config);
		expect(messages(result)).toEqual([]);
		const router = await readFile(join(root, 'src/router.rs'), 'utf8');
		expect(router).toContain('pub fn env() -> Env {');
		expect(router).toContain('pub fn not_found() -> ::xph::ServerError {');
		expect(router).toContain('crate::views::pages_blog__slug_::render(&props).await?');
		expect(router).toContain('Tok::Lit("/blog/"), Tok::Param, Tok::OptSlash');
	});

	it('gives a parameter and a rest parameter of the same name their own Rust modules', async () => {
		const { root, config } = await project(
			{
				'src/pages/docs/[slug].xph': '<p>one</p>',
				'src/pages/docs/[...slug].xph': '<p>all</p>',
			},
			'rust',
		);
		const result = await build(config);
		expect(messages(result)).toEqual([]);
		const router = await readFile(join(root, 'src/router.rs'), 'utf8');
		expect(router).toContain('crate::views::pages_docs__slug_::render');
		expect(router).toContain('crate::views::pages_docs___rest_slug_::render');
	});
});

function hasRustc(): boolean {
	try {
		execFileSync('rustc', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

/** Compiles the generated Rust helpers with a program and returns what it prints as lines. */
async function runRust(body: string, args: string[]): Promise<string[]> {
	const dir = await mkdtemp(join(tmpdir(), 'xph-cf-rust-'));
	roots.push(dir);
	await writeFile(
		join(dir, 'main.rs'),
		`#![allow(dead_code)]\nmod router {\n${rustMatcher([])}\n}\nfn main() {\n    for arg in std::env::args().skip(1) {\n        println!("{:?}", ${body});\n    }\n}\n`,
	);
	const program = join(dir, 'main');
	execFileSync('rustc', ['--edition', '2021', '-o', program, join(dir, 'main.rs')], {
		stdio: 'pipe',
	});
	const output = execFileSync(program, args, { encoding: 'utf8' });
	return output
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line) as string);
}

describe('documents', () => {
	const cases: [title: string, html: string, document: string][] = [
		[
			'puts assets into a page that renders a whole document',
			'<html><head><title>x</title></head><body><p>x</p></body></html>',
			'<!DOCTYPE html>\n<html><head><title>x</title><S></head><body><p>x</p><J></body></html>',
		],
		[
			'finds tags in any case and keeps a doctype',
			'<!doctype html><HTML><BODY>x</BODY></HTML>',
			'<!doctype html><HTML><head><S></head><BODY>x<J></BODY></HTML>',
		],
		[
			'adds a head to a document with neither </head> nor <body>',
			'<html lang="en"><main>x</main></html>',
			'<!DOCTYPE html>\n<html lang="en"><head><S></head><main>x</main></html><J>',
		],
		[
			'uses the first </head> and the last </body>, and no longer names',
			'<html><head></head ><body><headers></headers>é</body>ü</body\n></html>',
			'<!DOCTYPE html>\n<html><head><S></head ><body><headers></headers>é</body>ü<J></body\n></html>',
		],
		[
			'wraps any other page',
			'<htmlx>é</htmlx>',
			'<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<S>\n</head>\n<body>\n<htmlx>é</htmlx>\n<J>\n</body>\n</html>\n',
		],
	];

	it.each(cases)('%s', (_, html, document) => {
		expect(documentOf(html, '<S>', '<J>')).toBe(document);
	});

	it.skipIf(!hasRustc())(
		'does the same in Rust',
		async () => {
			const html = cases.map(([, input]) => input);
			expect(await runRust('router::document(arg, "<S>", "<J>")', html)).toEqual(
				cases.map(([, , document]) => document),
			);
		},
		60_000,
	);
});

describe('endpoints, middleware and handlers', () => {
	const page = { 'src/pages/index.xph': '<p>home</p>' };
	const tsconfig = {
		'tsconfig.json':
			'{ "compilerOptions": { "strict": true, "module": "nodenext", "lib": ["es2024", "dom"], "types": [] }, "include": ["src"] }',
		'package.json': '{ "type": "module" }',
	};

	it('puts them into worker.js', async () => {
		const { root, config } = await project({
			...page,
			'src/pages/api/[id].ts': 'export const GET = () => new Response("ok");',
			'src/middleware.ts': 'export const onRequest = (_: unknown, next: () => any) => next();',
			'src/handlers.ts': 'export class Counter {}\nexport default { scheduled() {} };',
		});
		expect(messages(await build(config))).toEqual([]);
		const worker = await readFile(join(root, 'dist/server/worker.js'), 'utf8');
		expect(worker).toContain('import * as endpoint0 from "../../src/pages/api/[id].ts";');
		expect(worker).toContain('import { onRequest } from "../../src/middleware.ts";');
		expect(worker).toContain('export * from "../../src/handlers.ts";');
		expect(worker).toContain('status: 200, endpoint: endpoint0 }');
	});

	it('type-checks them', async () => {
		const { config } = await project({
			...page,
			...tsconfig,
			'src/pages/text.ts': 'export const GET = () => "text";',
			'src/pages/own.ts':
				'const n: number = "one";\nexport function POST() { return new Response(String(n)); }',
			'src/pages/syntax.ts': 'export const GET = () => {',
			'src/pages/locals.ts':
				"import type {} from './index.js';\nexport const GET = (context: { cookie(name: string): string | undefined }) => new Response(context.cookie('a'));",
			'src/middleware.ts': 'export const onRequest = () => 1;',
			'src/handlers.ts': 'export default { fetch: () => new Response() };',
		});
		const result = await build(config, { write: false });
		const found = result.diagnostics.map((d) => [
			d.filename!.split('/src/')[1],
			d.message.split('\n')[0],
		]);
		expect(found).toContainEqual([
			'pages/text.ts',
			"GET: Type '() => string' is not assignable to type 'APIRoute'.",
		]);
		expect(found).toContainEqual([
			'pages/own.ts',
			"Type 'string' is not assignable to type 'number'.",
		]);
		expect(found).toContainEqual(['pages/syntax.ts', "'}' expected."]);
		expect(found).toContainEqual([
			'middleware.ts',
			"onRequest: Type '() => number' is not assignable to type 'MiddlewareHandler'.",
		]);
		expect(found).toContainEqual([
			'handlers.ts',
			'handlers.ts exports a fetch handler, but the router answers requests. Use an endpoint or src/middleware.ts.',
		]);
		const text = result.diagnostics.find((d) => d.filename!.endsWith('text.ts'))!;
		expect([text.start, text.end]).toEqual([13, 16]);
	});

	it('accepts plain JavaScript, with and without a tsconfig.json', async () => {
		const files = {
			...page,
			'src/pages/a.js': 'export const GET = (context) => new Response(context.url.pathname);',
			'src/middleware.js': 'export function onRequest(context, next) { return next(); }',
			'src/handlers.js': 'export default { scheduled() {} };',
		};
		for (const more of [{}, tsconfig]) {
			const { config } = await project({ ...files, ...more });
			expect(messages(await build(config, { write: false }))).toEqual([]);
		}
	});

	it.each(['js', 'rust'] as const)('requires handlers in %s', async (target) => {
		const files =
			target === 'js'
				? { 'src/pages/a.ts': 'export const get = 1;', 'src/middleware.ts': 'export {};' }
				: {
						'src/pages/a.rs': 'fn get() {}\n// pub async fn get()\n',
						'src/middleware.rs': 'pub fn on_request() {}',
					};
		const { config } = await project({ ...page, ...files }, target);
		const extension = target === 'js' ? 'ts' : 'rs';
		expect(messages(await build(config, { write: false }))).toEqual(
			target === 'js'
				? [`pages/a.${extension} exports no handler.`, 'middleware.ts does not export onRequest.']
				: [`pages/a.${extension} has no handler.`, 'middleware.rs has no on_request function.'],
		);
	});

	it('finds destructured handlers in JavaScript', async () => {
		const { config } = await project({
			...page,
			...tsconfig,
			'src/pages/auth.ts':
				'const make = () => ({ GET: () => new Response(), more: [() => new Response()] });\nexport const { GET, more: [POST] } = make();',
			'src/pages/wrong.ts': 'export const { GET } = { GET: () => 1 };',
		});
		expect(messages(await build(config, { write: false })).map((m) => m.split('\n')[0])).toEqual([
			"GET: Type '() => number' is not assignable to type 'APIRoute'.",
		]);
	});

	it.each(['ts', 'js'])('reports what a Worker cannot export from handlers.%s', async (ext) => {
		const check = async (code: string, more: Record<string, string> = {}) => {
			const file = 'src/handlers.' + ext;
			const { config } = await project({ ...page, ...tsconfig, ...more, [file]: code });
			return messages(await build(config, { write: false }));
		};
		const other = 'src/other.' + ext;
		const starts = (name: string) =>
			`handlers.${ext} exports ${name}, which stops the Worker from starting: a Worker can only export classes, functions and objects. Move it to another file and import it from there.`;
		expect(
			await check(
				"export const CRON = '0 0 * * *', LIMIT = 3;\nexport class Counter {}\nexport const list = [1];\nexport function f() {}\nexport default { scheduled() {} };",
			),
		).toEqual([starts('CRON'), starts('LIMIT')]);
		expect(
			(await check(`export * from './other.${ext}';`, { [other]: 'export const A = 1;' }))[0],
		).toContain('re-exports a value that stops the Worker from starting');
		expect(
			await check(`export * from './other.${ext}';`, { [other]: 'export class A {}' }),
		).toEqual([]);
		expect(await check('class A { scheduled() {} }\nexport default new A();')).toEqual([]);
		expect((await check('export default class { scheduled() {} }'))[0]).toContain(
			'exports a class as its default, whose handlers would never run.',
		);
	});

	it('finds handlers in Rust as rustc does', async () => {
		const find = async (source: string) => {
			const files = { ...page, 'src/pages/a.rs': source };
			const { root, config } = await project(files, 'rust');
			const result = await build(config);
			const router = await readFile(join(root, 'src/router.rs'), 'utf8').catch(() => '');
			const names = [...router.matchAll(/reply\(endpoint_0::(\w+)/g)].map(([, name]) => name);
			return [[...new Set(names)].join(), ...result.diagnostics.map((d) => d.severity)];
		};
		const get = 'pub async fn get(cx: Context) -> Result { Ok(()) }\n';
		expect(await find(get + 'pub use crate::shared::post;')).toEqual(['get,post']);
		expect(await find('pub use crate::{a::{get, send as post}, b::r#delete, put as _};')).toEqual([
			'get,post,delete',
		]);
		expect(
			await find(
				"pub(crate) async fn get<'a, T: From<&'a str>>() {}\n  pub(in crate::router) async fn put() {}",
			),
		).toEqual(['get,put']);
		expect(await find('pub fn get(cx: Context) -> impl Future<Output = Result> {}')).toEqual([
			'get',
		]);
		expect(
			await find(
				get +
					'/* /* */\npub async fn delete() {}\n*/\nconst A: &str = r#"\npub async fn put() {} "{"#;\nconst B: char = \'{\';\nmod inner {\npub async fn post() {}\n}\npub fn options() {}\nasync fn patch() {}\npub(self) async fn all() {}',
			),
		).toEqual(['get']);
		expect(await find(get + 'pub use crate::shared::*;')).toEqual(['get', 'warning']);
		expect(await find('pub use crate::shared::*;')).toEqual(['', 'error']);
		// A comment must not turn off the check of other sites' forms.
		const { root, config } = await project(
			{ ...page, 'src/pages/a.rs': get + '/*\npub const CHECK_ORIGIN: bool = false;\n*/' },
			'rust',
		);
		await build(config);
		expect(await readFile(join(root, 'src/router.rs'), 'utf8')).toContain(
			'const CROSS_SITE: &[usize] = &[];',
		);
	});

	it('puts them into router.rs', async () => {
		const { root, config } = await project(
			{
				...page,
				'src/pages/api/[id].rs':
					'pub async fn get(cx: Context) -> Result {}\npub async fn post(cx: Context) -> Result {}',
				'src/middleware.rs': 'pub async fn on_request(cx: Context, next: Next) -> Result {}',
			},
			'rust',
		);
		expect(messages(await build(config))).toEqual([]);
		const router = await readFile(join(root, 'src/router.rs'), 'utf8');
		expect(router).toContain('#[path = "pages/api/[id].rs"]\npub mod endpoint_0;');
		expect(router).toContain('"HEAD" => reply(endpoint_0::get(context.clone()).await),');
		expect(router).toContain('method_not_allowed("GET, HEAD, POST")');
		expect(router).toContain('reply(middleware::on_request(context.clone(), next).await)');
	});
});

describe('middleware', () => {
	const entry = (route: string, render: () => string, status = 200): RouteEntry => ({
		route,
		pattern: new RegExp(`^${route}$`),
		params: [],
		status,
		page: { id: route, render: async () => render() },
	});
	const answer = (path: string, routes: RouteEntry[], middleware: MiddlewareHandler) =>
		handle(
			{
				routes,
				middleware,
				renderer: () => ({
					render: (page) => page.render(),
					styles: () => '',
					scripts: () => '',
				}),
			},
			new Request('https://a.test' + path),
		);

	it('sets the status and headers of a page before next()', async () => {
		const middleware: MiddlewareHandler = ({ response }, next) => {
			response.status = 203;
			response.headers.set('x-frame-options', 'DENY');
			return next();
		};
		const routes = [entry('/a', () => 'a'), entry('/404', () => 'missing', 404)];
		for (const [path, status] of [
			['/a', 203],
			['/404', 404],
			['/none', 404],
		] as const) {
			const { status: actual, headers } = await answer(path, routes, middleware);
			expect([path, actual, headers.get('x-frame-options'), headers.get('content-type')]).toEqual([
				path,
				status,
				'DENY',
				'text/html; charset=utf-8',
			]);
		}
	});

	it('gets the decoded path', async () => {
		const seen: string[] = [];
		for (const path of ['/r%C3%A9serv%C3%A9', '/réservé', '/a%20b', '/%2561dmin'])
			await answer(path, [], (context, next) => {
				seen.push(context.path);
				return next();
			});
		expect(seen).toEqual(['/réservé', '/réservé', '/a b', '/admin']);
	});
});

describe('handlers of other events', () => {
	const router = { routes: [], renderer: () => ({}) as never };

	it('keeps the methods of a class instance, and what they use', () => {
		class Base {
			#runs = 0;
			scheduled() {
				return `${this.name()} ${++this.#runs}`;
			}
			queue() {
				return 'base';
			}
			name() {
				return 'base';
			}
		}
		class Handlers extends Base {
			email = () => this.name();
			override name() {
				return 'own';
			}
			override queue() {
				return super.queue() + ' and own';
			}
			fetch() {
				return 'not the router';
			}
		}
		const { scheduled, queue, email, fetch } = createWorker(router, new Handlers());
		expect([scheduled(), scheduled(), queue(), email()]).toEqual([
			'own 1',
			'own 2',
			'base and own',
			'own',
		]);
		expect(fetch(new Request('https://a.test/'))).toBeInstanceOf(Promise);
	});

	it('leaves a plain object as it is', () => {
		const scheduled = () => {};
		expect(Object.keys(createWorker(router, { scheduled }))).toEqual(['scheduled', 'fetch']);
		expect(createWorker(router, { scheduled }).scheduled).toBe(scheduled);
		expect(Object.keys(createWorker(router))).toEqual(['fetch']);
	});
});

describe('static files', () => {
	const page = { 'src/pages/index.xph': '<p>home</p>' };
	const rule =
		'/assets/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable\n';
	const headers = async (files: Record<string, string>) => {
		const { root, config } = await project({ ...page, ...files });
		await build(config);
		return readFile(join(root, 'dist/client/_headers'), 'utf8').catch(() => undefined);
	};

	it('caches the built assets, after the rules of public/_headers', async () => {
		expect(await headers({})).toBe(rule);
		expect(await headers({ 'public/_headers': '/*\n  X-A: 1' })).toBe(`/*\n  X-A: 1\n\n${rule}`);
	});

	it('leaves them alone when the project has its own rule or files there', async () => {
		const own = '/assets/*\r\n  Cache-Control: no-store\r\n';
		expect(await headers({ 'public/_headers': own })).toBe(own);
		expect(await headers({ 'public/assets/logo.svg': '<svg />' })).toBeUndefined();
	});
});

describe('security', () => {
	// Most cases come from Astro's tests of middleware bypasses and of its origin check.
	const paths: [path: string, routed: string | undefined][] = [
		['/admin', '/admin'],
		['/%61dmin', '/admin'],
		['/%2561dmin', '/admin'],
		['/%25%32%3561dmin', '/admin'],
		['/%252525252525252525252561dmin', undefined],
		['/users/%5Cadmin', '/users//admin'],
		['/a/%252e%252e/admin', undefined],
		['/a/%252E/admin', undefined],
		['/%25/%252e%252e/admin', undefined],
		['/a..b/...', '/a..b/...'],
		['/a%2Fb', '/a%2Fb'],
		['/files/%25%3F.pdf', '/files/%%3F.pdf'],
		['/data/%25', '/data/%'],
		['/%C0%AF', undefined],
	];
	const form = 'application/x-www-form-urlencoded';
	const self = 'https://a.test';
	const requests: [method: string, type: string, site: string, origin: string, cross: boolean][] = [
		['GET', form, 'cross-site', 'https://evil.test', false],
		['OPTIONS', form, 'cross-site', 'https://evil.test', false],
		['POST', form, '', 'https://evil.test', true],
		['DELETE', 'Text/Plain; charset=utf-8', '', 'https://evil.test', true],
		['POST', 'text/ping', '', 'https://evil.test', true],
		['POST', '', 'cross-site', '', true],
		['POST', form, 'same-site', self, true],
		['POST', form, 'same-origin', 'https://evil.test', false],
		['POST', form, 'none', '', false],
		['POST', form, '', self, false],
		['POST', form, '', 'http://a.test', true],
		['POST', form, '', 'https://a.test:8443', true],
		['POST', form, '', 'null', true],
		['POST', form, '', '', false],
		['POST', 'application/json', 'cross-site', 'https://evil.test', false],
	];

	it('gives middleware the path that routes are matched with', () => {
		for (const [path, routed] of paths) expect([path, routePath(path)]).toEqual([path, routed]);
	});

	it('recognizes forms of other sites', () => {
		for (const [method, type, site, origin, cross] of requests) {
			const headers = new Headers({ 'content-type': type, 'sec-fetch-site': site, origin });
			const request = { method, headers } as Request;
			expect([method, type, site, origin, isCrossSite(request, self)]).toEqual([
				method,
				type,
				site,
				origin,
				cross,
			]);
		}
	});

	it.skipIf(!hasRustc())(
		'does the same in Rust',
		async () => {
			const [routed, cross, origins] = await Promise.all([
				runRust(
					'router::route_path(&arg).unwrap_or("-".into())',
					paths.map(([path]) => path),
				),
				runRust(
					`{ let part: Vec<&str> = arg.split('|').collect(); let get = |i: usize| Some(part[i].to_string()); router::is_cross_site(part[0], get(1), get(2), get(3), "${self}").to_string() }`,
					requests.map((request) => request.slice(0, 4).join('|')),
				),
				runRust('router::origin(&arg)', ['https://a.test:8443/b?c', 'https://a.test?b']),
			]);
			expect(routed).toEqual(paths.map(([, path]) => path ?? '-'));
			expect(cross).toEqual(requests.map((request) => String(request[4])));
			expect(origins).toEqual(['https://a.test:8443', 'https://a.test']);
		},
		60_000,
	);
});

describe('reading requests', () => {
	const cookies = [
		'n=1',
		'a=b; n="two"; n=3',
		'n=J%C3%B6',
		'n=%',
		'n=%+f',
		'nn=1',
		'',
		'n=a=b',
		'n="',
	];
	const queries = [
		'?n=1',
		'?a=1&n=x+y%26&n=2',
		'?n',
		'?%6E=1',
		'?nn=1',
		'',
		'?n=%zz%C3%B6',
		'?&&n=%2B',
	];

	it('reads cookies', () => {
		expect(cookies.map((header) => cookieOf(header, 'n') ?? '-')).toEqual([
			'1',
			'two',
			'Jö',
			'%',
			'%+f',
			'-',
			'-',
			'a=b',
			'"',
		]);
	});

	it.skipIf(!hasRustc())(
		'does the same in Rust',
		async () => {
			const [cookie, query] = await Promise.all([
				runRust('router::cookie_value(&arg, "n").unwrap_or("-".into())', cookies),
				runRust('router::query_value(&arg, "n").unwrap_or("-".into())', queries),
			]);
			expect(cookie).toEqual(cookies.map((header) => cookieOf(header, 'n') ?? '-'));
			expect(query).toEqual(queries.map((text) => new URLSearchParams(text).get('n') ?? '-'));
		},
		60_000,
	);
});

describe('redirects in Rust', () => {
	it.skipIf(!hasRustc())(
		'keeps the query as URL.search does',
		async () => {
			const urls = ['', '?', '?a=1', '?a=1?b#c?d', '#c?d'].map((end) => 'https://x.test/a//' + end);
			expect(await runRust('router::search(&arg)', urls)).toEqual(
				urls.map((url) => new URL(url).search),
			);
		},
		60_000,
	);
});
