import { describe, expect, it, vi } from 'vitest';
import { LanguageServer, build } from './fixtures/php.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkServerBlocks } from '../packages/language-server/src/check.js';
import { Connection } from '../packages/language-server/src/connection.js';
import { goLiteralLines, goOverlay } from '../packages/language-server/src/go.js';
import { goServerBlock } from '../packages/xph/src/go/server-block.js';
import { extractServerScript, position } from '../packages/xph/src/source.js';

const hasGo = spawnSync('go', ['version']).status === 0;
const gopath = hasGo ? execFileSync('go', ['env', 'GOPATH'], { encoding: 'utf8' }).trim() : '';
const PATH = [process.env.PATH, ...gopath.split(delimiter).map((dir) => join(dir, 'bin'))]
	.filter(Boolean)
	.join(delimiter);
const hasGopls =
	hasGo && spawnSync('gopls', ['version'], { env: { ...process.env, PATH } }).status === 0;

const component = (server: string) => `---
export interface Props {
  title: string;
}
export interface Server {
  length: number;
}
---
<script is:server>
  import "strings"

  ${server}
</script>
<p>{server.length}</p>
`;

const first = 'return Server{Length: float64(strings.Count(props.Title, "a"))}';

async function project() {
	const root = await mkdtemp(join(tmpdir(), 'xph-go-lsp-'));
	const config = {
		target: 'go' as const,
		root,
		srcDir: 'components',
		outDir: 'views',
		go: { languageServer: { command: 'gopls' } },
	};
	await mkdir(join(root, 'components'), { recursive: true });
	await writeFile(
		join(root, 'go.mod'),
		`module app\n\ngo 1.24\n\nrequire github.com/sijad/xph/packages/xph-go v0.0.0\n\nreplace github.com/sijad/xph/packages/xph-go => ${JSON.stringify(resolve('packages/xph-go'))}\n`,
	);
	await writeFile(
		join(root, 'main.go'),
		'package main\n\nimport _ "app/views"\n\nfunc main() {}\n',
	);
	const file = join(root, 'components', 'Title.xph');
	await writeFile(file, component(first));
	const built = await build(config);
	expect(built.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
	return { root, config, file };
}

describe.skipIf(!hasGo)('Go overlays', () => {
	it('splice the edited block into the generated file and list its imports', async () => {
		const { root, file } = await project();
		try {
			const generated = await readFile(join(root, 'views', 'title.xph.go'), 'utf8');
			const block =
				'\n  import (\n\t"fmt"\n\t"strings"\n)\n\n  return Server{Length: float64(len(fmt.Sprint(strings.ToUpper(props.Title))))}\n';
			const overlay = goOverlay(generated, block)!;
			expect(overlay.code).toContain('//line ');
			expect(overlay.code).toMatch(/^import \(\n\txph "[^"]+"\n\t"strings"\n\t"fmt"\n\)$/m);
			// The code after the imports maps to the block verbatim.
			const code = block.slice(overlay.offset);
			expect(code.trimStart().startsWith('return Server')).toBe(true);
			expect(overlay.code.slice(overlay.start + overlay.offset, overlay.start + block.length)).toBe(
				code,
			);
			await writeFile(join(root, 'views', 'title.xph.go'), overlay.code);
			const vetted = spawnSync('go', ['vet', './...'], {
				cwd: root,
				encoding: 'utf8',
				env: { ...process.env, GOWORK: 'off', GOFLAGS: '-mod=mod', GOTOOLCHAIN: 'local' },
			});
			expect(vetted.stderr).toBe('');
			void file;
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}, 120_000);
});

describe.skipIf(!hasGopls)('Go language server', () => {
	it('answers and diagnoses Go server blocks through gopls', async () => {
		const previousPath = process.env.PATH;
		process.env.PATH = PATH;
		const { root, config, file } = await project();
		const messages: any[] = [];
		const server = new LanguageServer((message) => messages.push(message), config);
		try {
			// The edited block is analyzed, not the one on disk.
			const text = component(`incomplete := Server{Missing: 1}\n  ${first}`);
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
			const at = text.indexOf('Count(') + 2;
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
					{ timeout: 120_000, interval: 2000 },
				)
				.toContain('func strings.Count');
			expect(hover.range.start).toEqual(position(text, text.indexOf('Count(')));
			// `props.Title` is a field of the generated props struct, which stands for the frontmatter's.
			const definition: any = await server.query('textDocument/definition', {
				textDocument: { uri },
				position: position(text, text.indexOf('Title, "a"') + 1),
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
										d.source === 'go' &&
										d.range.start.line === position(text, text.indexOf('incomplete')).line,
								),
						),
					{ timeout: 60_000 },
				)
				.toBe(true);
		} finally {
			await server.handle({ id: 2, method: 'shutdown', params: {} });
			process.env.PATH = previousPath;
			await rm(root, { recursive: true, force: true });
		}
	}, 200_000);

	it('asks gopls for diagnostics in `xph check`, or waits for those it publishes', async () => {
		const previousPath = process.env.PATH;
		process.env.PATH = PATH;
		const { root, config, file } = await project();
		const request = vi.spyOn(Connection.prototype, 'request');
		try {
			await writeFile(file, component('return Server{Length: strings.ToUpper(props.Title)}'));
			await writeFile(join(root, 'components', 'Other.xph'), component(first));
			const { components } = await build(config);
			const check = async (initializationOptions?: Record<string, unknown>) => {
				request.mockClear();
				const languageServer = { command: 'gopls', initializationOptions };
				const diagnostics = await checkServerBlocks(
					{ ...config, go: { languageServer } },
					components,
				);
				const asked = request.mock.calls.some(([method]) => method === 'textDocument/diagnostic');
				return { asked, diagnostics };
			};
			const { asked, diagnostics } = await check();
			expect(asked).toBe(true);
			expect(diagnostics).toEqual([
				expect.objectContaining({
					filename: file,
					severity: 'error',
					message: expect.stringContaining('cannot use strings.ToUpper'),
				}),
			]);
			// As with a gopls that does not know the setting.
			expect(await check({ pullDiagnostics: false })).toEqual({ asked: false, diagnostics });
		} finally {
			request.mockRestore();
			process.env.PATH = previousPath;
			await rm(root, { recursive: true, force: true });
		}
	}, 200_000);
});

describe.skipIf(!hasGopls)('Go server block formatting', () => {
	it('formats the imports and the code through gopls', async () => {
		const previousPath = process.env.PATH;
		process.env.PATH = PATH;
		const root = await mkdtemp(join(tmpdir(), 'xph-go-format-'));
		const server = new LanguageServer(() => {}, {
			target: 'go',
			root,
			srcDir: 'components',
			go: { languageServer: { command: 'gopls' } },
		});
		try {
			await writeFile(join(root, 'go.mod'), 'module app\n\ngo 1.24\n');
			await mkdir(join(root, 'components'));
			const uri = pathToFileURL(join(root, 'components', 'Page.xph')).href;
			let version = 0;
			const run = async (code: string) => {
				const text = `<script is:server>${code}</script>\n<p>hi</p>\n`;
				server.documents.set(uri, { text, version: ++version });
				const edits: any = await server.query('textDocument/formatting', {
					textDocument: { uri },
					options: { tabSize: 2, insertSpaces: true },
				});
				return extractServerScript(edits[0]?.newText ?? text, goServerBlock).blocks[0].code;
			};
			const cases = [
				[
					'\n  // Why\n  import (\n"strings"\n  "fmt"\n)\n  // Code\n  x:=1\n  if x==1 {\n  x=2\n }\n  return Server{X:x}\n',
					'\n  // Why\n  import (\n    "fmt"\n    "strings"\n  )\n\n  // Code\n  x := 1\n  if x == 1 {\n    x = 2\n  }\n  return Server{X: x}\n',
				],
				[
					'\n  import "fmt" // used\n  return Server{X:fmt.Sprint(1)}\n',
					'\n  import "fmt" // used\n\n  return Server{X: fmt.Sprint(1)}\n',
				],
				[
					'\n  x:=`a\n    b\nc`\nouter:\n  for { break outer }\n',
					'\n  x := `a\n    b\nc`\n  outer:\n  for {\n    break outer\n  }\n',
				],
				['\r\n  x:=1\r\n  return x\r\n', '\r\n  x := 1\r\n  return x\r\n'],
				['\n  x := 1\nreturn x\n', '\n  x := 1\n  return x\n'],
				['\n  x := := 1\n', '\n  x := := 1\n'],
				[' return Server{X:1} ', ' return Server{X: 1} '],
			];
			for (const [code, expected] of cases) {
				expect(await run(code)).toBe(expected);
				// Formatting again changes nothing.
				expect(await run(expected)).toBe(expected);
			}
			// The project's settings win over the editor's two spaces.
			await mkdir(join(root, 'node_modules'));
			await symlink(
				resolve('node_modules', 'prettier'),
				join(root, 'node_modules', 'prettier'),
				'dir',
			);
			await writeFile(join(root, '.prettierrc.json'), '{ "useTabs": true, "tabWidth": 2 }');
			const tabs = '\n\tif a {\n\t\tb()\n\t}\n\treturn c\n';
			expect(await run('\n  if a {\n  \tb()\n  }\n  return c\n')).toBe(tabs);
			expect(await run(tabs)).toBe(tabs);
		} finally {
			await server.handle({ id: 1, method: 'shutdown', params: {} });
			process.env.PATH = previousPath;
			await rm(root, { recursive: true, force: true });
		}
	}, 90_000);
});

it('finds the lines inside Go raw strings', () => {
	const code = 'q := \'`\' // `\n/* `\n*/ s := "`"\na := `x\n\ny`\nend';
	expect([...goLiteralLines(code)]).toEqual([4, 5]);
});

it('uses an editor-discovered gopls unless the project configures one', async () => {
	const fallback = { command: '/editor/gopls', args: [] };
	const initialize = async (config: ConstructorParameters<typeof LanguageServer>[1]) => {
		const server = new LanguageServer(() => {}, config);
		await server.handle({
			id: 1,
			method: 'initialize',
			params: { initializationOptions: { goLanguageServerFallback: fallback } },
		});
		return server.config;
	};
	expect((await initialize({ target: 'go' })).go?.languageServer).toEqual(fallback);
	const own = { command: 'gopls' };
	expect((await initialize({ target: 'go', go: { languageServer: own } })).go).toEqual({
		languageServer: own,
	});
});
