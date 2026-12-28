import { expect, it } from 'vitest';
import { linkGo, linkRust } from '../packages/xph/src/index.js';
import { compile } from './fixtures/php.js';

/** xph diagnostics of a component compiled for one target. */
async function messages(source: string, target: 'php' | 'rust' | 'go' | 'js') {
	const result = await compile(source, { filename: 'Case.xph', target });
	return result.diagnostics.filter((d) => d.source === 'xph').map((d) => d.message);
}

const props = `interface Props {
  user: { name: string };
  key: 'name';
  scores: Record<string, number>;
  items: string[];
  i: number;
  name: string;
  nick?: string;
  list?: string[];
  opt?: { id: string };
  html: SafeHTML;
  maybe?: SafeHTML;
  either: SafeHTML | string;
  on: boolean;
  htmls: SafeHTML[];
}`;

// Each template expression rule applies to every target, with the same message.
it.each([
	[
		'dynamic key on a struct',
		'{props.user[props.key]}',
		'Dynamic property access requires an array or dictionary.',
	],
	['dynamic key on a dictionary', '{props.scores[props.name]}', undefined],
	['dynamic index on an array', '{props.items[props.i]}', undefined],
	['constant key on a struct', "{props.user['name']}", undefined],
	[
		'string length',
		'{props.name.length}',
		'String length is unsupported because PHP and JavaScript use different encodings.',
	],
	['array length', '{props.items.length}', undefined],
	['array spread', '{[...props.items].length}', 'Array spreads are unsupported.'],
	[
		'slot argument spread',
		"{xph.slots.render('row', [...props.items])}",
		'Slot arguments cannot be spread.',
	],
	[
		'optional value in a template literal',
		'{`a ${props.nick}`}',
		'Template literals can insert only strings and numbers.',
	],
	[
		'boolean in a template literal',
		'{`a ${props.i > 1}`}',
		'Template literals can insert only strings and numbers.',
	],
	['non-null assertion', '{props.nick!}', 'Unsupported expression: NonNullExpression.'],
	[
		'statements in a map callback',
		'{props.items.map((item) => { const a = item; return <i>{a}</i>; })}',
		'map requires an arrow callback that only returns a value, with one or two identifier parameters.',
	],
	[
		'unsupported call',
		'{props.items.filter((item) => item).map((item) => <i>{item}</i>)}',
		'Unsupported call: .filter().',
	],
	[
		'unsupported global call',
		'{Object.keys(props.user).length}',
		'Unsupported call: Object.keys().',
	],
	['call that returns a list', '{props.items.slice(0, 1)}', 'Unsupported call: .slice().'],
	['optional map', '{props.list?.map((item) => <i>{item}</i>)}', 'Unsupported call: .map().'],
	['React attribute', '<p className="a">a</p>', "Use `class` instead of React's `className`."],
	[
		'React attribute in a list',
		'{props.items.map((item) => <label htmlFor={item}>a</label>)}',
		"Use `for` instead of React's `htmlFor`.",
	],
	[
		'React SVG attribute',
		'<svg strokeWidth="2" />',
		"Use `stroke-width` instead of React's `strokeWidth`.",
	],
	['React attribute on a custom element', '<my-card className="a" />', undefined],
	['attribute that differs only in case', '<p tabIndex="1">a</p>', undefined],
	['optional object spread', '<p {...props.opt} />', undefined],
	['optional list spread', '<p {...props.list} />', 'Spread attributes require an object.'],
	['optional string spread', '<p {...props.nick} />', 'Spread attributes require an object.'],
	['SafeHTML', '{props.html}{props.maybe}{props.name as SafeHTML}', undefined],
	[
		'SafeHTML or text',
		"{props.maybe ?? 'None'}",
		'This can be SafeHTML or another type, which render differently. Use a condition or `||` to render each on its own.',
	],
	['condition before SafeHTML', '{props.on && props.html && <b/>}', undefined],
	['condition and SafeHTML, or text', "{(props.on && props.html) || 'x'}", undefined],
	['conditions before markup', '{props.on && <b/> && <i/>}', undefined],
	['condition and markup, or text', "{(props.on && <b/>) || 'none'}", undefined],
	['SafeHTML or nothing', "{props.maybe ?? ''}", undefined],
	['SafeHTML or text as a condition', '{props.either && <b/>}', undefined],
	['list of SafeHTML', '{[props.html, props.maybe].map((y) => y)}', undefined],
	[
		'SafeHTML or a string',
		'{props.maybe ?? props.name}',
		'This can be SafeHTML or another type, which render differently. Use a condition or `||` to render each on its own.',
	],
	[
		'SafeHTML or a string in a condition',
		"{(props.on ? props.html : props.name) || 'x'}",
		'This can be SafeHTML or another type, which render differently. Use a condition or `||` to render each on its own.',
	],
	[
		'list of SafeHTML and strings',
		'{[props.html, props.name].map((y) => y)}',
		'This can be SafeHTML or another type, which render differently. Use a condition or `||` to render each on its own.',
	],
	[
		'list of SafeHTML and strings in markup',
		'{[props.html, props.name].map((y) => <i>{y}</i>)}',
		'This can be SafeHTML or another type, which render differently. Use a condition or `||` to render each on its own.',
	],
	[
		'lists of SafeHTML or of strings',
		'{(props.on ? [props.html] : props.items).map((y) => y)}',
		'This can be SafeHTML or another type, which render differently. Use a condition or `||` to render each on its own.',
	],
	['lists of SafeHTML', '{(props.on ? [props.html] : props.htmls).map((y) => y)}', undefined],
	[
		'markup in an attribute',
		'<p title={<b/>} />',
		'Only scalar values can be rendered as text or attributes.',
	],
	[
		'markup in a template literal',
		'{`a${<b/>}`}',
		'Template literals can insert only strings and numbers.',
	],
	[
		'comparison of markup',
		"{(<b/>) === 'x' ? 1 : 2}",
		'Strict comparisons support scalar values only.',
	],
	[
		'optional string as SafeHTML',
		'{props.nick as SafeHTML}',
		'This string can be missing: use `as SafeHTML | undefined`.',
	],
	[
		'another type assertion',
		'{props.name as string}',
		'Templates can only assert that a string is SafeHTML.',
	],
	[
		'length of SafeHTML',
		'{props.html.length}',
		'String length is unsupported because PHP and JavaScript use different encodings.',
	],
	['shorthand property', '{props.items.map((name) => <i {...{ name }} />)}', undefined],
])('%s: %s', async (_label, template, expected) => {
	const source = `---\n${props}\n---\n${template}`;
	const [php, rust, go, js] = await Promise.all([
		messages(source, 'php'),
		messages(source, 'rust'),
		messages(source, 'go'),
		messages(source, 'js'),
	]);
	expect(php).toEqual(rust);
	expect(php).toEqual(go);
	expect(php).toEqual(js);
	if (expected) expect(php).toContain(expected);
	else expect(php).toEqual([]);
});

