// The same editor features in server blocks of every target, each with its real language server.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyEdits } from '../packages/language-server/src/edits.js';
import { position } from '../packages/xph/src/source.js';
import type { Config } from '../packages/xph/src/index.js';
import { build, LanguageServer } from './fixtures/php.js';

const PATH = [
	process.env.PATH,
	join(homedir(), '.cargo', 'bin'),
	join(homedir(), 'go', 'bin'),
	'/opt/homebrew/opt/rustup/bin',
].join(delimiter);
const env = { ...process.env, PATH };
const runs = (command: string, ...args: string[]) => spawnSync(command, args, { env }).status === 0;
/** Intelephense has no flag that exits. */
const exists = (command: string) => runs('which', command);

interface Case {
	available: boolean;
	config: Partial<Config>;
	files: Record<string, string>;
	/** A block without problems, for the first build. */
	valid: string;
	/** A block that ends in `completed`, a name to import, at `|`. */
	completion: { block: string; label: RegExp; expected: string };
	/** A block that uses a name without its import, and the block after the quick fix for it. */
	missing: { block: string; at: string; title: RegExp; expected: string };
	/** The extraction of `1 + 2`; Intelephense needs a licence for it. */
	extract?: { title: RegExp; expected: string };
	organize?: { block: string; expected: string };
	/** An error in `bad` that the server finds without a build. */
	error: { block: string; message: RegExp; at: string };
	/** A block that is only valid with `settings` of the server, and the files it uses. */
	settings?: { block: string; settings: Record<string, unknown>; files: Record<string, string> };
}

