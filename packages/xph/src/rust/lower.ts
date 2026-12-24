import * as ts from '../ts.js';
import { Lowering } from '../lower.js';
import type { PublicData } from '../public-data.js';
import type { IR } from '../types.js';
import { dataLiteral } from './data.js';
import type { RustExpressions } from './expressions.js';
import {
	contractType,
	option,
	pascal,
	rustNumber,
	rustString,
	structOf,
	type RT,
} from './types.js';

type Attribute = Extract<IR, { kind: 'element' }>['attributes'][number];

const PROPS_CODE = /^::xph::(props|merge|class_props|scoped_class_props)\(/;

/** Template lowering with Rust code in the IR. */
export class RustLowering extends Lowering {
	/** Slot callback parameter → Rust type, for deserializing slot arguments. */
	readonly slotParameters = new Map<string, string>();

	private get rx() {
		return this.expressions as RustExpressions;
	}

	protected override literal(value: unknown): string {
		if (typeof value === 'string') return rustString(value);
		if (typeof value === 'number') return rustNumber(value);
		if (typeof value === 'boolean') return String(value);
		if (value === null || value === undefined) return '::xph::Undefined';
		return dataLiteral(value);
	}

	/** Rust values hold only what their types declare. */
	protected override publicJSON(data: PublicData): string {
		const value = (data: PublicData): string =>
			data.kind === 'value'
				? `::xph::to_data(&(${this.rx.typed(data.node).code}))`
				: `::xph::public_object([${data.entries
						.map((entry) => `(${rustString(entry.key)}, ${value(entry.value)}, ${entry.omit})`)
						.join(', ')}])`;
		return `::xph::json(&${value(data)})`;
	}

	/** Rust structs already serialize in declaration order. */
	protected override orderedSpread(
		_node: ts.Expression,
		_type: ts.Type,
		_c: boolean,
		code: string,
	) {
		return code;
	}

	protected override svgDefaults(attributes: { name: string; value: string | true }[]): string {
		return `::xph::props([${attributes
			.map(
				(a) =>
					`(${rustString(a.name)}, ::xph::Data::from(${typeof a.value === 'string' ? rustString(a.value) : 'true'}))`,
			)
			.join(', ')}])`;
	}

	/** Attribute groups merged into an `xph::Props` map, for spreads and class directives. */
	override attributeProps(attributes: Attribute[], scopedClass?: string): string {
		const groups: string[] = [];
		let named: string[] = [];
		const flush = () => {
			if (named.length) groups.push(`::xph::props([${named.join(', ')}])`);
			named = [];
		};
		for (const a of attributes) {
			if (a.name === undefined) {
				flush();
				groups.push(
					PROPS_CODE.test(a.code) ? a.code : `::xph::object(::xph::to_data(&(${a.code})))?`,
				);
			} else named.push(`(${rustString(a.name)}, ::xph::to_data(&(${a.code})))`);
		}
		flush();
		const classList = attributes.some((a) => a.name === 'class:list');
		if (scopedClass !== undefined) {
			if (classList)
				return `::xph::scoped_class_props(${rustString(scopedClass)}, [${groups.join(', ')}])`;
			return `::xph::class_props([${[...groups, `::xph::props([("class:list", ::xph::Data::from(${rustString(scopedClass)}))])`].join(', ')}])`;
		}
		if (classList) return `::xph::class_props([${groups.join(', ')}])`;
		if (groups.length === 0) return '::xph::Props::new()';
		if (groups.length === 1) return groups[0];
		return `::xph::merge([${groups.join(', ')}])`;
	}

	/** The Rust type a component declares for a prop, when it declares one. */
	propType(element: string, name: string): RT | undefined {
		let struct;
		if (element === 'xph.self') struct = this.rx.props.of;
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
			if (target) return this.rx.emitAs(expression, target);
		}
		return super.attributeCode(name, expression, component, element);
	}

	protected override classCode(node: ts.Expression): string {
		const { rx } = this;
		const { checker } = rx;
		if (ts.isParenthesizedExpression(node)) return this.classCode(node.expression);
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return rx.emit(node);
		if (rx.foldConstants && typeof rx.staticValue(node)?.value === 'string') return rx.emit(node);
		if (ts.isArrayLiteralExpression(node))
			return `::xph::class_list(&::xph::Data::List(vec![${node.elements
				.map((item) => `::xph::to_data(&(${this.classCode(item as ts.Expression)}))`)
				.join(', ')}]), false)`;
		if (ts.isConditionalExpression(node))
			return `(if ${rx.condition(node.condition)} { ::xph::to_data(&(${this.classCode(node.whenTrue)})) } else { ::xph::to_data(&(${this.classCode(node.whenFalse)})) })`;
		if (
			ts.isBinaryExpression(node) &&
			rx.computedClasses(node.right) &&
			node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
		)
			return `(if ${rx.condition(node.left)} { ::xph::to_data(&(${this.classCode(node.right)})) } else { ::xph::Data::Null })`;
		const computed = rx.computedClasses(node);
		if (computed)
			return `::xph::class_list(&::xph::Data::List(vec![${computed
				.map(
					([name, condition]) =>
						`(if ${rx.condition(condition)} { ::xph::to_data(&(${rustString(name)})) } else { ::xph::Data::Null })`,
				)
				.join(', ')}]), false)`;
		const type = checker.getTypeAtLocation(node);
		const types = ts.members(type);
		const list = (t: ts.Type) => checker.isArrayType(t) || checker.isTupleType(t);
		const object =
			!types.some(list) && types.some((t) => !!(t.flags & ts.TypeFlags.Object) && !list(t));
		return `::xph::class_list(&::xph::to_data(&(${rx.emit(node)})), ${object})`;
	}

	protected override logicalTest(n: ts.BinaryExpression) {
		const left = this.rx.typed(n.left);
		const value = '__xph_logical_' + n.getStart();
		return {
			setup: [`let ${value} = ${left.str ? left.code : this.rx.borrowable(left)};`],
			test: `::xph::truthy(&${value})`,
			value,
		};
	}

	/** JSX used as a value renders inline where it is used; see emitRust. */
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
		const { rx } = this;
		if (
			nodes.length === 1 &&
			nodes[0].kind === 'loop' &&
			ts.isCallExpression(n) &&
			ts.isPropertyAccessExpression(n.expression)
		) {
			// Loop over a borrowed Vec; a narrowed Option is unwrapped first.
			const items = rx.typed(n.expression.expression);
			nodes[0].value =
				items.rt.k === 'option'
					? `::xph::narrow(&(${items.code}))?`
					: items.place
						? `&(${items.code})`
						: items.code;
		}
		if (ts.isArrowFunction(n))
			for (const parameter of n.parameters)
				this.slotParameters.set(
					rx.parameterName(parameter),
					rx.types.code(rx.parameter(parameter).rt),
				);
		return nodes;
	}
}
