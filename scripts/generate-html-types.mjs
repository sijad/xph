import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
// Needs a build of xph.
import { ts } from '../packages/xph/dist/index.js';

const require = createRequire(new URL('../packages/language-server/package.json', import.meta.url));
const { getDefaultHTMLDataProvider } = require('vscode-html-languageservice');
const dom = ts.createProgram(new Map([['/__xph_dom__.ts', 'export {};']]), {
	target: ts.ScriptTarget.ES2022,
	lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
	types: [],
	noEmit: true,
});

// Template expressions render on the server, so the editor type-checks them without the DOM
// library, like the compiler. List CSSStyleDeclaration's string properties here instead.
function cssPropertyNames() {
	const { checker } = dom;
	const declaration = checker.resolveName('CSSStyleDeclaration', ts.SymbolFlags.Type);
	const type = checker.getDeclaredTypeOfSymbol(declaration);
	return type
		.getProperties()
		.filter((property) => {
			const name = property.name;
			if (name === 'cssText' || name === 'cssFloat') return false;
			const value = checker.getTypeOfSymbol(property);
			return !!(value.flags & ts.TypeFlags.String);
		})
		.map((property) => property.name)
		.sort();
}
const provider = getDefaultHTMLDataProvider();
const BOOLEAN = 'boolean | string | null';
/** A boolean attribute that is no such one when rendering, as in Astro: false would turn it on. */
const PRESENT = 'true | "" | null';
const NUMBER = 'number | string | null';
const TEXT = 'string | null';
const oneOf = (...values) => [...values.map((value) => JSON.stringify(value)), 'null'].join(' | ');
/**
 * Attributes of the HTML standard that the provider lacks, by tag; those of `''` are global.
 * https://html.spec.whatwg.org/multipage/indices.html#attributes-3
 */
const STANDARD = {
	'': {
		customelementregistry: PRESENT,
		headingoffset: NUMBER,
		headingreset: PRESENT,
		writingsuggestions: 'boolean | "true" | "false" | "" | null',
	},
	area: { referrerpolicy: TEXT },
	audio: { loading: oneOf('eager', 'lazy') },
	button: {
		command:
			'"toggle-popover" | "show-popover" | "hide-popover" | "close" | "request-close" | "show-modal" | (string & {}) | null',
		commandfor: TEXT,
	},
	dialog: { closedby: oneOf('any', 'closerequest', 'none') },
	iframe: { loading: oneOf('eager', 'lazy') },
	img: { controls: BOOLEAN },
	input: { alpha: PRESENT, colorspace: oneOf('limited-srgb', 'display-p3'), switch: PRESENT },
	link: {
		blocking: TEXT,
		color: TEXT,
		disabled: BOOLEAN,
		fetchpriority: oneOf('auto', 'high', 'low'),
		imagesizes: TEXT,
		imagesrcset: TEXT,
	},
	meta: { media: TEXT },
	script: { blocking: TEXT, fetchpriority: oneOf('auto', 'high', 'low') },
	source: { height: NUMBER, width: NUMBER },
	style: { blocking: TEXT },
	template: {
		for: TEXT,
		shadowrootclonable: PRESENT,
		shadowrootcustomelementregistry: PRESENT,
		shadowrootdelegatesfocus: PRESENT,
		shadowrootmode: oneOf('open', 'closed'),
		shadowrootserializable: PRESENT,
		shadowrootslotassignment: oneOf('named', 'manual'),
	},
	video: { loading: oneOf('eager', 'lazy'), playsinline: BOOLEAN },
};
/** The provider does not say that these are boolean. */
const booleans = new Set(['autofocus', 'inert', 'nomodule', 'open']);
const unique = (attributes) => [
	...new Map(attributes.map((attribute) => [attribute.name, attribute])).values(),
];
const globals = unique(provider.provideAttributes('')).filter(
	(attribute) => !/^on/i.test(attribute.name),
);
const names = new Set([
	...globals.map((attribute) => attribute.name),
	...Object.keys(STANDARD['']),
]);
const numeric = new Set(
	(
		'tabindex width height rows cols rowspan colspan span size maxlength minlength min max step ' +
		'start high low optimum value results border cellpadding cellspacing marginheight marginwidth ' +
		'aria-colcount aria-colindex aria-colspan aria-level aria-posinset aria-rowcount aria-rowindex ' +
		'aria-rowspan aria-setsize aria-valuemax aria-valuemin aria-valuenow'
	).split(' '),
);
// Completion lists for these attributes are suggestions, not exhaustive values:
// several accept space-separated tokens, custom names or user-defined values.
const openValues = new Set(
	(
		'autocomplete target formtarget rel rev sandbox sizes blocking role dropzone ' +
		'http-equiv aria-relevant aria-dropeffect'
	).split(' '),
);
function attributeType(tag, attribute) {
	const name = attribute.name;
	if (name === 'style') return 'string | CSSProperties | null';
	if (name === 'contenteditable')
		return 'boolean | "" | "true" | "false" | "inherit" | "plaintext-only" | null';
	if (attribute.valueSet === 'v' || name === 'download' || booleans.has(name)) return BOOLEAN;
	if (numeric.has(name)) return NUMBER;
	const values = [...new Set(provider.provideValues(tag, name).map((value) => value.name))];
	if (!values.length) return TEXT;
	const types = values.map((value) => JSON.stringify(value));
	if (values.includes('true') && values.includes('false')) types.unshift('boolean');
	if (openValues.has(name)) types.push('(string & {})');
	return [...types, 'null'].join(' | ');
}
const property = (attribute, tag = '') =>
	`\t${JSON.stringify(attribute.name)}?: ${attributeType(tag, attribute)};\n`;
