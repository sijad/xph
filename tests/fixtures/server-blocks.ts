// The same editor features in server blocks of every target, each with its real language server.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyEdits } from '../../packages/language-server/src/edits.js';
import { position } from '../../packages/xph/src/source.js';
import type { Config, Target } from '../../packages/xph/src/index.js';
import { build, LanguageServer } from './php.js';

const PATH = [
	process.env.PATH,
	join(homedir(), '.cargo', 'bin'),
	join(homedir(), 'go', 'bin'),
	'/opt/homebrew/opt/rustup/bin',
].join(delimiter);
export const env = { ...process.env, PATH };
export const runs = (command: string, ...args: string[]) =>
	spawnSync(command, args, { env }).status === 0;
/** Intelephense has no flag that exits. */
export const exists = (command: string) => runs('which', command);

export interface ServerBlockCase {
	target: Target;
	available: boolean;
	config: Partial<Config>;
	files: Record<string, string>;
	/** A block without problems, for the first build. */
	valid: string;
	/** A block that ends in `completed`, a name to import, at `|`. */
	completion: { block: string; label: RegExp; expected: string };
	/** A block that uses a name without its import, and the block after the quick fix for it. */
	missing: { block: string; at: string; title: RegExp; expected: string };
	/** The extraction of `1 + 2`; Intelephense needs a licence for it, and TypeScript has none. */
	extract?: { title: RegExp; expected: string };
	organize?: { block: string; expected: string };
	/** An error in `bad` that the server finds without a build. */
	error: { block: string; message: RegExp; at: string };
	/** A block that is only valid with `settings` of the server, and the files it uses. */
	settings?: { block: string; settings: Record<string, unknown>; files: Record<string, string> };
}

const component = (block: string, props = 'title: string') =>
	`---\nexport interface Props {\n  ${props};\n}\nexport interface Server {\n  length: number;\n}\n---\n<script is:server>\n${block}\n</script>\n<p>{server.length}</p>\n`;
/** Cargo may still be writing to the directory. */
export const remove = (root: string) =>
	rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
const blockOf = (text: string) =>
	text.slice(text.indexOf('<script is:server>\n') + 19, text.indexOf('\n</script>'));

export async function project(
	testCase: ServerBlockCase,
	block: string,
	built: boolean,
	extra: Record<string, string> = {},
) {
	const { target, config, files, valid } = testCase;
	const root = await mkdtemp(join(tmpdir(), `xph-parity-${target}-`));
	const full = { target, root, srcDir: 'components', ...config };
	const file = join(root, 'components', 'ui', 'Title.xph');
	for (const [name, content] of Object.entries({ ...files, ...extra })) {
		await mkdir(join(root, name, '..'), { recursive: true });
		await writeFile(join(root, name), content);
	}
	await mkdir(join(file, '..'), { recursive: true });
	if (built) {
		await writeFile(file, component(valid));
		const { diagnostics } = await build(full);
		expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
	}
	await writeFile(file, component(block));
	return { root, file, config: full };
}

