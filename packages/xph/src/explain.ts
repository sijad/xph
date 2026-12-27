import type { Diagnostic } from './types.js';

/**
 * Stable codes and fix hints for diagnostics, so tools and coding agents can act on them.
 * Messages are matched here rather than tagged at each site: the compiler's messages stay the
 * single source of wording, and tests assert that each rule still matches its message.
 * Hints mostly target habits carried over from Astro, whose syntax xph shares.
 */
interface Rule {
	code: string;
	match: RegExp;
	/** A fix hint; `text` is the source the diagnostic covers, `source` the whole component. */
	hint?: (text: string, source: string, match: RegExpExecArray) => string | undefined;
}

const PROPS =
	'Declare inputs with `export interface Props { … }` and read them as `props.name` in the template.';
const SERVER =
	'Request-time work goes in a `<script is:server>` block typed by `export interface Server { … }`, read as `server.name`.';
const TEMPLATE_CALLS =
	'Template expressions can call only `.map()` on arrays, declared `Server` methods, frontmatter helpers with build-time arguments, `JSON.stringify()` and `xph.slots.render()`. Compute other values in `<script is:server>` and read them from `server`.';

const IN_SERVER =
	'Compute it in `<script is:server>`, declare it in `export interface Server { … }`, and read it as `server.name`. For a value inside a loop, declare a `Server` method.';

/** What to write instead of a call that templates do not support, by function name. */
const callHints = new Map(
	(
		[
			[
				['.filter'],
				'Put the condition in `.map()`: `{props.items.map((item) => item.visible && <li>{item.name}</li>)}`. If you also need the number of matches or their positions, filter in `<script is:server>`.',
			],
			[
				['.slice'],
				'Limit a list by index: `{props.items.map((item, index) => index < 3 && <li>{item}</li>)}`. ' +
					IN_SERVER,
			],
			[
				['.join'],
				"Write the separator in `.map()`: `{props.tags.map((tag, index) => <>{index > 0 && ', '}{tag}</>)}`. For an attribute, join the text in `<script is:server>` and read it as `server.name`.",
			],
			[
				['.map'],
				'`.map()` renders template content from an array that is always present. For an optional array, write `{(props.items ?? []).map((item) => <li>{item}</li>)}`. For a list passed as a prop, build it in `<script is:server>`.',
			],
			[['.forEach'], 'Render lists with `.map()`: `{props.items.map((item) => <li>{item}</li>)}`.'],
			[
				['.toString', 'String'],
				'Numbers render as text without conversion. To get a string, use a template literal: `${props.count}`.',
			],
			[['Boolean'], 'Use `!!value`, or the value itself: conditions use JavaScript truthiness.'],
			[
				['.toUpperCase', '.toLowerCase'],
				'To change only how text looks, use CSS `text-transform`. Otherwise: ' + IN_SERVER,
			],
			[
				['Object.keys', 'Object.values', 'Object.entries'],
				'Templates cannot loop over objects. Return an array, such as `{ key: string; value: string }[]`, from `<script is:server>` and use `.map()` on it.',
			],
			[
				['JSON.stringify'],
				'Pass data to browser scripts through separate `data-*` attributes, or encode the JSON in `<script is:server>` and read it as `server.name`.',
			],
			[
				[
					'.includes',
					'.some',
					'.every',
					'.find',
					'.findIndex',
					'.indexOf',
					'.sort',
					'.toSorted',
					'.reverse',
					'.toReversed',
					'.reduce',
					'.flatMap',
					'.concat',
					'.trim',
					'.split',
					'.replace',
					'.replaceAll',
					'.startsWith',
					'.endsWith',
					'.substring',
					'.padStart',
					'.toFixed',
					'.toLocaleString',
					'.toLocaleDateString',
					'.toISOString',
					'.format',
				],
				IN_SERVER,
			],
		] as [string[], string][]
	).flatMap(([names, hint]) => names.map((name): [string, string] => [name, hint])),
);

/** Hints for an `Astro.*` expression, keyed by the property it reads. */
function astroHint(text: string): string {
	const property = /^Astro\s*\.\s*(\w+)/.exec(text)?.[1];
	switch (property) {
		case 'props':
			return `xph has no \`Astro\` global. ${PROPS}`;
		case 'slots':
			return 'xph has no `Astro` global. Use `<slot />`, `<slot name="…" />`, or `xph.slots.render(name)`.';
		case 'self':
			return 'xph has no `Astro` global. Render the current component with `<xph.self … />`.';
		case 'glob':
			return 'xph has no `Astro` global. Import modules in the frontmatter instead; it runs at build time.';
		default:
			return `xph has no \`Astro\` global. ${SERVER}`;
	}
}

const DIRECTIVES =
	'Supported directives: `class:list`, `set:html`, `set:text`, `is:server`, `is:inline`, `is:global`, and `slot`.';

