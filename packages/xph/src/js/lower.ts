import * as ts from '../ts.js';
import { Lowering } from '../lower.js';
import type { PublicData } from '../public-data.js';
import type { IR } from '../types.js';
import { jsLiteral } from './expressions.js';

type Attribute = Extract<IR, { kind: 'element' }>['attributes'][number];

/** Template lowering with JavaScript code in the IR. */
export class JsLowering extends Lowering {
	protected override literal(value: unknown): string {
		return jsLiteral(value);
	}
	protected override svgDefaults(attributes: { name: string; value: string | true }[]): string {
		return jsLiteral(Object.fromEntries(attributes.map((a) => [a.name, a.value])));
	}
	override attributeProps(attributes: Attribute[], scopedClass?: string): string {
		return attributeProps(attributes, scopedClass);
	}
	protected override logicalTest(n: ts.BinaryExpression) {
		const value = '__xph_logical_' + n.getStart();
		return {
			setup: [`const ${value} = ${this.expressions.emit(n.left)};`],
			test: value,
			value,
		};
	}
	/** A function in the component, given the template parameters in scope where it is used. */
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
		const call = `(await ${name}(${parameters.join(', ')}))`;
		this.markupCache.set(node, call);
		return call;
	}
	protected override publicJSON(data: PublicData): string {
		const value = (data: PublicData): string =>
			data.kind === 'value'
				? this.expressions.emit(data.node)
				: `({${data.entries
						.map(
							({ key, value: of, optional }) =>
								`[${jsLiteral(key)}]: ${optional ? `(${value(of)}) ?? undefined` : value(of)}`,
						)
						.join(', ')}})`;
		return `$.publicJSON(${value(data)})`;
	}
	/** Declared properties first, in declaration order, as every target serializes them. */
	protected override orderedSpread(
		node: ts.Expression,
		type: ts.Type,
		component: boolean,
		code: string,
	) {
		if (component || type.isUnionType() || ts.isObjectLiteralExpression(node)) return code;
		return `$.ordered(${code}, ${jsLiteral(type.getProperties().map((p) => p.name))})`;
	}
	protected override classCode(node: ts.Expression): string {
		if (ts.isParenthesizedExpression(node)) return this.classCode(node.expression);
		if (ts.isArrayLiteralExpression(node))
			return `$.classList([${node.elements.map((item) => this.classCode(item)).join(', ')}])`;
		if (ts.isConditionalExpression(node))
			return `(${this.expressions.condition(node.condition)} ? ${this.classCode(node.whenTrue)} : ${this.classCode(node.whenFalse)})`;
		return `$.classList(${this.expressions.emit(node)})`;
	}
}

/** Named attributes and spreads merged in source order into one object. */
export function attributeProps(attributes: Attribute[], scopedClass?: string): string {
	const entries = attributes.map((a) =>
		a.name === undefined ? `...${a.code}` : `[${jsLiteral(a.name)}]: ${a.code}`,
	);
	const classList = attributes.some((a) => a.name === 'class:list');
	if (scopedClass === undefined && !classList) return `({${entries.join(', ')}})`;
	const scope = scopedClass === undefined ? '' : `, ${jsLiteral(scopedClass)}`;
	return `$.classProps({${entries.join(', ')}}${scope})`;
}
