import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { definitions } from '../packages/language-server/src/css-modules.js';
import { LanguageServer } from '../packages/language-server/src/index.js';
import { position } from '../packages/xph/src/index.js';

const css = `/* .card is not here */
.card { color: red }
@media print {
	.card:hover, .is-on {
		color: blue;
	}
}
`;
const scss = `.menu {
	// .item
	&-item { color: red; &:hover { color: blue } }
}
`;
const source = `---
import styles, { card as named } from './card.module.css';
import menu from './menu.module.scss';
const fixed = styles.card;
---
<p class={styles.card}>é😀 card styles.card</p>
<p class={styles['is-on']} class:list={[menu['menu-item'], named]} />
<p class={styles.} />
<p class={menu['']} />
<script>
	import own from './card.module.css';
	document.title = own.card;
</script>`;

let root: string;
let uri: string;
let server: LanguageServer;
beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), 'xph-css-modules-lsp-')));
	await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
	await writeFile(join(root, 'card.module.css'), css);
	await writeFile(join(root, 'menu.module.scss'), scss);
	uri = pathToFileURL(join(root, 'Case.xph')).href;
	server = new LanguageServer(() => {}, { target: 'php', root });
	server.documents.set(uri, { text: source, version: 1 });
});
afterEach(async () => {
	await server.handle({ id: 1, method: 'shutdown', params: {} });
	await rm(root, { recursive: true, force: true });
});

const query = (method: string, marker: string): Promise<any> => {
	const at = source.indexOf(marker.replace('|', ''));
	expect(at, marker).toBeGreaterThan(-1);
	return server.query(`textDocument/${method}`, {
		textDocument: { uri },
		position: position(source, at + marker.indexOf('|')),
	});
};
const at = (text: string, file: string, marker: string) => {
	const start = text.indexOf(marker.replace(/[|]/g, '')) + marker.indexOf('|');
	const end = start + marker.lastIndexOf('|') - marker.indexOf('|') - 1;
	return {
		uri: pathToFileURL(join(root, file)).href,
		range: { start: position(text, start), end: position(text, end) },
	};
};

it('goes to the rules of a class', async () => {
	const card = [
		at(css, 'card.module.css', '\n.|card| {'),
		at(css, 'card.module.css', '.|card|:hover'),
	];
	for (const marker of [
		'class={styles.ca|rd}',
		'fixed = styles.|card',
		'own.car|d;',
		', na|med]',
		'{ card as na|med }',
	])
		expect(await query('definition', marker), marker).toEqual(card);
	expect(await query('definition', "styles['is|-on']")).toEqual([
		at(css, 'card.module.css', '.|is-on| {'),
	]);
	expect(await query('definition', "menu['menu-|item']")).toEqual([
		at(scss, 'menu.module.scss', '|&-item|'),
	]);
	for (const marker of ['class={sty|les.card', "from './card.mod|ule.css';\nimport menu"])
		expect(await query('definition', marker), marker).toEqual([
			{
				uri: pathToFileURL(join(root, 'card.module.css')).href,
				range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
			},
		]);
	// Text is not code.
	expect(await query('definition', '😀 card styles.ca|rd')).toBeNull();
});

it('shows the rules of a class', async () => {
	expect((await query('hover', "styles['is|-on']")).contents.value).toBe(
		'```css\n.card:hover, .is-on {\n\tcolor: blue;\n}\n```',
	);
	expect((await query('hover', 'class={styles.ca|rd}')).contents.value).toContain(
		'.card { color: red }',
	);
});

it('completes class names', async () => {
	const apply = ({ textEdit: { range, newText } }: any) => {
		const lines = source.split('\n');
		const line = lines[range.start.line];
		return line.slice(0, range.start.character) + newText + line.slice(range.end.character);
	};
	const { items } = await query('completion', 'class={styles.|} />');
	expect(items.map(({ label }: any) => label).sort()).toEqual(['card', 'is-on']);
	expect(items.map(apply).sort()).toEqual([
		'<p class={styles.card} />',
		"<p class={styles['is-on']} />",
	]);
	const quoted = await query('completion', "menu['|']}");
	expect(quoted.items.map(apply)).toEqual(["<p class={menu['menu-item']} />"]);
	expect((await query('completion', 'own.|card')).items).toHaveLength(2);

	// While the stylesheet has an error, what is written counts.
	await writeFile(join(root, 'menu.module.scss'), scss + '.broken { color: $none }');
	const written = await query('completion', "menu['|']}");
	expect(written.items.map(({ label }: any) => label)).toEqual(['menu', 'menu-item', 'broken']);
});

it('finds names in nested and indented Sass', () => {
	const names = (text: string, file: string) =>
		definitions(text, file).map(({ name, start, end }) => [name, text.slice(start, end)]);
	expect(
		names(
			'$m: (a: ".no");\n.a, #b { &__c { &--d { x: .5s } } .e & { y: 1 } @include z { .f { y: url(//x.no) } } }\n@keyframes g { to { x: 1 } }\n.#{$m} .md\\:h { x: 1 }',
			'x.scss',
		),
	).toEqual([
		['a', 'a'],
		['b', 'b'],
		['a__c', '&__c'],
		['b__c', '&__c'],
		['a__c--d', '&--d'],
		['b__c--d', '&--d'],
		['e', 'e'],
		['f', 'f'],
		['g', 'g'],
		['md:h', 'md\\:h'],
	]);
	expect(names('.a\n  color: red\n  &-b\n    x: 1\n\n.c\n  y: 1\n', 'x.sass')).toEqual([
		['a', 'a'],
		['a-b', '&-b'],
		['c', 'c'],
	]);
});