const rules: Rule[] = [
	// TypeScript, matched by code; the hint depends on the name.
	{
		code: 'TS2304',
		match: /^Cannot find name '([^']+)'\./,
		hint: (_text, _source, m) => {
			const name = m[1];
			if (name === 'Astro') return astroHint(_text);
			if (name === 'Props' || name === 'Server')
				return `Declare it in the frontmatter: \`export interface ${name} { … }\`.`;
			if (name === '$props' || name.startsWith('$'))
				return 'PHP variables are only available inside `<script is:server>`; templates read `props.name` and `server.name`.';
			if (/^[A-Z]/.test(name))
				return `Import components in the frontmatter: \`import ${name} from './${name}.xph';\`. Only .xph components can be imported as components.`;
			return `Templates read \`props.${name}\`, \`server.${name}\`, or frontmatter constants. Frontmatter runs at build time, so it cannot destructure props.`;
		},
	},
	{
		code: 'TS2339',
		match: /^Property '([^']+)' does not exist on type '(Props|Server)'\./,
		hint: (_text, _source, m) => `Add \`${m[1]}\` to \`export interface ${m[2]}\`.`,
	},
	// Component structure.
	{ code: 'multiple-server-scripts', match: /^Only one server script is allowed per component\./ },
	{ code: 'unterminated-server-script', match: /^Unterminated \w+ server block\./ },
	{
		code: 'frontmatter-destructuring',
		match: /^Build-time constants require identifier names\./,
		hint: (text) =>
			/\b(?:Astro|props)\b/.test(text)
				? `Frontmatter runs once at build time and cannot read props. ${PROPS}`
				: 'Declare each constant with its own name, such as `const title = data.title;`.',
	},
	{
		code: 'frontmatter-statement',
		match: /^Unsupported frontmatter statement/,
	},
	{
		code: 'frontmatter-literal',
		match: /^Frontmatter constants must be literal data\./,
		hint: () =>
			'Literal data is strings, numbers, booleans, null, and arrays or plain objects of them. Compute request-time values in `<script is:server>`.',
	},
	{
		code: 'frontmatter-error',
		match: /^Frontmatter: /,
		hint: (_text, _source, m) =>
			/top-level await/i.test(m.input)
				? `Frontmatter runs at build time and cannot use top-level await. ${SERVER}`
				: 'Frontmatter runs in Node at build time, once per build, not per request.',
	},
	{ code: 'build-time-call', match: /^Build-time call: / },
	{
		code: 'build-time-value',
		match:
			/^(?:Template build-time bindings must be serializable constants|Value must be a serializable constant|Unsupported build-time value|Unsupported template binding)/,
		hint: () =>
			'Values the template reads from the frontmatter must be serializable data: strings, numbers, booleans, null, arrays, and plain objects.',
	},
	// Contracts.
	{
		code: 'unsupported-contract',
		match:
			/^(?:Unsupported contract|Unknown contract|Recursive contract|Recursive contracts|Contract |Contracts |Tuples are unsupported|Conflicting inherited contract|Unsupported contract index)/,
		hint: () =>
			'Props and Server types support primitives, literals, arrays, records, aliases, and unions of them. Tuples, recursive types, and classes are unsupported.',
	},
	{
		code: 'server-method',
		match:
			/^(?:Server method|Server methods|Functions are supported only as top-level Server methods)/,
		hint: () =>
			'Declare methods at the top level of `Server` with typed parameters and an explicit return type, such as `upper(value: string, locale?: string): string;`. Rest parameters are unsupported.',
	},
	{
		code: 'undeclared-call',
		match: /^Only declared Server methods can be called\./,
		hint: () => TEMPLATE_CALLS,
	},
	// One code per target, so `rust-unsupported-type` keeps its meaning.
	{
		code: 'rust-unsupported-type',
		match:
			/^(?:Unsupported type for the Rust target|(?:Recursive types|Tuples|Unions of functions) are unsupported by the Rust target)/,
	},
	{
		code: 'go-unsupported-type',
		match:
			/^(?:Unsupported type for the Go target|(?:Recursive types|Tuples|Unions of functions) are unsupported by the Go target)/,
	},
	// Template expressions.
	{
		code: 'unsupported-expression',
		match: /^Unsupported (?:expression: (\w+)|call: (.+)\(\))\./,
		hint: (_text, _source, m) => {
			if (m[2]) return callHints.get(m[2]) ?? TEMPLATE_CALLS;
			switch (m[1]) {
				case 'NonNullExpression':
					return "Remove the `!`. Give a value that may be missing a fallback, such as `{props.name ?? ''}`, or check it first: `{props.user && <p>{props.user.name}</p>}`.";
				case 'ArrowFunction':
				case 'FunctionExpression':
					return 'Functions are allowed only as `.map()` callbacks and slot callbacks.';
				case 'AwaitExpression':
					return `Templates cannot await. ${SERVER}`;
				case 'NewExpression':
					return `Templates cannot construct objects. ${SERVER}`;
				default:
					return 'See `npx xph docs` for the supported template expressions.';
			}
		},
	},
	{
		code: 'template-literal',
		match: /^Template literals can insert only strings and numbers\./,
		hint: () =>
			"Give an optional value a fallback, such as `${props.name ?? ''}`, and turn a boolean into text with a ternary.",
	},
	{
		code: 'map-callback',
		match: /^map requires an arrow callback/,
		hint: () =>
			'Write `.map((item, index) => <li>{item.name}</li>)`, or a block with a single `return`. Parameters cannot be destructured: read `item.name`. Replace variables and `if` in the callback with `&&` and ternaries in the markup, or prepare the data in `<script is:server>`.',
	},
	{
		code: 'non-scalar-output',
		match: /^Only scalar values can be (?:rendered|escaped)/,
		hint: () =>
			'Render strings or numbers. Render lists with `.map((item) => <li>{item}</li>)` and objects through their properties.',
	},
	{ code: 'string-length', match: /^String length is unsupported/, hint: () => SERVER },
	{ code: 'string-indexing', match: /^String indexing is unsupported/, hint: () => SERVER },
	{
		code: 'operator',
		match:
			/^(?:Addition requires|This operator requires|Strict comparisons support|Unsupported binary operator|Unsupported unary operator)/,
		hint: () =>
			'`+` joins two strings or adds two numbers; other arithmetic and comparisons need numbers; `===`/`!==` compare scalars. Convert values in `<script is:server>`.',
	},
	{
		code: 'property-access',
		match:
			/^(?:Unsupported property access|Dynamic property access requires|Unknown property|Property \S+ is not set)/,
	},
	{
		code: 'unsupported-literal',
		match:
			/^(?:Unsupported array literal|Unsupported object literal|Array spreads are unsupported|Only explicit object properties are supported)/,
	},
	// HTML, attributes and directives.
	{
		code: 'unsupported-directive',
		match: /^Unsupported directive (\S+)/,
		hint: (_text, _source, m) => {
			const directive = m[1];
			if (directive.startsWith('client:'))
				return `Only islands take \`client:*\`: components of a framework in \`renderers\`, such as \`react()\`. \`.xph\` components render on the server; add browser behavior to them with a plain \`<script>\`. ${DIRECTIVES}`;
			if (directive === 'define:vars')
				return `Pass data to browser scripts through \`data-*\` attributes and read them from the DOM. ${DIRECTIVES}`;
			if (directive.startsWith('server:'))
				return `Every component renders on the server; there are no server islands. ${DIRECTIVES}`;
			return DIRECTIVES;
		},
	},
	{
		code: 'island-renderer',
		match: /^(?:No renderer handles \S*?(\.[a-z]+)\.$|Several renderers handle)/,
		hint: (_text, _source, m) => {
			if (!m[1])
				return "Say which files each handles in xph.config.ts, such as `react({ include: '**/react/*' })` and `preact({ include: '**/preact/*' })`.";
			const name = m[1] === '.vue' ? 'vue' : m[1] === '.svelte' ? 'svelte' : 'react';
			return `In xph.config.ts, add \`import ${name} from 'xph/${name}'\` and \`renderers: [${name}()]\`${name === 'react' ? ', or the same with `preact`' : ''}. If it is there, check its \`include\`.`;
		},
	},
	{
		code: 'island-props',
		match: /^(?:Islands take their props from|publicClientData requires)/,
		hint: () =>
			'Pass props as one object: `publicClientData={{ count: props.count }}`. Everyone who can open the page can read it.',
	},
	{
		code: 'island-data',
		match: /^(?:Islands cannot receive|Data for an island needs)/,
		hint: () =>
			'Pass JSON data whose type is declared: strings, numbers, booleans, `null`, arrays and objects. Event handlers belong inside the island.',
	},
	{
		code: 'json-stringify',
		match: /^JSON\.stringify /,
		hint: () =>
			'Pass one value whose type is declared: strings, numbers, booleans, `null`, arrays and objects. For anything else, make the text in `<script is:server>`.',
	},
	{
		code: 'island-directive',
		match:
			/^(?:Unknown island directive|An island has one client directive|client:\S+ (?:requires|takes)|\S+ is handled by the)/,
		hint: () =>
			'Use one of `client:load` (the default), `client:idle`, `client:visible`, `client:media="(min-width: 50em)"` or `client:only`. Options must be constants.',
	},
	{
		code: 'island-slot',
		match: /^\S+ needs `([^`]+)`, as a slot or in publicClientData/,
		hint: (_text, _source, m) =>
			m[1] === 'children'
				? 'Write its content between the tags.'
				: `Add an element with \`slot="${m[1]}"\` between the tags, such as \`<span slot="${m[1]}">…</span>\`.`,
	},
	{
		code: 'react-attribute',
		match: /^Use `([^`]+)` instead of React's/,
		hint: (_text, _source, m) =>
			m[1] === 'class'
				? 'Templates use HTML attribute names. For conditional classes, use `class:list={["card", { active: props.active }]}`.'
				: m[1] === 'set:html'
					? '`set:html={props.html}` takes the HTML string itself and does not escape it.'
					: 'Templates use HTML and SVG attribute names, not React property names.',
	},
	{ code: 'event-handler-attribute', match: /^Event-handler attributes are unsupported/ },
	{
		code: 'unsupported-attribute',
		match:
			/^(?:Unsupported attribute|Unsupported HTML attribute|Unsupported spread attribute|Unsupported asset attribute|Components take props|Spread attributes require|Style requires|Style properties require|Content directives cannot be combined|Fragment only supports)/,
	},
	{ code: 'unsafe-url', match: /^Unsafe URL scheme/ },
	{
		code: 'dynamic-tag',
		match: /^Dynamic element names must have string type\./,
		hint: (text) =>
			/^[A-Z][\w$]*$/.test(text)
				? `To render a component, import it: \`import ${/^\w+/.exec(text)?.[0] ?? 'Name'} from './${/^\w+/.exec(text)?.[0] ?? 'Name'}.xph';\`.`
				: undefined,
	},
	{
		code: 'script-interpolation',
		match: /^Runtime interpolation in scripts and styles is unsupported\./,
		hint: () =>
			'Pass data to browser scripts through `data-*` attributes and read them from the DOM.',
	},
	{ code: 'asset-in-expression', match: /^Assets inside template expressions are unsupported\./ },
	// Components and slots.
	{
		code: 'component-import',
		match: /^(?:Component imports require a default binding|Components must be \.xph files)/,
		hint: () => 'Import components with a default binding: `import Card from "./Card.xph";`.',
	},
	{ code: 'circular-component', match: /^Circular component dependency/ },
	{
		code: 'slot',
		match: /^(?:Slot |Slots only support)/,
	},
	// Build.
	{ code: 'asset', match: /^Asset: / },
	{ code: 'postcss', match: /^PostCSS: / },
	{ code: 'syntax-not-checked', match: /was not found, so the syntax/ },
];

