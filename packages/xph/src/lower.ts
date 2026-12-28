import * as ts from './ts.js';
import { builtinOf } from './builtins.js';
import { ATTRIBUTE_NAME, isBooleanAttribute } from './static-html.js';
import { decodeHTMLAttribute } from 'entities';
import {
	isTemplateElement,
	tagName,
	templateChildren,
	type TemplateAttribute,
	type TemplateElement,
	type TemplateNode,
} from './astro.js';
import {
	arrowResult,
	ReportedError,
	sharedCallback,
	unwrapCallback,
	type ExpressionInput,
	type Expressions,
} from './expressions.js';
import { isFragment, type Frontmatter } from './frontmatter.js';
import { expressionLength, jsxName, knownExpressionLength, type ServerBlock } from './source.js';
import type { Assets } from './styles.js';
import type { CompileContext } from './context.js';
import { isShared } from './components.js';
import { emptyContract } from './contracts.js';
import type { IR } from './types.js';
import { slotProp, type Island } from './islands.js';
import { literalValue } from './literal.js';
import type { RT } from './value-types.js';
import { publicData, revivalOf, type PublicData } from './public-data.js';

type Range = { start: number; end: number };
type Attribute = Extract<IR, { kind: 'element' }>['attributes'][number];
/** A JSX value lowered into a helper, rendered where the markup is used as a value. */
export interface MarkupHelper {
	name: string;
	nodes: IR[];
	parameters: string[];
}
type TemplateKey = TemplateNode | TemplateAttribute;

/** Element attributes normalized from template or JSX syntax. `at` locates diagnostics. */
type AttributeInput<T> = Range & { at: T } & (
		| { kind: 'spread'; expression: ts.Expression }
		| { kind: 'expression'; name: string; expression: ts.Expression }
		| { kind: 'static'; name: string; value: string | true }
		| { kind: 'invalid'; name: string }
	);
interface ElementInput<T> {
	name: string;
	at: T;
	location: Range;
	attributes: AttributeInput<T>[];
	children: () => IR[];
	/** The child, if it is a single expression. */
	onlyChild: () => ts.Expression | undefined;
	/** The tag-name expression of a dynamic element such as `<Tag>` or `<item.tag>`. */
	tag: () => ts.Expression;
}

/** What precedes `:` in a directive of Astro or xph. Other names are attributes, such as `x-on:click`. */
const DIRECTIVE = /^(?:class|client|define|is|server|set|transition):/;
/**
 * React's names for attributes whose HTML or SVG name is spelled differently. HTML ignores them,
 * so they would fail silently. Names that differ only in case, such as `tabIndex`, work.
 */
const REACT_ATTRIBUTES = new Map([
	['className', 'class'],
	['htmlFor', 'for'],
	['httpEquiv', 'http-equiv'],
	['acceptCharset', 'accept-charset'],
	['defaultValue', 'value'],
	['defaultChecked', 'checked'],
	['dangerouslySetInnerHTML', 'set:html'],
	...[
		'clipPath',
		'clipRule',
		'dominantBaseline',
		'fillOpacity',
		'fillRule',
		'fontFamily',
		'fontSize',
		'fontWeight',
		'stopColor',
		'stopOpacity',
		'strokeDasharray',
		'strokeDashoffset',
		'strokeLinecap',
		'strokeLinejoin',
		'strokeMiterlimit',
		'strokeOpacity',
		'strokeWidth',
		'textAnchor',
	].map((name): [string, string] => [name, name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())]),
]);
const WHITESPACE_SENSITIVE = ['pre', 'textarea', 'script', 'style', 'listing', 'xmp', 'plaintext'];

/** The callbacks of shared server code in the markup of an expression. */
function nestedCallbacks(text: string, isShared: (name: string) => boolean) {
	const wraps: NonNullable<ExpressionInput['wraps']> = [];
	if (![...text.matchAll(/<([A-Za-z_$][\w$.]*)/g)].some(([, name]) => isShared(name))) return wraps;
	const file = ts.parse('/expression.tsx', `(${text})`);
	const visit = (n: ts.Node) => {
		if (ts.isJsxElement(n) && isShared(n.openingElement.tagName.getText(file)))
			for (const child of n.children)
				if (ts.isJsxExpression(child) && child.expression && !child.dotDotDotToken)
					wraps.push({
						start: child.expression.getStart(file) - 1,
						end: child.expression.end - 1,
						wrap: sharedCallback(n.openingElement.tagName.getText(file)),
					});
		ts.forEachChild(n, visit);
	};
	visit(file);
	return wraps;
}

/**
 * Collect every template expression, attribute expression and dynamic tag name so they can be
 * type-checked together in one virtual TypeScript file. `refs` maps each template node to its
 * index in `Expressions.nodes`.
 */
