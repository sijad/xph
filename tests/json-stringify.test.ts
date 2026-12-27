import { expect, it } from 'vitest';
import { explain } from '../packages/xph/src/explain.js';
import { compile } from './fixtures/php.js';

const targets = ['js', 'php', 'rust', 'go'] as const;
async function compiled(template: string, target: (typeof targets)[number], frontmatter = '') {
	const result = await compile(
		`---\nexport interface Props { on: boolean; map: Map<string, number>; user: { name: string } }\n${frontmatter}\n---\n${template}`,
		{ filename: 'Json.xph', target },
	);
	const code = result.js?.render ?? result.php ?? (result.rust ?? result.go)?.code ?? '';
	return { code, messages: result.diagnostics.map((d) => d.message) };
}

it.each(targets)('writes known data when compiling: %s', async (target) => {
	const { code, messages } = await compiled(
		"<p x-data={JSON.stringify({ open: false, tags, 'a-b': { n: -1 } })} />",
		target,
		"const tags = ['a'];",
	);
	expect(messages).toEqual([]);
	expect(code).toContain(
		'{&quot;open&quot;:false,&quot;tags&quot;:[&quot;a&quot;],&quot;a-b&quot;:{&quot;n&quot;:-1}}',
	);
	expect(code).not.toMatch(/public_?(?:json|object)/i);
});

it.each(targets)('writes all of a constant: %s', async (target) => {
	const { code, messages } = await compiled(
		'<p x-data={JSON.stringify(pub)} />',
		target,
		'const full = { open: false, more: 1 }; const pub: { open: boolean } = full;',
	);
	expect(messages).toEqual([]);
	expect(code).toContain('{&quot;open&quot;:false,&quot;more&quot;:1}');
});

it.each(targets)('rejects what it cannot write: %s', async (target) => {
	for (const [value, message] of [
		['raw', 'JSON.stringify needs data of a declared type, not `any` or `unknown`.'],
		['{ m: props.map }', 'JSON.stringify cannot write a Map.'],
		['<b />', 'JSON.stringify cannot write markup.'],
		['props.user, null, 2', 'JSON.stringify takes one value in templates.'],
	])
		expect(
			(await compiled(`<p x-data={JSON.stringify(${value})} />`, target, 'const raw: unknown = 1;'))
				.messages,
		).toEqual([message]);
	expect((await compiled('<p x-data={JSON.parse("1")} />', target)).messages).toEqual([
		'Unsupported call: JSON.parse().',
	]);
});

it('calls a `JSON` of the frontmatter instead', async () => {
	const { code, messages } = await compiled(
		'<p title={JSON.stringify(1)} />',
		'js',
		"const JSON = { stringify: (n: number) => 'own ' + n };",
	);
	expect(messages).toEqual([]);
	expect(code).toContain('own 1');
});

it('says what `JSON.stringify` takes', async () => {
	const [d] = (
		await compile(
			'---\nexport interface Props { map: Map<string, number> }\n---\n{JSON.stringify(props.map)}',
			{
				filename: 'Json.xph',
			},
		)
	).diagnostics;
	expect(explain(d)).toMatchObject({ code: 'json-stringify' });
});

it('reads the list of a Server method once', async () => {
	const { php } = await compile(
		`---
export interface Props { on: boolean }
export interface Server { items(): string[] }
---
<script is:server>return ['items' => fn() => []];</script>
<p x-data={JSON.stringify(server.items().map((item, i) => ({ item, i })))} />`,
		{ filename: 'Json.xph' },
	);
	expect(php!.match(/\)\(\)/g)).toHaveLength(1);
});

it.each(targets)('checks `map` callbacks that make values: %s', async (target) => {
	const rule =
		'map requires an arrow callback that only returns a value, with one or two identifier parameters.';
	for (const callback of [
		'({ length }) => length',
		'(a, b, c) => a',
		'(a) => { const b = a; return b; }',
	])
		expect(
			(
				await compiled(
					`<p x-data={JSON.stringify(TAGS.map(${callback}))} />`,
					target,
					"const TAGS: string[] = ['a'];",
				)
			).messages,
		).toContain(rule);
});