const cases: Record<'go' | 'rust' | 'php' | 'js', Case> = {
	go: {
		available: runs('go', 'version') && runs('gopls', 'version'),
		config: { outDir: 'views', go: { languageServer: { command: 'gopls' } } },
		files: {
			'go.mod': `module app\n\ngo 1.24\n\nrequire github.com/sijad/xph/packages/xph-go v0.0.0\n\nreplace github.com/sijad/xph/packages/xph-go => ${JSON.stringify(resolve('packages/xph-go'))}\n`,
			'main.go': 'package main\n\nimport _ "app/views"\n\nfunc main() {}\n',
		},
		valid: '  return Server{Length: 1}',
		completion: {
			block: '  x := strings.ToUpp|\n  return Server{Length: float64(len(x))}',
			label: /^ToUpper$/,
			expected:
				'  import "strings"\n\n  x := strings.ToUpper(${1:})\n  return Server{Length: float64(len(x))}',
		},
		missing: {
			block:
				'  import "fmt"\n\n  fmt.Println()\n  return Server{Length: float64(strings.Count(props.Title, "a"))}',
			at: 'strings.',
			title: /Add import/,
			expected:
				'  import "fmt"\n  import "strings"\n\n  fmt.Println()\n  return Server{Length: float64(strings.Count(props.Title, "a"))}',
		},
		extract: { title: /Extract constant/, expected: '  const newConst = 1 + 2\n  x := newConst\n' },
		organize: {
			block:
				'  import (\n    "fmt"\n    "strings"\n  )\n\n  return Server{Length: float64(strings.Count(props.Title, "a"))}',
			expected:
				'  import (\n    "strings"\n  )\n\n  return Server{Length: float64(strings.Count(props.Title, "a"))}',
		},
		error: { block: '  return Server{Length: "a"}', message: /cannot use "a"/, at: '"a"' },
		settings: {
			block: '  import "app/lib"\n\n  return Server{Length: lib.Extra}',
			settings: { gopls: { buildFlags: ['-tags=extra'] } },
			files: {
				'lib/lib.go': 'package lib\n',
				'lib/extra.go': '//go:build extra\n\npackage lib\n\nconst Extra = 1.0\n',
			},
		},
	},
	rust: {
		available: runs('cargo', '--version') && runs('rust-analyzer', '--version'),
		config: { outDir: 'src/views', rust: { languageServer: { command: 'rust-analyzer' } } },
		files: {
			'Cargo.toml': `[package]\nname = "app"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(resolve('packages/xph-rust'))} }\n`,
			'src/main.rs': 'mod views;\n\nfn main() {}\n',
		},
		valid: '  Server { length: 1.0 }',
		completion: {
			block: '  let x = HashMa|;\n  Server { length: 1.0 }',
			label: /^HashMap\(use std::collections/,
			expected: '  use std::collections::HashMap;\n\n  let x = HashMap;\n  Server { length: 1.0 }',
		},
		missing: {
			block: '  let m: HashMap<String, String> = Default::default();\n  Server { length: 1.0 }',
			at: 'HashMap',
			title: /^Import `std::collections::HashMap`/,
			expected:
				'  use std::collections::HashMap;\n\n  let m: HashMap<String, String> = Default::default();\n  Server { length: 1.0 }',
		},
		extract: {
			title: /Extract into variable/,
			expected: '  let var_name = 1 + 2;\n  let x = var_name;\n',
		},
		error: { block: '  Server { length: "a" }', message: /expected f64/, at: '"a"' },
		settings: {
			block: '  Server { length: crate::extra() }',
			settings: { 'rust-analyzer': { cargo: { features: ['extra'] } } },
			files: {
				'Cargo.toml': `[package]\nname = "app"\nversion = "0.0.0"\nedition = "2024"\n\n[features]\nextra = []\n\n[dependencies]\nxph = { path = ${JSON.stringify(resolve('packages/xph-rust'))} }\n`,
				'src/main.rs':
					'mod views;\n\n#[cfg(feature = "extra")]\npub fn extra() -> f64 {\n    1.0\n}\n\n#[cfg(not(feature = "extra"))]\npub fn extra() -> bool {\n    true\n}\n\nfn main() {}\n',
			},
		},
	},
	php: {
		available: exists('intelephense'),
		config: { php: { languageServer: { command: 'intelephense', args: ['--stdio'] } } },
		files: {
			'lib/Shouter.php':
				'<?php\nnamespace App\\Lib;\n/** Shouts. */\nclass Shouter { public static function go(string $s): string { return $s; } }\n',
		},
		valid: "  return ['length' => 1];",
		completion: {
			block: "  $x = new Shoute|;\n  return ['length' => $x];",
			label: /^Shouter$/,
			expected: "  $x = new \\App\\Lib\\Shouter;\n  return ['length' => $x];",
		},
		missing: {
			block: "  $x = new Shouter();\n  return ['length' => $x];",
			at: 'Shouter',
			title: /Shouter/,
			expected: "  $x = new \\App\\Lib\\Shouter();\n  return ['length' => $x];",
		},
		error: {
			block: "  return ['length' => $missing];",
			message: /Undefined variable/,
			at: '$missing',
		},
		settings: {
			// Intelephense skips node_modules unless it is an include path.
			block: "  return ['length' => \\Shared\\size()];",
			settings: { intelephense: { environment: { includePaths: ['node_modules/shared'] } } },
			files: {
				'node_modules/shared/size.php':
					'<?php\nnamespace Shared;\nfunction size(): int { return 1; }\n',
			},
		},
	},
	js: {
		available: true,
		config: {},
		files: {
			'lib/shout.ts':
				'/** Shouts. */\nexport function shout(t: string) { return t; }\nexport const other = 1;\n',
		},
		valid: '  return { length: 1 };',
		completion: {
			block: '  const x = shou|;\n  return { length: x.length };',
			label: /^shout$/,
			expected:
				"  import { shout } from '../../lib/shout.ts';\n\n  const x = shout;\n  return { length: x.length };",
		},
		missing: {
			block:
				"  import { other } from '../../lib/shout.ts';\n\n  return { length: other + shout('a').length };",
			at: 'shout(',
			title: /import/,
			expected:
				"  import { other, shout } from '../../lib/shout.ts';\n\n  return { length: other + shout('a').length };",
		},
		extract: {
			title: /Extract to constant/,
			expected: '  const newLocal = 1 + 2;\n  const x = newLocal;\n',
		},
		organize: {
			block:
				"  import { shout, other } from '../../lib/shout.ts';\n\n  return { length: shout('a').length };",
			expected:
				"  import { shout } from '../../lib/shout.ts';\n\n  return { length: shout('a').length };",
		},
		error: { block: "  return { length: 'a' };", message: /not assignable/, at: 'length:' },
	},
};

const component = (block: string, props = 'title: string') =>
	`---\nexport interface Props {\n  ${props};\n}\nexport interface Server {\n  length: number;\n}\n---\n<script is:server>\n${block}\n</script>\n<p>{server.length}</p>\n`;
/** Cargo may still be writing to the directory. */
const remove = (root: string) =>
	rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
const blockOf = (text: string) =>
	text.slice(text.indexOf('<script is:server>\n') + 19, text.indexOf('\n</script>'));

async function project(
	target: keyof typeof cases,
	block: string,
	built: boolean,
	extra: Record<string, string> = {},
) {
	const { config, files, valid } = cases[target];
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

for (const [name, testCase] of Object.entries(cases)) {
	const target = name as keyof typeof cases;
	describe.skipIf(!testCase.available)(`${target} server blocks`, () => {
		it('complete, fix, refactor and navigate alike', async () => {
			const previousPath = process.env.PATH;
			process.env.PATH = PATH;
			// Only Rust needs a build, for cargo to have the module.
			const { root, file, config } = await project(target, testCase.valid, target === 'rust');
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
			const { root, file, config } = await project(target, block, target === 'rust');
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
				await writeFile(file, component(testCase.valid));
				expect(check('--lsp')).toMatchObject({ ok: true, diagnostics: [] });
			} finally {
				await remove(root);
			}
		}, 300_000);

		it.skipIf(!testCase.settings)(
			'are checked with the settings in xph.config.ts',
			async () => {
				const { block, settings, files } = testCase.settings!;
				const { root, config } = await project(target, block, target === 'rust', files);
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
			},
			300_000,
		);
	});
}

it('warns when the language server is missing or broken, or fails with --lsp', async () => {
	const { root } = await project('php', cases.php.valid, false);
	try {
		const check = async (config: object, path = env.PATH) => {
			await writeFile(join(root, 'xph.config.ts'), `export default ${JSON.stringify(config)};\n`);
			const run = (...args: string[]) => {
				const { stdout, status } = spawnSync(
					process.execPath,
					[resolve('packages/xph/dist/cli.js'), 'check', '--format=json', ...args],
					{ cwd: root, env: { ...env, PATH: path }, encoding: 'utf8' },
				);
				return { status, last: JSON.parse(stdout).diagnostics.at(-1) };
			};
			expect(run('--lsp')).toMatchObject({ status: 1, last: { severity: 'error' } });
			const { status, last } = run();
			expect({ status, severity: last.severity }).toEqual({ status: 0, severity: 'warning' });
			return last.message;
		};
		const base = { target: 'php', srcDir: 'components' };
		expect(await check(base, root)).toMatch(/none for PHP was found/);
		const languageServer = { command: '/missing/server' };
		expect(await check({ ...base, php: { languageServer } })).toMatch(/PHP language server: .*/);
	} finally {
		await remove(root);
	}
}, 30_000);
