import { describe, expect, it } from 'vitest';
import { LanguageServer, build } from './fixtures/php.js';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { generatedFiles, rustLiteralLines } from '../packages/language-server/src/rust.js';
import { rustServerBlock } from '../packages/xph/src/rust/server-block.js';
import { extractServerScript, position } from '../packages/xph/src/source.js';

const PATH = [process.env.PATH, join(homedir(), '.cargo', 'bin'), '/opt/homebrew/opt/rustup/bin']
	.filter(Boolean)
	.join(delimiter);
const available = (command: string) =>
	spawnSync(command, ['--version'], { env: { ...process.env, PATH } }).status === 0;

const component = (server: string) => `---
export interface Props {
  title: string;
}
export interface Server {
  length: number;
}
---
<script is:server>
  ${server}
</script>
<p>{server.length}</p>
`;

describe.skipIf(!available('cargo') || !available('rust-analyzer'))('Rust language server', () => {
	it('answers and diagnoses Rust server blocks through rust-analyzer', async () => {
		const root = await mkdtemp(join(tmpdir(), 'xph-rust-lsp-'));
		const previousPath = process.env.PATH;
		process.env.PATH = PATH;
		const config = {
			target: 'rust' as const,
			root,
			srcDir: 'components',
			outDir: 'src/views',
			rust: { languageServer: { command: 'rust-analyzer' } },
		};
		const messages: any[] = [];
		const server = new LanguageServer((message) => messages.push(message), config);
		try {
			await mkdir(join(root, 'components'), { recursive: true });
			await mkdir(join(root, 'src'), { recursive: true });
			await writeFile(
				join(root, 'Cargo.toml'),
				`[package]\nname = "xph-rust-lsp"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(resolve('packages/xph-rust'))} }\n`,
			);
			await writeFile(join(root, 'src', 'main.rs'), 'mod views;\n\nfn main() {}\n');
			const file = join(root, 'components', 'Title.xph');
			await writeFile(file, component('Server { length: props.title.len() as f64 }'));
			const built = await build(config);
			expect(built.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

			// The edited block is analyzed, not the one on disk.
			const text = component(
				'let incomplete = Server {};\n  Server { length: props.title.chars().count() as f64 }',
			);
			const uri = pathToFileURL(file).href;
			await server.handle({
				id: 1,
				method: 'initialize',
				params: { rootUri: pathToFileURL(root).href },
			});
			await server.handle({
				method: 'textDocument/didOpen',
				params: { textDocument: { uri, text, version: 1 } },
			});
			const at = text.indexOf('count()') + 2;
			let hover: any;
			await expect
				.poll(
					async () => {
						hover = await server.query('textDocument/hover', {
							textDocument: { uri },
							position: position(text, at),
						});
						return JSON.stringify(hover?.contents ?? '');
					},
					{ timeout: 150_000, interval: 2000 },
				)
				.toContain('fn count');
			expect(hover.range.start).toEqual(position(text, text.indexOf('count()')));
			// `props.title` is a field of the generated Props struct, which stands for the frontmatter's.
			const definition: any = await server.query('textDocument/definition', {
				textDocument: { uri },
				position: position(text, text.indexOf('title.chars') + 1),
			});
			expect(definition?.[0]).toMatchObject({
				uri,
				range: { start: position(text, text.indexOf('title: string')) },
			});

			await expect
				.poll(
					() =>
						messages.some(
							(message) =>
								message.method === 'textDocument/publishDiagnostics' &&
								message.params.uri === uri &&
								message.params.diagnostics.some(
									(d: any) =>
										d.source === 'rust' &&
										d.range.start.line === position(text, text.indexOf('Server {}')).line,
								),
						),
					{ timeout: 30_000 },
				)
				.toBe(true);
		} finally {
			await server.handle({ id: 2, method: 'shutdown', params: {} });
			process.env.PATH = previousPath;
			await rm(root, { recursive: true, force: true });
		}
	}, 200_000);
});

describe.skipIf(!available('cargo') || !available('rust-analyzer') || !available('rustfmt'))(
	'Rust server block formatting',
	() => {
		const format = async (rustfmt: string, blocks: string[]) => {
			const root = await mkdtemp(join(tmpdir(), 'xph-rust-format-'));
			const previousPath = process.env.PATH;
			process.env.PATH = PATH;
			const server = new LanguageServer(() => {}, {
				target: 'rust',
				root,
				srcDir: 'components',
				rust: { languageServer: { command: 'rust-analyzer' } },
			});
			try {
				await mkdir(join(root, 'components'), { recursive: true });
				await mkdir(join(root, 'src'), { recursive: true });
				await writeFile(
					join(root, 'Cargo.toml'),
					'[package]\nname = "app"\nversion = "0.0.0"\nedition = "2024"\n',
				);
				await writeFile(join(root, 'src', 'main.rs'), 'fn main() {}\n');
				await writeFile(join(root, 'rustfmt.toml'), rustfmt);
				const uri = pathToFileURL(join(root, 'components', 'Page.xph')).href;
				let version = 0;
				const run = async (code: string) => {
					const text = `<script is:server>${code}</script>\n<p>hi</p>\n`;
					server.documents.set(uri, { text, version: ++version });
					const edits: any = await server.query('textDocument/formatting', {
						textDocument: { uri },
						options: { tabSize: 2, insertSpaces: true },
					});
					return extractServerScript(edits[0]?.newText ?? text, rustServerBlock).blocks[0].code;
				};
				// Blocks are left alone until the crate is loaded.
				expect(await run('\n  let a=1;\n')).toBe('\n  let a=1;\n');
				await expect
					.poll(() => run('\n  let a=1;\n'), { timeout: 60_000, interval: 200 })
					.toBe('\n  let a = 1;\n');
				const results = [];
				for (const block of blocks) {
					const result = await run(block);
					// Formatting again changes nothing.
					expect(await run(result)).toBe(result);
					results.push(result);
				}
				return results;
			} finally {
				await server.handle({ id: 1, method: 'shutdown', params: {} });
				process.env.PATH = previousPath;
				await rm(root, { recursive: true, force: true });
			}
		};
		const long = 'x'.repeat(120);
		// rustfmt gives up on a chain with a string this long and keeps it as written.
		const kept = `\n  let a = props\n      .title\n        .replace("${long}", "");\n  a\n`;
		const literal =
			'\n  let s="first\nunindented\n      indented";\n  let r=r#"a "\n b"#;\n  /* a\n     b */\n  Server{ s,r }\n';

		it('formats through rust-analyzer, in the edition of the crate', async () => {
			const [chain, again, text, invalid, crlf, uneven, inline] = await format('', [
				'\n  if let Some(a)=b && let Some(c)=d { f() }\n  Server{ x:1 }\n',
				kept,
				literal,
				'\n  let = ;\n',
				'\r\n  let a=1;\r\n  Server{ a }\r\n',
				'\n  let a = 1;\nlet b = 2;\n',
				' Server{ x:1 } ',
			]);
			expect(chain).toBe(
				'\n  if let Some(a) = b\n    && let Some(c) = d\n  {\n    f()\n  }\n  Server { x: 1 }\n',
			);
			expect(again).toBe(kept);
			expect(text).toContain('let s = "first\nunindented\n      indented";\n');
			expect(text).toContain('let r = r#"a "\n b"#;\n');
			expect(text).toContain('\n  Server { s, r }\n');
			expect(invalid).toBe('\n  let = ;\n');
			expect(crlf).toBe('\r\n  let a = 1;\r\n  Server { a }\r\n');
			expect(uneven).toBe('\n  let a = 1;\n  let b = 2;\n');
			expect(inline).toBe(' Server { x: 1 } ');
		}, 90_000);

		it.each(['hard_tabs = true', 'tab_spaces = 2'])(
			'keeps the indentation of the component with rustfmt.toml: %s',
			async (rustfmt) => {
				const [nested, again] = await format(rustfmt, ['\n  if a { f() }\n  b\n', kept]);
				// The component's own indentation, whatever rustfmt's is.
				expect(nested).toBe('\n  if a {\n    f()\n  }\n  b\n');
				expect(again).toBe(kept);
			},
			90_000,
		);
	},
);

it('finds the lines inside Rust strings', () => {
	const code = `let q = '"'; // "\n/* " /* " */ " */\nlet a = "x\\"\ny"; let l: &'a str = br##"\n"#\n"##;\nend`;
	expect([...rustLiteralLines(code)]).toEqual([3, 4, 5]);
});

it('uses an editor-discovered rust-analyzer unless the project configures one', async () => {
	const fallback = { command: '/editor/rust-analyzer', args: [] };
	const initialize = async (config: ConstructorParameters<typeof LanguageServer>[1]) => {
		const server = new LanguageServer(() => {}, config);
		await server.handle({
			id: 1,
			method: 'initialize',
			params: { initializationOptions: { rustLanguageServerFallback: fallback } },
		});
		return server.config;
	};
	expect((await initialize({ target: 'rust' })).rust?.languageServer).toEqual(fallback);
	const own = { command: 'rust-analyzer' };
	expect(
		(await initialize({ target: 'rust', rust: { languageServer: own, serde: true } })).rust,
	).toEqual({ languageServer: own, serde: true });
});

describe.skipIf(!available('cargo'))('generated Rust modules', () => {
	it("finds them in cargo's build-dir when .cargo/config.toml moves it out of target", async () => {
		const root = await mkdtemp(join(tmpdir(), 'xph-rust-build-dir-'));
		const previousPath = process.env.PATH;
		process.env.PATH = PATH;
		try {
			const buildDir = join(root, 'cache');
			await mkdir(join(root, 'app', '.cargo'), { recursive: true });
			await mkdir(join(root, 'app', 'src'), { recursive: true });
			await writeFile(
				join(root, 'app', 'Cargo.toml'),
				'[package]\nname = "app"\nversion = "0.0.0"\nedition = "2024"\n',
			);
			await writeFile(join(root, 'app', 'src', 'main.rs'), 'fn main() {}\n');
			await writeFile(
				join(root, 'app', '.cargo', 'config.toml'),
				`[build]\nbuild-dir = ${JSON.stringify(buildDir)}\n`,
			);
			const out = join(buildDir, 'debug', 'build', 'app', '0123abcd', 'out', 'xph', 'views');
			await mkdir(out, { recursive: true });
			await writeFile(join(out, 'welcome.rs'), '');
			const files = await generatedFiles(join(root, 'app'), 'unused', 'welcome.rs');
			expect(files.map((file) => file.replace(/^\/private/, ''))).toContain(
				join(out, 'welcome.rs').replace(/^\/private/, ''),
			);
		} finally {
			process.env.PATH = previousPath;
			await rm(root, { recursive: true, force: true });
		}
	});
});