it.each([
	[
		'an enum value outside the type',
		"function pick(): 'a' | 'b' { return 'c' as any; }",
		'{pick()}',
		'Unexpected value c.',
	],
	[
		'a missing value',
		'function name(): string { return null as any; }',
		'{name()}',
		'A build-time value is missing.',
	],
	[
		'a non-array for an array',
		'function list(): string[] { return 1 as any; }',
		'{list().length}',
		'Expected an array build-time value.',
	],
	['a matching value', "function pick(): 'a' | 'b' { return 'a'; }", '{pick()}', undefined],
])(
	'checks build-time values against their type on every target: %s',
	async (_label, frontmatter, template, expected) => {
		const source = `---\n${frontmatter}\n---\n${template}`;
		const [php, rust, go, js] = await Promise.all([
			messages(source, 'php'),
			messages(source, 'rust'),
			messages(source, 'go'),
			messages(source, 'js'),
		]);
		expect(php).toEqual(rust);
		expect(php).toEqual(go);
		expect(php).toEqual(js);
		if (expected) expect(php).toContain(expected);
		else expect(php).toEqual([]);
	},
);

// TypeScript's error says what is wrong; the type rules that follow from it stay silent.
it.each([
	'<p>{props.missing}</p>',
	'<p title={props.missing} />',
	'<p>{`a ${props.user.missing}`}</p>',
	'<p style={props.missing} />',
	'<p {...props.missing} />',
	'<p set:html={props.missing} />',
	"<p>{props.missing + 'a'}</p>",
	"<p>{props.missing > 1 ? 'a' : 'b'}</p>",
	'<p>{props.items[props.missing]}</p>',
	'<p>{props.missing.map(() => <i />)}</p>',
	'<p>{props.missing && <i />}</p>',
])('reports an unknown property once on every target: %s', async (template) => {
	for (const target of ['php', 'rust', 'go', 'js'] as const) {
		const { diagnostics } = await compile(`---\n${props}\n---\n${template}`, {
			filename: 'Case.xph',
			target,
		});
		expect(diagnostics.map((d) => d.message)).toEqual([
			expect.stringContaining("Property 'missing' does not exist"),
		]);
	}
});