export function gatherExpressions(
	source: string,
	ast: TemplateNode,
	isDynamicTag: (name: string) => boolean,
	isShared: (name: string) => boolean,
) {
	const inputs: ExpressionInput[] = [];
	const refs = new Map<TemplateKey, number>();
	const input = (text: string, start: number, key?: TemplateKey, wrap?: string) => {
		if (key) refs.set(key, inputs.length);
		inputs.push({ text, start, wrap, wraps: nestedCallbacks(text, isShared) });
	};
	function gather(n: TemplateNode, wrap?: string) {
		if (n.type === 'frontmatter') return;
		if (n.type === 'expression') {
			const start = source.indexOf('{', n.start) + 1;
			// The expression cannot extend past its own `{...}` container.
			// The server block's search measured the outermost expressions, in the whole source.
			const known = knownExpressionLength(source.slice(start));
			const length =
				known !== undefined && start + known < n.end
					? known
					: (expressionLength(source.slice(start, n.end)) ?? 0);
			input(source.slice(start, start + length), start, n, wrap);
			return;
		}
		if (!isTemplateElement(n)) {
			for (const c of templateChildren(n)) gather(c);
			return;
		}
		if (n.name === 'style' || n.name === 'script') return;
		for (const a of n.attributes)
			if (a.kind === 'expression' || a.kind === 'spread') {
				const start =
					a.kind === 'spread'
						? source.indexOf('...', a.start) + 3
						: source.indexOf('{', a.start) + 1;
				// Not `a.value`, whose names TSX may not parse.
				input(source.slice(start, start + a.value.length), start, a);
			}
		if (n.type === 'component' && isDynamicTag(n.name)) input(n.name, n.start + 1, n);
		else if (n.type === 'component') {
			// Type-check component props as JSX. Keep the opening tag verbatim so every
			// attribute keeps its source offset.
			let opening = source.slice(n.start, n.openingEnd);
			// Lowering reports the attributes that TSX cannot parse.
			for (const a of n.attributes)
				if (a.name && jsxName(a.name) !== a.name)
					opening =
						opening.slice(0, a.start - n.start) +
						' '.repeat(a.end - a.start) +
						opening.slice(a.end - n.start);
			input(
				opening.endsWith('/>')
					? opening
					: (opening.endsWith('>') ? opening.slice(0, -1) : opening) + ' />',
				n.start,
			);
		}
		const callback =
			n.type === 'component' && isShared(n.name) ? sharedCallback(n.name) : undefined;
		for (const c of n.children) gather(c, callback);
	}
	gather(ast);
	return { inputs, refs };
}

/** The render id of an imported component or `xph.self`; undefined for any other tag. */
function componentId(ctx: CompileContext, name: string) {
	const { result, options, filename } = ctx;
	if (name === 'xph.self') return options.scopeId ?? filename;
	return result.imports[name] ? (options.components?.[name]?.id ?? name) : undefined;
}
/** A capitalized or dotted tag that names a string value, such as `<Tag>` or `<item.tag>`. */
export function isDynamicTag(ctx: CompileContext, fm: Frontmatter, name: string) {
	return (
		componentId(ctx, name) === undefined &&
		!isFragment(ctx, fm, name) &&
		!fm.svgImports.has(name) &&
		!fm.islands.has(name)
	);
}

/**
 * Template lowering: walks the template and its JSX expressions into IR, validating what every
 * target supports. Subclasses supply the target code inside the IR.
 */
export abstract class Lowering {
	readonly markupHelpers: MarkupHelper[] = [];
	protected markupCache = new Map<ts.Node, string>();

	constructor(
		protected ctx: CompileContext,
		protected fm: Frontmatter,
		protected expressions: Expressions,
		protected assets: Assets,
		protected refs: Map<TemplateKey, number>,
		protected server: { masked: string; blocks: ServerBlock[] },
	) {
		expressions.jsxValue = (node) => this.markupValue(node);
		expressions.publicJSON = (data) => this.publicJSON(data);
	}

	protected componentId(name: string) {
		return componentId(this.ctx, name);
	}
	protected isComponent(name: string) {
		return this.componentId(name) !== undefined;
	}
	protected isFragment(name: string) {
		return isFragment(this.ctx, this.fm, name);
	}

	/** A target literal of a value known at compile time. */
	protected abstract literal(value: unknown): string;
	/** An SVG import's root attributes, as an attribute group that later attributes override. */
	protected abstract svgDefaults(attributes: { name: string; value: string | true }[]): string;
	/** Attribute groups and spreads merged in source order, with an optional scoped class. */
	abstract attributeProps(attributes: Attribute[], scopedClass?: string): string;
	/**
	 * Keep the left operand of `a && <b/>` in a local: the branch renders it when it
	 * short-circuits. `setup` holds statements that run before the branch.
	 */
	protected abstract logicalTest(n: ts.BinaryExpression): {
		setup: string[];
		test: string;
		value: string;
	};
	/** JSX used as a value, such as a prop: lowered into a markup helper, referenced by the returned code. */
	protected abstract markupValue(
		node: ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment,
	): string;
	/**
	 * A spread object's code, ordered like the target serializes declared properties. `type` leaves
	 * out null and undefined; `nullish` says whether the value can be either.
	 */
	protected abstract orderedSpread(
		node: ts.Expression,
		type: ts.Type,
		component: boolean,
		code: string,
		nullish: boolean,
	): string;
	/** A `class:list` value: strings, arrays, conditionals and class → condition objects. */
	protected abstract classCode(node: ts.Expression): string;

	/** A literal whose value is known, so emission can serialize it statically. */
	constantCode(value: unknown) {
		const code = this.literal(value);
		this.expressions.staticValues.set(code, { value });
		return code;
	}

	protected node(key: TemplateKey) {
		return this.expressions.nodes[this.refs.get(key)!];
	}

	lower(n: TemplateNode): IR[] {
		try {
			return this.lowerNode(n);
		} catch (e) {
			if (!(e instanceof Error)) throw e;
			if (!(e instanceof ReportedError)) this.ctx.error(e.message, n.start, n.end);
			return [];
		}
	}

