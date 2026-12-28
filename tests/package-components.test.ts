import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	realpath,
	rm,
	symlink,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	build,
	check,
	createBuilder,
	inputsOf,
	inspectComponents,
	renderComponent,
} from '../packages/xph/src/index.js';
import type { Target } from '../packages/xph/src/index.js';
import { build as buildWorker } from '../packages/xph-cloudflare/src/build.js';
import { LanguageServer } from '../packages/language-server/src/index.js';
import { GoClient } from '../packages/language-server/src/go.js';

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await rm(root, { recursive: true, force: true });
});
async function write(root: string, files: Record<string, string>) {
	for (const [name, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, name)), { recursive: true });
		await writeFile(join(root, name), content);
	}
}
async function project(files: Record<string, string>) {
	// Without symlinks, as macOS has in its temporary directory: they change the order of paths.
	const root = await mkdtemp(join(await realpath(tmpdir()), 'xph-packages-'));
	roots.push(root);
	await write(root, files);
	return root;
}
const inside = (directory: string, files: Record<string, string>) =>
	Object.fromEntries(Object.entries(files).map(([name, text]) => [`${directory}/${name}`, text]));

/** A package as Astro's docs describe one: components, an index file, and `exports`. */
const ui = {
	'package.json': JSON.stringify({
		name: '@acme/ui',
		type: 'module',
		exports: { '.': './index.ts', './button': './src/Button.xph', './*.xph': './src/*.xph' },
	}),
	'index.ts': `export { default as Button } from './src/Button.xph';
import Text from './src/Text.server.xph';
export { Text };
export * from './more.js';
export * as Form from './form.js';
export const version = '1.2';
`,
	'more.ts': `export { default as Card } from './src/Card.xph';\nexport type Size = 's' | 'm';\n`,
	'form.js': `export { default as Input } from './src/Input.xph';\n`,
	'src/types.ts': `export interface Props { label: string; class?: string }\n`,
	'src/Button.xph': `---\nimport type { Props as Shared } from './types';\nexport type Props = Shared;\n---\n<button>{props.label}</button><style>button { color: red }</style>`,
	'src/Card.xph': `---\nimport Button from './Button.xph';\n---\n<section><Button label="in card" /><slot /></section>`,
	'src/Input.xph': `<input>`,
	'src/Text.server.xph': `---\nexport interface Server { upper(text: string): string }\n---\n<script is:server>\nreturn { upper: (text) => text.toUpperCase() };\n</script>`,
};
const js = (root: string) => ({ root, target: 'js' as Target });
const render = async (root: string, name = 'Page') => {
	const { html, diagnostics } = await renderComponent(js(root), name, {});
	expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
	return html!.replace(/ data-xph-\w+(="")?/g, '');
};
const page = (front: string, body: string) => ({ 'src/Page.xph': `---\n${front}\n---\n${body}` });
const button = '<button>a</button>';

