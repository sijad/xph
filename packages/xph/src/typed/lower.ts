import * as ts from '../ts.js';
import { Lowering } from '../lower.js';
import type { IR } from '../types.js';
import { option, pascal, structOf, type RT } from '../value-types.js';
import type { TypedExpressions, TypedValue } from './expressions.js';

type Attribute = Extract<IR, { kind: 'element' }>['attributes'][number];

/** Template lowering for a language with static types; a subclass writes the operations in it. */
export abstract class TypedLowering<
	E extends TypedValue,
	X extends TypedExpressions<E>,
> extends Lowering {
	/** Slot callback parameter → its type's code, for converting slot arguments. */
	readonly slotParameters = new Map<string, string>();
	/** Code of an attribute group, which needs no conversion to be merged. */
	protected abstract readonly propsCode: RegExp;

	constructor(...args: ConstructorParameters<typeof Lowering>) {
		super(...args);
		this.typed.declareContracts();
	}

	protected get typed() {
		return this.expressions as unknown as X;
	}

	/** A value as untyped data. */
	protected abstract data(code: string): string;
	/** A string literal. */
	protected abstract text(value: string): string;
	/** An attribute with its value as untyped data. */
	protected abstract entry(name: string, data: string): string;
	/** An attribute group with these entries. */
	protected abstract group(entries: string[]): string;
	/** The attribute group with a value's properties. */
	protected abstract spreadGroup(code: string): string;
	/** Groups merged into one: for a component's scoped class, for a `class:list`, or as they are. */
	protected abstract merge(groups: string[], classList: boolean, scopedClass?: string): string;
	/** The class value of untyped data; `object` if it maps names to conditions. */
	protected abstract classList(data: string, object: boolean): string;
	/** A list of values as untyped data. */
	protected abstract dataList(items: string[]): string;
	/** `yes` as untyped data if the test holds, or else `no`, which is nothing by default. */
	protected abstract chooseData(test: string, yes: string, no?: string): string;
	/** The code of a list for a loop, if not the code of its value. */
	protected abstract loopItems(items: E): string | undefined;

	/** Generated structs already convert in declaration order. */
	protected override orderedSpread(
		_node: ts.Expression,
		_type: ts.Type,
		_component: boolean,
		code: string,
	) {
		return code;
	}

	protected override svgDefaults(attributes: { name: string; value: string | true }[]): string {
		return this.group(attributes.map((a) => this.constantEntry(a.name, a.value)));
	}
	/** An attribute whose value is a string, or is true. */
	protected abstract constantEntry(name: string, value: string | true): string;

	/** Attribute groups merged into one, for spreads and class directives. */
	override attributeProps(attributes: Attribute[], scopedClass?: string): string {
		const groups: string[] = [];
		let named: string[] = [];
		const flush = () => {
			if (named.length) groups.push(this.group(named));
			named = [];
		};
		for (const a of attributes) {
			if (a.name === undefined) {
				flush();
				groups.push(this.propsCode.test(a.code) ? a.code : this.spreadGroup(a.code));
			} else named.push(this.entry(a.name, this.data(a.code)));
		}
		flush();
		const classList = attributes.some((a) => a.name === 'class:list');
		if (scopedClass !== undefined && !classList)
			groups.push(this.group([this.constantEntry('class:list', scopedClass)]));
		else if (!classList && groups.length === 1) return groups[0];
		return this.merge(groups, classList, scopedClass);
	}

	/** The type a component declares for a prop, when it declares one. */
	propType(element: string, name: string): RT | undefined {
		let struct;
		if (element === 'xph.self') struct = this.typed.props.of;
		else {
			const contract = this.ctx.options.components?.[element]?.props;
			if (!contract) return;
			struct = structOf(this.typed.types.model.contractType(contract, pascal(element)));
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
			if (target) return this.typed.emitAs(expression, target);
		}
		return super.attributeCode(name, expression, component, element);
	}

	protected override classCode(node: ts.Expression): string {
		const { typed } = this;
		const { checker } = typed;
		if (ts.isParenthesizedExpression(node)) return this.classCode(node.expression);
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
			return typed.emit(node);
		if (typed.foldConstants && typeof typed.staticValue(node)?.value === 'string')
			return typed.emit(node);
		if (ts.isArrayLiteralExpression(node))
			return this.classList(
				this.dataList(node.elements.map((item) => this.data(this.classCode(item)))),
				false,
			);
		if (ts.isConditionalExpression(node))
			return this.chooseData(
				typed.condition(node.condition),
				this.classCode(node.whenTrue),
				this.classCode(node.whenFalse),
			);
		if (
			ts.isBinaryExpression(node) &&
			typed.computedClasses(node.right) &&
			node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
		)
			return this.chooseData(typed.condition(node.left), this.classCode(node.right));
		const computed = typed.computedClasses(node);
		if (computed)
			return this.classList(
				this.dataList(
					computed.map(([name, condition]) =>
						this.chooseData(typed.condition(condition), this.text(name)),
					),
				),
				false,
			);
		// Objects map class names to conditions; arrays and scalars are class values.
		const types = ts.members(checker.getTypeAtLocation(node));
		const list = (t: ts.Type) => checker.isArrayType(t) || checker.isTupleType(t);
		const object =
			!types.some(list) && types.some((t) => !!(t.flags & ts.TypeFlags.Object) && !list(t));
		return this.classList(this.data(typed.emit(node)), object);
	}

	/** JSX used as a value renders inline where it is used; the emitters expand its name. */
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
		const { typed } = this;
		if (
			nodes.length === 1 &&
			nodes[0].kind === 'loop' &&
			ts.isCallExpression(n) &&
			ts.isPropertyAccessExpression(n.expression)
		) {
			const items = this.loopItems(typed.typed(n.expression.expression));
			if (items !== undefined) nodes[0].value = items;
		}
		if (ts.isArrowFunction(n))
			for (const parameter of n.parameters)
				this.slotParameters.set(
					typed.parameterName(parameter),
					typed.types.code(typed.parameter(parameter).rt),
				);
		return nodes;
	}
}