	protected lowerNode(n: TemplateNode): IR[] {
		const range = { start: n.start, end: Math.max(n.start + 1, n.end) };
		const inline = this.assets.inline.get(n);
		if (inline !== undefined) return [{ kind: 'text', value: inline, ...range }];
		const name = tagName(n);
		if (n.type === 'frontmatter' || name === 'style' || name === 'script') return [];
		switch (n.type) {
			case 'root': {
				const nodes = n.children.flatMap((c) => this.lower(c));
				while (nodes[0]?.kind === 'text' && !nodes[0].value.trim()) nodes.shift();
				return nodes;
			}
			case 'fragment':
				return n.children.flatMap((c) => this.lower(c));
			case 'text': {
				// Server-script placeholders are blanked in the masked source; drop their text.
				const { masked, blocks } = this.server;
				const value = blocks.reduce(
					(text, b) => text.replace(masked.slice(b.start, b.end), ''),
					n.value,
				);
				return [{ kind: 'text', value, ...range }];
			}
			case 'comment':
				if (this.server.blocks.some((b) => n.start >= b.start && n.start < b.end)) return [];
				return [{ kind: 'text', value: `<!--${n.value}-->`, ...range }];
			case 'doctype':
				return [{ kind: 'text', value: '<!DOCTYPE html>', ...range }];
			case 'empty-expression':
				return [];
			case 'expression':
				return this.expressionIR(this.node(n));
			case 'element':
			case 'component':
			case 'custom-element':
				return [this.templateElement(n)];
			case 'unknown':
				this.ctx.error('Unsupported template node ' + n.nodeType, n.start);
				return [];
		}
	}

	protected templateElement(n: TemplateElement): IR {
		const { expressions } = this;
		const span = (node: Range) => ({ start: node.start, end: Math.max(node.start + 1, node.end) });
		const attributes = n.attributes.map((a): AttributeInput<Range> => {
			if (a.kind === 'spread') {
				const expression = this.node(a);
				return { kind: 'spread', expression, at: a, ...expressions.range(expression) };
			}
			if (a.kind === 'expression') {
				const expression = this.node(a);
				return {
					kind: 'expression',
					name: a.name,
					expression,
					at: a,
					...expressions.range(expression),
				};
			}
			if (a.kind === 'quoted' || a.kind === 'empty')
				return {
					kind: 'static',
					name: a.name,
					value: a.kind === 'empty' ? true : decodeHTMLAttribute(a.value),
					at: a,
					...span(a),
				};
			return { kind: 'invalid', name: a.name, at: a, ...span(a) };
		});
		return this.lowerElement(
			{
				name: n.name,
				at: n,
				location: span(n),
				attributes,
				children: () => n.children.flatMap((c) => this.lower(c)),
				onlyChild: () => {
					const [child, ...rest] = n.children.filter(
						(c) =>
							c.type !== 'comment' &&
							c.type !== 'empty-expression' &&
							!(c.type === 'text' && !c.value.trim()),
					);
					return child?.type === 'expression' && !rest.length ? this.node(child) : undefined;
				},
				tag: () => this.node(n),
			},
			// Template diagnostics are recoverable: report and keep lowering.
			(message, at) => this.ctx.error(message, at.start),
		);
	}

	/** As the source has it: `jsxName` may have replaced characters. */
	private attributeName(node: ts.Node): string {
		const name = node.getText();
		const { start, end } = this.expressions.range(node);
		return /[$_]/.test(name) && end - start === name.length
			? this.ctx.source.slice(start, end)
			: name;
	}

	protected jsxElement(
		n: ts.JsxOpeningLikeElement,
		children: ts.NodeArray<ts.JsxChild> | ts.JsxChild[],
	): IR {
		const { expressions } = this;
		const name = n.tagName.getText();
		// HTML ignores case, so `<sCRIPT>` is a script. A capitalized name is a component.
		if (/^[a-z]/.test(name) && ['script', 'style'].includes(name.toLowerCase()))
			return expressions.fail(n, 'Assets inside template expressions are unsupported.');
		const attributes = n.attributes.properties.map((a): AttributeInput<ts.Node> => {
			if (ts.isJsxSpreadAttribute(a))
				return {
					kind: 'spread',
					expression: a.expression,
					at: a,
					...expressions.range(a.expression),
				};
			const key = this.attributeName(a.name);
			if (!a.initializer)
				return { kind: 'static', name: key, value: true, at: a, ...expressions.range(a) };
			if (ts.isStringLiteral(a.initializer))
				return {
					kind: 'static',
					name: key,
					value: a.initializer.text,
					at: a,
					...expressions.range(a),
				};
			if (ts.isJsxExpression(a.initializer) && a.initializer.expression)
				return {
					kind: 'expression',
					name: key,
					expression: a.initializer.expression,
					at: a,
					...expressions.range(a.initializer.expression),
				};
			return { kind: 'invalid', name: key, at: a, ...expressions.range(a) };
		});
		return this.lowerElement(
			{
				name,
				at: n,
				location: expressions.range(n),
				attributes,
				children: () => children.flatMap((c) => this.jsxChild(c)),
				onlyChild: () => {
					const [child, ...rest] = children.filter((c) =>
						ts.isJsxText(c) ? c.text.trim() : !ts.isJsxExpression(c) || c.expression,
					);
					return child && ts.isJsxExpression(child) && child.expression && !rest.length
						? unwrapCallback(child.expression)
						: undefined;
				},
				tag: () => n.tagName as ts.Expression,
			},
			// A JSX value is lowered as a whole: the first diagnostic aborts it.
			(message, at) => expressions.fail(at, message),
		);
	}

