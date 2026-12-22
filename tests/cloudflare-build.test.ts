import { afterAll, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build, type Config } from '../packages/xph-cloudflare/src/build.js';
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

describe('documents', () => {
	it('puts assets into a page that renders a whole document', () => {
		expect(
			documentOf('<html><head><title>x</title></head><body><p>x</p></body></html>', '<S>', '<J>'),
		).toBe(
			'<!DOCTYPE html>\n<html><head><title>x</title><S></head><body><p>x</p><J></body></html>',
		);
		expect(documentOf('<!doctype html><HTML><BODY>x</BODY></HTML>', '<S>', '<J>')).toBe(
			'<!doctype html><HTML><head><S></head><BODY>x<J></BODY></HTML>',
		);
	});

	it('adds a head to a document with neither </head> nor <body>', () => {
		expect(documentOf('<html lang="en"><main>x</main></html>', '<S>', '<J>')).toBe(
			'<!DOCTYPE html>\n<html lang="en"><head><S></head><main>x</main></html><J>',
		);
	});

	it('wraps any other page', () => {
		expect(documentOf('<p>x</p>', '<S>', '<J>')).toContain('<S>\n</head>\n<body>\n<p>x</p>\n<J>');
	});
});
