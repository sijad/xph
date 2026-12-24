import { afterAll, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LanguageServer } from '../packages/language-server/src/index.js';
import {
	build,
	createBuilder,
	position,
	renderComponent,
	type Config,
} from '../packages/xph/src/index.js';
import react from '../packages/xph-islands/src/react.js';
import vue from '../packages/xph-islands/src/vue.js';

const roots: string[] = [];
afterAll(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

const tsconfig = (paths: Record<string, string[]>, more = {}) =>
	JSON.stringify({ ...more, compilerOptions: { paths } });

async function project(files: Record<string, string>) {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-aliases-')));
	roots.push(root);
	await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
	for (const [file, content] of Object.entries({ 'package.json': '{"type":"module"}', ...files })) {
		await mkdir(dirname(join(root, file)), { recursive: true });
		await writeFile(join(root, file), content);
	}
	return root;
}
const errors = (result: { diagnostics: { severity: string; message: string }[] }) =>
	result.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message);
const assetsOf = async (result: Awaited<ReturnType<typeof build>>, type: string) => {
	const files = new Set(
		[...result.components.values()].flatMap(({ assets }) =>
			assets.filter((asset) => asset.type === type).map((asset) => asset.content),
		),
	);
	return [...files].join('\n');
};

const files = {
	// The nearest tsconfig.json may take its aliases from another.
	'tsconfig.json': '{ "extends": "./config/base.json" }',
	'config/base.json': tsconfig({ '~/*': ['../src/*'], '#theme': ['../src/theme/main.css'] }),
	'src/ui/Card.xph':
		'---\nexport interface Props { title: string }\n---\n<b>{props.title}</b><slot />',
	'src/ui/logo.svg': '<svg viewBox="0 0 2 4"><path id="logo" /></svg>',
	'src/theme/main.css': "@import '~/theme/base.css';\n.main { color: red; }",
	'src/theme/base.css': '.base { color: green; }',
	'src/theme/box.module.css':
		'.box { composes: edge from "~/theme/edge.module.css"; color: blue; }',
	'src/theme/edge.module.css': '.edge { border: 0; }',
	'src/theme/_colors.scss': '$brand: #abcdef;',
	'src/lib/data.ts': "import type { Kind } from '~/lib/types';\nexport const kind: Kind = 'a';",
	'src/lib/types.ts': "export type Kind = 'a' | 'b';\nexport interface Item { kind: Kind }",
	'src/lib/browser.ts': "export const marker: string = 'browser-marker';",
	'src/pages/Page.xph': `---
import Card from '~/ui/Card.xph';
import Logo from '~/ui/logo.svg';
import '#theme';
import box from '~/theme/box.module.css';
import { kind } from '~/lib/data';
import type { Item } from '~/lib/types';
export interface Props { item: Item }
export interface Server { upper: string }
---
<script is:server>
import { kind as own } from '~/lib/data.ts';
const { kind: lazy } = await import('~/lib/data.ts');
return { upper: (props.item.kind + own + lazy).toUpperCase() };
</script>
<Card title={kind}><Logo /><i class={box.box}>{server.upper}</i></Card>
<style lang="scss">
@use '~/theme/colors';
i { color: colors.$brand; }
</style>
<style>@import '~/theme/base.css';</style>
<script>
import { marker } from '~/lib/browser';
console.log(marker.length);
document.title = marker;
</script>
<script src="~/lib/browser.ts"></script>
`,
};

it('resolves aliases in components, styles, scripts and server blocks', async () => {
	const root = await project(files);
	const config: Config = { target: 'js', root };
	const result = await build(config);
	expect(errors(result)).toEqual([]);
	const css = await assetsOf(result, 'css');
	for (const part of ['.base', '.main', 'border', '#abcdef']) expect(css).toContain(part);
	expect(await assetsOf(result, 'js')).toContain('browser-marker');
	const { default: page } = await import(
		pathToFileURL(join(result.outDir, 'components/pages/Page.js')).href
	);
	const html = await page.render({ item: { kind: 'b' } });
	expect(html).toContain('<b>a</b>');
	expect(html).toContain('id="logo"');
	expect(html).toMatch(/<i class="[^"]*box[^"]*edge[^"]*"[^>]*>BAA<\/i>/);
	expect(result.inputs).toContain(join(root, 'config/base.json'));
});