export function testServerBlocks(testCase: ServerBlockCase) {
	const { target } = testCase;
	describe.skipIf(!testCase.available)(`${target} server blocks`, () => {
		it('complete, fix, refactor and navigate alike', async () => {
			const previousPath = process.env.PATH;
			process.env.PATH = PATH;
			// Only Rust needs a build, for cargo to have the module.
			const { root, file, config } = await project(testCase, testCase.valid, target === 'rust');
			const messages: any[] = [];
			const server = new LanguageServer((message) => messages.push(message), config);
			const uri = pathToFileURL(file).href;
			let version = 0;
			let text = '';
			const edit = async (next: string) => {
				text = next;
				version++;
				await server.handle(
					version === 1
						? { method: 'textDocument/didOpen', params: { textDocument: { uri, text, version } } }
						: {
								method: 'textDocument/didChange',
								params: { textDocument: { uri, version }, contentChanges: [{ text }] },
							},
				);
			};
			const actions = async (start: number, end: number, only?: string[]) =>
				((await server.query('textDocument/codeAction', {
					textDocument: { uri },
					range: { start: position(text, start), end: position(text, end) },
					context: { diagnostics: [], only },
				})) ?? []) as any[];
			const apply = (action: any) =>
				blockOf(applyEdits(text, action.edit.documentChanges[0].edits)!);
			const find = async (find: () => Promise<any>) => {
				let found: any;
				await expect
					.poll(async () => !!(found = await find()), { timeout: 120_000, interval: 500 })
					.toBe(true);
				return found;
			};
			try {
				await server.handle({
					id: 1,
					method: 'initialize',
					params: { rootUri: pathToFileURL(root).href },
				});

				const { completion } = testCase;
				const item = await find(async () => {
					// As when typing: a server may keep its answer for an unchanged document.
					await edit(component(completion.block.replace('|', '')) + '\n'.repeat(version % 2));
					const list: any = await server.query('textDocument/completion', {
						textDocument: { uri },
						position: position(
							text,
							text.indexOf('<script is:server>\n') + 19 + completion.block.indexOf('|'),
						),
					});
					return list?.items.find((item: any) => completion.label.test(item.label));
				});
				await server.handle({ id: 2, method: 'completionItem/resolve', params: item });
				const resolved = messages.find((m) => m.id === 2).result;
				const at = text.indexOf('<script is:server>\n') + 19 + completion.block.indexOf('|');
				const typed = /\w*$/.exec(text.slice(0, at))![0].length;
				const main = resolved.textEdit ?? {
					range: { start: position(text, at - typed), end: position(text, at) },
					newText: resolved.insertText ?? resolved.label,
				};
				expect(blockOf(applyEdits(text, [...(resolved.additionalTextEdits ?? []), main])!)).toBe(
					completion.expected,
				);

				const { missing } = testCase;
				await edit(component(missing.block));
				const fix = await find(async () => {
					const start = text.indexOf(missing.at) + 1;
					return (await actions(start, start)).find(
						(action) => action.kind === 'quickfix' && missing.title.test(action.title),
					);
				});
				expect(apply(fix)).toBe(missing.expected);

				if (testCase.extract) {
					const { title, expected } = testCase.extract;
					const statement = { go: 'x := 1 + 2\n  _ = x', rust: 'let x = 1 + 2;' }[target as string];
					await edit(component(`  ${statement ?? 'const x = 1 + 2;'}\n${testCase.valid}`));
					const refactoring = await find(async () => {
						const start = text.indexOf('1 + 2');
						return (await actions(start, start + 5, ['refactor'])).find((action) =>
							title.test(action.title),
						);
					});
					expect(apply(refactoring)).toContain(expected);
				}

				if (testCase.organize) {
					await edit(component(testCase.organize.block));
					const organize = await find(
						async () => (await actions(0, 0, ['source.organizeImports']))[0],
					);
					expect(organize.kind).toBe('source.organizeImports');
					expect(apply(organize)).toBe(testCase.organize.expected);
				}

				// An unsaved prop is known at once, and leads to the frontmatter.
				if (target !== 'php') {
					const read = { go: 'props.AddedName', rust: 'props.added_name' }[target as string];
					const use = read ?? 'props.addedName';
					await edit(
						component(`${testCase.valid.replace(/^/, `  ${use};\n`)}`, 'addedName: string'),
					);
					const [definition] = await find(() =>
						server.query('textDocument/definition', {
							textDocument: { uri },
							position: position(text, text.indexOf(use) + 8),
						}),
					);
					const start = text.indexOf('addedName');
					expect(definition).toEqual({
						uri,
						range: { start: position(text, start), end: position(text, start + 9) },
					});
				}
			} finally {
				await server.handle({ id: 99, method: 'shutdown' });
				process.env.PATH = previousPath;
				await remove(root);
			}
		}, 300_000);

		it('report their errors in `xph check`', async () => {
			const { block, message, at } = testCase.error;
			// The server loads the project once for both: one component has an error, the other none.
			const { root, file, config } = await project(testCase, block, target === 'rust', {
				'components/ui/Valid.xph': component(testCase.valid),
			});
			try {
				const { root: _root, ...options } = config;
				await writeFile(
					join(root, 'xph.config.ts'),
					`export default ${JSON.stringify(options)};\n`,
				);
				const check = (...args: string[]) => {
					const { stdout, stderr } = spawnSync(
						process.execPath,
						[resolve('packages/xph/dist/cli.js'), 'check', '--format=json', ...args],
						{ cwd: root, env, encoding: 'utf8' },
					);
					expect(stderr).toBe('');
					return JSON.parse(stdout);
				};
				const { ok, diagnostics } = check();
				const start = position(component(block), component(block).lastIndexOf(at));
				expect(diagnostics).toEqual([
					expect.objectContaining({
						file: 'components/ui/Title.xph',
						severity: 'error',
						line: start.line + 1,
						column: start.character + 1,
						message: expect.stringMatching(message),
					}),
				]);
				expect(ok).toBe(false);
				// xph checks JavaScript itself; the others need their server.
				expect(check('--no-lsp').ok).toBe(target !== 'js');
				// The test of the settings has a check without errors for the others.
				if (testCase.settings) return;
				await writeFile(file, component(testCase.valid));
				expect(check('--lsp')).toMatchObject({ ok: true, diagnostics: [] });
			} finally {
				await remove(root);
			}
		}, 300_000);
	});
}

/** Each check loads the project again, so a slow server's have a file of their own. */
export function testServerBlockSettings(testCase: ServerBlockCase) {
	const { target } = testCase;
	describe.skipIf(!testCase.available)(`${target} server blocks`, () => {
		it('are checked with the settings in xph.config.ts', async () => {
			const { block, settings, files } = testCase.settings!;
			const { root, config } = await project(testCase, block, target === 'rust', files);
			try {
				const { root: _root, ...options } = config;
				const check = async (extra: object) => {
					const { languageServer } = (options as any)[target];
					const own = { [target]: { languageServer: { ...languageServer, ...extra } } };
					await writeFile(
						join(root, 'xph.config.ts'),
						`export default ${JSON.stringify({ ...options, ...own })};\n`,
					);
					const { stdout } = spawnSync(
						process.execPath,
						[resolve('packages/xph/dist/cli.js'), 'check', '--lsp', '--format=json'],
						{ cwd: root, env, encoding: 'utf8' },
					);
					return JSON.parse(stdout);
				};
				expect((await check({})).ok).toBe(false);
				expect(await check({ settings })).toMatchObject({ ok: true, diagnostics: [] });
				// Intelephense takes none of its settings at initialization.
				if (target === 'php') return;
				const [initializationOptions] = Object.values(settings);
				expect(await check({ initializationOptions })).toMatchObject({
					ok: true,
					diagnostics: [],
				});
			} finally {
				await remove(root);
			}
		}, 300_000);
	});
}