/** The rule for a diagnostic: TypeScript's by code, others by message. */
function ruleFor(d: Diagnostic): { rule: Rule; match: RegExpExecArray } | undefined {
	for (const rule of rules) {
		if (rule.code.startsWith('TS') ? d.code !== rule.code : d.source === 'typescript') continue;
		const match = rule.match.exec(d.message);
		if (match) return { rule, match };
	}
}

/**
 * The diagnostic with a stable `code` and, when there is a known fix, a `hint`.
 * `source` is the component's text, used to tailor hints to the code at the diagnostic.
 */
export function explain(d: Diagnostic, source?: string): Diagnostic {
	if (d.hint !== undefined) return d;
	const found = ruleFor(d);
	if (!found) return d.code || d.source !== 'xph' ? d : { ...d, code: 'xph' };
	const text = source?.slice(d.start, Math.max(d.end, d.start + 80)) ?? '';
	const hint = found.rule.hint?.(text, source ?? '', found.match);
	return {
		...d,
		code: d.code ?? found.rule.code,
		...(hint ? { hint } : {}),
	};
}

/** Every rule's code, for documentation and tests. */
export const diagnosticCodes = rules.map((rule) => rule.code);

/**
 * xph errors about the type of an expression. TypeScript gives an expression it reports an error
 * in, such as an unknown property, a type that fails these rules too.
 */
const TYPE_RULES =
	/^(?:Only scalar values can be rendered|Dynamic element names must have string type|Template literals can insert only|Style requires a string|Style properties require|Spread attributes require an object|Addition requires|This operator requires numeric|Strict comparisons support|Unsupported unary operator|Unsupported call: \.map\(\)|Only declared Server methods|Unknown property )/;

/**
 * Explain each diagnostic and drop xph errors about the type of an expression that contains a
 * TypeScript error, which says why it has no usable type.
 */
export function explainAll(
	diagnostics: Diagnostic[],
	sourceOf: (d: Diagnostic) => string | undefined,
): Diagnostic[] {
	const typeErrors = diagnostics.filter((d) => d.source === 'typescript');
	const followsOn = (d: Diagnostic) =>
		typeErrors.some((e) => e.filename === d.filename && e.start >= d.start && e.start < d.end);
	return diagnostics
		.filter((d) => d.source !== 'xph' || !TYPE_RULES.test(d.message) || !followsOn(d))
		.map((d) => explain(d, sourceOf(d)));
}
