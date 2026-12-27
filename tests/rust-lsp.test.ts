import { describe, expect, it } from 'vitest';
import { LanguageServer, build } from './fixtures/php.js';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { generatedFiles, rustLiteralLines } from '../packages/language-server/src/rust.js';
import { position } from '../packages/xph/src/source.js';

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