	/** Shared element rules for template markup and JSX values. */
	protected lowerElement<T>(n: ElementInput<T>, report: (message: string, at: T) => void): IR {
		const island = this.fm.islands.get(n.name);
		if (island) return this.islandElement(n, island, report);
		const component = this.isComponent(n.name);
		const dynamic = !component && (/^[A-Z]/.test(n.name) || n.name.includes('.'));
		const attributes: Attribute[] = [];
		let html: string | undefined;
		let text: string | undefined;
		for (const a of n.attributes) {
			if (a.kind === 'spread') {
				attributes.push({ code: this.spread(a.expression, component), start: a.start, end: a.end });
				continue;
			}
			if (
				(a.name === 'slot' || (n.name === 'slot' && a.name === 'name')) &&
				!(a.kind === 'static' && typeof a.value === 'string' && a.value)
			)
				report('Slot names must be non-empty string literals.', a.at);
			if (!ATTRIBUTE_NAME.test(a.name)) {
				report('Unsupported attribute.', a.at);
				continue;
			}
			if (/^on/i.test(a.name)) {
				report('Event-handler attributes are unsupported; use a browser script.', a.at);
				continue;
			}
			// A component may name a prop `className`, and custom elements define their own attributes.
			const native = component || n.name.includes('-') ? undefined : REACT_ATTRIBUTES.get(a.name);
			if (native) {
				report(`Use \`${native}\` instead of React's \`${a.name}\`.`, a.at);
				continue;
			}
			if (a.kind === 'invalid') {
				report('Unsupported attribute syntax.', a.at);
				continue;
			}
			const code =
				a.kind === 'static'
					? this.constantCode(
							// As written, `disabled` and `disabled=""` are both true, and other names have an empty
							// value. A dynamic element may be a custom one, which gets the empty text, as in Astro.
							component || (a.value !== true && (a.value !== '' || dynamic))
								? a.value
								: isBooleanAttribute(a.name, n.name) || '',
						)
					: this.attributeCode(a.name, a.expression, component, n.name);
			if (a.name === 'set:html' || a.name === 'set:text') {
				if (component || n.name === 'slot') report(a.name + ' requires an HTML element.', a.at);
				if (html !== undefined || text !== undefined)
					report('Content directives cannot be combined.', a.at);
				if (a.name === 'set:html') html = code;
				else text = code;
			} else if (a.name !== 'class:list' && DIRECTIVE.test(a.name))
				report('Unsupported directive ' + a.name, a.at);
			else if (component && /[^\w-]/.test(a.name) && a.name !== 'class:list')
				report(`Components take props: put \`${a.name}\` on an element.`, a.at);
			else attributes.push({ name: a.name, code, start: a.start, end: a.end });
		}
		if (component && isShared(this.ctx.result.imports[n.name] ?? ''))
			return this.sharedElement(n, attributes, report);
		const callback = component ? n.onlyChild() : undefined;
		if (
			callback &&
			ts.isArrowFunction(callback) &&
			callback.parameters.some((p) => ts.isObjectBindingPattern(p.name))
		) {
			report(`${n.name} is a component, so it doesn't share its server data.`, n.at);
			return { kind: 'text', value: '', ...n.location };
		}
		const children = n.children();
		if (n.name === 'slot') {
			if (attributes.some((a) => a.name !== 'name'))
				report('Slots only support a name attribute.', n.at);
			return {
				kind: 'slot',
				name: attributes.find((a) => a.name === 'name')?.code,
				children,
				...n.location,
			};
		}
		if (this.isFragment(n.name)) {
			if (html !== undefined && children.length) report('set:html cannot have children.', n.at);
			if (text !== undefined || attributes.some((a) => a.name !== 'slot'))
				report('Fragment only supports slot and set:html attributes.', n.at);
			return {
				kind: 'element',
				name: n.name,
				fragment: true,
				html,
				attributes,
				children,
				...n.location,
			};
		}
		const svg = this.fm.svgImports.get(n.name);
		if (svg) {
			const element: IR = {
				kind: 'element',
				name: 'svg',
				attributes: [{ code: this.svgDefaults(svg.attributes) }, ...attributes],
				children: [],
				html: this.literal(svg.content),
				...n.location,
			};
			if (this.assets.hasCSS) this.scopeAttributes(element.attributes);
			return element;
		}
		const tag = dynamic ? this.dynamicName(n.tag()) : undefined;
		if ((html !== undefined || text !== undefined) && children.length)
			report((text !== undefined ? 'set:text' : 'set:html') + ' cannot have children.', n.at);
		if (this.assets.hasCSS) this.scopeAttributes(attributes);
		return {
			kind: 'element',
			name: n.name,
			tag,
			attributes,
			children: text !== undefined ? [{ kind: 'expression', code: text, ...n.location }] : children,
			html,
			component: this.componentId(n.name),
			...n.location,
		};
	}

