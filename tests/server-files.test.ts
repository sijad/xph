import { afterAll, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, check, createBuilder, renderComponent } from '../packages/xph/src/index.js';
import type { Target } from '../packages/xph/src/index.js';
import { build as themeBuild } from '../packages/xph-wordpress/src/build.js';
import { LanguageServer } from '../packages/language-server/src/index.js';

process.env.PATH = [
	process.env.PATH,
	join(homedir(), '.cargo', 'bin'),
	'/opt/homebrew/opt/rustup/bin',
].join(delimiter);
const runs = (command: string, ...args: string[]) => spawnSync(command, args).status === 0;

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await rm(root, { recursive: true, force: true });
});
async function project(files: Record<string, string>) {
	const root = await mkdtemp(join(tmpdir(), 'xph-server-files-'));
	roots.push(root);
	for (const [name, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, name)), { recursive: true });
		await writeFile(join(root, name), content);
	}
	return root;
}

const own = `---
export interface Props { name: string }
export interface Server { greeting: string }
---
<p>{server.greeting}</p>`;
const shared = `---
export interface Server { upper(text: string): string }
---
`;
const page = `---
import Own from './Own.xph';
import Text from './Text.server.xph';
---
<Own name="Ada" /><Text>{({ upper }) => <b>{upper('hi')}</b>}</Text>`;

/** The server code of both components in each language, and a syntax error on its third line. */
const languages: Record<
	Target,
	{
		available: boolean;
		extension: string;
		own: string;
		shared: string;
		broken: string;
		files?: Record<string, string>;
	}
> = {
	js: {
		available: true,
		extension: 'js',
		own: "const hello = 'Hello ';\nreturn { greeting: hello + props.name };\n",
		shared: 'return { upper: (text) => text.toUpperCase() };\n',
		broken: '\n\nreturn { greeting: 1 };\n',
	},
	php: {
		available: runs('php', '--version'),
		extension: 'php',
		own: "<?php\n\nreturn ['greeting' => 'Hello ' . $props['name']];\n",
		shared: "<?php\nreturn ['upper' => fn (string $text) => strtoupper($text)];\n",
		broken: '<?php\n\nreturn [;\n',
	},
	go: {
		available: runs('go', 'version'),
		extension: 'go',
		own: '//go:build ignore\n\nreturn Server{Greeting: "Hello " + props.Name}\n',
		shared:
			'//go:build ignore\n\nimport "strings"\n\nreturn Server{Upper: func(text string) string { return strings.ToUpper(text) }}\n',
		broken: '//go:build ignore\n\nreturn Server{Greeting: )\n',
		files: {
			'go.mod': `module app\n\ngo 1.24\n\nrequire github.com/sijad/xph/packages/xph-go v0.0.0\n\nreplace github.com/sijad/xph/packages/xph-go => ${JSON.stringify(resolve('packages/xph-go'))}\n`,
		},
	},
	rust: {
		available: runs('cargo', '--version'),
		extension: 'rs',
		own: 'Server { greeting: format!("Hello {}", props.name) }\n',
		shared: 'Server { upper: |text: &str| text.to_uppercase() }\n',
		broken: '\n\nlet = 1;\n',
		files: {
			'Cargo.toml': `[package]\nname = "app"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(resolve('packages/xph-rust'))} }\n`,
			'src/lib.rs': '',
		},
	},
};