it('resolves aliases in islands', async () => {
	const root = await project({
		'tsconfig.json': tsconfig({ '~/*': ['./src/*'] }),
		'src/ui/Counter.tsx':
			"import { label } from '~/lib/label';\nimport '~/ui/counter.css';\nexport default ({ n }: { n: number }) => <b>{label}{n}</b>;",
		'src/ui/counter.css': "@import '~/ui/more.css';\n.counter { color: red; }",
		'src/ui/more.css': '.more { color: red; }',
		'src/lib/label.ts':
			"export const label = 'label-marker';\nexport interface Clock { at: number }",
		'src/ui/Clock.vue':
			"<script setup lang=\"ts\">\nimport type { Clock } from '~/lib/label';\nimport { label } from '~/lib/label';\ndefineProps<Clock>();\n</script>\n<template><i>{{ label }}{{ at }}</i></template>\n<style lang=\"scss\">@use '~/ui/tint'; .clock { color: tint.$tint; }</style>",
		'src/ui/_tint.scss': '$tint: #123456;',
		'src/setup.ts': "document.title = 'setup-marker';",
		'src/Page.xph':
			"---\nimport Counter from '~/ui/Counter';\nimport Clock from '~/ui/Clock.vue';\n---\n<Counter publicClientData={{ n: 1 }} /><Clock publicClientData={{ at: 1 }} />",
	});
	const config: Config = {
		target: 'js',
		root,
		renderers: [react(), vue({ appEntrypoint: '~/setup' })],
	};
	for (const dev of [false, true]) {
		const result = await build(config, { dev });
		expect(errors(result)).toEqual([]);
		const js = await assetsOf(result, 'js');
		for (const part of ['label-marker', 'setup-marker']) expect(js).toContain(part);
		expect(js).toMatch(/props: ?\{\s*at: ?\{/);
		const css = await assetsOf(result, 'css');
		for (const part of ['.more', '.counter', '#123456']) expect(css).toContain(part);
	}
	const { html } = await renderComponent(config, 'Page', {});
	expect(html).toContain('name="ui/Counter.tsx"');
	// The aliased file still says which props the island takes.
	await writeFile(
		join(root, 'src/Page.xph'),
		"---\nimport Counter from '~/ui/Counter';\n---\n<Counter publicClientData={{ n: 'one' }} />",
	);
	expect(errors(await build(config)).join()).toContain(
		"'string' is not assignable to type 'number'",
	);
});

it('uses the nearest tsconfig.json, and follows its changes', async () => {
	const root = await project({
		'tsconfig.json': tsconfig({ '~/*': ['./src/a/*'] }),
		'src/a/word.ts': "export const word = 'first';",
		'src/b/word.ts': "export const word = 'second';",
		'src/c/tsconfig.json': tsconfig({ '~/*': ['./own/*'] }),
		'src/c/own/word.ts': "export const word = 'third';",
		'src/Page.xph': "---\nimport { word } from '~/word';\n---\n<p>{word}</p>",
		'src/c/Other.xph': "---\nimport { word } from '~/word';\n---\n<p>{word}</p>",
	});
	const builder = createBuilder({ target: 'js', root });
	let result = await builder();
	const output = (name: string) => readFile(join(result.outDir, 'components', name), 'utf8');
	expect(errors(result)).toEqual([]);
	expect(await output('Page.js')).toContain('first');
	expect(await output('c/Other.js')).toContain('third');
	await writeFile(join(root, 'tsconfig.json'), tsconfig({ '~/*': ['./src/b/*'] }));
	result = await builder({ changed: [join(root, 'tsconfig.json')] });
	expect(errors(result)).toEqual([]);
	expect(await output('Page.js')).toContain('second');
});

it('names the file that an alias stands for when it is missing', async () => {
	const root = await project({
		'tsconfig.json': tsconfig({ '~/*': ['./src/*'] }),
		'src/Page.xph': "---\nimport Card from '~/Card.xph';\n---\n<Card />",
	});
	await expect(build({ target: 'js', root })).rejects.toThrow(join(root, 'src/Card.xph'));
});

it('follows aliases in the editor', async () => {
	const root = await project({
		...files,
		'src/Menu.tsx': 'export const Menu = { Item: ({ n }: { n: number }) => <b>{n}</b> };',
		'src/Page.xph': `---
import Card from '~/ui/Card.xph';
import { kind } from '~/lib/data';
import { Menu } from '~/Menu';
---
<Card title={kind} />
<Menu.Item publicClientData={{ n: 1 }} />
<script>
import { marker } from '~/lib/browser';
import logo from '~/ui/logo.svg';
console.log(marker, logo.width);
</script>
<script src="~/lib/browser.ts"></script>`,
	});
	const server = new LanguageServer(() => {}, { target: 'js', root, renderers: [react()] });
	const uri = pathToFileURL(join(root, 'src/Page.xph')).href;
	const text = await readFile(join(root, 'src/Page.xph'), 'utf8');
	server.documents.set(uri, { text, version: 1 });
	const definition = async (marker: string) => {
		const found = await server.query('textDocument/definition', {
			textDocument: { uri },
			position: position(text, text.indexOf(marker.replace('|', '')) + marker.indexOf('|')),
		});
		return [found ?? []].flat().map((location: any) => location.uri);
	};
	try {
		const uriOf = (file: string) => pathToFileURL(join(root, 'src', file)).href;
		expect(await definition('<Ca|rd')).toEqual([uriOf('ui/Card.xph')]);
		expect(await definition('{ki|nd}')).toEqual([uriOf('lib/data.ts')]);
		expect(await definition('<Menu.It|em')).toEqual([uriOf('Menu.tsx')]);
		expect(await definition('log(mar|ker')).toEqual([uriOf('lib/browser.ts')]);
		expect(await definition('src="~/lib/brow|ser')).toEqual([uriOf('lib/browser.ts')]);
		const ask = (method: string, marker: string) =>
			server.query(`textDocument/${method}`, {
				textDocument: { uri },
				position: position(text, text.indexOf(marker.replace('|', '')) + marker.indexOf('|')),
			});
		expect(JSON.stringify(await ask('hover', 'logo.wid|th'))).toContain('width: number');
		const { items } = await ask('completion', 'logo.|width');
		expect(items.map((item: any) => item.label)).toEqual(
			expect.arrayContaining(['src', 'width', 'height', 'format']),
		);
	} finally {
		await server.handle({ id: 1, method: 'shutdown', params: {} });
	}
});

it('takes values from packages whose types an alias declares', async () => {
	const root = await project({
		'tsconfig.json': tsconfig({ '*': ['./types/*'], exact: ['./types/exact.d.ts'] }),
		'types/legacy.d.ts': 'export const v: string;\nexport interface Clock { at: number }',
		'types/exact.d.ts': 'export const w: string;',
		'types/vue.d.ts': 'export function ref<T>(value: T): { value: T };',
		'src/Clock.vue': `<script setup lang="ts">
import { ref } from 'vue';
import { v, type Clock } from 'legacy';
defineProps<Clock>();
const n = ref(v);
</script>
<template><i>{{ n }}{{ at }}</i></template>`,
		'src/Page.xph': `---
import { w } from 'exact';
import Clock from './Clock.vue';
export interface Server { text: string }
---
<script is:server>
import { v } from 'legacy';
import { w } from 'exact';
return { text: v + w };
</script>
<p>{server.text}{w}</p><Clock publicClientData={{ at: 1 }} />
<script>import { w } from 'exact'; document.title = w;</script>`,
	});
	// The packages, beside those of this repository.
	await rm(join(root, 'node_modules'));
	await mkdir(join(root, 'node_modules'));
	for (const name of ['vue', 'typescript'])
		await symlink(resolve('node_modules', name), join(root, 'node_modules', name), 'junction');
	for (const [name, code] of [
		['legacy', "export const v = 'legacy-marker';"],
		['exact', "export const w = 'exact-marker';"],
	]) {
		const directory = join(root, 'node_modules', name);
		await mkdir(directory);
		await writeFile(
			join(directory, 'package.json'),
			JSON.stringify({ name, type: 'module', exports: './index.js' }),
		);
		await writeFile(join(directory, 'index.js'), code);
	}
	const config: Config = { target: 'js', root, renderers: [vue()] };
	const result = await build(config);
	expect(errors(result)).toEqual([]);
	const js = await assetsOf(result, 'js');
	for (const part of ['legacy-marker', 'exact-marker']) expect(js).toContain(part);
	expect(js).toMatch(/props: ?\{\s*at: ?\{/);
	const rendered = await renderComponent(config, 'Page', {});
	expect(errors(rendered)).toEqual([]);
	expect(rendered.html).toContain('<p>legacy-markerexact-markerexact-marker</p>');
});

it('recompiles styles imported through an alias without an extension', async () => {
	const root = await project({
		'tsconfig.json': tsconfig({ '#theme': ['./src/t.css'] }),
		'src/t.css': '.a { color: red; }',
		'src/Page.xph': "---\nimport '#theme';\n---\n<p>a</p>",
		'src/Plain.xph': '<p>b</p>',
	});
	const builder = createBuilder({ target: 'js', root });
	const first = await builder();
	expect(await assetsOf(first, 'css')).toContain('red');
	const postcss = join(root, 'postcss.config.cjs');
	await writeFile(
		postcss,
		"module.exports = { plugins: [{ postcssPlugin: 'blue', Declaration(d) { if (d.value === 'red') d.value = 'blue'; } }] };",
	);
	const second = await builder({ changed: [postcss] });
	const css = await assetsOf(second, 'css');
	expect(css).not.toContain('red');
	expect(css).toMatch(/blue|#00f/);
	const plain = join(root, 'src/Plain.xph');
	expect(second.components.get(plain)).toBe(first.components.get(plain));
});
