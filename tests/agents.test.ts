import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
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
	readDocs,
	scaffold,
	templateNames,
} from '../packages/xph/src/index.js';
import { listTemplateFiles } from '../packages/xph/src/templates.js';
import { typeScriptType } from '../packages/xph/src/contracts.js';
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
		expect(() => readDocs('nope')).toThrow('Topics: reference, start, rust, go, all.');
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
		expect(asked).toEqual(['Cargo.toml', 'build.rs', 'src/lib.rs']);
		expect(result.updated).toEqual(expect.arrayContaining(asked));
		expect(await readFile(join(root, 'Cargo.toml'), 'utf8')).toBe(
			'[package]\nname = "app"\n\n[dependencies]\nxph = "0.1.2"\nserde = "1"\n\n' +
				'[build-dependencies]\nxph = { version = "0.1.2", features = ["build"] }\n',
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

	it('leaves existing files alone when the changes are declined', async () => {
		const files = {
			'Cargo.toml': '[package]\nname = "app"\n',
			'build.rs': 'fn main() {\n}\n',
			'src/lib.rs': '',
		};
		const root = await project(files);
		const result = await init(root, { template: template('rust'), confirm: () => false });
		for (const [file, content] of Object.entries(files))
			expect(await readFile(join(root, file), 'utf8')).toBe(content);
		expect(result.next).toEqual(
			expect.arrayContaining([
				'cargo add xph',
				'cargo add --build xph --features build',
				'#   xph::build::Builder::new().build();',
			]),
		);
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
