import * as ts from '../ts.js';
import { phpLiteral } from '../contracts.js';
import { Lowering } from '../lower.js';
import { objectsOf, type PublicData } from '../public-data.js';
import type { IR } from '../types.js';

type Attribute = Extract<IR, { kind: 'element' }>['attributes'][number];

/** Template lowering with PHP code in the IR. */
export class PhpLowering extends Lowering {
	/** A target literal. */
	protected override literal(value: unknown): string {
		return phpLiteral(value);
	}
	/** An SVG import's root attributes, as an attribute group that later attributes override. */
	protected override svgDefaults(attributes: { name: string; value: string | true }[]): string {
		return (
			'[' +
			attributes.map((a) => `${phpLiteral(a.name)} => ${phpLiteral(a.value)}`).join(', ') +
			']'
		);
	}
	/** Merge attribute groups; see attributeProps(). */
	override attributeProps(attributes: Attribute[], scopedClass?: string): string {
		return attributeProps(attributes, scopedClass);
	}
	/**
	 * Keep the left operand of `a && <b/>` in a local: the branch renders it when it
	 * short-circuits. `setup` holds statements that run before the branch.
	 */
	protected override logicalTest(n: ts.BinaryExpression): {
		setup: string[];
		test: string;
		value: string;
	} {
		const value = '$__xph_logical_' + n.getStart();
		return {
			setup: [],
			test: '\\Xph\\truthy(' + value + ' = ' + this.expressions.emit(n.left) + ')',
			value,
		};
	}
	/** Lower JSX used as a value (e.g. a prop) into a helper closure and return its call. */
	protected override markupValue(node: ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment) {
		const cached = this.markupCache.get(node);
		if (cached) return cached;
		const parameters: string[] = [];
		for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent)
			if (ts.isArrowFunction(parent))
				for (const parameter of parent.parameters)
					parameters.push(this.expressions.parameterName(parameter));
		const nodes = this.expressionIR(node);
		const name = '__xph_markup_' + this.markupHelpers.length;
		this.markupHelpers.push({ name, nodes, parameters });
		const call = `$${name}($props, $server, $slot${parameters.map((p) => ', $' + p).join('')})`;
		this.markupCache.set(node, call);
		return call;
	}
	protected override publicJSON(data: PublicData): string {
		const value = (data: PublicData): string =>
			data.kind === 'value'
				? this.expressions.emit(data.node)
				: `[${data.entries
						.map(
							({ key, value: of, optional }) =>
								`${phpLiteral(key)} => ${optional ? `(${value(of)}) ?? \\Xph\\Undefined::value()` : value(of)}`,
						)
						.join(', ')}]`;
		const objects = objectsOf(data);
		return `\\Xph\\publicJson(${value(data)}${objects ? `, ${phpLiteral(objects)}` : ''})`;
	}
	/**
	 * Order a spread object like the Rust target serializes its struct: declared properties
	 * first, in declaration order. Unions and object literals spread as they are. A value that can
	 * be nullish always goes through ordered(), which makes it an empty array.
	 */
	protected override orderedSpread(
		node: ts.Expression,
		type: ts.Type,
		component: boolean,
		code: string,
		nullish: boolean,
	) {
		const keys =
			component || type.isUnionType() || ts.isObjectLiteralExpression(node)
				? []
				: type.getProperties().map((p) => p.name);
		return keys.length || nullish ? `\\Xph\\ordered(${code}, ${phpLiteral(keys)})` : code;
	}
	protected override classCode(node: ts.Expression): string {
		const { expressions } = this;
		const { checker } = expressions;
		if (ts.isParenthesizedExpression(node)) return this.classCode(node.expression);
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
			return expressions.emit(node);
		if (expressions.foldConstants && typeof expressions.staticValue(node)?.value === 'string')
			return expressions.emit(node);
		if (ts.isArrayLiteralExpression(node))
			return (
				'\\Xph\\classList([' +
				node.elements.map((item) => this.classCode(item as ts.Expression)).join(', ') +
				'])'
			);
		if (ts.isConditionalExpression(node))
			return `(${expressions.condition(node.condition)} ? ${this.classCode(node.whenTrue)} : ${this.classCode(node.whenFalse)})`;
		// Objects map class names to conditions; arrays and scalars are class values.
		const type = checker.getTypeAtLocation(node);
		const types = ts.members(type);
		const list = (t: ts.Type) => checker.isArrayType(t) || checker.isTupleType(t);
		const object =
			!types.some(list) && types.some((t) => !!(t.flags & ts.TypeFlags.Object) && !list(t));
		return `\\Xph\\classList(${expressions.emit(node)}, ${object ? 'true' : 'false'})`;
	}
}

/** PHP for an attribute array: named groups and spreads merged in source order. */
export function attributeProps(attributes: Attribute[], scopedClass?: string): string {
	const groups: string[] = [];
	let named: string[] = [];
	const flush = () => {
		if (named.length) groups.push('[' + named.join(', ') + ']');
		named = [];
	};
	for (const a of attributes) {
		if (a.name === undefined) {
			flush();
			groups.push(a.code);
		} else named.push(phpLiteral(a.name) + ' => ' + a.code);
	}
	flush();
	const classList = attributes.some((a) => a.name === 'class:list');
	if (scopedClass !== undefined) {
		if (classList)
			return `\\Xph\\scopedClassProps(${phpLiteral(scopedClass)}, ${groups.join(', ')})`;
		return `\\Xph\\classProps(${[...groups, "['class:list' => " + phpLiteral(scopedClass) + ']'].join(', ')})`;
	}
	if (classList) return '\\Xph\\classProps(' + groups.join(', ') + ')';
	if (groups.length === 0) return '[]';
	if (groups.length === 1) return groups[0];
	return '\\Xph\\mergeProps(' + groups.join(', ') + ')';
}