	/**
	 * Shared server code: its server block runs, then the callback's markup renders in place. It
	 * is part of this component, so unlike slot content it can use functions and all around it.
	 */
	private sharedElement<T>(
		n: ElementInput<T>,
		attributes: Attribute[],
		report: (message: string, at: T) => void,
	): IR {
		const { expressions } = this;
		const nothing: IR = { kind: 'text', value: '', ...n.location };
		const callback = n.onlyChild();
		if (!callback) {
			report(
				`${n.name} is shared server code, without markup of its own: pass a callback that uses it.`,
				n.at,
			);
			return nothing;
		}
		const body = ts.isArrowFunction(callback) ? arrowResult(callback) : undefined;
		const parameter = ts.isArrowFunction(callback) ? callback.parameters[0] : undefined;
		const names =
			parameter && ts.isObjectBindingPattern(parameter.name) ? parameter.name.elements : [];
		if (
			!ts.isArrowFunction(callback) ||
			!body ||
			callback.parameters.length !== 1 ||
			callback.modifiers?.length ||
			callback.typeParameters?.length ||
			parameter!.initializer ||
			parameter!.dotDotDotToken ||
			names.some(
				(e) =>
					!e.name ||
					!ts.isIdentifier(e.name) ||
					(e.propertyName && !ts.isIdentifier(e.propertyName)) ||
					e.initializer ||
					e.dotDotDotToken,
			)
		)
			return expressions.fail(
				callback,
				'The callback of shared server code must only return markup, and have one parameter: a name, or names in braces without defaults.',
			);
		const binding = expressions.parameterName(parameter!);
		expressions.shared.set(parameter!, {
			name: binding,
			tag: n.name,
			contract: this.ctx.options.components?.[n.name]?.server ?? emptyContract,
		});
		const shared: IR = {
			kind: 'shared',
			component: this.componentId(n.name)!,
			name: n.name,
			binding,
			attributes: attributes.filter((a) => a.name !== 'slot'),
			children: this.expressionIR(body),
			...n.location,
		};
		const slot = attributes.filter((a) => a.name === 'slot');
		if (!slot.length) return shared;
		return {
			kind: 'element',
			name: 'Fragment',
			fragment: true,
			attributes: slot,
			children: [shared],
			...n.location,
		};
	}

	/** The template inside the shared server code that it reads by import, which runs once, first. */
	withSharedImports(nodes: IR[]): IR[] {
		const { sharedImports, sharedImportsUsed } = this.expressions;
		return [...sharedImportsUsed].reduceRight<IR[]>(
			(children, [name, range]) => [
				{
					kind: 'shared',
					component: this.componentId(name)!,
					name,
					binding: sharedImports.get(name)!.name,
					attributes: [],
					children,
					...range,
				},
			],
			nodes,
		);
	}

	/**
	 * An island: an `<xph-island>` element holding what its browser script needs, with the
	 * fallback and slots inside. `publicClientData` is all of the component's data that leaves the server.
	 */
	private islandElement<T>(
		n: ElementInput<T>,
		island: Island,
		report: (message: string, at: T) => void,
	): IR {
		const { expressions } = this;
		const attributes: Attribute[] = [
			{ name: 'name', code: this.constantCode(island.name), ...n.location },
			// Laid out as if the component were in the template itself.
			{ name: 'style', code: this.constantCode('display:contents') },
		];
		let directive: string | undefined;
		let data: ts.Expression | undefined;
		for (const a of n.attributes) {
			const range = { start: a.start, end: a.end };
			if (a.kind === 'spread') {
				report('Islands take their props from publicClientData, not from a spread.', a.at);
				continue;
			}
			if (a.name === 'publicClientData') {
				if (a.kind !== 'expression') report('publicClientData requires an object.', a.at);
				else {
					data = a.expression;
					attributes.push(...this.publicData(data).map((part) => ({ ...part, ...range })));
				}
				continue;
			}
			if (a.name === 'slot' && a.kind === 'static' && typeof a.value === 'string' && a.value) {
				attributes.push({ name: 'slot', code: this.constantCode(a.value), ...range });
				continue;
			}
			const name = /^client:(load|idle|visible|media|only)$/.exec(a.name)?.[1];
			if (!name) {
				report(
					a.name.startsWith('client:')
						? `Unknown island directive ${a.name}.`
						: `Islands take their props from publicClientData, not from ${a.name}.`,
					a.at,
				);
				continue;
			}
			if (directive) report(`An island has one client directive, not also ${a.name}.`, a.at);
			directive = name;
			let options: unknown;
			try {
				if (a.kind === 'expression') options = literalValue(a.expression, expressions.constants);
				else if (a.kind === 'static') options = a.value;
			} catch {
				report(`${a.name} requires a constant value.`, a.at);
				continue;
			}
			if (options === true || options === undefined) options = undefined;
			if (name === 'only') {
				if (options !== undefined && options !== island.renderer)
					report(`${n.name} is handled by the ${island.renderer} renderer.`, a.at);
				continue;
			}
			const valid =
				name === 'media'
					? typeof options === 'string' && options !== ''
					: options === undefined ||
						(name !== 'load' && typeof options === 'object' && !Array.isArray(options));
			if (!valid) {
				report(
					name === 'media'
						? 'client:media requires a media query.'
						: name === 'load'
							? 'client:load takes no value.'
							: `${a.name} takes an object of options.`,
					a.at,
				);
				continue;
			}
			if (name !== 'load')
				attributes.push({ name: 'client', code: this.constantCode(name), ...range });
			if (options !== undefined && options !== null)
				attributes.push({
					name: 'options',
					code: this.constantCode(JSON.stringify(options)),
					...range,
				});
		}
		const children = this.islandChildren(n, island, data, report);
		const islands = (this.ctx.result.islands ??= []);
		if (!islands.some((other) => other.name === island.name)) islands.push(island);
		return { kind: 'element', name: 'xph-island', attributes, children, ...n.location };
	}

