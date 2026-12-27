import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import * as prettier from 'prettier';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { build } from './fixtures/php.js';
import {
	diagnosticRecords,
	explain,
	formatDiagnostics,
	init,
	inspectComponents,
	loadConfig,
	readDocs,
	renderComponent,
	scaffold,
	templateNames,
	updateAgents,
} from '../packages/xph/src/index.js';
import { formatNext, formatPlan } from '../packages/xph/src/init-output.js';
import { listTemplateFiles } from '../packages/xph/src/templates.js';
import { typeScriptType } from '../packages/xph/src/contracts.js';
import { cases, islandFiles, renderers, servers, shared, svg } from './fixtures/parity.js';
import { build as buildWordPress } from '../packages/xph-wordpress/src/build.js';

const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(files: Record<string, string>) {
	const root = await mkdtemp(join(tmpdir(), 'xph-agents-'));
	roots.push(root);
	for (const [name, source] of Object.entries(files)) {
		await mkdir(join(root, name, '..'), { recursive: true });
		await writeFile(join(root, name), source);
	}
	return root;
}

async function diagnose(source: string) {
	const root = await project({ 'src/A.xph': source });
	const result = await build({ root, srcDir: 'src' }, { write: false });
	return result.diagnostics.filter((d) => d.filename);
}

describe('diagnostic codes and hints', () => {
	it('explain Astro props habits', async () => {
		const diagnostics = await diagnose(
			'---\nconst { title } = Astro.props;\n---\n<h1>{title}</h1>\n<p>{Astro.props.title}</p>',
		);
		expect(diagnostics.map((d) => d.code)).toEqual([
			'frontmatter-destructuring',
			'TS2304',
			'TS2304',
		]);
		expect(diagnostics[0].hint).toContain('`props.name`');
		expect(diagnostics[2].message).toBe("Cannot find name 'Astro'.");
		expect(diagnostics[2].hint).toContain('no `Astro` global');
	});

	it('explain client directives, unimported components and unsupported calls', async () => {
		const diagnostics = await diagnose(
			'---\nexport interface Props { title: string }\n---\n<Counter client:load />\n<p>{props.title.toUpperCase()}</p>',
		);
		const byCode = Object.fromEntries(diagnostics.map((d) => [d.code, d]));
		expect(byCode['unsupported-directive'].hint).toContain('Only islands take');
		expect(byCode['TS2304'].hint).toContain("import Counter from './Counter.xph';");
		expect(byCode['unsupported-expression'].hint).toContain('<script is:server>');
		// The follow-on error at the unresolved component's tag is dropped.
		expect(byCode['dynamic-tag']).toBeUndefined();
	});

	it('name unsupported calls and suggest a rewrite for each', async () => {
		const diagnostics = await diagnose(
			"---\nexport interface Props { tags: string[] }\n---\n{props.tags.filter((t) => t).map((t) => <b>{t}</b>)}\n<p>{props.tags.join(', ')}</p>",
		);
		expect(diagnostics.map((d) => [d.code, d.message])).toEqual([
			['unsupported-expression', 'Unsupported call: .filter().'],
			['unsupported-expression', 'Unsupported call: .join().'],
		]);
		expect(diagnostics[0].hint).toContain('item.visible && <li>');
		expect(diagnostics[1].hint).toContain('index > 0 &&');
	});

	it('suggest code that compiles', async () => {
		const calls = [
			'props.items.filter((i) => i.visible).length',
			'props.items.slice(0, 1).length',
			'props.tags.join(",")',
			'props.items?.map((i) => <b>{i.name}</b>)',
			'props.tags.forEach((t) => t)',
			'String(props.count)',
		];
		let examples = 0;
		for (const call of calls) {
			const optional = call.includes('?.') ? '?' : '';
			const front = `---\ninterface Item { name: string; visible: boolean }\nexport interface Props { items${optional}: Item[]; tags: string[]; count: number }\n---\n`;
			const found = (await diagnose(`${front}<p>{${call}}</p>`)).find((d) =>
				d.message.startsWith('Unsupported call'),
			);
			expect(found, call).toBeDefined();
			for (const [, code] of found!.hint!.matchAll(/`(\{\(?props.*?\})`/g)) {
				examples++;
				// Examples render an item directly where the list holds strings.
				const source = front.replace('items?: Item[]', 'items?: string[]');
				const strings = /\{item\}/.test(code) && !optional;
				expect(
					await diagnose((strings ? source.replace(': Item[]', ': string[]') : source) + code),
					code,
				).toEqual([]);
			}
		}
		expect(examples).toBe(5);
	});

	it('print a hint that diagnostics share only once', () => {
		const d = { message: 'M.', severity: 'error', source: 'xph', start: 0, end: 1 } as const;
		expect(
			formatDiagnostics([
				{ ...d, hint: 'H' },
				{ ...d, hint: 'H' },
				{ ...d, hint: 'I' },
			]),
		).toEqual(['xph: M.\n  hint: H', 'xph: M.', 'xph: M.\n  hint: I']);
	});

	it('suggest adding an undeclared prop', async () => {
		const [d] = await diagnose(
			'---\nexport interface Props { title: string }\n---\n<p>{props.name}</p>',
		);
		expect(d).toMatchObject({ code: 'TS2339', hint: 'Add `name` to `export interface Props`.' });
	});

	it('keep a diagnostic it has no rule for unchanged apart from a generic code', () => {
		const d = {
			message: 'Something new.',
			severity: 'error',
			source: 'xph',
			start: 0,
			end: 1,
		} as const;
		expect(explain(d)).toEqual({ ...d, code: 'xph' });
		expect(explain({ ...d, source: 'php' })).toEqual({ ...d, source: 'php' });
	});

	it('report one-based positions relative to the working directory', async () => {
		const root = await project({ 'A.xph': 'ab\ncd' });
		const [record] = diagnosticRecords(
			[
				{
					message: "Cannot find name 'x'.",
					severity: 'error',
					source: 'typescript',
					code: 'TS2304',
					start: 4,
					end: 5,
					filename: join(root, 'A.xph'),
				},
			],
			root,
		);
		expect(record).toEqual({
			file: 'A.xph',
			line: 2,
			column: 2,
			endLine: 2,
			endColumn: 3,
			severity: 'error',
			source: 'typescript',
			code: 'TS2304',
			message: "Cannot find name 'x'.",
		});
	});
});

