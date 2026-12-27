import { dirname, resolve } from 'node:path';
import * as ts from '../ts.js';
import type { CompileContext } from '../context.js';
import type { MarkupHelper } from '../lower.js';
import { position, type ServerBlock } from '../source.js';
import { slotContents } from '../emit.js';
import {
	escapeHTML,
	mergedAttributes,
	knownKind,
	staticAttribute,
	VOID_ELEMENTS,
} from '../static-html.js';
import type { IR } from '../types.js';
import { jsLiteral, type JsExpressions } from './expressions.js';
import { attributeProps, type JsLowering } from './lower.js';
import { splitImports } from './server-block.js';
import { moduleAlias } from '../aliases.js';
import { ownDependency } from '../packages.js';
import { importPath } from '../paths.js';

type Element = Extract<IR, { kind: 'element' }>;
type Range = { start?: number; end?: number };

/** A compiled component before linking, which resolves its imports and adds its assets. */
export interface JsComponent {
	/** The component file. */
	filename: string;
	/** The template: `($, props, server, slots) => html`, see `emitRender`. */
	render: string;
	/** Ids of the components it renders, other than itself. */
	uses: string[];
	/** The server block: a module declaring `SERVER_FUNCTION`, and its map to the component file. */
	server?: { code: string; map: string; block: ServerBlock };
}

/** The function in a component's module that holds its server block. */
export const SERVER_FUNCTION = '__xph_server';
/** Prefix of specifiers that are relative to the component file until linking. */
export const RELATIVE = '__xph_relative__/';

/** Emit a component module's parts. */
export function emitModule(
	ctx: CompileContext,
	ir: IR[],
	lowering: JsLowering,
	expressions: JsExpressions,
	block: ServerBlock | undefined,
): JsComponent {
	const { result, source } = ctx;
	const id = ctx.options.scopeId ?? ctx.filename;
	const { server } = result;
	if (!block && server.kind === 'object' && (Object.keys(server.fields).length || server.index))
		ctx.error('A Server contract requires a <script is:server> block that returns it.');
	const uses = new Set<string>();
	const render = emitRender(ctx, ir, lowering.markupHelpers, expressions, id, {
		uses,
		position: ctx.debug
			? (offset) => {
					const at = position(source, offset);
					return [at.line + 1, at.character + 1];
				}
			: undefined,
	});
	uses.delete(id);
	return {
		filename: ctx.filename,
		render,
		uses: [...uses],
		...(block ? { server: { ...emitServer(ctx, block), block } } : {}),
	};
}

/** Whether code emitted for a template awaits, ignoring its string literals. */
const awaits = (code: string) => /\bawait\b/.test(code.replace(/"(?:[^"\\]|\\.)*"/g, '""'));

/** `async ` for a function whose body awaits; others return their HTML without a promise. */
const asyncOf = (body: string) => (awaits(body) ? 'async ' : '');

/** The HTML that a call returns, waiting only if it is a promise. */
const settled = (call: string) => `typeof (html = ${call}) === 'string' ? html : await html`;

/** An import declaration without its line breaks and comments, so that it takes no lines. */
function onOneLine(declaration: string): string {
	if (!/[\r\n]/.test(declaration)) return declaration;
	const scanner = ts.createScanner(true, ts.LanguageVariant.Standard, declaration);
	const tokens: string[] = [];
	while (scanner.scan() !== ts.SyntaxKind.EndOfFile) tokens.push(scanner.getTokenText());
	return tokens.join(' ');
}

/**
 * The server block as JavaScript. The TypeScript it is transpiled from has the block at its own
 * line and column in the component file, so the source map TypeScript writes maps to that file.
 */