	/**
	 * What an island contains: its fallback, and each slot in a `<template>`, which keeps the
	 * browser from showing or running it until the component places it.
	 */
	private islandChildren<T>(
		n: ElementInput<T>,
		island: Island,
		data: ts.Expression | undefined,
		report: (message: string, at: T) => void,
	): IR[] {
		const { staticValues } = this.expressions;
		const fallback: IR[] = [];
		const slots = new Map<string, IR[]>();
		for (const child of n.children()) {
			let name = 'default';
			let content = [child];
			if (child.kind === 'element') {
				const slot = child.attributes.find((a) => a.name === 'slot');
				if (slot) name = String(staticValues.get(slot.code)?.value ?? name);
				content =
					child.fragment && child.html === undefined
						? child.children
						: [{ ...child, attributes: child.attributes.filter((a) => a !== slot) }];
			}
			if (name === 'fallback') fallback.push(...content);
			else slots.set(name, [...(slots.get(name) ?? []), ...content]);
		}
		// What is between the other slots.
		const isBlank = (node: IR) =>
			node.kind === 'text' && (!node.value.trim() || node.value.startsWith('<!--'));
		if (slots.get('default')?.every(isBlank)) slots.delete('default');
		for (const name of this.missingSlots(island, new Set([...slots.keys()].map(slotProp)), data))
			report(`${n.name} needs \`${name}\`, as a slot or in publicClientData.`, n.at);
		return [
			...fallback,
			...[...slots].map(([name, children]): IR => ({
				kind: 'element',
				name: 'template',
				attributes: [
					{ name: 'data-xph-slot', code: this.constantCode(name === 'default' ? '' : name) },
				],
				children,
				...n.location,
			})),
		];
	}

