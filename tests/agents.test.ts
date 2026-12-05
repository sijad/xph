import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import * as prettier from 'prettier';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	build,
	diagnosticRecords,
	explain,
	init,
	inspectComponents,
	PRETTIER_PLUGIN_VERSION,
	readDocs,
	scaffold,
} from '../packages/xph/src/index.js';
import { typeScriptType } from '../packages/xph/src/contracts.js';
import { build as buildWordPress } from '../packages/xph-wordpress/src/build.js';
import { init as initWordPress } from '../packages/xph-wordpress/src/init.js';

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
	const result = await build({ root, srcDir: 'src' }, { write: false, skipPhpCheck: true });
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
		expect(byCode['unsupported-directive'].hint).toContain('no hydration');
		expect(byCode['TS2304'].hint).toContain("import Counter from './Counter.xph';");
		expect(byCode['unsupported-expression'].hint).toContain('<script is:server>');
		// The follow-on error at the unresolved component's tag is dropped.
		expect(byCode['dynamic-tag']).toBeUndefined();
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
			'xph.config.ts': "export default { srcDir: 'src', outDir: 'dist' };",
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
		expect(() => readDocs('nope')).toThrow('Topics: reference, start, rust, all.');
	});
});

describe('component listing', () => {
	it('describes props, server data, slots and children', async () => {
		const root = await project({
			'src/Card.xph':
				"---\nexport interface Props { title: string; size?: 'small' | 'large'; tags: string[] }\n---\n<slot name=\"header\" /><slot /><div set:html={xph.slots.render('footer')} />",
			'src/Page.xph':
				"---\nimport Card from './Card.xph';\nexport interface Server { count: number; label(name: string): string }\n---\n<script is:server>return ['count' => 1, 'label' => fn(string $n): string => $n];</script>\n<Card title=\"x\" tags={[]} />",
		});
		const { components, diagnostics } = await inspectComponents({ root, srcDir: 'src' });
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

	it('scaffolds the prettier-plugin-xph version in its package.json', async () => {
		const { version } = JSON.parse(
			await readFile(resolve('packages/prettier-plugin-xph/package.json'), 'utf8'),
		);
		expect(PRETTIER_PLUGIN_VERSION).toBe(version);
	});

	it('creates a PHP project that builds', async () => {
		const root = await project({});
		const result = await init(root);
		expect(result.created).toEqual([
			'xph.config.ts',
			'src/Page.xph',
			'src/Card.xph',
			'.prettierrc',
			'public/index.php',
			'package.json',
			'.gitignore',
			'AGENTS.md',
			'CLAUDE.md',
		]);
		const built = await build({ root, srcDir: 'src', outDir: 'public/dist' }, { write: false });
		expect(built.diagnostics).toEqual([]);
		expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain('is not Astro');
		expect(await readFile(join(root, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n');
		await expectFormatted(root);
	});

	it('creates Rust components that compile', async () => {
		const root = await project({});
		const result = await init(root, { target: 'rust' });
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

	it('keeps an existing Rust crate', async () => {
		const root = await project({ 'Cargo.toml': '[package]\nname = "app"\n', 'src/lib.rs': '' });
		const result = await init(root, { target: 'rust' });
		expect(result.created).not.toContain('Cargo.toml');
		expect(result.created).not.toContain('src/main.rs');
		expect(await readFile(join(root, 'Cargo.toml'), 'utf8')).toBe('[package]\nname = "app"\n');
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
			await initWordPress(root, kind);
			// Installed packages, as npm install would leave them.
			await mkdir(join(root, 'node_modules'));
			for (const name of ['xph', 'xph-wordpress'])
				await symlink(resolve('packages', name), join(root, 'node_modules', name));
			const result = await buildWordPress(
				{ root, srcDir: 'src', outDir: 'dist' },
				{ write: false, skipPhpCheck: true },
			);
			expect(result.diagnostics.filter((d) => d.code !== 'php-check-skipped')).toEqual([]);
			expect(Object.keys(result.signatures)).toHaveLength(1);
			if (kind === 'theme')
				expect([...result.components.keys()].map((file) => file.slice(root.length + 1))).toEqual(
					expect.arrayContaining(['src/theme/landing.xph', 'src/components/Hero.xph']),
				);
			expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain('xph-wordpress check');
			await expectFormatted(root);
		},
	);
});
