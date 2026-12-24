import { afterAll, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
	build,
	compile,
	createBuilder,
	updateOf,
	type BuildResult,
} from '../packages/xph/src/index.js';
import react from '../packages/xph-islands/src/react.js';
import svelte from '../packages/xph-islands/src/svelte.js';
import vue from '../packages/xph-islands/src/vue.js';

const roots: string[] = [];
afterAll(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

/** A project that installs one of the Sass packages. */
async function projectWith(compiler: string, files: Record<string, string>) {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-sass-')));
	roots.push(root);
	await mkdir(join(root, 'node_modules'));
	for (const name of [compiler, 'react', 'react-dom', 'vue', 'svelte', 'typescript'])
		await symlink(resolve('node_modules', name), join(root, 'node_modules', name), 'junction');
	for (const [file, content] of Object.entries({
		'package.json': '{"type":"module"}',
		...files,
	})) {
		await mkdir(dirname(join(root, file)), { recursive: true });
		await writeFile(join(root, file), content);
	}
	return root;
}
const messages = (result: { diagnostics: { message: string }[] }) =>
	result.diagnostics.map((d) => d.message);
const sheets = async (result: BuildResult, page = 'Page') =>
	(
		await Promise.all(
			result.manifest[page].assets
				.filter((asset) => asset.type === 'css')
				.map((asset) => readFile(join(result.outDir, asset.url), 'utf8')),
		)
	).join('');

describe.each(['sass', 'sass-embedded'])('Sass from %s', (compiler) => {
	const project = (files: Record<string, string>) => projectWith(compiler, files);

	it('compiles style blocks, imports, partials and packages', async () => {
		const root = await project({
			'node_modules/theme/package.json': '{"name":"theme","sass":"./index.scss"}',
			'node_modules/theme/index.scss': '$brand: teal;',
			'node_modules/theme/parts/_box.scss': '@mixin box { margin: 1px }',
			'src/_vars.scss': '$color: red;',
			'src/site.scss':
				"@use 'theme';\n@use 'theme/parts/box';\n// A comment.\nbody { color: theme.$brand; .in & { @include box.box } }",
			'src/old.sass': '.old\n  color: gold',
			'src/Page.xph': `---
import './site.scss';
import './old.sass';
---
<p>x</p>
<style lang="scss">
	@use './vars';
	p { &:hover { color: vars.$color } :global(b) { margin: 0 } }
</style>
<style lang="sass" is:global>
	$size: 2px
	i
		padding: $size
</style>`,
		});
		const run = createBuilder({ target: 'js', root });
		const first = await run();
		expect(messages(first)).toEqual([]);
		const css = await sheets(first);
		expect(css).toContain('body{color:teal}.in body{margin:1px}');
		expect(css).toContain('.old{color:gold}');
		expect(css).toMatch(/p\[data-xph-\w+\]:hover\{color:red\}p\[data-xph-\w+\] b\{margin:0\}/);
		expect(css).toContain('i{padding:2px}');

		const partial = join(root, 'src/_vars.scss');
		expect(first.inputs).toContain(partial);
		expect(first.inputs.filter((file) => file.includes('node_modules'))).toEqual([]);
		await writeFile(partial, '$color: blue;');
		const second = await run({ changed: [partial] });
		expect(await sheets(second)).toContain(':hover{color:#00f}');
		expect(updateOf(first, second, [partial])).toBe('styles');
	});

	it('gives the classes of Sass modules to components, scripts and islands', async () => {
		const root = await project({
			'src/card.module.scss': '.card { &-title { color: red } &.on { color: blue } }',
			'src/Box.tsx':
				"import styles from './card.module.scss';\nexport default () => <b className={styles.on}>box</b>;",
			'src/Tag.vue':
				'<template><i class="tag">x</i></template><style scoped lang="scss">$c: red; .tag { &:hover { color: $c } }</style>',
			'src/Meter.svelte':
				'<u class="meter">x</u><style lang="sass">\n\t.meter\n\t\t&:hover\n\t\t\tcolor: red\n</style>',
			'src/Page.xph': `---
import styles from './card.module.scss';
import Box from './Box.tsx';
import Tag from './Tag.vue';
import Meter from './Meter.svelte';
---
<p class={styles['card-title']} /><Box /><Tag /><Meter />
<script>import styles from './card.module.scss';
document.title = styles.card;</script>`,
		});
		const result = await build({
			target: 'js',
			root,
			renderers: [react(), vue(), svelte()],
		});
		expect(messages(result)).toEqual([]);
		const css = await sheets(result);
		expect(css).toMatch(/\.tag\[data-v-\w+\]:hover,\.meter\.svelte-\w+:hover\{color:red\}/);
		const [title] = /_card-title_\w{8}/.exec(css)!;
		expect(css.split(title)).toHaveLength(2);
		const { js } = result.components.get(join(root, 'src/Page.xph'))!;
		expect(JSON.stringify(js)).toContain(title);
	});

	it('composes classes of plain and Sass files, as Astro does', async () => {
		const root = await project({
			'src/plain.css': '.plain { color: red }',
			'src/sizes.module.scss': '$size: 11px;\n.small { font-size: $size }',
			'src/a.module.css':
				".a { composes: small from './sizes.module.scss'; composes: plain from './plain.css'; color: blue }",
			'src/Page.xph': "---\nimport s from './a.module.css';\n---\n<p class={s.a} />",
		});
		const result = await build({ target: 'js', root });
		expect(messages(result)).toEqual([]);
		expect(await sheets(result)).toMatch(
			/^\._small_\w+\{font-size:11px\}\s*\._plain_\w+\{color:red\}\._a_\w+\{color:#00f\}\s*$/,
		);
		const { js } = result.components.get(join(root, 'src/Page.xph'))!;
		expect(JSON.stringify(js)).toMatch(/_a_\w{8} _small_\w{8} _plain_\w{8}/);
	});

	it('compiles the Sass files that modules compose from', async () => {
		const root = await project({
			'src/_size.scss': '$size: 11px;',
			'src/root.module.sass': "// It's indented\n.root\n  &-one\n    margin: 0",
			'src/base.module.scss':
				"@use './size';\n// It's a comment\n.btn { &-big { composes: root-one from './root.module.sass'; font-size: size.$size } }",
			'src/plain.scss': "// It's plain\n.plain { &-x { color: red } }",
			'src/a.module.scss':
				".a { composes: btn-big from './base.module.scss'; composes: plain-x from './plain.scss'; color: blue }",
			'src/Page.xph': "---\nimport s from './a.module.scss';\n---\n<p class={s.a} />",
		});
		const result = await build({ target: 'js', root });
		expect(messages(result)).toEqual([]);
		expect(await sheets(result)).toMatch(
			/^\._root-one_\w+\{margin:0\}\s*\._btn-big_\w+\{font-size:11px\}\s*\._plain-x_\w+\{color:red\}\._a_\w+\{color:#00f\}\s*$/,
		);
		const { js } = result.components.get(join(root, 'src/Page.xph'))!;
		expect(JSON.stringify(js)).toMatch(/_a_\w{8} _btn-big_\w{8} _root-one_\w{8} _plain-x_\w{8}/);
		expect(result.inputs).toContain(join(root, 'src/_size.scss'));
	});

	it('compiles the Sass files that CSS imports', async () => {
		const root = await project({
			'src/x.scss': '$c: red; p { b { color: $c } }',
			'src/a.css': '@import "./x.scss";',
			'src/Tag.vue': '<template><i>x</i></template><style>@import "./x.scss";</style>',
			'src/Page.xph': "---\nimport './a.css';\n---\n<p>x</p>",
			'src/Styled.xph': '<p>x</p><style>@import "./x.scss";</style>',
			'src/Island.xph': "---\nimport Tag from './Tag.vue';\n---\n<Tag />",
		});
		const result = await build({ target: 'js', root, renderers: [vue()] });
		expect(messages(result)).toEqual([]);
		for (const page of ['Page', 'Styled', 'Island'])
			expect(await sheets(result, page), page).toContain('p b{color:red}');
	});

	it('watches the files that code loads when it does not compile', async () => {
		const root = await project({
			'node_modules/theme/package.json': '{"name":"theme","sass":"./index.scss"}',
			'node_modules/theme/index.scss': '',
			'shared/_tokens.scss': "@forward 'more';",
			'shared/more/_index.sass': '$y: 1px',
			'src/a.scss': "@use 'theme';\n@use '../shared/tokens';\np { color: tokens.$x }",
			'src/Page.xph': "---\nimport './a.scss';\n---\n<p>x</p>",
		});
		const run = createBuilder({ target: 'js', root });
		const first = await run();
		expect(messages(first)).toEqual([expect.stringContaining('Undefined variable.')]);
		const partial = join(root, 'shared/_tokens.scss');
		expect(first.inputs).toEqual(
			expect.arrayContaining([partial, join(root, 'shared/more/_index.sass')]),
		);
		await writeFile(partial, '$x: red;');
		const second = await run({ changed: [partial] });
		expect(messages(second)).toEqual([]);
		expect(await sheets(second)).toContain('p{color:red}');
	});

	it('reports errors where they are', async () => {
		const root = await project({ 'bad.scss': '$a: 1;\n.a { b: $none }' });
		const check = async (source: string) => {
			const result = await compile(source, {
				target: 'js',
				root,
				filename: join(root, 'Page.xph'),
			});
			return result.diagnostics.map((d) => [d.message, source.slice(d.start).slice(0, 5)]);
		};
		for (const [lang, code] of [
			['scss', '\n\tp {\n\t\tcolor: $nope;\n\t}\n'],
			['sass', '\n\tp\n\t\tcolor: $nope\n'],
		])
			expect(await check(`<p>é</p>\n<style lang="${lang}">${code}</style>`)).toEqual([
				['Asset: Undefined variable.', '$nope'],
			]);
		const file = join(root, 'bad.scss');
		expect(await check("---\nimport './bad.scss';\n---\n<p />")).toEqual([
			[`Asset: ${file}:2:9: Undefined variable.`, expect.any(String)],
		]);
		expect(await check('<p />\n<style lang="scss">@use "./bad";</style>')).toEqual([
			[`Asset: ${file}:2:9: Undefined variable.`, '<styl'],
		]);
		// A class of a module that cannot be read, or that it lacks, is no second error.
		await writeFile(join(root, 'bad.module.scss'), '.a { b: $none }');
		await writeFile(join(root, 'good.module.scss'), '.a { color: red }');
		const listed = (module: string) =>
			check(
				`---\nimport s from './${module}.module.scss';\n---\n<p class:list={{ [s.on]: true }} />`,
			);
		expect(await listed('bad')).toEqual([
			[`Asset: ${join(root, 'bad.module.scss')}:1:9: Undefined variable.`, expect.any(String)],
		]);
		expect(await listed('good')).toEqual([
			['The CSS module has no class "on". It has: a.', 'on]: '],
		]);
		expect(await check('<p />\n<style lang="less">p {}</style>')).toEqual([
			['Asset: Styles take CSS, "scss" or "sass", not "less".', '<styl'],
		]);
	});
});
