import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build, type Config } from '../packages/xph-cloudflare/src/build.js';
import { rustMatcher } from '../packages/xph-cloudflare/src/rust.js';
import { documentOf } from '../packages/xph-cloudflare/src/runtime.js';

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
		expect(await readdir(join(root, 'dist/client'))).toEqual(['assets', 'robots.txt']);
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