	/**
	 * The props that take elements and are required, but that neither a slot nor the data gives.
	 * TypeScript checks the rest of the data, and lets these be missing.
	 */
	private missingSlots(
		island: Island,
		given: ReadonlySet<string>,
		data: ts.Expression | undefined,
	): string[] {
		const { checker, file } = this.expressions;
		const alias = file.statements.find(
			(statement): statement is ts.TypeAliasDeclaration =>
				ts.isTypeAliasDeclaration(statement) && statement.name.text === island.slottedProps,
		);
		if (!alias) return [];
		const typeOf = (type: ts.Type, name: string) => {
			const property = checker.getPropertyOfType(type, name);
			return property && checker.getTypeOfSymbol(property);
		};
		// Each type that the props can have, with the names of those that take elements.
		const variants = ts.members(checker.getTypeAtLocation(alias.name)).flatMap((variant) => {
			const [props, keys] = [typeOf(variant, 'props'), typeOf(variant, 'slots')];
			if (!props || !keys) return [];
			const slots = ts.members(keys);
			const names = new Set(slots.map((type) => type.isStringLiteralType() && type.value));
			const all = slots.some((type) => type.flags & ts.TypeFlags.String);
			const isSlot = (name: string) => all || names.has(name);
			return [{ properties: props.getProperties(), isSlot }];
		});
		const missingIn = (value: ts.Type | undefined) => {
			let fewest: string[] | undefined;
			for (const { properties, isSlot } of variants) {
				const missing: string[] = [];
				const fits = properties.every((property) => {
					const { name } = property;
					const slot = isSlot(name);
					// Checked by TypeScript, unless the data has to fit only one of several types.
					if ((slot && given.has(name)) || (!slot && variants.length === 1)) return true;
					const type = value && typeOf(value, name);
					const ok = type
						? checker.isTypeAssignableTo(type, checker.getTypeOfSymbol(property))
						: !!(property.flags & ts.SymbolFlags.Optional);
					if (!ok && slot) missing.push(name);
					return ok || slot;
				});
				if (fits && (!fewest || missing.length < fewest.length)) fewest = missing;
			}
			return fewest ?? [];
		};
		if (!data) return missingIn(undefined);
		// In a template, the data alone was typed apart from the props. The tag has it with them.
		const { start } = this.expressions.range(data);
		const tag = this.expressions.nodes.find(
			(node): node is ts.JsxSelfClosingElement =>
				ts.isJsxSelfClosingElement(node) &&
				this.expressions.range(node).start < start &&
				this.expressions.range(node).end > start,
		);
		const attribute = tag?.attributes.properties.find(
			(a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === 'publicClientData',
		);
		const typed =
			attribute?.initializer && ts.isJsxExpression(attribute.initializer)
				? attribute.initializer.expression
				: undefined;
		const type = checker.getTypeAtLocation(typed ?? data);
		if (type.flags & ts.TypeFlags.Any) return [];
		return [...new Set(ts.members(type).flatMap(missingIn))];
	}

	/** The JSON text of an island's data, and what it lost. */
	private publicData(node: ts.Expression): { name: string; code: string }[] {
		const data = publicData(this.expressions, node);
		const top = data.kind === 'value' ? data.rt : undefined;
		const isObject = (rt: RT): boolean =>
			rt.k === 'struct' ||
			(rt.k === 'map' && !rt.key) ||
			(rt.k === 'union' && rt.variants.every((variant) => isObject(variant.rt)));
		if (top && !isObject(top))
			return this.expressions.fail(node, 'publicClientData requires an object.');
		const props = { name: 'props', code: this.publicJSON(data) };
		const types = revivalOf(this.expressions, data);
		return types
			? [props, { name: 'types', code: this.constantCode(JSON.stringify(types)) }]
			: [props];
	}
	/** Target code for the JSON text of public data. */
	protected abstract publicJSON(data: PublicData): string;

	/** Target code for an attribute expression: class lists, style objects, component props, or scalars. */
	protected attributeCode(
		name: string,
		expression: ts.Expression,
		component: boolean,
		// The element or component name, for targets that type props.
		_element?: string,
	) {
		if (name === 'class:list') {
			const { checker } = this.expressions;
			if (ts.members(checker.getTypeAtLocation(expression)).some((t) => builtinOf(checker, t)))
				this.expressions.fail(expression, 'class:list takes strings, arrays and objects.');
			return this.classCode(expression);
		}
		if (component) return this.expressions.emit(expression);
		if (name.toLowerCase() === 'style') return this.expressions.style(expression);
		return this.expressions.scalar(expression);
	}

	protected expressionIR(n: ts.Expression): IR[] {
		const { expressions } = this;
		const r = expressions.range(n);
		if (ts.isParenthesizedExpression(n)) return this.expressionIR(n.expression);
		if (ts.isJsxFragment(n)) return n.children.flatMap((c) => this.jsxChild(c));
		if (ts.isJsxElement(n)) return [this.jsxElement(n.openingElement, n.children)];
		if (ts.isJsxSelfClosingElement(n)) return [this.jsxElement(n, [])];
		if (ts.isConditionalExpression(n))
			return [
				{
					kind: 'branch',
					test: expressions.condition(n.condition),
					yes: this.expressionIR(n.whenTrue),
					no: this.expressionIR(n.whenFalse),
					...r,
				},
			];
		if (
			ts.isBinaryExpression(n) &&
			(n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
				n.operatorToken.kind === ts.SyntaxKind.BarBarToken)
		) {
			// `a && <b/>` renders the left operand's value when it short-circuits, so keep
			// it in a local: `if (truthy(v = a)) { <b/> } else { render v }`.
			const and = n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
			const { setup, test, value } = this.logicalTest(n);
			const constant = expressions.staticValue(n.left);
			if (constant) expressions.staticValues.set(test, { value: !!constant.value });
			const code = constant ? this.constantCode(constant.value) : value;
			// `&&` renders its left operand only when it is falsy, which has no text to escape.
			const left: IR[] = [and ? { kind: 'expression', code, ...r } : this.valueIR(n.left, code, r)];
			const right = this.expressionIR(n.right);
			return [
				...setup.map((code): IR => ({ kind: 'statement', code, ...r })),
				{ kind: 'branch', test, yes: and ? right : left, no: and ? left : right, ...r },
			];
		}
		const map = expressions.mapCall(n);
		if (map)
			return [
				{
					kind: 'loop',
					value: expressions.emit(map.list),
					item: expressions.parameterName(map.item),
					index: map.index && expressions.parameterName(map.index),
					children: this.expressionIR(map.body),
					...r,
				},
			];
		if (
			n.kind === ts.SyntaxKind.NullKeyword ||
			n.kind === ts.SyntaxKind.FalseKeyword ||
			n.kind === ts.SyntaxKind.TrueKeyword
		)
			return [];
		if (ts.isArrowFunction(n)) {
			const body = arrowResult(n);
			if (
				!body ||
				n.typeParameters?.length ||
				n.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
				n.parameters.some(
					(p) =>
						!ts.isIdentifier(p.name) ||
						!p.type ||
						p.initializer ||
						p.dotDotDotToken ||
						p.questionToken,
				)
			)
				return expressions.fail(
					n,
					'Slot callbacks must only return a value and have explicitly typed identifier parameters.',
				);
			return [
				{
					kind: 'slot-callback',
					parameters: n.parameters.map((p) => expressions.parameterName(p)),
					children: this.expressionIR(body),
					...r,
				},
			];
		}
		return [this.valueIR(n, expressions.scalar(n), r)];
	}

	/** An expression's value as text, or as it is if it is SafeHTML. */
	private valueIR(n: ts.Expression, code: string, range: Range): IR {
		if (!this.expressions.isHTML(n)) return { kind: 'expression', code, ...range };
		return {
			kind: 'element',
			name: 'Fragment',
			fragment: true,
			html: code,
			attributes: [],
			children: [],
			...range,
		};
	}

	protected jsxChild(n: ts.JsxChild): IR[] {
		if (ts.isJsxText(n)) return [{ kind: 'text', value: n.text, ...this.expressions.range(n) }];
		if (ts.isJsxExpression(n)) return n.expression ? this.expressionIR(n.expression) : [];
		return this.expressionIR(n as ts.Expression);
	}

	protected spread(node: ts.Expression, component: boolean): string {
		const { expressions } = this;
		const { checker } = expressions;
		const whole = checker.getTypeAtLocation(node);
		// As in JSX, spreading null or undefined adds nothing.
		const nullish = ts
			.members(whole)
			.some((t) => t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined));
		const type = nullish ? checker.getNonNullableType(whole) : whole;
		for (const t of ts.members(type)) {
			if (
				!(t.flags & ts.TypeFlags.Object) ||
				checker.isArrayType(t) ||
				checker.isTupleType(t) ||
				t.getCallSignatures().length ||
				builtinOf(checker, t)
			)
				return expressions.fail(node, 'Spread attributes require an object.');
			if (component) continue;
			for (const property of t.getProperties()) {
				const name = property.name;
				if (
					!ATTRIBUTE_NAME.test(name) ||
					DIRECTIVE.test(name) ||
					/^on/i.test(name) ||
					name === 'slot'
				)
					return expressions.fail(node, 'Unsupported spread attribute ' + name);
				const value = checker.getTypeOfSymbol(property);
				if (name.toLowerCase() === 'style') {
					expressions.styleType(value, node);
					continue;
				}
				const scalar =
					ts.TypeFlags.StringLike |
					ts.TypeFlags.NumberLike |
					ts.TypeFlags.BooleanLike |
					ts.TypeFlags.Null |
					ts.TypeFlags.Undefined;
				if (ts.members(value).some((v) => !(v.flags & scalar)))
					return expressions.fail(
						node,
						'Only scalar values can be rendered as text or attributes.',
					);
			}
		}
		return this.orderedSpread(node, type, component, expressions.emit(node), nullish);
	}