describe('components from packages', () => {
	it.each([
		['a path', `import Button from '@acme/ui/Button.xph';`, '<Button label="a" />', button],
		['an export', `import Button from '@acme/ui/button';`, '<Button label="a" />', button],
		['a name', `import { Button as B } from '@acme/ui';`, '<B label="a" />', button],
		['a namespace', `import * as UI from '@acme/ui';`, '<UI.Button label="a" />', button],
		[
			'a lowercase namespace',
			`import * as ui from '@acme/ui';\nimport { Form as form } from '@acme/ui';`,
			'<ui.Button label="a" /><form.Input />',
			`${button}<input>`,
		],
		[
			'nested index files',
			`import { Card, Form } from '@acme/ui';`,
			'<Card><Form.Input /></Card>',
			'<section><button>in card</button><input></section>',
		],
		[
			'shared server code',
			`import { Text } from '@acme/ui';\nimport * as UI from '@acme/ui';`,
			`<Text>{({ upper }) => <b>{upper('a')}</b>}</Text><UI.Text>{(text) => <i>{text.upper('b')}</i>}</UI.Text>`,
			'<b>A</b><i>B</i>',
		],
		[
			'an index file with other values and types',
			`import { Button, version, type Size } from '@acme/ui';\nconst size: Size = 'm';`,
			'<Button label={version + size} />',
			'<button>1.2m</button>',
		],
		[
			'a namespace in markup of an expression',
			`import * as UI from '@acme/ui';`,
			`{[1, 2].map((n) => <UI.Button label={n > 0 ? 'a' : 'b'} />)}`,
			button + button,
		],
		[
			'a namespace of shared server code in an expression',
			`import * as UI from '@acme/ui';`,
			`{[1, 2].map((n) => <UI.Text>{({ upper }) => <b>{upper('a')}</b>}</UI.Text>)}`,
			'<b>A</b><b>A</b>',
		],
		[
			'a namespace whose name is also in text',
			`import * as UI from '@acme/ui';`,
			'<UI.Button label={[\'Our UI kit\'][0]} />{true && <i title="UI">The UI</i>}<b title={`UI`}></b>',
			'<button>Our UI kit</button><i title="UI">The UI</i><b title="UI"></b>',
		],
	])('are imported by %s', async (_, front, body, html) => {
		const root = await project({
			...inside('node_modules/@acme/ui', ui),
			...page(front, body),
		});
		expect(await render(root)).toBe(html);
	});

	it('are type checked', async () => {
		const root = await project({
			...inside('node_modules/@acme/ui', ui),
			...page(
				`import * as UI from '@acme/ui';\nimport { Button } from '@acme/ui';`,
				`<UI.Button /><Button label={1} /><UI.Missing />`,
			),
		});
		const { diagnostics } = await build(js(root), { write: false });
		expect(diagnostics.map((d) => d.message)).toEqual([
			expect.stringContaining("Type '{}' is not assignable to type"),
			expect.stringContaining("Type 'number' is not assignable to type 'string'"),
			expect.stringContaining("Property 'Missing' does not exist"),
		]);
	});

	it('come from index files of the project too', async () => {
		const root = await project({
			'tsconfig.json': '{"compilerOptions":{"paths":{"~/*":["./src/*"]}}}',
			'src/ui/index.ts': `export { default as Tag } from './Tag.xph';`,
			'src/ui/Tag.xph': '<i>tag</i>',
			...page(`import { Tag } from './ui';\nimport * as UI from '~/ui';`, '<Tag /><UI.Tag />'),
		});
		expect(await render(root)).toBe('<i>tag</i><i>tag</i>');
		const { components } = await build(js(root), { write: false });
		expect(components.size).toBe(2);
		expect(components.get(join(root, 'src/Page.xph'))!.inputs).toContain(
			join(root, 'src/ui/index.ts'),
		);
	});

	it('have ids that do not depend on the install path', async () => {
		const front = `import { Card } from '@acme/ui';`;
		const npm = await project({
			...inside('node_modules/@acme/ui', ui),
			...page(front, '<Card />'),
		});
		const store = 'node_modules/.pnpm/@acme+ui@1.0.0/node_modules/@acme/ui';
		const pnpm = await project({ ...inside(store, ui), ...page(front, '<Card />') });
		await mkdir(join(pnpm, 'node_modules/@acme'), { recursive: true });
		await symlink(join(pnpm, store), join(pnpm, 'node_modules/@acme/ui'), 'junction');
		const workspace = await project({
			...inside('packages/ui', ui),
			...inside('app', page(front, '<Card />')),
			'app/package.json': '{"name":"app"}',
		});
		await mkdir(join(workspace, 'app/node_modules/@acme'), { recursive: true });
		await symlink(
			join(workspace, 'packages/ui'),
			join(workspace, 'app/node_modules/@acme/ui'),
			'junction',
		);
		const results = await Promise.all(
			[npm, pnpm, join(workspace, 'app')].map((root) => build(js(root))),
		);
		for (const { diagnostics, manifest, build } of results) {
			expect(diagnostics).toEqual([]);
			expect(Object.keys(manifest).sort()).toEqual([
				'Page',
				'npm/@acme/ui/src/Button',
				'npm/@acme/ui/src/Card',
			]);
			expect(build).toBe(results[0].build);
		}
	});

	it('can have a version for each target', async () => {
		const contract = '---\nexport interface Server { upper(text: string): string }\n---\n';
		const code = {
			js: 'return { upper: (text) => text.toUpperCase() };',
			php: "return ['upper' => fn (string $text) => strtoupper($text)];",
			go: 'import "strings"\n\nreturn Server{Upper: func(text string) string { return strings.ToUpper(text) }}',
			rust: 'Server { upper: |text: &str| text.to_uppercase() }',
		};
		const targets = Object.keys(code) as Target[];
		const root = await project({
			...inside('node_modules/helpers', {
				'package.json': JSON.stringify({
					name: 'helpers',
					exports: Object.fromEntries(targets.map((t) => [`./${t}/*`, `./${t}/*.server.xph`])),
				}),
				...Object.fromEntries(
					targets.map((target) => [
						`${target}/Text.server.xph`,
						`${contract}<script is:server>\n${code[target]}\n</script>`,
					]),
				),
			}),
		});
		for (const target of targets) {
			const front = `import Text from 'helpers/${target}/Text';`;
			await write(root, page(front, `<Text>{({ upper }) => <b>{upper('a')}</b>}</Text>`));
			const { diagnostics, manifest } = await build({ root, target, outDir: `out-${target}` });
			expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			// Those of other targets are not compiled.
			expect(Object.keys(manifest)).toEqual([`npm/helpers/${target}/Text.server`, 'Page']);
			if (target === 'js') expect(await render(root)).toBe('<b>A</b>');
		}
	});

	it('are rebuilt when the package changes', async () => {
		const root = await project({
			...inside('node_modules/@acme/ui', ui),
			'node_modules/.package-lock.json': '{}',
			...page(`import { Card } from '@acme/ui';`, '<Card />'),
		});
		const rebuild = createBuilder(js(root));
		// Components with styles are otherwise compiled again.
		const options = { write: false, sourceOnly: true } as const;
		const { inputs } = await rebuild(options);
		const file = join(root, 'node_modules/@acme/ui/src/Button.xph');
		const state = join(root, 'node_modules/.package-lock.json');
		expect(inputs).toEqual(expect.arrayContaining([file, state]));
		expect((await rebuild(options)).compiled).toBe(0);
		await writeFile(file, '<b>new</b>');
		await writeFile(
			join(root, 'node_modules/@acme/ui/src/Card.xph'),
			`---\nimport Button from './Button.xph';\n---\n<Button />`,
		);
		expect((await rebuild({ ...options, changed: [file] })).compiled).toBeGreaterThan(0);
		// An update can move the component, which only the package's index file tells.
		await writeFile(
			join(root, 'node_modules/@acme/ui/more.ts'),
			`export { default as Card } from './src/Input.xph';`,
		);
		const { components } = await rebuild({ ...options, changed: [state] });
		expect([...components.keys()]).toEqual([
			join(root, 'node_modules/@acme/ui/src/Input.xph'),
			join(root, 'src/Page.xph'),
		]);
	});

	it.each([
		['a path', `import Button from '@acme/ui/Button.xph';`],
		['a name', `import { Button } from '@acme/ui';`],
	])('are found by %s once the package is installed', async (_, front) => {
		const root = await project({
			'package.json': '{"name":"app"}',
			...page(front, '<Button label="a" />'),
		});
		const rebuild = createBuilder(js(root));
		const failed = await rebuild({ write: false });
		expect(failed.diagnostics).not.toEqual([]);
		const state = join(root, 'node_modules/.package-lock.json');
		expect(failed.inputs).toContain(state);
		await write(root, {
			...inside('node_modules/@acme/ui', ui),
			'node_modules/.package-lock.json': '{}',
		});
		const { diagnostics } = await rebuild({ write: false, changed: [state] });
		expect(diagnostics).toEqual([]);
		// As in Vite, also when nothing tells of the install, such as for a linked package.
		await rm(join(root, 'node_modules'), { recursive: true });
		const other = createBuilder(js(root));
		await other({ write: false });
		await write(root, inside('node_modules/@acme/ui', ui));
		expect((await other({ write: false, changed: [] })).diagnostics).toEqual([]);
	});

	it('are rebuilt when an update only changes what they import', async () => {
		const files = (name: string, props: string) =>
			inside('node_modules/@acme/ui', {
				'package.json': '{"name":"@acme/ui"}',
				'tokens.ts': `export const cls = '${name}';`,
				'types.ts': `export interface Props { ${props} }`,
				'Button.xph': `---\nimport { cls } from './tokens';\nimport type { Props as P } from './types';\ntype Props = P;\n---\n<b class={cls}>{props.label}</b>`,
			});
		const root = await project({
			...files('old', 'label: string'),
			'node_modules/.package-lock.json': '{}',
			...page(`import Button from '@acme/ui/Button.xph';`, '<Button label="a" />'),
		});
		const rebuild = createBuilder(js(root));
		const first = await rebuild({ write: false });
		expect(first.diagnostics).toEqual([]);
		await write(root, files('new', 'label: string; size: string'));
		const { components, diagnostics } = await rebuild({
			write: false,
			changed: [join(root, 'node_modules/.package-lock.json')],
		});
		const button = components.get(join(root, 'node_modules/@acme/ui/Button.xph'))!;
		expect(button.js!.render).toContain('new');
		expect(diagnostics.map((d) => d.message)).toEqual([expect.stringContaining("'size'")]);
	});

	it('are inputs also when srcDir is the root', async () => {
		const root = await project({
			...inside('node_modules/@acme/ui', ui),
			'Page.xph': `---\nimport B from '@acme/ui/Button.xph';\n---\n<B label="a" />`,
		});
		const { inputs } = await build({ ...js(root), srcDir: '.' }, { write: false });
		expect(inputs).toContain(join(root, 'node_modules/@acme/ui/src/Button.xph'));
		expect(inputs).not.toContain(join(root, 'Page.xph'));
	});

	it('use the dependencies of their package in server blocks', async () => {
		const dep = (value: string) => ({
			'package.json': JSON.stringify({
				name: 'dep',
				type: 'module',
				exports: { types: './index.d.ts', require: './none.cjs', import: './index.js' },
			}),
			'index.js': `export const x = '${value}';`,
			'index.d.ts': 'export declare const x: string;',
		});
		const show = (extra = '') =>
			`---\nexport interface Server { x: string }\n---\n<script is:server>\nimport { x } from 'dep';\n${extra}return { x };\n</script>\n<i>{server.x}</i>`;
		const root = await project({
			...inside('node_modules/ui', { 'package.json': '{"name":"ui"}', 'T.xph': show() }),
			...inside('node_modules/ui/node_modules/dep', dep('nested')),
			...page(`import T from 'ui/T.xph';\nimport Own from './Own.xph';`, '<T /><Own />'),
			'src/Own.xph': show(),
			...inside('node_modules/dep', dep('project')),
		});
		expect(await render(root)).toBe('<i>nested</i><i>project</i>');
		// What the project has too is imported by name, wherever it is installed.
		await rm(join(root, 'node_modules/ui/node_modules'), { recursive: true });
		await write(root, {
			'node_modules/ui/T.xph': show(`await import('dep');\nawait import('node:fs');\n`),
		});
		expect(await render(root)).toBe('<i>project</i><i>project</i>');
		const { components } = await build(js(root), { write: false });
		const { server } = components.get(join(root, 'node_modules/ui/T.xph'))!.js!;
		expect(server!.code).toMatch(/from 'dep'[^]*import\('dep'\)[^]*import\('node:fs'\)/);
	});

	it('use the `imports` of their package in server blocks', async () => {
		const own = (value: string) => ({
			'package.json': `{"name":"${value}","type":"module","imports":{"#v":"./v.js"}}`,
			'v.js': `export const v = '${value}';`,
		});
		const show = `---\nexport interface Server { v: string }\n---\n<script is:server>\nimport { v } from '#v';\nreturn { v };\n</script>\n<i>{server.v}</i>`;
		const root = await project({
			...inside('node_modules/ui', { ...own('ui'), 'T.xph': show }),
			...page(`import T from 'ui/T.xph';\nimport Own from './Own.xph';`, '<T /><Own />'),
			'src/Own.xph': show,
			...own('app'),
		});
		expect(await render(root)).toBe('<i>ui</i><i>app</i>');
		await rm(join(root, 'v.js'));
		await write(root, {
			'package.json': '{"name":"app","type":"module"}',
			...page(`import T from 'ui/T.xph';`, '<T />'),
			'src/Own.xph': '',
		});
		expect(await render(root)).toBe('<i>ui</i>');
	});

	it('are linked to dependencies that only NODE_PATH has for the project', async () => {
		// As pnpm sets it for the commands of packages. Only a process of its own reads it.
		const root = await project({
			...inside('node_modules/ui', {
				'package.json': '{"name":"ui"}',
			}),
			'store/dep/package.json': '{"name":"dep","type":"module","main":"index.js"}',
			'store/dep/index.js': `export const x = 'stored';`,
		});
		await mkdir(join(root, 'node_modules/ui/node_modules'), { recursive: true });
		await symlink(
			join(root, 'store/dep'),
			join(root, 'node_modules/ui/node_modules/dep'),
			'junction',
		);
		const script = `import { ownDependency } from ${JSON.stringify(pathToFileURL(resolve('packages/xph/dist/packages.js')).href)};
console.log(ownDependency('dep', ${JSON.stringify(join(root, 'node_modules/ui'))}, ${JSON.stringify(root)}));`;
		const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
			encoding: 'utf8',
			env: { ...process.env, NODE_PATH: join(root, 'store') },
		});
		expect(output.trim()).toBe(join(root, 'store/dep/index.js'));
	});

	it('are accepted by TypeScript in index files with the client types', async () => {
		const root = await project({
			'index.ts': `export { default as Button } from './Button.xph';`,
			'Button.xph': '<b></b>',
		});
		const tsc = (...types: string[]) =>
			spawnSync(
				process.execPath,
				[
					resolve('node_modules/typescript/bin/tsc'),
					'--noEmit',
					'--ignoreConfig',
					'--module',
					'esnext',
					'--moduleResolution',
					'bundler',
					'--types',
					'',
					join(root, 'index.ts'),
					...types,
				],
				{ encoding: 'utf8', cwd: root },
			).stdout;
		expect(tsc()).toContain("Cannot find module './Button.xph'");
		expect(tsc(resolve('packages/xph/runtime/client.d.ts'))).toBe('');
	});

	it('are checked in index files, also when nothing uses them', async () => {
		const root = await project({
			...inside('node_modules/@acme/ui', ui),
			'node_modules/broken/index.ts': `export { default as A } from './None.xph';`,
			'dist/old.js': `export { default as A } from './None.xph';`,
			'tsconfig.json': '{"compilerOptions":{"paths":{"~/*":["./src/*"]}}}',
			'index.ts': `// './Comment.xph'
export { default as Page } from './src/Page.xph';
export { default as Alias } from '~/Page.xph';
export { default as Button } from '@acme/ui/Button.xph';
export { default as Typo } from './src/Pgae.xph';
import Other from '~/Other.xph';
`,
			'src/Page.xph': '<b></b>',
		});
		const config = { ...js(root), outDir: 'dist' };
		const found = await check(config);
		expect(found.map(({ message, filename }) => [message, filename])).toEqual([
			['Cannot find the component "./src/Pgae.xph".', join(root, 'index.ts')],
			['Cannot find the component "~/Other.xph".', join(root, 'index.ts')],
		]);
		// Not when asked about certain components.
		expect(await check(config, { files: [join(root, 'src/Page.xph')] })).toEqual([]);
	});

	it.each(['tsconfig', 'git'])('are not checked in build output: %s', async (by) => {
		const index = `export { default as A } from './A.xph';`;
		const root = await project({
			'src/index.ts': index,
			'src/A.xph': '<b></b>',
			'build/index.js': index,
			'index.js': index,
			...(by === 'git'
				? { '.gitignore': 'build/' }
				: { 'tsconfig.json': '{"compilerOptions":{"outDir":"build"}}' }),
		});
		if (by === 'git') execFileSync('git', ['init', '-q'], { cwd: root });
		const found = await check({ ...js(root), outDir: 'out' });
		expect(found.map(({ filename }) => filename)).toEqual([join(root, 'index.js')]);
	});

	it('are not checked in index files of other projects', async () => {
		const index = `export { default as A } from 'missing/A.xph';`;
		const root = await project({
			'package.json': '{"name":"app"}',
			'examples/demo/package.json': '{"name":"demo"}',
			'examples/demo/index.ts': index,
			'lib/index.ts': index,
			// The project may be in one of its workspace's packages.
			'packages/site/package.json': '{"name":"site"}',
			'packages/site/src/index.ts': index,
			'packages/site/src/Page.xph': '<b></b>',
		});
		const found = await check({ ...js(root), srcDir: 'packages/site/src', outDir: 'out' });
		expect(found.map(({ filename }) => filename)).toEqual([
			join(root, 'lib/index.ts'),
			join(root, 'packages/site/src/index.ts'),
		]);
	});

	it('can be in one namespace with types', async () => {
		const root = await project({
			...inside('node_modules/@acme/ui', {
				...ui,
				'form.ts': `export { default as Input } from './src/Input.xph';\nexport interface Field<T> { value: T }\n`,
				'form.js': '',
			}),
		});
		await rm(join(root, 'node_modules/@acme/ui/form.js'));
		const front = (size: string) => `import * as UI from '@acme/ui';
import { Form as F } from '@acme/ui';
type Size = ${size};
interface Field extends F.Field<string> { size?: UI.Size }
export interface Props { a?: UI.Form.Field<number>; b?: Field; c?: typeof UI.version }`;
		const body = '<UI.Button label="a" /><UI.Form.Input /><F.Input />{props.a?.value}';
		await write(root, page(front('UI.Size'), body));
		expect(await render(root)).toBe('<button>a</button><input><input>');
		const errors = async () =>
			(await build(js(root), { write: false })).diagnostics.map(({ message, start, end }) => [
				message,
				page(front('UI.Sise'), body)['src/Page.xph'].slice(start, end),
			]);
		await write(root, page(front('UI.Sise'), body));
		expect(await errors()).toEqual([
			[expect.stringContaining(`has no exported member 'Sise'`), 'Sise'],
		]);
		await write(root, page(front('UI.Size'), body.replace('?.value', '?.value.trim')));
		expect((await errors()).map(([message]) => message)).toEqual([
			expect.stringContaining(`'trim' does not exist on type 'number'`),
		]);
	});

	it('are found when an alias also matches', async () => {
		const root = await project({
			'tsconfig.json': '{"compilerOptions":{"paths":{"*":["./types/*"]}}}',
			...inside('node_modules/@acme/ui', ui),
			...page(`import B from '@acme/ui/Button.xph';`, '<B label="a" />'),
		});
		expect(await render(root)).toBe(button);
	});

	it('are one component by a symlink and by their package', async () => {
		const root = await project({
			...inside('packages/ui', ui),
			'app/package.json': '{"name":"app"}',
			'app/tsconfig.json':
				'{"compilerOptions":{"paths":{"~ui/*":["./node_modules/@acme/ui/src/*"]}}}',
			...inside(
				'app',
				page(
					`import A from '~ui/Button.xph';\nimport B from '../node_modules/@acme/ui/src/Button.xph';\nimport { Button } from '@acme/ui';`,
					'<A label="a" /><B label="a" /><Button label="a" />',
				),
			),
		});
		await mkdir(join(root, 'app/node_modules/@acme'), { recursive: true });
		await symlink(join(root, 'packages/ui'), join(root, 'app/node_modules/@acme/ui'), 'junction');
		expect(await render(join(root, 'app'))).toBe(button + button + button);
	});

	it('are listed with the names they render by', async () => {
		const root = await project({
			...inside('node_modules/@acme/ui', ui),
			...page(`import Button from '@acme/ui/button';`, '<Button label="a" />'),
		});
		const { components } = await inspectComponents(js(root));
		expect(components.map(({ name, imports }) => [name, imports])).toEqual([
			['npm/@acme/ui/src/Button', []],
			['Page', ['npm/@acme/ui/src/Button']],
		]);
	});

	it('explain what is wrong with an import', async () => {
		const root = await project({
			...inside('node_modules/@acme/ui', ui),
			...page(`import X from '@acme/ui/src/Input.txt.xph';\nimport Y from 'none/Y.xph';`, ''),
		});
		const { diagnostics } = await build(js(root), { write: false });
		expect(diagnostics.map((d) => d.message)).toEqual([
			expect.stringContaining('Cannot find the component "@acme/ui/src/Input.txt.xph"'),
			expect.stringContaining('Cannot find the component "none/Y.xph"'),
		]);
	});

	it('cannot be used in the browser, as in Astro', async () => {
		const root = await project({
			'src/Card.xph': '<b></b>',
			'src/s.ts': `import C from './Card.xph';\ndocument.title = String(C);`,
			'src/Page.xph': `<script>import './s.ts';</script>`,
		});
		const script = async (dev: boolean) => {
			const { components, diagnostics } = await build(js(root), { write: false, dev });
			expect(diagnostics).toEqual([]);
			const { assets } = components.get(join(root, 'src/Page.xph'))!;
			return assets.find((asset) => asset.type === 'js')!.content;
		};
		expect(await script(true)).toContain('xph components cannot be used in the browser.');
		const document = { title: '' };
		new Function('document', await script(false))(document);
		expect(document.title).toBe('[object Object]');
	});

	it.each([
		['a constant', 'export const Star = 5;'],
		['a destructured constant', 'export const { a: [Star] } = { a: [5] };'],
		['a list', 'const five = 5;\nexport { five as Star };'],
	])('are hidden by an export of the index file itself: %s', async (_, own) => {
		const root = await project({
			'src/ui/index.ts': `${own}\nexport * from './star';`,
			'src/ui/star.ts': `export { default as Star } from './Star.xph';`,
			'src/ui/Star.xph': '<i>star</i>',
			...page(`import { Star } from './ui';`, '<b>{Star}</b>'),
		});
		expect(await render(root)).toBe('<b>5</b>');
	});

	it('are not hidden by a type of the index file', async () => {
		const root = await project({
			'src/ui/index.ts': `type Star = 5;\nexport type { Star };\nexport * from './star';`,
			'src/ui/star.ts': `export { default as Star } from './Star.xph';`,
			'src/ui/Star.xph': '<i>star</i>',
			...page(`import { Star } from './ui';`, '<Star />'),
		});
		expect(await render(root)).toBe('<i>star</i>');
	});

	it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
		'are checked in projects with directories that cannot be read',
		async () => {
			const root = await project({
				'data/a.ts': '',
				'secret.ts': '',
				...page('', '<b></b>'),
			});
			await chmod(join(root, 'data'), 0);
			await chmod(join(root, 'secret.ts'), 0);
			try {
				expect(await check(js(root))).toEqual([]);
			} finally {
				await chmod(join(root, 'data'), 0o755);
			}
		},
	);

	it.each(['@acme/ui/Button.xph', '@acme/ui/button'])(
		'can be imported for their types only: %s',
		async (specifier) => {
			const front = `import type Button from '${specifier}';\ntype Button2 = typeof Button;`;
			const root = await project({
				...inside('node_modules/@acme/ui', ui),
				...page(front, '<b></b>'),
			});
			expect(await render(root)).toBe('<b></b>');
			await write(root, page(front, '<Button label="a" />'));
			const { diagnostics } = await build(js(root), { write: false });
			expect(diagnostics.map((d) => d.message)).toEqual([
				`<Button> cannot be rendered because it was imported using 'import type'. Remove "type".`,
			]);
		},
	);

	it('are not type checked with the options of the project', async () => {
		const block = (code: string) => `<script is:server>\n${code}\n</script><b></b>`;
		const unchecked = block(`const items = ['a'];\nitems[0].toUpperCase();`);
		const root = await project({
			'tsconfig.json': '{"compilerOptions":{"strict":true,"noUncheckedIndexedAccess":true}}',
			...inside('node_modules/ui', { 'package.json': '{"name":"ui"}', 'T.xph': unchecked }),
			...page(`import T from 'ui/T.xph';`, '<T />'),
		});
		const errors = async () =>
			(await build(js(root), { write: false })).diagnostics.map((d) => d.filename);
		expect(await errors()).toEqual([]);
		await write(root, { 'src/Own.xph': unchecked });
		expect(await errors()).toEqual([join(root, 'src/Own.xph')]);
		// Code that cannot run is still an error.
		await rm(join(root, 'src/Own.xph'));
		await write(root, { 'node_modules/ui/T.xph': block('const = 1;') });
		expect(await errors()).toContain(join(root, 'node_modules/ui/T.xph'));
	});

	it('are not type checked in browser scripts', async () => {
		const script = (code: string) => `<b></b><script>${code}</script>`;
		const root = await project({
			...inside('node_modules/ui', {
				'package.json': '{"name":"ui"}',
				'a.js': 'export const a = (x) => x;',
				'T.xph': script(
					`import { a } from './a.js';\ndocument.querySelector('b').click();\nfunction f(x) { a(x); }\nf(1);`,
				),
			}),
			...page(`import T from 'ui/T.xph';`, '<T />'),
		});
		const errors = async () =>
			(await build(js(root), { write: false })).diagnostics.map((d) => d.filename);
		expect(await errors()).toEqual([]);
		await write(root, { 'src/Own.xph': script(`document.querySelector('b').click();`) });
		expect(await errors()).toEqual([join(root, 'src/Own.xph')]);
	});

	it.each(['php', 'rust', 'go', 'js'] as Target[])(
		'can import JavaScript without types: %s',
		async (target) => {
			const root = await project({
				...inside('node_modules/ui', {
					'package.json': '{"name":"ui","type":"module"}',
					'Button.xph': `---\nimport { label } from './label.js';\nimport { mark } from 'mark';\n---\n<button>{label}{mark}</button>`,
					'label.js': `export { label } from './text.js';`,
					'text.js': `export const label = 'a';`,
				}),
				...inside('node_modules/mark', {
					'package.json': '{"name":"mark","type":"module","main":"index.js"}',
					'index.js': `export const mark = '!';`,
				}),
				...page(`import Button from 'ui/Button.xph';`, '<Button />'),
			});
			const { diagnostics } = await build({ root, target, outDir: 'out' }, { write: false });
			expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			if (target === 'js') expect(await render(root)).toBe('<button>a!</button>');
		},
	);

	it('use the build of their dependencies for the runtime', async () => {
		const root = await project({
			...inside('node_modules/ui', {
				'package.json': '{"name":"ui"}',
				'T.xph': `<script is:server>\nimport { x } from 'dep';\nx();\n</script><b></b>`,
			}),
			...inside('node_modules/ui/node_modules/dep', {
				'package.json': JSON.stringify({
					name: 'dep',
					type: 'module',
					exports: { types: './n.d.ts', workerd: './w.js', node: './n.js' },
				}),
				'w.js': 'export const x = () => {};',
				'n.js': 'export const x = () => {};',
				'n.d.ts': 'export declare const x: () => void;',
			}),
			'src/pages/index.xph': `---\nimport T from 'ui/T.xph';\n---\n<T />`,
		});
		const config = { ...js(root), outDir: 'dist/server' };
		const output = async (run: typeof build | typeof buildWorker) => {
			expect((await run(config)).diagnostics).toEqual([]);
			return readFile(join(root, 'dist/server/components/npm/ui/T.js'), 'utf8');
		};
		expect(await output(build)).toContain('/node_modules/ui/node_modules/dep/n.js"');
		expect(await output(buildWorker)).toContain('/node_modules/ui/node_modules/dep/w.js"');
	});

	it('have the path of their source in debug builds for PHP', async () => {
		const root = await project({
			...inside('node_modules/@acme/ui', ui),
			...page(`import { Card } from '@acme/ui';`, '<Card />'),
		});
		const sources = async (debug: boolean) => {
			const { manifest } = await build({ root, target: 'php', outDir: 'out', debug });
			return Object.entries(manifest).flatMap(([id, { source }]) => (source ? [[id, source]] : []));
		};
		expect(await sources(false)).toEqual([]);
		expect(await sources(true)).toEqual([
			['npm/@acme/ui/src/Button', '../node_modules/@acme/ui/src/Button.xph'],
			['npm/@acme/ui/src/Card', '../node_modules/@acme/ui/src/Card.xph'],
		]);
		expect(await readFile(join(root, 'out/manifest.php'), 'utf8')).toContain(
			'../node_modules/@acme/ui/src/Card.xph',
		);
	});

	it('do not change the Go names of the project', async () => {
		const button = `---\nexport interface Props { a: string }\n---\n<b>{props.a}</b>`;
		const root = await project({
			...inside('node_modules/ui', { 'package.json': '{"name":"ui"}', 'Button.xph': button }),
			'src/forms/Button.xph': button,
			...page(`import Button from 'ui/Button.xph';`, '<Button a="a" />'),
		});
		await build({ root, target: 'go', outDir: 'views' });
		const files = await Promise.all(
			(await readdir(join(root, 'views')))
				.filter((name) => name.endsWith('.go'))
				.map((name) => readFile(join(root, 'views', name), 'utf8')),
		);
		const props = files.flatMap((code) => [...code.matchAll(/^type (\w+Props) /gm)]);
		expect(props.map(([, name]) => name).sort()).toEqual([
			'ButtonProps',
			'NpmUIButtonProps',
			'PageProps',
		]);
	});

	it('have the same Go files in the editor as in a build', async () => {
		const block =
			'---\nexport interface Server { a: string }\n---\n<script is:server>\nreturn Server{A: "a"}\n</script><b>{server.a}</b>';
		const root = await project({
			...inside('node_modules/ui', { 'package.json': '{"name":"ui"}', 'Text.xph': block }),
			...page(`import Text from 'ui/Text.xph';`, '<Text />'),
		});
		const config = { root, target: 'go' as Target, outDir: 'views' };
		const { components, diagnostics } = await build(config);
		expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		class Client extends GoClient {
			files = () =>
				this.generated.link(
					pathToFileURL(join(root, 'src/Page.xph')).href,
					components.get(join(root, 'src/Page.xph'))!,
				);
		}
		const client = new Client(
			config,
			{ command: 'gopls' },
			undefined,
			() => {},
			() => {},
		);
		const text = [...(await client.files())!].find(([, code]) => code.includes('//line '))!;
		expect(text[1]).toContain('//line ../node_modules/ui/Text.xph:');
		expect(await readFile(join(root, 'views', text[0]), 'utf8')).toContain(
			'//line ../node_modules/ui/Text.xph:',
		);
	});

	it('must not share an id', async () => {
		const root = await project({
			...inside('node_modules/@acme/ui', ui),
			...inside('node_modules/other/node_modules/@acme/ui', ui),
			'node_modules/other/package.json': '{"name":"other"}',
			'node_modules/other/Other.xph': `---\nimport B from '@acme/ui/button';\n---\n<B label="b" />`,
			...page(
				`import B from '@acme/ui/button';\nimport Other from 'other/Other.xph';`,
				'<B label="a" /><Other />',
			),
		});
		const lock = join(root, 'node_modules/.package-lock.json');
		await writeFile(lock, '{}');
		const error = await build(js(root), { write: false }).catch((e) => e);
		expect(error.message).toContain('Two components have the id npm/@acme/ui/src/Button');
		// An install can fix it, so `xph dev` watches for one.
		expect(inputsOf(error)).toContain(lock);
	});
});