function emitServer(ctx: CompileContext, block: ServerBlock): { code: string; map: string } {
	const { source } = ctx;
	const directory = dirname(ctx.filename);
	const { imports, body } = splitImports(block.code, (specifier) => {
		if (/^\.\.?(?:\/|$)/.test(specifier)) return RELATIVE + specifier;
		const path = moduleAlias(specifier, directory);
		if (path !== undefined) return RELATIVE + path;
		// The module is not in the component's package, where the runtime would look for its dependencies.
		const { root = process.cwd(), conditions } = ctx.options;
		const file = ownDependency(specifier, directory, root, conditions);
		return file ? RELATIVE + importPath(resolve(directory), file) : specifier;
	});
	const at = position(source, block.contentStart);
	const start = `async function ${SERVER_FUNCTION}(props) {`;
	const { outputText, sourceMapText } = ts
		.api()
		.transpileModule(
			imports.map(onOneLine).join(' ') +
				'\n'.repeat(at.line) +
				start.padStart(at.character) +
				body +
				'\n}\n',
			{
				fileName: 'server.ts',
				compilerOptions: {
					target: ts.ScriptTarget.ES2022,
					module: ts.ModuleKind.ESNext,
					sourceMap: true,
				},
			},
		);
	return {
		code: outputText.replace(/\/\/# sourceMappingURL=.*\s*$/, ''),
		map: sourceMapText!,
	};
}

/**
 * The template as a function `($, props, server, slots) => html`, where `$` is the runtime's
 * template helpers. It is async only if it renders components or slots, and even then awaits only
 * those that return a promise. With `position`, a failure reports where in the template it happened.
 */
export function emitRender(
	ctx: CompileContext,
	ir: IR[],
	helpers: MarkupHelper[],
	expressions: JsExpressions,
	id: string,
	options: {
		/** Collects the ids of rendered components. */
		uses?: Set<string>;
		/** How the runtime sees a source offset, such as its line and column. */
		position?: (offset: number) => unknown;
	},
): string {
	const { staticValues } = expressions;

	/** A function body that renders `nodes` and returns the HTML. */
	function body(nodes: IR[]): string {
		let code = '';
		let markup = '';
		let reported = '';
		const add = (text: string) => {
			if (markup) code += `out += ${jsLiteral(markup)};\n`;
			markup = '';
			code += text + '\n';
		};
		/** Add code that may throw while rendering a source range. */
		const addAt = (n: Range, text: string) => {
			if (options.position && n.start !== undefined) {
				const at = `at = ${JSON.stringify([options.position(n.start), options.position(n.end ?? n.start + 1)])};`;
				// Every path to a node after a branch or loop may have set another position.
				if (at !== reported) add(at);
				reported = at;
			}
			add(text);
		};
		const nested = (nodes: IR[]) => {
			emit(nodes);
			reported = '';
		};

		function component(n: Element) {
			options.uses?.add(n.component!);
			const slots: string[] = [];
			for (const { key, nodes, parameters } of slotContents(
				n,
				(code) => code ?? '"default"',
				ctx.error,
			)) {
				const content = body(nodes);
				slots.push(`[${key}]: ${asyncOf(content)}(${parameters.join(', ')}) => ${content}`);
			}
			// Without a prototype, a slot named `constructor` is empty unless given.
			const given = slots.length ? `, {__proto__: null, ${slots.join(', ')}}` : '';
			addAt(
				n,
				`out += ${settled(`$.render(${jsLiteral(n.component)}, ${attributeProps(n.attributes)}${given})`)};`,
			);
		}

		/** An attribute of a known element; constant values are serialized here, reporting unsafe ones. */
		function attribute(n: Element, a: Element['attributes'][number]) {
			const at = a.start === undefined ? n : a;
			// What a dynamic element allows is known only when it renders.
			const constant = n.tag ? undefined : staticValues.get(a.code);
			const tag = n.tag ? 'tag' : jsLiteral(n.name);
			try {
				const kind = knownKind(n, a);
				if (constant) markup += staticAttribute(a.name!, constant.value, n.name, kind);
				else
					addAt(
						at,
						`out += $.attribute(${jsLiteral(a.name)}, ${a.code}, ${tag}${kind === undefined ? '' : `, ${kind}`});`,
					);
			} catch (e) {
				ctx.error((e as Error).message, at.start, at.end);
			}
		}

		function element(n: Element) {
			const dynamic = mergedAttributes(n.attributes, staticValues);
			if (n.tag) {
				addAt(n, `{ const tag = $.elementName(${n.tag});\nout += '<' + tag;`);
			} else markup += '<' + n.name;
			if (dynamic) markup += dynamic.slot;
			for (const a of dynamic ? [] : n.attributes) attribute(n, a);
			if (dynamic) {
				const tag = n.tag ? 'tag' : jsLiteral(n.name);
				addAt(n, `out += $.attributes(${attributeProps(dynamic.merged)}, ${tag});`);
			}
			markup += '>';
			if (n.html) addAt(n, `out += $.raw(${n.html});`);
			else emit(n.children);
			if (n.tag) add('out += $.close(tag); }');
			else if (!VOID_ELEMENTS.has(n.name.toLowerCase())) markup += `</${n.name}>`;
		}

		function emit(nodes: IR[]) {
			for (const n of nodes)
				switch (n.kind) {
					case 'text':
						markup += n.value;
						break;
					case 'expression': {
						const constant = staticValues.get(n.code);
						if (constant) markup += escapeHTML(constant.value);
						else addAt(n, `out += $.escape(${n.code});`);
						break;
					}
					case 'statement':
						addAt(n, n.code);
						break;
					case 'branch': {
						const constant = staticValues.get(n.test);
						if (constant) {
							emit(constant.value ? n.yes : n.no);
							break;
						}
						addAt(n, `if (${n.test}) {`);
						nested(n.yes);
						if (n.no.length) {
							add('} else {');
							nested(n.no);
						}
						add('}');
						break;
					}
					case 'loop':
						addAt(
							n,
							n.index
								? `for (const [${n.index}, ${n.item}] of (${n.value}).entries()) {`
								: `for (const ${n.item} of ${n.value}) {`,
						);
						reported = '';
						nested(n.children);
						add('}');
						break;
					case 'slot': {
						const name = n.name ?? '"default"';
						addAt(n, `if (slots[${name}]) out += ${settled(`slots[${name}]()`)};`);
						if (n.children.length) {
							add('else {');
							nested(n.children);
							add('}');
						}
						break;
					}
					case 'slot-callback':
						break;
					case 'shared':
						options.uses?.add(n.component);
						addAt(
							n,
							`{ const ${n.binding} = await $.shared(${jsLiteral(n.component)}, ${attributeProps(n.attributes)});`,
						);
						nested(n.children);
						add('}');
						break;
					case 'element':
						if (n.component) component(n);
						else if (!n.fragment) element(n);
						else if (n.html === undefined) emit(n.children);
						else addAt(n, `out += $.raw(${n.html});`);
						break;
				}
		}

		emit(nodes);
		add('return out;');
		return options.position
			? `{\nlet out = '', html, at;\ntry {\n${code}} catch (error) { throw $.located(error, ${jsLiteral(id)}, at); }\n}`
			: `{\nlet out = '', html;\n${code}}`;
	}

	// Helpers come first, so that their errors are reported before the template's.
	// Those that do not await are called without it; a helper comes after the ones it calls.
	const immediate = new Set<string>();
	const resolved = (code: string) =>
		code.replace(/\(await (__xph_markup_\d+)\(/g, (call, name: string) =>
			immediate.has(name) ? `(${name}(` : call,
		);
	const functions = helpers.map((helper) => {
		const code = resolved(body(helper.nodes));
		if (!awaits(code)) immediate.add(helper.name);
		return `${asyncOf(code)}function ${helper.name}(${helper.parameters.join(', ')}) ${code}\n`;
	});
	const template = resolved(body(ir));
	return `${asyncOf(template)}($, props, server, slots) => ${functions.length ? `{\n${functions.join('')}${template}\n}` : template}`;
}