	protected scopeAttributes(attributes: Attribute[]) {
		const { strategy, scopeAttribute, scopeClass } = this.ctx;
		if (strategy === 'attribute') {
			attributes.push({ name: scopeAttribute, code: this.constantCode('') });
			return;
		}
		const classes = attributes.filter((a) => a.name === 'class');
		const baseClass = classes[0];
		const constant = baseClass && this.expressions.staticValues.get(baseClass.code);
		// A known class needs no props merge. Keep the other attributes visible to
		// static serialization, even when some of their values are dynamic.
		if (
			!attributes.some((a) => a.name === undefined || a.name === 'class:list') &&
			classes.length <= 1 &&
			(!baseClass || (constant && (constant.value == null || typeof constant.value === 'string')))
		) {
			const code = this.constantCode(
				constant?.value ? `${constant.value} ${scopeClass}` : scopeClass,
			);
			if (baseClass) baseClass.code = code;
			else attributes.push({ name: 'class', code });
			return;
		}
		// Where an element goes is read from its attributes, so its slot stays one of them.
		const slot = attributes.filter((a) => a.name === 'slot');
		const merged = attributes.filter((a) => a.name !== 'slot');
		attributes.splice(0, attributes.length, ...slot, {
			code: this.attributeProps(merged, scopeClass),
		});
	}

	protected dynamicName(node: ts.Expression): string {
		if (!this.expressions.is(node, ts.TypeFlags.StringLike)) {
			const name = node.getText();
			const path = this.fm.valueImports.get(name.split('.')[0]);
			if (path !== undefined)
				return this.expressions.fail(
					node,
					`<${name}> is not a component: "${path}" is not a file that a renderer handles. Import it from its own file.`,
				);
			return this.expressions.fail(node, 'Dynamic element names must have string type.');
		}
		return this.expressions.emit(node);
	}
}

/** Collapse whitespace in static text, except opaque text and whitespace-sensitive elements. */
export function compressWhitespace(nodes: IR[], opaque: Set<number>) {
	for (const node of nodes) {
		if (node.kind === 'text') {
			if (!opaque.has(node.start)) node.value = node.value.replace(/[\t\n\f\r ]+/g, ' ');
		} else if (node.kind === 'element') {
			// Dynamic tags may render whitespace-sensitive elements.
			if (node.tag || WHITESPACE_SENSITIVE.includes(node.name.toLowerCase())) continue;
			compressWhitespace(node.children, opaque);
		} else if (node.kind === 'branch') {
			compressWhitespace(node.yes, opaque);
			compressWhitespace(node.no, opaque);
		} else if (node.kind !== 'expression' && node.kind !== 'statement')
			compressWhitespace(node.children, opaque);
	}
}

/** Slot assignments and callbacks are only meaningful as direct children of a component. */
export function validateSlots(
	nodes: IR[],
	error: (message: string, start: number) => void,
	parentComponent = false,
	callbackParent = parentComponent,
	/** Inside a custom element, whose shadow root has slots of its own. */
	custom = false,
) {
	for (const node of nodes) {
		if (node.kind === 'element') {
			if (
				!parentComponent &&
				!(custom && !node.component && !node.fragment) &&
				node.attributes.some((a) => a.name === 'slot')
			)
				error('Slot assignments must be direct children of an imported component.', node.start);
			validateSlots(
				node.children,
				error,
				!!node.component,
				!!node.component || (parentComponent && !!node.fragment),
				!node.component && (node.name.includes('-') || (custom && !!node.fragment)),
			);
		} else if (node.kind === 'slot-callback') {
			if (!callbackParent)
				error(
					'Slot callbacks must be direct children of a component or its slot Fragment.',
					node.start,
				);
			validateSlots(node.children, error);
		} else if (node.kind === 'branch') {
			validateSlots(node.yes, error, false, false, custom);
			validateSlots(node.no, error, false, false, custom);
		} else if (node.kind === 'loop' || node.kind === 'slot' || node.kind === 'shared')
			validateSlots(node.children, error, false, false, custom);
	}
}

/** A component that renders nothing, so callers can skip loading and calling it. */
export function isInert(nodes: IR[], options: CompileContext['options']): boolean {
	return nodes.every((n) => {
		if (n.kind === 'text') return n.value === '';
		if (n.kind !== 'element' || n.html !== undefined || n.tag) return false;
		if (n.fragment) return isInert(n.children, options);
		return (
			!!n.component &&
			!n.attributes.length &&
			!n.children.length &&
			Object.values(options.components ?? {}).some((c) => c.id === n.component && c.renderless)
		);
	});
}