it('goes to the definition of a component of a package', async () => {
	const source = `---
import { Button } from '@acme/ui';
import * as UI from '@acme/ui';
---
<Button label="a" /><UI.Card />
{[1].map((n) => <UI.Text>{({ upper }) => <b>{upper('a')}</b>}</UI.Text>)}`;
	const root = await project({
		...inside('node_modules/@acme/ui', ui),
		'src/Page.xph': source,
	});
	const server = new LanguageServer(() => {}, { root, target: 'js' });
	const uri = pathToFileURL(join(root, 'src/Page.xph')).href;
	server.documents.set(uri, { text: source, version: 1 });
	const definition = async (at: string) => {
		const before = source.slice(0, source.indexOf(at) + 1).split('\n');
		const found = (await server.query('textDocument/definition', {
			textDocument: { uri },
			position: { line: before.length - 1, character: before.at(-1)!.length },
		})) as any;
		return [found].flat()[0]?.uri;
	};
	const file = (name: string) => pathToFileURL(join(root, 'node_modules/@acme/ui', name)).href;
	expect(await definition('Button }')).toBe(file('src/Button.xph'));
	expect(await definition('Button label')).toBe(file('src/Button.xph'));
	expect(await definition('UI.Card')).toBe(file('src/Card.xph'));
	expect(await definition('UI.Text')).toBe(file('src/Text.server.xph'));
	expect(await definition(`'@acme`)).toBe(file('index.ts'));
});
