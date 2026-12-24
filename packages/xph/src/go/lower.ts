import * as ts from '../ts.js';
import { Lowering } from '../lower.js';
import type { PublicData } from '../public-data.js';
import type { IR } from '../types.js';
import { option, pascal, structOf, type RT } from '../value-types.js';
import { dataLiteral, type GoExpressions } from './expressions.js';
import { contractType, goNumber, goString } from './types.js';

type Attribute = Extract<IR, { kind: 'element' }>['attributes'][number];

const PROPS_CODE = /^xph\.(PropsOf|Merge|ClassProps|ScopedClassProps)\(/;

/** Template lowering with Go code in the IR. */
export class GoLowering extends Lowering {
	/** Slot callback parameter → Go type, for converting slot arguments. */
	readonly slotParameters = new Map<string, string>();

	private get gx() {
		return this.expressions as GoExpressions;
	}

	protected override literal(value: unknown): string {
		if (typeof value === 'string') return goString(value);
		if (typeof value === 'number') return goNumber(value);
		if (typeof value === 'boolean') return String(value);
		if (value === null || value === undefined) return 'xph.Undefined{}';
		return dataLiteral(value);
	}

	/** Go values hold only what their types declare. */
	protected override publicJSON(data: PublicData): string {
		const value = (data: PublicData): string =>
			data.kind === 'value'
				? `xph.ToData(${this.gx.typed(data.node).code})`
				: `xph.PublicObject(${data.entries
						.map(
							(entry) => `xph.Public(${goString(entry.key)}, ${value(entry.value)}, ${entry.omit})`,
						)
						.join(', ')})`;
		const code = `xph.PublicJSON(${value(data)})`;
		this.gx.stringValues.add(code);
		return code;
	}

	/** Go structs already convert in declaration order. */
	protected override orderedSpread(
		_node: ts.Expression,
		_type: ts.Type,
		_c: boolean,
		code: string,
	) {
		return code;
	}

	protected override svgDefaults(attributes: { name: string; value: string | true }[]): string {
		return `xph.PropsOf(${attributes
			.map(
				(a) =>
					`xph.P(${goString(a.name)}, ${typeof a.value === 'string' ? goString(a.value) : 'true'})`,
			)
			.join(', ')})`;
	}

	/** Attribute groups merged into an `xph.Props` map, for spreads and class directives. */
	override attributeProps(attributes: Attribute[], scopedClass?: string): string {
		const groups: string[] = [];
		let named: string[] = [];
		const flush = () => {
			if (named.length) groups.push(`xph.PropsOf(${named.join(', ')})`);
			named = [];
		};
		for (const a of attributes) {
			if (a.name === undefined) {
				flush();
				groups.push(PROPS_CODE.test(a.code) ? a.code : `xph.Object(xph.ToData(${a.code}))`);
			} else named.push(`xph.P(${goString(a.name)}, xph.ToData(${a.code}))`);
		}
		flush();
		const classList = attributes.some((a) => a.name === 'class:list');
		if (scopedClass !== undefined) {
			if (classList) return `xph.ScopedClassProps(${goString(scopedClass)}, ${groups.join(', ')})`;
			return `xph.ClassProps(${[...groups, `xph.PropsOf(xph.P("class:list", ${goString(scopedClass)}))`].join(', ')})`;
		}
		if (classList) return `xph.ClassProps(${groups.join(', ')})`;
		if (groups.length === 0) return 'xph.Props{}';
		if (groups.length === 1) return groups[0];
		return `xph.Merge(${groups.join(', ')})`;
	}

	/** The Go type a component declares for a prop, when it declares one. */
	propType(element: string, name: string): RT | undefined {
		let struct;
		if (element === 'xph.self') struct = this.gx.props.of;
		else {
			const contract = this.ctx.options.components?.[element]?.props;
			if (!contract) return;
			struct = structOf(contractType(contract, pascal(element)));
		}
		const field = struct?.fields.find((f) => f.json === name);
		if (!field) return struct?.extra;
		return field.optional ? option(field.rt) : field.rt;
	}

	protected override attributeCode(
		name: string,
		expression: ts.Expression,
		component: boolean,
		element = '',
	): string {
		if (component && name !== 'class:list') {
			const target = this.propType(element, name);
			if (target) return this.gx.emitAs(expression, target);
		}
		return super.attributeCode(name, expression, component, element);
	}

	protected override classCode(node: ts.Expression): string {
		const { gx } = this;
		const { checker } = gx;
		if (ts.isParenthesizedExpression(node)) return this.classCode(node.expression);
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return gx.emit(node);
		if (gx.foldConstants && typeof gx.staticValue(node)?.value === 'string') return gx.emit(node);
		if (ts.isArrayLiteralExpression(node))
			return `xph.ClassList([]xph.Data{${node.elements
				.map((item) => `xph.ToData(${this.classCode(item as ts.Expression)})`)
				.join(', ')}}, false)`;
		if (ts.isConditionalExpression(node))
			return `func() xph.Data { if ${gx.condition(node.condition)} { return xph.ToData(${this.classCode(node.whenTrue)}) }; return xph.ToData(${this.classCode(node.whenFalse)}) }()`;
		if (
			ts.isBinaryExpression(node) &&
			gx.computedClasses(node.right) &&
			node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
		)
			return `func() xph.Data { if ${gx.condition(node.left)} { return xph.ToData(${this.classCode(node.right)}) }; return xph.ToData(nil) }()`;
		const computed = gx.computedClasses(node);
		if (computed)
			return `xph.ClassList([]xph.Data{${computed
				.map(
					([name, condition]) =>
						`func() xph.Data { if ${gx.condition(condition)} { return xph.ToData(${goString(name)}) }; return xph.ToData(nil) }()`,
				)
				.join(', ')}}, false)`;
		const type = checker.getTypeAtLocation(node);
		const types = ts.members(type);
		const list = (t: ts.Type) => checker.isArrayType(t) || checker.isTupleType(t);
		const object =
			!types.some(list) && types.some((t) => !!(t.flags & ts.TypeFlags.Object) && !list(t));
		return `xph.ClassList(xph.ToData(${gx.emit(node)}), ${object})`;
	}

	protected override logicalTest(n: ts.BinaryExpression) {
		const left = this.gx.typed(n.left);
		const value = '__xph_logical_' + n.getStart();
		// A constant left operand folds the branch, so the local would go unread, which
		// Go rejects.
		const constant = this.gx.staticValue(n.left);
		return {
			setup: constant ? [] : [`${value} := ${left.code}`],
			test: left.rt.k === 'bool' ? value : `xph.Truthy(${value})`,
			value,
		};
	}

	/** JSX used as a value renders inline where it is used; see emitGo. */
	protected override markupValue(
		node: ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment,
	): string {
		const cached = this.markupCache.get(node);
		if (cached) return cached;
		const nodes = this.expressionIR(node);
		const name = `__xph_markup_${this.markupHelpers.length}__`;
		this.markupHelpers.push({ name, nodes, parameters: [] });
		this.markupCache.set(node, name);
		return name;
	}

	protected override expressionIR(n: ts.Expression): IR[] {
		const nodes = super.expressionIR(n);
		const { gx } = this;
		if (
			nodes.length === 1 &&
			nodes[0].kind === 'loop' &&
			ts.isCallExpression(n) &&
			ts.isPropertyAccessExpression(n.expression)
		) {
			// Loop over a slice; a narrowed optional is dereferenced first.
			const items = gx.typed(n.expression.expression);
			if (items.rt.k === 'option') nodes[0].value = `xph.Narrow(${items.code})`;
		}
		if (ts.isArrowFunction(n))
			for (const parameter of n.parameters)
				this.slotParameters.set(
					gx.parameterName(parameter),
					gx.types.code(gx.parameter(parameter)),
				);
		return nodes;
	}
}
