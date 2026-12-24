import { afterAll, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
	build,
	compile,
	createBuilder,
	renderComponent,
	updateOf,
	type BuildResult,
} from '../packages/xph/src/index.js';
import react from '../packages/xph-islands/src/react.js';
import vue from '../packages/xph-islands/src/vue.js';

const roots: string[] = [];
afterAll(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

async function project(files: Record<string, string>) {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-css-modules-')));
	roots.push(root);
	await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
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
/** The stylesheets a page loads, in order: a component's imports, its dependencies, then the rest. */
const sheets = (result: BuildResult, page = 'Page') => {
	const urls = new Set<string>();
	const visit = (id: string) => {
		const { assets, dependencies } = result.manifest[id];
		const add = (leading: boolean) => {
			for (const asset of assets)
				if (asset.type === 'css' && !!asset.leading === leading) urls.add(asset.url);
		};
		add(true);
		dependencies.forEach(visit);
		add(false);
	};
	visit(page);
	return Promise.all([...urls].map((url) => readFile(join(result.outDir, url), 'utf8')));
};
const page = (front: string, body: string) => `---\n${front}\n---\n${body}`;
const card = '.card { color: red } .is-on { color: blue }';

describe('CSS modules in components', () => {
	it('renders the names that the stylesheet has', async () => {
		const root = await project({
			'src/card.module.css': `${card}
#top :global(.dark) .card { animation: spin 1s, elsewhere 1s; list-style: disc }
@keyframes spin { to { rotate: 1turn } }
:global .bare { color: green }`,
			'src/Page.xph': page(
				"import styles, { card as named } from './card.module.css';\nimport { default as all } from './card.module.css';\nexport interface Props { state: string; on: boolean }\nconst fixed = `x ${styles.card}`;",
				`<p id={styles.top} class={styles.card} /><i class={styles[props.state]} /><b class:list={['a', styles.card, { [styles['is-on']]: props.on }]} /><u class={fixed} /><s class={named} /><em class={all.card} />`,
			),
		});
		const config = { target: 'js' as const, root };
		const result = await build(config);
		expect(messages(result)).toEqual([]);
		const [css, ...rest] = await sheets(result);
		expect(rest).toEqual([]);
		const [, name] = /\.(_card_\w{8})\{color:red\}/.exec(css)!;
		const [, on] = /\.(_is-on_\w{8})\{color:#00f\}/.exec(css)!;
		const [, id] = /#(_top_\w{8}) \.dark \._card/.exec(css)!;
		const [, spin] = /@keyframes (_spin_\w{8})\{/.exec(css)!;
		expect(css).toMatch(new RegExp(`animation:[^}]*${spin}`));
		expect(css).toContain('.bare{color:green}');
		const { html } = await renderComponent(config, 'Page', { props: { state: 'is-on', on: true } });
		expect(html.replace(/ data-xph-\w+=""/g, '')).toBe(
			`<p id="${id}" class="${name}"></p><i class="${on}"></i><b class="a ${name} ${on}"></b><u class="x ${name}"></u><s class="${name}"></s><em class="${name}"></em>`,
		);
	});

	it.each(['js', 'php', 'rust', 'go'] as const)(
		'reports unknown classes for %s',
		async (target) => {
			const root = await project({ 'card.module.css': card });
			const check = async (front: string, body: string) => {
				const source = page(front, body);
				const result = await compile(source, { target, root, filename: join(root, 'Page.xph') });
				return result.diagnostics.map((d) => [d.message, source.slice(d.start, d.end)]);
			};
			const message = (name: string) =>
				`The CSS module has no class "${name}". It has: card, is-on.`;
			const front = "import styles from './card.module.css';";
			expect(await check(front, '<p class={styles.card} />')).toEqual([]);
			expect(await check(front, '<p class={styles.crad} />')).toEqual([[message('crad'), 'crad']]);
			expect(await check(front, "<p class:list={[styles['off']]} />")).toEqual([
				[message('off'), "'off'"],
			]);
			expect(
				await check("import { nope } from './card.module.css';", '<p class={nope} />'),
			).toEqual([[message('nope'), 'nope']]);
			expect(
				(await check("import styles from './none.module.css';", '<p class={styles.a} />')).map(
					([text]) => text,
				),
			).toEqual([expect.stringContaining('Could not resolve')]);
		},
	);

	it('reports names that a composed file lacks, and files that compose each other', async () => {
		const root = await project({
			'a.module.css': ".a { composes: nope b from './b.module.css' }",
			'b.module.css': '.b { color: red }',
			'nested.module.css': ".n { composes: a from './a.module.css' }",
			'value.module.css': "@value none from './b.module.css'; .v { color: none }",
			'one.module.css': ".one { composes: two from './two.module.css' }",
			'two.module.css': ".two { composes: one from './one.module.css' }",
		});
		const check = async (module: string) =>
			messages(
				await compile(page(`import s from './${module}.module.css';`, '<p class={s.a} />'), {
					target: 'js',
					root,
					filename: join(root, 'Page.xph'),
				}),
			);
		const missing = `Asset: ${join(root, 'a.module.css')}: Cannot find "nope" in "./b.module.css". It has: b.`;
		expect(await check('a')).toEqual([missing]);
		expect(await check('nested')).toEqual([missing]);
		expect(await check('value')).toEqual([expect.stringContaining('Cannot find "none"')]);
		expect(await check('one')).toEqual([expect.stringContaining('Circular dependency')]);
	});

	it('composes classes, also of other files, and rebuilds when those change', async () => {
		const root = await project({
			'src/a.module.css':
				".b { color: blue } .a { composes: b; composes: base from './base.module.css'; color: red }",
			'src/base.module.css': '.base { margin: 0 }',
			'src/Page.xph': page("import styles from './a.module.css';", '<p class={styles.a} />'),
		});
		const run = createBuilder({ target: 'js', root });
		const first = await run();
		expect(messages(first)).toEqual([]);
		expect((await sheets(first)).join('')).toMatch(
			/^\._base_\w+\{margin:0\}\s*\._b_\w+\{color:#00f\}\._a_\w+\{color:red\}\s*$/,
		);
		const { html } = await renderComponent({ target: 'js', root }, 'Page', { props: {} });
		expect(html).toMatch(/class="_a_\w+ (_b_\w+ _base_\w+|_base_\w+ _b_\w+)"/);

		const base = join(root, 'src/base.module.css');
		expect(first.inputs).toContain(base);
		await writeFile(base, '.base { margin: 1px }');
		const second = await run({ changed: [base] });
		expect((await sheets(second)).join('')).toContain('margin:1px');
		// The names stay, so open pages only need the new stylesheet.
		expect(updateOf(first, second, [base])).toBe('styles');
	});
});

describe('CSS modules in the browser', () => {
	it('gives scripts and islands the names of the template, and loads the file once', async () => {
		const root = await project({
			'src/card.module.css': card,
			'src/plain.css': '.plain { color: green }',
			'src/last.module.css': '.last { color: gold }',
			'src/Box.tsx':
				"import './plain.css';\nimport last, { last as same } from './last.module.css';\nimport styles from './card.module.css';\nexport default () => <b className={styles.card + last.last + same}>box</b>;",
			'src/Tag.vue':
				"<script setup>import styles from './card.module.css';</script><template><i :class=\"styles['is-on']\">tag</i></template>",
			'src/Page.xph': page(
				"import styles from './card.module.css';\nimport Box from './Box.tsx';\nimport Tag from './Tag.vue';",
				"<p class={styles.card} /><Box /><Tag />\n<script>import styles from './card.module.css';\ndocument.body.className = styles.card;</script>",
			),
		});
		for (const dev of [false, true]) {
			const result = await build({ target: 'js', root, renderers: [react(), vue()] }, { dev });
			expect(messages(result)).toEqual([]);
			const css = await sheets(result);
			expect(css.join('').match(/_card_\w{8}\{/g)).toHaveLength(1);
			const name = /_card_\w{8}/.exec(css[0])![0];
			const on = /_is-on_\w{8}/.exec(css[0])![0];
			// In the order of the imports.
			expect(css.join('')).toMatch(/_card_[^]*\.plain\{[^]*_last_/);
			const scripts = result.components
				.get(join(root, 'src/Page.xph'))!
				.assets.filter((asset) => asset.type === 'js')
				.map((asset) => asset.content)
				.join('\n');
			expect(scripts).toContain(name);
			expect(scripts).toContain(on);
		}
	});

	it('updates islands in place when their module changes', async () => {
		const root = await project({
			'src/box.module.css': '.box { color: red }',
			'src/Box.tsx':
				"import styles from './box.module.css';\nexport default () => <b className={styles.box + styles.more}>box</b>;",
			'src/Page.xph': page("import Box from './Box.tsx';", '<Box />'),
		});
		const run = createBuilder({ target: 'js', root, renderers: [react()] });
		const file = join(root, 'src/box.module.css');
		let previous = await run({ dev: true });
		for (const [css, update] of [
			['.box { color: blue }', 'styles'],
			['.box { color: blue } .more { margin: 0 }', 'islands'],
		]) {
			await writeFile(file, css);
			const next = await run({ dev: true, changed: [file] });
			expect(messages(next)).toEqual([]);
			expect(updateOf(previous, next, [file])).toBe(update);
			previous = next;
		}
	});

	it('loads a module once that others compose from, before them', async () => {
		const compose = (name: string, color: string) =>
			`.${name} { composes: base from './base.module.css'; color: ${color} }`;
		const root = await project({
			'src/base.module.css': ".base { composes: root from './root.module.css'; color: red }",
			'src/root.module.css': '.root { color: black }',
			'src/one.module.css': compose('one', 'blue'),
			'src/two.module.css': compose('two', 'green'),
			'src/three.module.css': compose('three', 'gold'),
			'src/One.xph': page("import styles from './one.module.css';", '<b class={styles.one} />'),
			'src/Two.xph': page(
				"import one from './one.module.css';\nimport two from './two.module.css';\nimport base from './base.module.css';",
				'<b class={two.two} /><b class={one.one} /><b class={base.base} />',
			),
			'src/Box.tsx':
				"import three from './three.module.css';\nimport two from './two.module.css';\nexport default () => <b className={three.three + two.two} />;",
			'src/Page.xph': page(
				"import Two from './Two.xph';\nimport One from './One.xph';\nimport Box from './Box.tsx';",
				"<Two /><One /><Box /><script>import three from './three.module.css';\ndocument.title = three.three;</script>",
			),
			'src/Island.xph': page("import Box from './Box.tsx';", '<Box />'),
		});
		const result = await build({ target: 'js', root, renderers: [react()] });
		expect(messages(result)).toEqual([]);
		const order = async (name: string) =>
			[...(await sheets(result, name)).join('').matchAll(/\._([a-z]+)_\w{8}\{/g)].map((m) => m[1]);
		expect(await order('Page')).toEqual(['root', 'base', 'one', 'two', 'three']);
		expect(await order('One')).toEqual(['root', 'base', 'one']);
		expect(await order('Island')).toEqual(['root', 'base', 'three', 'two']);
	});

	it('type-checks the default export of a module in a script', async () => {
		const root = await project({ 'card.module.css': card });
		const check = async (script: string) =>
			messages(
				await compile(`<p>x</p><script>${script}</script>`, {
					target: 'js',
					root,
					filename: join(root, 'Page.xph'),
				}),
			);
		expect(await check("import s from './card.module.css'; document.title = s.card;")).toEqual([]);
		expect(await check("import s from './card.module.css'; const n: number = s.card;")).toEqual([
			expect.stringContaining('not assignable'),
		]);
	});
});