it('keeps xph errors beside a TypeScript error elsewhere, or about unsupported syntax', async () => {
	expect(await messages(`---\n${props}\n---\n{props.missing}{props.user}`, 'php')).toHaveLength(1);
	expect(
		await messages(`---\n${props}\n---\n{props.items.filter((item) => item.missing)}`, 'php'),
	).toEqual(['Unsupported call: .filter().']);
});

it.each(['props.m.size', "props.m['size']", "props.m?.['size']"])(
	'reads nothing from a Date or Map on every target: %s',
	async (expression) => {
		const source = `---\nexport interface Props { m: Map<string, number>; }\n---\n<p>{${expression}}</p>`;
		for (const target of ['php', 'rust', 'go', 'js'] as const)
			expect((await messages(source, target)).join('\n')).toContain(
				'Templates can only pass a Date or Map on',
			);
	},
);

const list = await compile(
	'---\nexport interface Props { items?: { id: number; kind: string; label?: string }[] }\n---\n<p />',
	{ filename: 'List.xph', scopeId: 'List', contractsOnly: true },
);

/** The generated names of the types of `item`, `other` and `tags`, by target. */
async function contractTypes(template: string, frontmatter = '') {
	const source = `---\nimport List from './List.xph';\n${frontmatter}\nexport interface Props { item: { id: number; kind: string }; other: { id: number; label: string }; n: number; o?: string }\n---\n${template}`;
	const link = async (target: 'go' | 'rust') => {
		const result = await compile(source, {
			filename: 'Page.xph',
			scopeId: 'Page',
			target,
			components: { List: { id: 'List', props: list.props } },
		});
		expect(result.diagnostics).toEqual([]);
		const components = [{ id: 'Page', result }];
		return target === 'go'
			? linkGo(components).get('page.xph.go')!
			: linkRust(components).get('page.rs')!;
	};
	const names = (code: string, pattern: RegExp) => [...code.matchAll(pattern)].map((m) => m[1]);
	return {
		go: names(await link('go'), /^\t(?:Item|Other) (\w+) `json/gm),
		rust: names(await link('rust'), /^\tpub (?:item|other): super::types::(\w+),/gm),
	};
}

it.each([
	['nothing', '<p />'],
	[
		'a list of objects of different shapes',
		"<List items={[{ id: 1, kind: 'x' }, { id: props.n, kind: 'y', label: props.o }]} />",
	],
	[
		'a list with an object of the same shape first',
		"{[{ id: props.n, kind: 'x' }].map((entry) => <i>{entry.kind}</i>)}",
	],
	[
		'a list with an object of another shape',
		'{[{ zero: props.n }].map((entry) => <i>{entry.zero}</i>)}',
	],
	[
		'a declared type of the same shape',
		'{rows.map((row) => <i>{row.kind}{props.n}</i>)}',
		"interface Row { id: number; kind: string }\nconst rows: Row[] = [{ id: 1, kind: 'x' }];",
	],
	[
		'a declared type of the same name',
		'{rows.map((row) => <i>{row.a}{props.n}</i>)}',
		'interface PageItem { a: number }\nconst rows: PageItem[] = [{ a: 1 }];',
	],
])('names the types of Props alike whatever the template uses: %s', async (_name, ...page) => {
	const names = ['PageItem', 'PageOther'];
	expect(await contractTypes(...(page as [string, string?]))).toEqual({ go: names, rust: names });
});

it.each([
	["const x = [icon, 'a'];", '{x.map((y) => y)}', true],
	["const text: string = 'a';\nconst x = 1 > 2 ? icon : text;", '{x}', true],
	['const x = [icon, icon];', '{x.map((y) => y)}', false],
	['const x = icon;', '{x}', false],
	["const x = [icon, ''];\nx.push('<b>');", '{x.map((y) => y)}', true],
	["const x: string[] = [icon, 'a'];", '{x.map((y) => y)}', false],
])('SafeHTML in a constant: %s', async (constant, template, mixed) => {
	const source = `---\nconst icon = '<svg></svg>' as SafeHTML;\n${constant}\n---\n${template}`;
	const expected = mixed ? [expect.stringContaining('This can be SafeHTML or another type')] : [];
	for (const target of ['php', 'rust', 'go', 'js'] as const)
		expect(await messages(source, target), target).toEqual(expected);
});
