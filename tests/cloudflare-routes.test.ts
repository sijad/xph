import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { scanRoutes, type Route } from '../packages/xph-cloudflare/src/routes.js';
import { rustMatcher } from '../packages/xph-cloudflare/src/rust.js';
import {
	decodePathname,
	matchRoute,
	trailingSlashRedirect,
	type RouteEntry,
} from '../packages/xph-cloudflare/src/runtime.js';

interface Request {
	path: string;
	route?: string | null;
	params?: Record<string, string>;
	redirect?: string;
	status?: number;
}
interface Suite {
	name: string;
	pages: string[];
	order: string[];
	requests: Request[];
}
const { suites } = JSON.parse(
	await readFile(new URL('./fixtures/cloudflare/routes.json', import.meta.url), 'utf8'),
) as { suites: Suite[] };

const roots: string[] = [];
afterAll(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

/** A project whose pages directory holds these (empty) files. */
async function project(pages: string[]) {
	const root = await mkdtemp(join(tmpdir(), 'xph-cf-routes-'));
	roots.push(root);
	for (const page of pages) {
		const file = join(root, 'src/pages', page);
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, '<p>page</p>');
	}
	return root;
}
const routesOf = async (pages: string[]) => {
	const root = await project(pages);
	return scanRoutes(join(root, 'src/pages'), join(root, 'src'), ['.ts', '.js']);
};

/** What the JavaScript router does with a path, in the shape of the cases. */
function resolveJS(routes: Route[], path: string): Omit<Request, 'path'> {
	const redirect = trailingSlashRedirect(path);
	if (redirect !== undefined) return { redirect };
	const decoded = decodePathname(path);
	if (decoded === undefined) return { status: 400 };
	const entries: RouteEntry[] = routes.map((route) => ({
		route: route.route,
		pattern: new RegExp(route.pattern),
		params: route.params.map((p) => [p.name, p.rest]),
		status: route.status,
		page: { id: route.id, render: async () => '' },
	}));
	const match = matchRoute(entries, decoded);
	if (!match) return { route: null };
	const params = Object.fromEntries(
		Object.entries(match.params).filter(([, value]) => value !== undefined),
	) as Record<string, string>;
	return { route: match.entry.route, params };
}

const expected = (request: Request): Omit<Request, 'path'> => {
	const { path, ...rest } = request;
	return path === undefined ? request : rest;
};

function hasRustc(): boolean {
	try {
		execFileSync('rustc', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

/** Compile the generated Rust matcher into a program that resolves each path it is given. */
async function rustResolver(
	routes: Route[],
): Promise<(paths: string[]) => Omit<Request, 'path'>[]> {
	const dir = await mkdtemp(join(tmpdir(), 'xph-cf-rust-'));
	roots.push(dir);
	const main = `#![allow(dead_code)]
mod router {
${rustMatcher(routes)}
}

fn json(s: &str) -> String {
    let mut out = String::from("\\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\\\\""),
            '\\\\' => out.push_str("\\\\\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn main() {
    let mut lines = Vec::new();
    for path in std::env::args().skip(1) {
        if let Some(location) = router::trailing_slash_redirect(&path) {
            lines.push(format!("{{\\"redirect\\":{}}}", json(&location)));
            continue;
        }
        let Some(decoded) = router::decode_pathname(&path) else {
            lines.push("{\\"status\\":400}".to_string());
            continue;
        };
        match router::match_route(&decoded) {
            None => lines.push("{\\"route\\":null}".to_string()),
            Some((index, values)) => {
                let route = &router::ROUTES[index];
                let params: Vec<String> = route
                    .params
                    .iter()
                    .zip(values)
                    .filter_map(|(name, value)| value.map(|value| format!("{}:{}", json(name), json(&value))))
                    .collect();
                lines.push(format!("{{\\"route\\":{},\\"params\\":{{{}}}}}", json(route.route), params.join(",")));
            }
        }
    }
    println!("[{}]", lines.join(","));
}
`;
	await writeFile(join(dir, 'main.rs'), main);
	execFileSync(
		'rustc',
		['--edition', '2021', '-O', '-o', join(dir, 'resolve'), join(dir, 'main.rs')],
		{
			stdio: 'pipe',
		},
	);
	return (paths) => JSON.parse(execFileSync(join(dir, 'resolve'), paths, { encoding: 'utf8' }));
}

describe.each(suites)('$name', (suite) => {
	it('orders routes as Astro does', async () => {
		const routes = await routesOf(suite.pages);
		expect(routes.map((route) => route.route)).toEqual(suite.order);
	});

	it('resolves paths in JavaScript', async () => {
		const routes = await routesOf(suite.pages);
		for (const request of suite.requests)
			expect({ path: request.path, ...resolveJS(routes, request.path) }).toEqual({
				path: request.path,
				...expected(request),
			});
	});

	it.skipIf(!hasRustc())(
		'resolves paths in Rust',
		async () => {
			const routes = await routesOf(suite.pages);
			const resolve = await rustResolver(routes);
			const results = resolve(suite.requests.map((request) => request.path));
			suite.requests.forEach((request, i) =>
				expect({ path: request.path, ...results[i] }).toEqual({
					path: request.path,
					...expected(request),
				}),
			);
		},
		60_000,
	);
});

describe('invalid routes', () => {
	const failure = async (pages: string[]) => {
		try {
			await routesOf(pages);
		} catch (e) {
			return (e as Error).message;
		}
		throw new Error('scanRoutes did not fail');
	};

	it('fails for two files with the same URL, which Astro only warns about', async () => {
		expect(await failure(['about.xph', 'about/index.xph'])).toContain(
			'pages/about/index.xph and pages/about.xph both serve /about',
		);
		expect(await failure(['blog/[a].xph', 'blog/[b].xph'])).toContain('both serve');
		expect(await failure(['[...a].xph', '[...b].xph'])).toContain('both serve');
	});

	it('allows the same shape with a different kind of parameter', async () => {
		const routes = await routesOf(['[a].xph', '[...b].xph']);
		expect(routes.map((route) => route.route)).toEqual(['/[a]', '/[...b]']);
	});

	it('makes endpoints of source files, but not of error pages', async () => {
		const routes = await routesOf([
			'a.xph',
			'b.ts',
			'c.js',
			'd.d.ts',
			'_e.ts',
			'f.css',
			'.g/h.ts',
			'i.server.xph',
			'j.xph.js',
		]);
		expect(routes.map(({ route, type }) => [route, type])).toEqual([
			['/a', 'page'],
			['/b', 'endpoint'],
			['/c', 'endpoint'],
		]);
		expect(await failure(['a.xph', 'a.ts'])).toContain('both serve /a');
		expect(await failure(['404.ts'])).toBe('pages/404.ts must be a page: 404.xph.');
	});

	it('rejects malformed names', async () => {
		expect(await failure(['[a][b].xph'])).toContain('parameters must be separated');
		expect(await failure(['[a.xph'])).toContain('brackets are unbalanced');
		expect(await failure(['x-[...rest].xph'])).toContain('rest parameter must be a whole segment');
		expect(await failure(['[a-b].xph'])).toContain('parameter name must match');
		expect(await failure(['[id]/[id].xph'])).toContain('the parameter id appears twice');
	});
});