describe('xph CLI for agents', () => {
	const cli = resolve('packages/xph/dist/cli.js');

	it('checks chosen files and reports JSON', async () => {
		const root = await project({
			'xph.config.ts': "export default { target: 'php', srcDir: 'src', outDir: 'dist' };",
			'src/A.xph': '<p>{props.missing}</p>',
			'src/B.xph': '<p>{other}</p>',
		});
		const run = spawnSync(process.execPath, [cli, 'check', 'src/B.xph', '--format=json'], {
			cwd: root,
			encoding: 'utf8',
		});
		expect(run.status).toBe(1);
		const report = JSON.parse(run.stdout);
		expect(report).toMatchObject({ ok: false, errors: 1, warnings: 0 });
		expect(report.diagnostics).toEqual([
			expect.objectContaining({ file: 'src/B.xph', line: 1, column: 5, code: 'TS2304' }),
		]);
	});

	it('reports a missing config as JSON', async () => {
		const root = await project({});
		const run = spawnSync(process.execPath, [cli, 'check', '--format=json'], {
			cwd: root,
			encoding: 'utf8',
		});
		expect(run.status).toBe(1);
		expect(JSON.parse(run.stdout).diagnostics[0].message).toContain('No config found');
	});

	it('prints packaged docs', () => {
		const docs = execFileSync(process.execPath, [cli, 'docs'], { encoding: 'utf8' });
		expect(docs).toContain('## Differences from Astro');
		expect(readDocs('all')).toContain('# Rust target');
		expect(() => readDocs('qqq')).toThrow('Topics: reference, start, php, rust, go, js, all.');
	});

	it('finds documentation sections', () => {
		expect(readDocs('reference/lists')).toMatch(/^### Lists\n/);
		const slots = readDocs('named slots');
		expect(slots).toMatch(/^<!-- reference\/named-slots -->\n\n### Named slots\n/);
		expect(slots).not.toContain('### Default slots');
		expect(readDocs('set:html')).toContain('### Text & HTML directives');
	});

	it('asks for a template instead of choosing one', async () => {
		const run = spawnSync(process.execPath, [cli, 'init', 'site'], {
			cwd: await project({}),
			encoding: 'utf8',
		});
		expect(run.status).toBe(1);
		expect(run.stderr).toContain('Choose a template: xph init site --template=<name>');
		expect(run.stderr).toContain('js, php, rust, go');
	});
});

describe('render', () => {
	const card =
		"---\nexport interface Props { title: string; size?: 'small' | 'large'; user?: { name: string } }\nexport interface Server { loud: string; label(name: string): string }\n---\n";
	const files = {
		'src/ui/Card.xph':
			card +
			'<script is:server>\nthrow new \\Exception("never runs");\n</script>\n<h1>{server.loud} {server.label(props.title)}</h1><slot /><slot name="footer" />',
		'src/Page.xph':
			"---\nimport Card from './ui/Card.xph';\nexport interface Server { count: number }\n---\n<script is:server>return ['count' => 1];</script>\n<Card title=\"t\"><b>{server.count}</b></Card>",
		'src/Deep.xph':
			'---\nexport interface Props { list: { name?: { first: string } }[] }\n---\n<ul>\n{props.list.map((item) => <li>{item.name && item.name.first}{props.list[9].name?.first}</li>)}\n</ul>',
	};
	const server = { 'ui/Card': { loud: 'A<B', label: 'L' }, Page: { count: 2 } };

	it.each(['php', 'rust', 'go', 'js'] as const)(
		'renders a %s project from server data without its toolchain or writing files',
		async (target) => {
			const root = await project(files);
			const config = { target, root, srcDir: 'src' };
			const before = await readdir(root, { recursive: true });
			const path = process.env.PATH;
			process.env.PATH = '';
			try {
				expect(
					await renderComponent(config, 'ui/Card', {
						props: { title: 'a', size: null },
						slots: { default: '<p>body</p>', footer: '<i>foot</i>' },
						server,
					}),
				).toEqual({ html: '<h1>A&lt;B L</h1><p>body</p><i>foot</i>', diagnostics: [] });
				expect((await renderComponent(config, join(root, 'src/Page.xph'), { server })).html).toBe(
					'<h1>A&lt;B L</h1><b>2</b>',
				);
			} finally {
				process.env.PATH = path;
			}
			expect(await readdir(root, { recursive: true })).toEqual(before);
		},
	);

	it('explains what is wrong with the request', async () => {
		const config = { target: 'php' as const, root: await project(files), srcDir: 'src' };
		const error = async (...args: [string, Parameters<typeof renderComponent>[2]?]) => {
			const { html, diagnostics } = await renderComponent(config, ...args);
			expect(html).toBeUndefined();
			return diagnostics.map((d) => d.message).join();
		};
		expect(await error('Nope')).toBe('Unknown component "Nope". Components: Deep, Page, ui/Card.');
		expect(await error('ui/Card', { props: { titel: 'x', size: 'huge' }, server })).toBe(
			"props.title is missing; it must be string.\nprops.size must be 'small' | 'large', not \"huge\".\nprops.titel is not declared in { title: string; size?: 'small' | 'large'; user?: { name: string } }.",
		);
		// Every component's missing data at once, with its type.
		expect(await error('Page', { server: {} })).toBe(
			'With --server, server blocks do not run. Also pass the data of: "Page": { count: number }, "ui/Card": { loud: string; label(name: string): string }.',
		);
		expect(await error('Page', { server: { ...server, Page: { count: 'x' }, Other: {} } })).toBe(
			'server data of Page.count must be number, not "x".\nUnknown component "Other" in the server data. Components: Deep, Page, ui/Card.',
		);
	});

	it('locates a failure in the component', async () => {
		const root = await project(files);
		const { diagnostics } = await renderComponent({ target: 'php', root, srcDir: 'src' }, 'Deep', {
			props: { list: [{}] },
		});
		expect(diagnosticRecords(diagnostics, root)).toEqual([
			expect.objectContaining({
				file: 'src/Deep.xph',
				line: 5,
				message: 'Property access on a nullish value',
			}),
		]);
	});

	it('renders from the CLI', async () => {
		const root = await project({
			...files,
			'xph.config.ts': "export default { target: 'php' };",
			'props.json': '{"title":"x"}',
		});
		const cli = resolve('packages/xph/dist/cli.js');
		const run = (...args: string[]) =>
			spawnSync(process.execPath, [cli, 'render', ...args], { cwd: root, encoding: 'utf8' });
		expect(
			run('src/ui/Card.xph', '--props=@props.json', `--server=${JSON.stringify(server)}`),
		).toMatchObject({ status: 0, stdout: '<h1>A&lt;B L</h1>\n' });
		const bad = run('ui/Card', '--props=[1]');
		expect(bad.status).toBe(1);
		expect(bad.stderr).toContain('--props must be a JSON object');
		expect(JSON.parse(run('ui/Card', '--server={}', '--format=json').stdout)).toMatchObject({
			ok: false,
			errors: 1,
		});
	});

	const native = (block: string) => ({
		'src/Card.xph': `---
export interface Props { title: string }
export interface Server { loud: string }
---
<script is:server>
${block}
</script>
<h1>{server.loud}</h1><slot />`,
	});
	/** Server blocks run when their data is not given, and nothing is left behind. */
	async function expectNative(target: 'php' | 'rust' | 'go' | 'js', files: Record<string, string>) {
		const root = await project(files);
		const config = { target, root, srcDir: 'src' };
		const sources = async () =>
			(await readdir(root, { recursive: true })).filter(
				(file) => !/^(?:target|Cargo\.lock)/.test(file),
			);
		const before = await sources();
		expect(
			await renderComponent(config, 'Card', {
				props: { title: 'a<' },
				slots: { default: '<p>"b"</p>' },
			}),
		).toEqual({ html: '<h1>A&lt;</h1><p>"b"</p>', diagnostics: [] });
		const { html, diagnostics } = await renderComponent(config, 'Card', {
			props: { title: 'fail' },
		});
		expect(html).toBeUndefined();
		expect(diagnostics[0].message).toContain('broken');
		expect(diagnostics[0].hint).toContain('"Card": { loud: string }');
		expect(await sources()).toEqual(before);
	}

	it('runs PHP server blocks', () =>
		expectNative('php', {
			...native(
				"if ($props['title'] === 'fail') throw new \\Exception('broken');\nreturn ['loud' => \\App\\loud($props['title'])];",
			),
			'vendor/autoload.php':
				'<?php namespace App; function loud(string $text): string { return strtoupper($text); }',
		}));

	it('runs JavaScript server blocks', () =>
		expectNative('js', {
			...native(
				"import { loud } from '../lib/loud.ts';\nconsole.log('not in the HTML');\nif (props.title === 'fail') throw new Error('broken');\nreturn { loud: await loud(props.title) };",
			),
			'lib/loud.ts':
				'export const loud = async (text: string): Promise<string> => text.toUpperCase();',
		}));

	it.skipIf(spawnSync('go', ['version']).status !== 0)(
		'runs Go server blocks',
		() =>
			expectNative('go', {
				...native(
					'if props.Title == "fail" { xph.Fail("broken") }\nreturn Server{Loud: loud(props.Title)}',
				),
				'go.mod': `module app\n\ngo 1.24\n\nrequire github.com/sijad/xph/packages/xph-go v0.0.0\n\nreplace github.com/sijad/xph/packages/xph-go => ${JSON.stringify(resolve('packages/xph-go'))}\n`,
				// A package file beside the generated ones.
				'views/loud.go':
					'package views\n\nimport "strings"\n\nfunc loud(text string) string { return strings.ToUpper(text) }\n',
			}),
		120_000,
	);

	it.skipIf(spawnSync('cargo', ['--version']).status !== 0)(
		'runs Rust server blocks',
		() =>
			expectNative('rust', {
				...native(
					'if props.title == "fail" { panic!("broken") }\nServer { loud: props.title.to_uppercase() }',
				),
				'Cargo.toml': `[package]\nname = "xph-render-test"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(resolve('packages/xph-rust'))} }\n`,
				'src/main.rs': 'fn main() {}\n',
			}),
		300_000,
	);

	const dated = (block: string) => ({
		'src/Card.xph': `---
export interface Props { on: Date; none?: Date; either: Date | string; list: { at: Date }[]; sizes: Map<number, Map<string, Date>> }
export interface Server { text: string }
---
<script is:server>
${block}
</script>
<p>{server.text}</p>`,
	});
	it.each([
		[
			'js' as const,
			dated(`const iso = (date: Date) => date.toISOString();
const [[size, dates]] = props.sizes;
return { text: [iso(props.on), props.none ?? 'none', props.either, iso(props.list[0].at), typeof size, iso(dates.get('a')!)].join(' ') };`),
			'number',
		],
		[
			'php' as const,
			dated(`$iso = fn (\\DateTimeInterface $date) => $date->format('Y-m-d\\TH:i:s.v\\Z');
return ['text' => implode(' ', [$iso($props['on']), $props['none'] ?? 'none', $props['either'], $iso($props['list'][0]['at']), gettype(array_key_first($props['sizes'])), $iso($props['sizes'][1]['a'])])];`),
			'integer',
		],
	])('gives %s server blocks dates and maps', async (target, files, key) => {
		const root = await project(files);
		const { html, diagnostics } = await renderComponent({ target, root, srcDir: 'src' }, 'Card', {
			props: {
				on: '2024-01-01',
				either: '2024-01-02',
				list: [{ at: '1969-12-31T23:59:59.250Z' }],
				sizes: { 1: { a: '2024-01-03T01:00:00+01:00' } },
			},
		});
		expect(diagnostics).toEqual([]);
		expect(html).toBe(
			`<p>2024-01-01T00:00:00.000Z none 2024-01-02 1969-12-31T23:59:59.250Z ${key} 2024-01-03T00:00:00.000Z</p>`,
		);
	});

	it('renders every parity case like PHP', async () => {
		const root = await project({
			...Object.fromEntries(
				Object.entries(shared).map(([name, source]) => [
					`src/${name}`,
					source.replace('{{SERVER}}', servers.php),
				]),
			),
			...Object.fromEntries(Object.entries(islandFiles).map(([k, v]) => [`src/${k}`, v])),
			'src/logo.svg': svg,
		});
		const config = {
			target: 'php' as const,
			root,
			srcDir: 'src',
			outDir: 'dist',
			renderers,
		};
		await build(config);
		const script = `require 'dist/xph.php'; $out = []; foreach (json_decode(stream_get_contents(STDIN), true) as [$id, $props]) { try { $out[] = \\Xph\\render($id, $props); } catch (\\Throwable $e) { $out[] = null; } } echo json_encode($out);`;
		const php: (string | null)[] = JSON.parse(
			execFileSync('php', ['-r', script], {
				cwd: root,
				input: JSON.stringify(cases),
				encoding: 'utf8',
			}),
		);
		// Unlike the targets, the preview reports undeclared fields.
		const declared = (props: unknown) =>
			JSON.parse(JSON.stringify(props, (key, value) => (key === 'hash' ? undefined : value)));
		for (const [i, [id, props]] of cases.entries()) {
			const { html, diagnostics } = await renderComponent(config, id, {
				props: declared(props),
				server: id === 'Server' ? { Server: { upper: 'BOB', double: 42, label: 'bob#2' } } : {},
			});
			expect(html ?? null, `${id} ${i}: ${diagnostics.map((d) => d.message).join()}`).toBe(php[i]);
		}
	}, 60_000);
});

describe('agents', () => {
	it('creates the AGENTS.md section, then refreshes only that', async () => {
		const root = await project({});
		const config = { target: 'php' as const, root, srcDir: 'ui', outDir: 'public/dist' };
		expect((await updateAgents(root, config)).created).toEqual(['AGENTS.md', 'CLAUDE.md']);
		const file = join(root, 'AGENTS.md');
		const created = await readFile(file, 'utf8');
		expect(created).toContain('components in `ui/`');
		expect(created).toContain('Generated code in `public/dist/` is build output');
		await writeFile(
			file,
			`# Mine\n\n${created.replace('### Workflow', '### Workflow\n\nstale')}\nAfter.\n`,
		);
		expect((await updateAgents(root, config)).updated).toEqual(['AGENTS.md']);
		expect(await readFile(file, 'utf8')).toBe(`# Mine\n\n${created}\nAfter.\n`);
	});

	it.each(templateNames)('keeps what init took from the %s template', async (name) => {
		const root = await project({});
		await init(root, { template: resolve('templates', name) });
		const before = await readFile(join(root, 'AGENTS.md'), 'utf8');
		const result = await updateAgents(root, await loadConfig(join(root, 'xph.config.ts')));
		expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toBe(before);
		expect(result.skipped).toContain('AGENTS.md');
	});
});

describe('component listing', () => {
	it("does not run the language's tools", async () => {
		const root = await project({
			'src/A.xph':
				"---\nexport interface Server { a: string }\n---\n<script is:server>return ['a' => ''];</script>\n{server.a}",
		});
		const config = { target: 'php' as const, root, srcDir: 'src' };
		const { components, diagnostics } = await inspectComponents({
			...config,
			php: { executable: '/nope/php' },
		});
		expect(diagnostics).toEqual([]);
		expect(components).toHaveLength(1);
	});

	it('describes props, server data, slots and children', async () => {
		const root = await project({
			'src/Card.xph':
				"---\nexport interface Props { title: string; size?: 'small' | 'large'; tags: string[] }\n---\n<slot name=\"header\" /><slot /><div set:html={xph.slots.render('footer')} />",
			'src/Page.xph':
				"---\nimport Card from './Card.xph';\nexport interface Server { count: number; label(name: string): string }\n---\n<script is:server>return ['count' => 1, 'label' => fn(string $n): string => $n];</script>\n<Card title=\"x\" tags={[]} />",
		});
		const { components, diagnostics } = await inspectComponents({
			target: 'php',
			root,
			srcDir: 'src',
		});
		expect(diagnostics).toEqual([]);
		expect(components).toEqual([
			{
				name: 'Card',
				file: 'src/Card.xph',
				props: "{ title: string; size?: 'small' | 'large'; tags: string[] }",
				slots: ['default', 'footer', 'header'],
				imports: [],
			},
			{
				name: 'Page',
				file: 'src/Page.xph',
				props: '{}',
				server: '{ count: number; label(name: string): string }',
				slots: [],
				imports: ['Card'],
			},
		]);
	});

	it('prints contracts as TypeScript', () => {
		expect(
			typeScriptType({
				kind: 'object',
				fields: {
					'data-x': {
						type: { kind: 'union', types: [{ kind: 'string' }, { kind: 'null' }] },
						optional: false,
					},
					list: {
						type: {
							kind: 'array',
							element: { kind: 'union', types: [{ kind: 'number' }, { kind: 'boolean' }] },
						},
						optional: true,
					},
				},
				index: { key: 'string', value: { kind: 'string' } },
			}),
		).toBe('{ "data-x": string | null; list?: (number | boolean)[]; [key: string]: string }');
	});
});

describe('init', () => {
	/** Files Prettier would format in a generated project, such as `npm run format:check` checks. */
	async function expectFormatted(root: string) {
		const plugin = resolve('packages/prettier-plugin-xph/src/index.ts');
		const files = (await readdir(root, { recursive: true })).filter(
			(file) => !file.startsWith('node_modules'),
		);
		let checked = 0;
		for (const file of files) {
			const filepath = join(root, file);
			const info = await prettier.getFileInfo(filepath, { plugins: [plugin] });
			if (!info.inferredParser) continue;
			const source = await readFile(filepath, 'utf8');
			expect(await prettier.format(source, { filepath, plugins: [plugin] }), file).toBe(source);
			checked++;
		}
		expect(checked).toBeGreaterThan(4);
	}

	/** The repository's templates, as `xph init` downloads them from GitHub. */
	const template = (name: string) => resolve('templates', name);

	it('lists every template in the repository', () => {
		expect([...templateNames].sort()).toEqual(readdirSync(resolve('templates')).sort());
	});

	it.each(templateNames)('scaffolds current package versions in the %s template', async (name) => {
		const manifest = JSON.parse(await readFile(join(template(name), 'template.json'), 'utf8'));
		for (const [dependency, range] of Object.entries<string>(manifest.devDependencies ?? {})) {
			const local = resolve('packages', dependency, 'package.json');
			if (!readdirSync(resolve('packages')).includes(dependency)) continue;
			const { version } = JSON.parse(await readFile(local, 'utf8'));
			expect(range, `${name}: ${dependency}`).toBe(`^${version}`);
		}
	});

	// Downloads fetch only the listed files.
	it.each(templateNames)('lists every file of the %s template in template.json', async (name) => {
		const manifest = JSON.parse(await readFile(join(template(name), 'template.json'), 'utf8'));
		const files = (await readdir(template(name), { recursive: true, withFileTypes: true }))
			.filter((entry) => entry.isFile())
			.map((entry) => join(entry.parentPath, entry.name).slice(template(name).length + 1));
		expect(manifest.files).toEqual(listTemplateFiles(files));
	});

	it('rejects an unknown template', async () => {
		await expect(init(await project({}), { template: 'nope' })).rejects.toThrow(
			'Unknown template "nope"',
		);
	});

	it('creates a PHP project that builds', async () => {
		const root = await project({});
		const result = await init(root, { template: template('php') });
		expect(result.created.sort()).toEqual([
			'.gitignore',
			'.prettierrc',
			'AGENTS.md',
			'CLAUDE.md',
			'package.json',
			'public/index.php',
			'src/Card.xph',
			'src/Page.xph',
			'xph.config.ts',
		]);
		expect(result.next).toEqual(['npm install', 'npm run dev   # http://localhost:8080']);
		expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).scripts.dev).toContain(
			'concurrently',
		);
		const built = await build({ root, srcDir: 'src', outDir: 'public/dist' }, { write: false });
		expect(built.diagnostics).toEqual([]);
		expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain('is not Astro');
		expect(await readFile(join(root, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n');
		await expectFormatted(root);
	});

	it('creates Rust components that compile', async () => {
		const root = await project({});
		const result = await init(root, { template: template('rust') });
		expect(result.created).toContain('Cargo.toml');
		expect(result.created).toContain('src/main.rs');
		const built = await build(
			{ root, srcDir: 'components', target: 'rust', outDir: 'out' },
			{ write: false },
		);
		expect(built.diagnostics).toEqual([]);
		expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain('`props: &Props`');
		await expectFormatted(root);
	});

	it('creates Go components that compile', async () => {
		const root = await project({});
		const result = await init(root, { template: template('go') });
		expect(result.created).toEqual(expect.arrayContaining(['go.mod', 'main.go', '.air.toml']));
		expect(await readFile(join(root, 'go.mod'), 'utf8')).toMatch(/^module [\w.-]+\n/);
		const built = await build(
			{ root, srcDir: 'components', target: 'go', outDir: 'out' },
			{ write: false },
		);
		expect(built.diagnostics).toEqual([]);
		expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain('`props *Props`');
		expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain('`npx xph docs go`');
		expect(result.next).toEqual([
			'npm install',
			'npx xph build',
			'go mod tidy',
			'npm run dev   # http://localhost:8080',
		]);
		await expectFormatted(root);
	});

	it('creates JavaScript components that compile', async () => {
		const root = await project({});
		const result = await init(root, { template: template('js') });
		expect(result.created).toEqual(expect.arrayContaining(['server.ts', 'tsconfig.json']));
		expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain('`npx xph docs js`');
		const config = { root, srcDir: 'components', target: 'js' as const };
		const built = await build(config);
		expect(built.diagnostics).toEqual([]);
		expect(
			(await renderComponent(config, 'Page', { props: { title: 'T', items: ['a'] } })).html,
		).toContain('Visits: 1');
		await rm(join(root, 'views'), { recursive: true });
		await expectFormatted(root);
	});

	it.each([['{\n\t"name": "ex",\n\t"dependencies": {}\n}\n'], ['{"name":"ex","type":"commonjs"}']])(
		'makes an existing package an ES module once confirmed: %j',
		async (manifest) => {
			const root = await project({ 'package.json': manifest });
			const declined = await init(root, { template: template('js') });
			expect(declined.next[0]).toContain('"type": "module"');
			const result = await init(root, { template: template('js'), confirm: () => true });
			expect(result.next[0]).toBe('npm install');
			expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))).toMatchObject({
				name: 'ex',
				type: 'module',
			});
			const built = await build({ root, srcDir: 'components', target: 'js' });
			expect(built.diagnostics).toEqual([]);
		},
	);

	it('keeps an existing Go module', async () => {
		const root = await project({ 'go.mod': 'module app\n', 'main.go': 'package main\n' });
		const result = await init(root, { template: template('go') });
		expect(result.created).not.toContain('go.mod');
		expect(result.created).not.toContain('main.go');
		expect(result.next).toContain('#   //go:generate npx xph build');
	});

	it('keeps an existing Rust crate', async () => {
		const root = await project({ 'Cargo.toml': '[package]\nname = "app"\n', 'src/lib.rs': '' });
		const result = await init(root, { template: template('rust') });
		expect(result.created).not.toContain('Cargo.toml');
		expect(result.created).not.toContain('src/main.rs');
		expect(await readFile(join(root, 'Cargo.toml'), 'utf8')).toBe('[package]\nname = "app"\n');
		expect(result.next).toContain('cargo add xph');
		expect(result.next).toContain('#   include!(concat!(env!("OUT_DIR"), "/xph.rs"));');
	});

	it('adds xph to an existing Rust crate once confirmed', async () => {
		const root = await project({
			'Cargo.toml': '[package]\nname = "app"\n\n[dependencies]\nserde = "1"\n',
			'build.rs': 'fn main() {\n    println!("cargo:rerun-if-changed=build.rs");\n}\n',
			'src/lib.rs': '//! My crate.\n\nuse std::fmt;\n',
		});
		const asked: string[] = [];
		const result = await init(root, {
			template: template('rust'),
			confirm: (edits) => (asked.push(...edits.map((edit) => edit.path)), true),
		});
		// Asked about every file it writes, not only the existing ones.
		expect(asked.sort()).toEqual([...result.created, ...result.updated].sort());
		expect(asked).toContain('package.json');
		expect(result.updated).toEqual(['Cargo.toml', 'build.rs', 'src/lib.rs']);
		expect(await readFile(join(root, 'Cargo.toml'), 'utf8')).toBe(
			'[package]\nname = "app"\n\n[dependencies]\nxph = "0.2.0"\nserde = "1"\n\n' +
				'[build-dependencies]\nxph = { version = "0.2.0", features = ["build"] }\n',
		);
		expect(await readFile(join(root, 'build.rs'), 'utf8')).toBe(
			'fn main() {\n    xph::build::Builder::new().build();\n    println!("cargo:rerun-if-changed=build.rs");\n}\n',
		);
		expect(await readFile(join(root, 'src/lib.rs'), 'utf8')).toBe(
			'//! My crate.\n\n// Declares `mod views`, the components compiled by build.rs.\n' +
				'include!(concat!(env!("OUT_DIR"), "/xph.rs"));\n\nuse std::fmt;\n',
		);
		expect(result.next).toEqual([
			'npm install',
			'cargo run   # http://localhost:8080',
			'# restart on changes: cargo install cargo-watch, then npm run dev',
		]);
		// Nothing is left to change.
		const again = await init(root, { template: template('rust'), confirm: () => true });
		expect(again.updated).not.toContain('Cargo.toml');
	});

	it('writes nothing when the changes are declined', async () => {
		const files = {
			'Cargo.toml': '[package]\nname = "app"\n',
			'build.rs': 'fn main() {\n}\n',
			'src/lib.rs': '',
		};
		const root = await project(files);
		const result = await init(root, { template: template('rust'), confirm: () => false });
		for (const [file, content] of Object.entries(files))
			expect(await readFile(join(root, file), 'utf8')).toBe(content);
		expect((await readdir(root)).sort()).toEqual(['Cargo.toml', 'build.rs', 'src']);
		expect(await readdir(join(root, 'src'))).toEqual(['lib.rs']);
		expect(result.created).toEqual([]);
		expect(result.next).toEqual(
			expect.arrayContaining([
				'cargo add xph',
				'cargo add --build xph --features build',
				'#   xph::build::Builder::new().build();',
			]),
		);
	});

	it('lists every file before asking, and numbers the next steps', async () => {
		const root = await project({ '.gitignore': 'tmp/\n', '.prettierrc': '{}\n' });
		let plan = '';
		await init(root, {
			template: template('laravel-rust'),
			confirm: (edits, kept) => ((plan = formatPlan('app', edits, kept)), false),
		});
		plan = stripVTControlCharacters(plan);
		for (const line of [
			'create   build.rs',
			'create   package.json',
			'create   src/http/handlers/xph_pages.rs',
			'keep     .prettierrc (already exists)',
		])
			expect(plan).toContain(`  ${line}`);
		expect(
			stripVTControlCharacters(
				formatNext(['# add a route:', '#   route();', 'npm run dev   # then open /xph']),
			),
		).toBe('Next steps:\n  1. Add a route:\n       route();\n  2. npm run dev  # then open /xph');
	});

	it('merges into existing files without overwriting them', async () => {
		const root = await project({
			'package.json': JSON.stringify({ name: 'app', scripts: { build: 'make' } }, null, 2),
			'.gitignore': 'node_modules/',
			'AGENTS.md': '# Rules\n\n<!-- xph:start -->\nold\n<!-- xph:end -->\n\nMore rules.\n',
			'CLAUDE.md': 'Mine.\n',
			'src/Page.xph': '<p>mine</p>',
		});
		const result = await scaffold(root, {
			files: { 'src/Page.xph': '<p>new</p>' },
			packageJson: {
				scripts: { build: 'xph build', check: 'xph check' },
				devDependencies: { xph: '^1.0.0' },
			},
			gitignore: ['node_modules/', 'dist/'],
			agents: 'new',
		});
		expect(result).toEqual({
			created: [],
			updated: ['package.json', '.gitignore', 'AGENTS.md'],
			skipped: ['src/Page.xph'],
		});
		expect(await readFile(join(root, 'src/Page.xph'), 'utf8')).toBe('<p>mine</p>');
		expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))).toEqual({
			name: 'app',
			scripts: { build: 'make', check: 'xph check' },
			devDependencies: { xph: '^1.0.0' },
		});
		expect(await readFile(join(root, 'package.json'), 'utf8')).toMatch(/^\{\n {2}"name"/);
		expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('node_modules/\ndist/\n');
		expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toBe(
			'# Rules\n\n<!-- xph:start -->\n\nnew\n\n<!-- xph:end -->\n\nMore rules.\n',
		);
		expect(await readFile(join(root, 'CLAUDE.md'), 'utf8')).toBe('Mine.\n');
		// A second run changes nothing.
		const again = await scaffold(root, { files: {}, gitignore: ['dist/'], agents: 'new' });
		expect(again.updated).toEqual([]);
	});

	it.each(['blocks', 'theme'] as const)(
		'creates a WordPress %s project that builds',
		async (kind) => {
			const root = await project({});
			await init(root, { template: template(`wordpress-${kind}`) });
			// Installed packages, as npm install would leave them.
			await mkdir(join(root, 'node_modules'));
			for (const name of ['xph', 'xph-wordpress'])
				await symlink(resolve('packages', name), join(root, 'node_modules', name));
			const result = await buildWordPress(
				{ root, srcDir: 'src', outDir: 'dist' },
				{ write: false },
			);
			expect(result.diagnostics).toEqual([]);
			expect(Object.keys(result.signatures)).toHaveLength(1);
			if (kind === 'theme')
				expect([...result.components.keys()].map((file) => file.slice(root.length + 1))).toEqual(
					expect.arrayContaining(['src/theme/landing.xph', 'src/components/Hero.xph']),
				);
			expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain('xph-wordpress check');
			await expectFormatted(root);
		},
	);

	it('wires xph into a Laravel app once confirmed', async () => {
		const root = await project({
			'config/filesystems.php':
				"<?php\n\nreturn [\n    'links' => [\n        public_path('storage') => storage_path('app/public'),\n    ],\n];\n",
			'routes/web.php': "<?php\n\nRoute::get('/', fn () => view('welcome'));\n",
		});
		const result = await init(root, { template: template('laravel'), confirm: () => true });
		expect(await readFile(join(root, 'config/filesystems.php'), 'utf8')).toContain(
			"        public_path('storage') => storage_path('app/public'),\n" +
				"        public_path('xph') => storage_path('framework/xph/assets'),\n    ],",
		);
		expect(await readFile(join(root, 'routes/web.php'), 'utf8')).toBe(
			"<?php\n\nRoute::get('/', fn () => view('welcome'));\n\n" +
				"Route::view('/xph', 'xph-welcome', ['title' => 'Hello from xph']);\n",
		);
		expect(result.next).toEqual([
			'composer require xph/laravel:^0.1',
			'npm install',
			'npx xph build && php artisan storage:link',
			'composer run dev   # then open /xph',
		]);
	});

	it('adds xph to a Laravel app', async () => {
		const root = await project({
			'composer.json':
				JSON.stringify({ require: { 'laravel/framework': '^12.0' } }, null, 2) + '\n',
			'routes/web.php': '<?php\n',
		});
		const result = await init(root, { template: template('laravel') });
		expect(result.created).toContain('resources/views/xph/Welcome.xph');
		expect(result.created).toContain('resources/views/xph-welcome.blade.php');
		const built = await build(
			{ root, srcDir: 'resources', outDir: 'storage/framework/xph', assetBase: '/xph/' },
			{ write: false },
		);
		expect(built.diagnostics).toEqual([]);
		expect(result.next[0]).toBe('composer require xph/laravel:^0.1');
		expect(result.next).toContain(
			"#   Route::view('/xph', 'xph-welcome', ['title' => 'Hello from xph']);",
		);
		expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain("@xph('Name'");
		expect(await readFile(join(root, 'routes/web.php'), 'utf8')).toBe('<?php\n');
		await expectFormatted(root);
		// Steps already done are left out.
		await writeFile(
			join(root, 'composer.json'),
			JSON.stringify({ require: { 'xph/laravel': '^0.1' } }),
		);
		expect((await init(root, { template: template('laravel') })).next[0]).toBe('npm install');
	});

	it('adds xph to a Laravel Rust app', async () => {
		const root = await project({
			'Cargo.toml': '[package]\nname = "app"\n',
			'build.rs': 'fn main() {}\n',
			'src/http/handlers/mod.rs': 'pub mod home;\n',
		});
		const result = await init(root, { template: template('laravel-rust') });
		expect(result.created).toContain('src/http/handlers/xph_pages.rs');
		expect(await readFile(join(root, 'build.rs'), 'utf8')).toBe('fn main() {}\n');
		const built = await build(
			{ root, srcDir: 'resources/xph', target: 'rust', outDir: 'out', assetBase: '/xph/' },
			{ write: false },
		);
		expect(built.diagnostics).toEqual([]);
		expect(result.next).toEqual(
			expect.arrayContaining([
				'#   xph::build::Builder::new().build();',
				'#   pub mod xph_pages;',
				'#   use crate::http::handlers::xph_pages;',
				'#   route.get("/xph/{*path}", xph_pages::asset);',
			]),
		);
		await expectFormatted(root);
	});

	it('wires xph into a Laravel Rust app once confirmed', async () => {
		const root = await project({
			'Cargo.toml': '[package]\nname = "app"\n\n[dependencies]\nlaravel = "0.2"\n',
			'package.json': JSON.stringify(
				{
					scripts: {
						dev: 'concurrently --kill-others --names server,vite --prefix-colors blue,magenta "npm run dev:server" "npm run dev:vite"',
						'dev:server':
							'nodemon --watch src --watch .env --ext rs,env --delay 300ms --exec "cargo run"',
					},
				},
				null,
				4,
			),
			'src/http/handlers/mod.rs': 'pub mod home;\npub mod posts;\n',
			'src/routes/web.rs':
				'use laravel::prelude::*;\n\nuse crate::http::handlers::home;\n\n' +
				'pub fn routes(route: &mut Router) {\n    route.get("/", home::index);\n}\n',
		});
		const result = await init(root, { template: template('laravel-rust'), confirm: () => true });
		expect(result.created).toContain('build.rs');
		expect(await readFile(join(root, 'build.rs'), 'utf8')).toContain(
			'fn main() {\n    xph::build::Builder::new().build();\n}',
		);
		expect(await readFile(join(root, 'src/http/handlers/mod.rs'), 'utf8')).toBe(
			'pub mod home;\npub mod posts;\npub mod xph_pages;\n',
		);
		expect(await readFile(join(root, 'src/routes/web.rs'), 'utf8')).toBe(
			'use laravel::prelude::*;\n\nuse crate::http::handlers::home;\n' +
				'use crate::http::handlers::xph_pages;\n\n' +
				'pub fn routes(route: &mut Router) {\n' +
				'    route.get("/xph", xph_pages::welcome);\n' +
				'    route.get("/xph/{*path}", xph_pages::asset);\n' +
				'    route.get("/", home::index);\n}\n',
		);
		const scripts = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).scripts;
		expect(scripts['dev:server']).toBe(
			'nodemon --watch resources/xph --watch src --watch .env --ext xph,rs,env --delay 300ms --exec "cargo run"',
		);
		// xph dev checks components and live reloads pages; the build script compiles them.
		expect(scripts.dev).toBe(
			'concurrently --kill-others --names server,vite,xph --prefix-colors blue,magenta,yellow "npm run dev:server" "npm run dev:vite" "npm run dev:xph"',
		);
		expect(scripts['dev:xph']).toBe('xph dev --cargo');
		expect(result.next).toEqual(['npm install', 'laravel dev   # then open /xph']);
	});

	it('wires xph into a Laravel Go app once confirmed', async () => {
		const root = await project({
			'go.mod': 'module app\n\ngo 1.27\n',
			'package.json': JSON.stringify(
				{
					scripts: {
						dev: 'concurrently --kill-others --names server,queue,vite --prefix-colors blue,green,magenta "npm run dev:server" "npm run dev:queue" "npm run dev:vite"',
						'dev:server': 'go run github.com/air-verse/air@v1.67.4',
					},
				},
				null,
				4,
			),
			'routes/web.go':
				'package routes\n\nimport (\n\t"net/http"\n\n\t"go.laravel.com/config"\n\t"go.laravel.com/routing"\n\t"go.laravel.com/web"\n\n\t"app/handlers/welcome"\n)\n\n' +
				'func Web(route *routing.Router, cfg *config.Config) {\n\troute.Get("/", welcome.Show)\n\n' +
				'\troute.Fallback(func(*web.Request) *web.Response {\n\t\treturn web.Abort(http.StatusNotFound)\n\t})\n}\n',
		});
		const result = await init(root, { template: template('laravel-go'), confirm: () => true });
		expect(result.created).toContain('handlers/xphpages/xphpages.go');
		const built = await build(
			{ root, srcDir: 'resources/xph', target: 'go', outDir: 'out', assetBase: '/xph/' },
			{ write: false },
		);
		expect(built.diagnostics).toEqual([]);
		expect(await readFile(join(root, 'routes/web.go'), 'utf8')).toBe(
			'package routes\n\nimport (\n\t"net/http"\n\n\t"go.laravel.com/config"\n\t"go.laravel.com/routing"\n\t"go.laravel.com/web"\n\n\t"app/handlers/welcome"\n\t"app/handlers/xphpages"\n)\n\n' +
				'func Web(route *routing.Router, cfg *config.Config) {\n' +
				'\troute.Get("/xph", xphpages.Welcome)\n' +
				'\troute.Handle("GET /xph/{path...}", xphpages.Assets)\n\n' +
				'\troute.Get("/", welcome.Show)\n\n' +
				'\troute.Fallback(func(*web.Request) *web.Response {\n\t\treturn web.Abort(http.StatusNotFound)\n\t})\n}\n',
		);
		const scripts = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).scripts;
		expect(scripts.dev).toBe(
			'concurrently --kill-others --names server,queue,vite,xph --prefix-colors blue,green,magenta,yellow "npm run dev:server" "npm run dev:queue" "npm run dev:vite" "npm run dev:xph"',
		);
		expect(scripts['dev:xph']).toBe('xph dev');
		expect(result.next).toEqual([
			'npm install',
			'go get github.com/sijad/xph/packages/xph-go',
			'laravel dev   # then open /xph',
		]);
		// Nothing is left to change.
		const again = await init(root, { template: template('laravel-go'), confirm: () => true });
		expect(again.updated).not.toContain('routes/web.go');
		expect(again.updated).not.toContain('package.json');
	});
});