describe.each(Object.keys(languages) as Target[])('server code in a file, in %s', (target) => {
	const language = languages[target];
	const { available, extension, files } = language;
	const ownFile = `components/Own.xph.${extension}`;
	const config = (root: string) => ({ root, target, srcDir: 'components' });

	it.runIf(available)('runs like a server block', { timeout: 300_000 }, async () => {
		const root = await project({
			...files,
			'components/Page.xph': page,
			'components/Own.xph': own,
			[ownFile]: language.own,
			'components/Text.server.xph': shared,
			[`components/Text.server.xph.${extension}`]: language.shared,
		});
		const result = await renderComponent(config(root), 'Page', {});
		expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		expect(result.html?.trim()).toBe('<p>Hello Ada</p><b>HI</b>');
	});

	it.runIf(available)('reports errors in the file', async () => {
		const root = await project({
			...files,
			'components/Own.xph': own,
			[ownFile]: language.broken,
		});
		const reported = await check(config(root), { files: [join(root, 'components/Own.xph')] });
		const errors = reported.filter((d) => d.severity === 'error');
		expect(errors.length).toBeGreaterThan(0);
		const [{ filename, start }] = errors;
		expect(filename).toBe(join(root, ownFile));
		expect(language.broken.slice(0, start).split('\n').length).toBe(3);
	});

	it('needs exactly one source of server code', async () => {
		const root = await project({ 'components/Own.xph': own });
		const messages = async () =>
			(await build(config(root), { write: false, check: false })).diagnostics.map((d) => d.message);
		expect(await messages()).toEqual([
			`A Server contract requires a <script is:server> block or Own.xph.${extension} that returns it.`,
		]);
		await writeFile(
			join(root, 'components/Own.xph'),
			own +
				`<script is:server>${language.own.replace(/^<\?php|^\/\/go:build ignore/, '')}</script>`,
		);
		expect(await messages()).toEqual([]);
		await writeFile(join(root, ownFile), language.own);
		expect(await messages()).toEqual([
			`This server block and Own.xph.${extension} both hold server code. Keep one.`,
		]);
	});

	it('rebuilds when the file changes', async () => {
		const root = await project({ 'components/Own.xph': own, [ownFile]: language.own });
		const rebuild = createBuilder(config(root));
		const options = { write: false, check: false } as const;
		const first = await rebuild(options);
		expect(first.inputs).toContain(join(root, ownFile));
		expect((await rebuild(options)).compiled).toBe(0);
		await writeFile(join(root, ownFile), language.own.replace('Hello', 'Bye'));
		const second = await rebuild(options);
		expect(second.compiled).toBe(1);
		expect(second.build).not.toBe(first.build);
	});
});

it('wants a build constraint in Go files, which other Go tools would read', async () => {
	const root = await project({
		'src/Own.xph': own,
		'src/Own.xph.go': 'return Server{Greeting: ""}\n',
	});
	const { diagnostics } = await build({ root, target: 'go' }, { write: false, check: false });
	expect(diagnostics).toEqual([
		expect.objectContaining({
			filename: join(root, 'src/Own.xph.go'),
			start: 0,
			message: expect.stringContaining('must start with `//go:build ignore`'),
		}),
	]);
});

it('points generated code at the file', async () => {
	const root = await project({
		'src/ui/Own.xph': own,
		'src/ui/Own.xph.go': languages.go.own,
		'src/ui/Own.xph.js': languages.js.own,
	});
	await build({ root, target: 'go', outDir: 'views' }, { check: false });
	expect(await readFile(join(root, 'views/ui_own.xph.go'), 'utf8')).toContain(
		'//line ../src/ui/Own.xph.go:2:1\n',
	);
	await build({ root, target: 'js', outDir: 'out' }, { check: false });
	const map = JSON.parse(await readFile(join(root, 'out/components/ui/Own.js.map'), 'utf8'));
	expect(map.sources).toEqual(['../../../src/ui/Own.xph.js']);
});

it('is left out of WordPress themes', async () => {
	const root = await project({
		'src/theme/index.xph': own.replace('name: string', 'name?: string'),
		'src/theme/index.xph.php': "<?php\nreturn ['greeting' => 'Hi'];\n",
	});
	const { diagnostics } = await themeBuild({ root });
	expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
	expect(await readdir(join(root, 'dist'))).not.toContain('index.xph.php');
});

it('shows errors in the file in the editor', async () => {
	const root = await project({
		'src/Own.xph': own,
		'src/Own.xph.go': 'return Server{Greeting: ""}\n',
	});
	const sent: any[] = [];
	const server = new LanguageServer((message) => sent.push(message), { root, target: 'go' });
	const uri = pathToFileURL(join(root, 'src/Own.xph')).href;
	const published = (of: string) =>
		sent.filter(({ params }) => params?.uri === of && params.diagnostics).at(-1)?.params
			.diagnostics;
	await server.handle({
		method: 'textDocument/didOpen',
		params: { textDocument: { uri, text: own, version: 1 } },
	});
	await vi.waitFor(() => expect(published(uri)).toEqual([]), 20_000);
	expect(published(uri + '.go')).toEqual([
		expect.objectContaining({ message: expect.stringContaining('//go:build ignore') }),
	]);
	await server.handle({ method: 'textDocument/didClose', params: { textDocument: { uri } } });
	expect(published(uri + '.go')).toEqual([]);
});