/** What the provider lacks of a tag, or of all. */
const standard = (tag, known) =>
	Object.entries(STANDARD[tag] ?? {})
		.filter(([name]) => !known.some((attribute) => attribute.name === name))
		.map(([name, type]) => `\t${JSON.stringify(name)}?: ${type};\n`)
		.join('');
let source =
	'// Native HTML and SVG declarations for editor navigation.\n' +
	'// Generated by scripts/generate-html-types.mjs; format with pnpm format.\n' +
	`type CSSProperty = ${cssPropertyNames()
		.map((name) => JSON.stringify(name))
		.join(' | ')};
type Kebab<S extends string> = S extends \`\${infer First}\${infer Rest}\` ? \`\${First extends Lowercase<First> ? First : \`-\${Lowercase<First>}\`}\${Kebab<Rest>}\` : S;
type DOMCSSProperties = { [K in CSSProperty as K | Kebab<K>]?: string | number | null | undefined };
export interface CSSProperties extends DOMCSSProperties {
  [property: string]: string | number | null | undefined;
}
export interface HTMLAttributes {
` +
	globals.map((attribute) => property(attribute)).join('') +
	standard('', globals) +
	'}\n\nexport interface Elements {\n';
for (const tag of provider.provideTags()) {
	const attributes = unique(provider.provideAttributes(tag.name)).filter(
		(attribute) => !names.has(attribute.name) && !/^on/i.test(attribute.name),
	);
	source +=
		`\t${JSON.stringify(tag.name)}: HTMLAttributes & {\n` +
		attributes.map((attribute) => '\t' + property(attribute, tag.name)).join('') +
		standard(tag.name, attributes) +
		'\t};\n';
}
const [svg] = dom.checker
	.resolveName('SVGElementTagNameMap', ts.SymbolFlags.Type)
	.declarations.map((declaration) => declaration.resolve());
source += '}\n\nexport interface SVGElements {\n';
for (const member of svg.members) {
	if (ts.isPropertySignatureDeclaration(member) && ts.isStringLiteral(member.name))
		source += `\t${JSON.stringify(member.name.text)}: HTMLAttributes & {};\n`;
}
await writeFile(
	new URL('../packages/language-server/src/xph.d.ts', import.meta.url),
	source + '}\n',
);
