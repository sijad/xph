import { basename } from 'node:path';
import { emptyContract } from '../contracts.js';
import * as ts from '../ts.js';
import type { Contract } from '../types.js';
import { Expressions, NOT_A_METHOD, type SharedServer } from '../expressions.js';
import {
	UnsupportedType,
	isOption,
	option,
	pascal,
	sameType,
	structOf,
	unwrap,
	type RT,
} from '../value-types.js';
import type { TypedTypes } from './types.js';

type Struct = Extract<RT, { k: 'struct' }>;
type Local = Extract<RT, { k: 'local' }>;
type Union = Extract<RT, { k: 'union' }>;

/** An expression in the target language, and the type of its value. */
export interface TypedValue {
	code: string;
	rt: RT;
	/** A string literal, converted to the type it is used as. */
	str?: boolean;
}

/** What reading a property gives for one variant of a union. */
export interface UnionArm<E, V> {
	variant: V;
	result: E;
	/** The arm is for the tag itself, whose value the variant says. */
	tag?: string;
}

const STRING: RT = { k: 'string' };
const NUMBER: RT = { k: 'number' };
const BOOL: RT = { k: 'bool' };

/** Whether a value of type `from` can be one of type `to`, as far as the types tell. */
function accepts(to: RT, from: RT): boolean {
	if (sameType(to, from) || to.k === 'json' || from.k === 'json') return true;
	if (to.k === 'option') return from.k === 'unit' || accepts(to.of, unwrap(from));
	if (from.k === 'option') return false;
	if (to.k === 'union') return to.variants.some((variant) => accepts(variant.rt, from));
	if (from.k === 'union') return from.variants.every((variant) => accepts(to, variant.rt));
	if (to.k === 'scalar') return ['string', 'enum', 'number', 'bool'].includes(from.k);
	if (to.k === 'string') return from.k === 'enum';
	if (to.k === 'enum')
		return (
			from.k === 'string' || (from.k === 'enum' && from.values.every((v) => to.values.includes(v)))
		);
	if (to.k === 'vec') return from.k === 'vec' && (from.of.k === 'unit' || accepts(to.of, from.of));
	const source = structOf(from);
	if (to.k === 'map')
		return from.k === 'map'
			? accepts(to.of, from.of)
			: !!source && source.fields.every((field) => accepts(to.of, field.rt));
	const struct = structOf(to);
	if (!struct || !source) return false;
	return (
		struct.fields.every((field) => {
			const given = source.fields.find((other) => other.json === field.json);
			if (!given) return field.optional || field.rt.k === 'option';
			return (
				(field.optional || !given.optional) &&
				accepts(field.optional ? option(field.rt) : field.rt, given.rt)
			);
		}) &&
		source.fields.every(
			({ json, rt }) =>
				struct.fields.some((field) => field.json === json) ||
				(!!struct.extra && accepts(struct.extra, rt)),
		)
	);
}

const isMarkup = (n: ts.Node): n is ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment =>
	ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);

/**
 * Template expressions for a language with static types. TypeScript has checked every expression,
 * so emission follows the types of the values: props are fields of the generated struct, string
 * literal unions are enums and nullable values are optionals. This class decides what each
 * expression means and what it is rejected for, the same for every such language; a subclass
 * writes the operations in its own.
 */
export abstract class TypedExpressions<
	E extends TypedValue = TypedValue,
	T extends TypedTypes = TypedTypes,
> extends Expressions {
	abstract readonly types: T;
	/** Hoisted composite constants: name → declaration. */
	readonly statics = new Map<string, string>();
	/** Constant identifier to its static's name; distinct identifiers get distinct statics. */
	private readonly staticNames = new Map<string, string>();
	/** The component's name, for types that have none of their own. */
	readonly hint: string;
	private counter = 0;
	private propsType?: Local;
	private serverType?: Local;

	constructor(...args: ConstructorParameters<typeof Expressions>) {
		super(...args);
		this.hint = pascal(basename(args[2]).replace(/\.xph$/, '')) || 'Component';
	}

	// How the language writes values.

	/** The code of a computed value. */
	protected abstract temporary(code: string, rt: RT): E;
	/** The code of a value that a variable holds. */
	protected abstract variable(code: string, rt: RT, str?: boolean): E;
	/** The value of a variable that refers to one stored elsewhere, such as an item of a list. */
	protected abstract referenced(name: string): string;
	/** A part of a value, stored in it. */
	protected abstract part(whole: E, code: string, rt: RT): E;
	/** A string literal. */
	protected abstract text(value: string): string;
	/** A string literal as a value of the string type. */
	protected abstract stringValue(value: string): string;
	protected abstract number(value: number): string;
	protected abstract readonly nullCode: string;
	protected abstract readonly undefinedCode: string;
	/** Nothing, as a value of a type that can be nothing. */
	protected abstract absent(rt: RT): string | undefined;
	/** An optional that holds a value of type `of`. */
	protected abstract some(value: string, of: RT): string;
	protected abstract enumValue(rt: Extract<RT, { k: 'enum' }>, value: string): string | undefined;
	protected abstract scalarValue(value: unknown): string;
	/** A build-time value as untyped data. */
	protected abstract dataValue(value: unknown): string;
	/** A build-time value whose variant the runtime picks, as it does for props. */
	protected abstract unionValue(rt: Union, value: unknown): string;
	protected abstract listLiteral(of: RT, items: string[]): string;
	protected abstract mapLiteral(of: RT, entries: [key: string, value: string][]): string;
	/** A struct of `type` with entries such as `field: value`. */
	abstract structLiteral(type: string, entries: string[]): string;
	/** A struct's field without a value; undefined if the language lets the literal omit it. */
	protected abstract missing(rt: RT): string | undefined;

	// How the language writes operations.

	/** Convert a value to another type that TypeScript proved compatible. */
	abstract coerce(e: E, target: RT): string;
	/** The present value of an optional that TypeScript narrowed. */
	abstract narrowed(e: E): E;
	protected abstract truthy(code: string): string;
	/** A number for an arithmetic operand. */
	protected abstract num(e: E): string;
	protected abstract string(code: string): string;
	protected abstract concat(a: string, b: string): string;
	protected abstract power(a: string, b: string): string;
	protected abstract strictEqual(a: string, b: string): string;
	protected abstract styled(code: string): string;
	protected abstract length(list: string): string;
	protected abstract item(list: string, index: string): string;
	/** The optional value of a dictionary's key. */
	protected abstract entry(map: string, key: string): string;
	/** A list of `body`, computed for each item of `list`. */
	protected abstract mapped(
		list: E,
		item: string,
		index: string | undefined,
		body: string,
		of: RT,
	): string;
	/** A value as the key of a dictionary. */
	protected abstract key(code: string): string;
	/** A declared property or an index-signature key of a struct, by a key known at request time. */
	protected abstract lookup(struct: string, key: string, rt: RT): string;
	/** A property of untyped data, by its name. */
	protected abstract dataMember(data: E, name: string): E;
	protected abstract dataItem(data: string, key: string): string;
	/** One of two values, of which only that one is computed. */
	protected abstract choose(rt: RT, test: string, yes: string, no: string): string;
	/** Apply an access to what an optional holds, if anything: `a?.b`. */
	protected abstract chain(base: E, access: (value: E) => E): E;
	/** `&&` and `||`: `left` is computed once, as `name`, and decides between the values. */
	protected abstract logical(left: E, name: string, yes: string, no: string, rt: RT): string;
	/** `??`: `kept` uses `name`, which is what `left` holds, or `left` itself if it is untyped. */
	protected abstract coalesce(left: E, name: string, kept: string, right: string, rt: RT): string;
	/** The first arm whose variant the union holds; fails without one. */
	protected abstract match(
		base: E,
		name: string,
		arms: UnionArm<E, ReturnType<T['unionVariants']>[number]>[],
		rt: RT,
		union: Union,
		property: string,
	): string;
	/** A union that holds a value of one of its variants. */
	protected abstract inVariant(
		union: Union,
		variant: ReturnType<T['unionVariants']>[number],
		code: string,
	): string;
	/** What a union's variable holds in the arm of one variant. */
	protected abstract payload(name: string, variant: ReturnType<T['unionVariants']>[number]): E;
	protected abstract payloadLength(payload: E): string;
	/** Render a slot. `args` is a list, or the values to make one of. */
	protected abstract slotString(name: E, args: string | string[] | undefined): string;
	protected abstract serverCall(server: string, method: string, args: string[]): string;
	/** The name of a constant's static, before it is made unique in the component. */
	protected abstract staticBase(identifier: string): string;
	protected abstract staticDeclaration(name: string, rt: RT, value: () => string): string;

	/** The component's props struct, from the checker so declared type names are kept. */
	get props(): Local {
		return (this.propsType ??= this.local('Props', 'props'));
	}
	get server(): Local {
		return (this.serverType ??= this.local('Server', 'server'));
	}
	/** Register the types of Props and Server; emission reports unsupported ones. */
	declareContracts() {
		for (const name of ['props', 'server'] as const)
			try {
				this.types.declareContract(this[name].of);
			} catch (e) {
				if (!(e instanceof UnsupportedType)) throw e;
			}
	}
	private local(name: 'Props' | 'Server', binding: string): Local {
		const hint = name === 'Props' ? this.hint : this.hint + name;
		// Most components declare no Server, and many no Props.
		if (this.declaresNothing(name))
			return { k: 'local', name, of: { k: 'struct', fields: [], hint, name } };
		let declaration: ts.VariableDeclaration | undefined;
		for (const statement of this.file.statements)
			if (ts.isVariableStatement(statement))
				for (const d of statement.declarationList.declarations)
					if (ts.isIdentifier(d.name) && d.name.text === binding && !d.initializer) declaration = d;
		const rt = declaration
			? this.types.model.typeOf(
					this.checker,
					this.checker.getTypeAtLocation(declaration.name),
					hint,
					{ location: declaration },
				)
			: undefined;
		if (rt && rt.k !== 'struct') throw new UnsupportedType(`${name} must be an object type.`);
		return { k: 'local', name, of: rt ?? { k: 'struct', fields: [], hint: name } };
	}

	/** The target's type for a TypeScript type at a node, reporting unsupported types there. */
	typeAt(node: ts.Node, widen = true, type = this.checker.getTypeAtLocation(node)): RT {
		return this.supported(node, () =>
			this.types.model.typeOf(this.checker, type, this.hint, { widen, location: node }),
		);
	}

	private supported<R>(node: ts.Node, run: () => R): R {
		try {
			return run();
		} catch (e) {
			if (e instanceof UnsupportedType) return this.fail(node, e.message);
			throw e;
		}
	}

	/** A name for a constant, with a numeric suffix when another one already took it. */
	private staticName(identifier: string): string {
		const known = this.staticNames.get(identifier);
		if (known) return known;
		const base = this.staticBase(identifier);
		const taken = new Set(this.staticNames.values());
		let name = base;
		for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
		this.staticNames.set(identifier, name);
		return name;
	}

	protected temp(name: string) {
		return `__xph_${name}${this.counter++}`;
	}

	override emit(n: ts.Expression): string {
		return this.typed(n).code;
	}

	/** Whether a known value is a scalar that a literal can stand for. */
	protected folds(value: unknown): boolean {
		return typeof value !== 'object' || value === null;
	}

	/** Emit with constant folding: known scalars become literals that emission can inline. */
	typed(n: ts.Expression): E {
		const emitted = this.supported(n, () => this.expression(n));
		const constant = this.foldConstants ? this.staticValue(n) : undefined;
		if (!constant || !this.folds(constant.value)) return emitted;
		const literal = this.literal(constant.value);
		this.staticValues.set(literal.code, constant);
		return literal;
	}

	/** A scalar literal, typed by its value. */
	literal(value: unknown): E {
		if (typeof value === 'string')
			return { ...this.temporary(this.text(value), STRING), str: true };
		if (typeof value === 'number') return this.temporary(this.number(value), NUMBER);
		if (typeof value === 'boolean') return this.temporary(String(value), BOOL);
		return this.temporary(value === null ? this.nullCode : this.undefinedCode, { k: 'unit' });
	}

	override condition(node: ts.Expression): string {
		const e = this.typed(node);
		const test = e.rt.k === 'bool' ? e.code : this.truthy(e.code);
		const constant = this.staticValue(node);
		if (constant && this.foldConstants) this.staticValues.set(test, { value: !!constant.value });
		return test;
	}

	override style(node: ts.Expression): string {
		this.styleType(this.checker.getTypeAtLocation(node), node);
		if (this.is(node, ts.TypeFlags.StringLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined))
			return this.emit(node);
		return this.styled(this.typed(node).code);
	}

	/** Emit a value converted to the type it is assigned to, such as a child's prop. */
	emitAs(n: ts.Expression, target: RT): string {
		if (ts.isParenthesizedExpression(n)) return this.emitAs(n.expression, target);
		if (ts.isConditionalExpression(n) && !this.isConstant(n))
			return this.choose(
				target,
				this.condition(n.condition),
				this.emitAs(n.whenTrue, target),
				this.emitAs(n.whenFalse, target),
			);
		if (ts.isArrayLiteralExpression(n) && target.k === 'vec') return this.arrayLiteral(n, target);
		if (ts.isObjectLiteralExpression(n) && structOf(target)) return this.objectLiteral(n, target);
		const union = unwrap(target);
		if (ts.isObjectLiteralExpression(n) && union.k === 'union') {
			const variant = this.literalVariant(n, union);
			if (variant) {
				const code = this.inVariant(union, variant, this.objectLiteral(n, variant.rt));
				return isOption(target) ? this.some(code, union) : code;
			}
		}
		if (target.k === 'vec') {
			const map = this.mapCall(n);
			if (map) return this.mapValue(map, target.of);
		}
		return this.coerce(this.typed(n), target);
	}

	/**
	 * The variant of an untagged union that an object literal is, if its type tells. Converting it as
	 * data instead takes the first variant that accepts it, which may not have all of its fields.
	 */
	private literalVariant(n: ts.ObjectLiteralExpression, union: Union) {
		if (union.tag !== undefined) return;
		const rt = this.typeAt(n);
		const same = this.sameVariant(union, rt);
		if (same) return same;
		const struct = structOf(rt);
		if (!struct) return;
		const declared = (variant: RT) =>
			struct.fields.filter(({ json }) => structOf(variant)?.fields.some((f) => f.json === json))
				.length;
		const [best, next] = (
			this.types.unionVariants(union) as ReturnType<T['unionVariants']>[number][]
		)
			.filter((variant) => structOf(variant.rt) && accepts(variant.rt, rt))
			.sort((a, b) => declared(b.rt) - declared(a.rt));
		if (best && (!next || declared(best.rt) > declared(next.rt))) return best;
	}

	/** The variant of an untagged union with exactly this type. */
	protected sameVariant(union: Union, rt: RT) {
		if (union.tag !== undefined) return;
		return (this.types.unionVariants(union) as ReturnType<T['unionVariants']>[number][]).find(
			(variant) => sameType(variant.rt, rt),
		);
	}

	/** Emit `list.map(…)` as a list of `of`. */
	private mapValue(
		{ list, item, index, body }: NonNullable<ReturnType<Expressions['mapCall']>>,
		of: RT,
	): string {
		return this.mapped(
			this.narrowed(this.typed(list)),
			this.parameterName(item),
			index && this.parameterName(index),
			this.emitAs(body, of),
			of,
		);
	}

	/** Emit an argument of a Server method. */
	protected argument(n: ts.Expression, target: RT): string {
		return this.emitAs(n, target);
	}

	protected isConstant(n: ts.Expression) {
		return this.foldConstants && !!this.staticValue(n);
	}

	/**
	 * Apply an access to a value: an optional chain maps over an optional, a narrowed optional
	 * is unwrapped, and anything else is accessed directly.
	 */
	private access(base: E, optional: boolean, op: (value: E) => E): E {
		if (!isOption(base.rt)) return op(base);
		return optional ? this.chain(base, op) : op(this.narrowed(base));
	}

	private member(base: E, name: string, n: ts.Node): E {
		const struct = structOf(base.rt);
		if (struct) {
			const index = struct.fields.findIndex((f) => f.json === name);
			const extra = this.types.extra(struct);
			if (index < 0 && extra)
				return this.temporary(
					this.entry(`${base.code}.${extra.ident}`, this.text(name)),
					option(extra.rt),
				);
			if (index < 0 && struct.literal) return this.literal(undefined);
			if (index < 0) return this.fail(n, `Unknown property ${name}.`);
			const field = struct.fields[index];
			return this.part(
				base,
				`${base.code}.${this.types.fieldIdents(struct.fields)[index]}`,
				field.optional ? option(field.rt) : field.rt,
			);
		}
		if (base.rt.k === 'map')
			return this.temporary(this.entry(base.code, this.text(name)), option(base.rt.of));
		if (base.rt.k === 'json') return this.dataMember(base, name);
		if (base.rt.k === 'union') return this.unionMember(base, base.rt, name, n);
		return this.fail(n, 'Unsupported property access.');
	}

	/**
	 * A property of a union value: a match over the variants that have it. TypeScript allows
	 * reading a property that only some variants have after narrowing the value, such as
	 * `block.kind === 'image' && block.src`, so the other variants are unreachable and fail.
	 */
	private unionMember(base: E, union: Union, name: string, n: ts.Node): E {
		type Variant = ReturnType<T['unionVariants']>[number];
		const value = this.temp('u');
		const arms: UnionArm<E, Variant>[] = [];
		for (const variant of this.types.unionVariants(union) as Variant[]) {
			if (union.tag === name && variant.tag !== undefined) {
				arms.push({ variant, result: this.literal(variant.tag), tag: variant.tag });
				continue;
			}
			const payload = this.payload(value, variant);
			const struct = structOf(variant.rt);
			if (struct?.fields.some((f) => f.json === name) || struct?.extra || struct?.literal)
				arms.push({ variant, result: this.member(payload, name, n) });
			else if (variant.rt.k === 'vec' && name === 'length')
				arms.push({ variant, result: this.temporary(this.payloadLength(payload), NUMBER) });
		}
		if (!arms.length) return this.fail(n, `Unknown property ${name}.`);
		const hint = this.hint + pascal(name);
		const types = arms.map(({ result }) => (result.str ? STRING : result.rt));
		const rt: RT =
			union.tag === name && arms.length === union.variants.length
				? { k: 'enum', values: arms.map((arm) => arm.tag!), hint }
				: this.types.model.unionType(types, hint);
		return this.temporary(this.match(base, value, arms, rt, union, name), rt);
	}

	/** The types of the items that `map` callbacks take. */
	private readonly items = new Map<ts.ParameterDeclaration, RT>();
	/** The type of a template parameter, and whether it is an item of a list that `map` goes over. */
	parameter(declaration: ts.ParameterDeclaration): { rt: RT; item: boolean } {
		const known = this.items.get(declaration);
		if (known) return { rt: known, item: true };
		const map = this.mapCall(declaration.parent.parent);
		if (map?.index === declaration) return { rt: NUMBER, item: false };
		if (map?.item === declaration) {
			const list = unwrap(this.typed(map.list).rt);
			if (list.k !== 'vec') return this.fail(declaration, 'map requires an array.');
			this.items.set(declaration, list.of);
			return { rt: list.of, item: true };
		}
		const type = declaration.type
			? this.checker.getTypeFromTypeNode(declaration.type)
			: this.checker.getTypeAtLocation(declaration);
		return { rt: this.typeAt(declaration, false, type), item: false };
	}

	/** The code of a build-time value. */
	value(value: unknown, rt: RT, at: ts.Node): string {
		if (value === null || value === undefined)
			return this.absent(rt) ?? this.fail(at, 'A build-time value is missing.');
		const entries = (record: object, of: RT) =>
			Object.entries(record).map(([key, item]): [string, string] => [
				key,
				this.value(item, of, at),
			]);
		switch (rt.k) {
			case 'option':
				return this.some(this.value(value, rt.of, at), rt.of);
			case 'string':
				return this.stringValue(String(value));
			case 'number':
				return this.number(Number(value));
			case 'bool':
				return String(!!value);
			case 'enum':
				return (
					this.enumValue(rt, String(value)) ?? this.fail(at, `Unexpected value ${String(value)}.`)
				);
			case 'scalar':
				return this.scalarValue(value);
			case 'json':
				return this.dataValue(value);
			case 'vec':
				if (!Array.isArray(value)) return this.fail(at, 'Expected an array build-time value.');
				return this.listLiteral(
					rt.of,
					value.map((item) => this.value(item, rt.of, at)),
				);
			case 'map':
				return this.mapLiteral(rt.of, entries(value, rt.of));
			case 'struct':
			case 'local': {
				const struct = structOf(rt)!;
				const record = value as Record<string, unknown>;
				const fields = this.types.fields(struct);
				const extra = this.types.extra(struct);
				const members = fields.map(
					(f) =>
						`${f.ident}: ${this.value(Object.hasOwn(record, f.json) ? record[f.json] : undefined, f.optional ? option(f.rt) : f.rt, at)}`,
				);
				if (extra) {
					const others = Object.entries(record).filter(
						([key]) => !fields.some((f) => f.json === key),
					);
					members.push(
						`${extra.ident}: ${this.mapLiteral(extra.rt, entries(Object.fromEntries(others), extra.rt))}`,
					);
				}
				return this.structLiteral(this.types.code(rt), members);
			}
			case 'union':
				return this.unionValue(rt, value);
			default:
				return this.fail(at, 'Unsupported build-time value.');
		}
	}

	protected arrayLiteral(n: ts.ArrayLiteralExpression, rt: Extract<RT, { k: 'vec' }>): string {
		return this.listLiteral(
			rt.of,
			n.elements.map((element) => {
				if (ts.isSpreadElement(element) || ts.isOmittedExpression(element))
					return this.fail(element, 'Array spreads are unsupported.');
				return this.emitAs(element, rt.of);
			}),
		);
	}

	private objectLiteral(n: ts.ObjectLiteralExpression, rt: RT): string {
		const values = new Map<string, ts.Expression>();
		for (const p of n.properties) {
			if (ts.isPropertyAssignment(p)) values.set(this.propertyKey(p), p.initializer);
			else if (ts.isShorthandPropertyAssignment(p)) values.set(p.name.text, p.name);
			else return this.fail(p, 'Only explicit object properties are supported.');
		}
		if (rt.k === 'map')
			return this.mapLiteral(
				rt.of,
				[...values].map(([key, value]) => [key, this.emitAs(value, rt.of)]),
			);
		const entries = this.structEntries(structOf(rt)!, values, (value, target) =>
			this.emitAs(value, target),
		);
		return this.structLiteral(this.types.code(rt), entries);
	}

	/**
	 * The entries of a struct's literal for values by property name. Undeclared properties are
	 * index-signature keys, as they are PHP array keys.
	 */
	structEntries<V>(
		struct: Struct,
		values: Map<string, V>,
		emit: (value: V, target: RT) => string,
	): string[] {
		const fields = this.types.fields(struct);
		const extra = this.types.extra(struct);
		const entries: string[] = [];
		for (const f of fields) {
			const target = f.optional ? option(f.rt) : f.rt;
			const value = values.get(f.json);
			const code = value === undefined ? this.missing(target) : emit(value, target);
			if (code !== undefined) entries.push(`${f.ident}: ${code}`);
		}
		if (extra) {
			const others = [...values].filter(([name]) => !fields.some((f) => f.json === name));
			if (others.length || this.missing({ k: 'map', of: extra.rt }) !== undefined)
				entries.push(
					`${extra.ident}: ${this.mapLiteral(
						extra.rt,
						others.map(([name, value]) => [name, emit(value, extra.rt)]),
					)}`,
				);
		}
		return entries;
	}

	/** The props struct of another file, by its id. */
	propsOf(id: string, contract: Contract = emptyContract): Struct {
		return structOf(this.types.model.contractType(contract, pascal(id)))!;
	}

	/** The type of what shared server code returns, from its contract. */
	private sharedType({ contract, tag }: SharedServer): RT {
		const of = this.types.model.contractType(contract, pascal(tag));
		return of.k === 'struct' ? { k: 'local', name: 'Server', of } : of;
	}

	private call(n: ts.CallExpression): E {
		if (this.isSlotRender(n)) {
			const name = this.typed(n.arguments[0]);
			const list = n.arguments[1];
			const args =
				list &&
				(ts.isArrayLiteralExpression(list)
					? list.elements.map((item) => this.typed(item).code)
					: this.typed(list).code);
			return this.temporary(this.slotString(name, args), STRING);
		}
		const json = this.jsonText(n);
		if (json) return this.temporary(json, STRING);
		const map = this.mapCall(n);
		if (map) {
			const rt = this.typeAt(n);
			if (rt.k !== 'vec') return this.fail(n, 'Unsupported array literal.');
			return this.temporary(this.mapValue(map, rt.of), rt);
		}
		const method = this.serverMethod(n);
		if (method) {
			const { name, shared } = method;
			const { fields } = structOf(shared ? this.sharedType(shared) : this.server)!;
			const index = fields.findIndex((f) => f.json === name);
			const fn = fields[index]?.rt;
			if (fn?.k !== 'fn') return this.fail(n, NOT_A_METHOD);
			const args = n.arguments.map((argument, i) =>
				this.argument(argument, fn.params[i]?.rt ?? { k: 'json' }),
			);
			// Rust and Go functions take every parameter: an omitted one is an empty optional.
			for (const { rt } of fn.params.slice(args.length))
				if (isOption(rt)) args.push(this.value(undefined, rt, n));
			const ident = this.types.fieldIdents(fields)[index];
			return this.temporary(this.serverCall(shared?.name ?? 'server', ident, args), fn.returns);
		}
		const evaluate = this.buildTimeCalls.get(n);
		if (!evaluate) return this.unsupported(n);
		evaluate();
		const { value } = this.buildTimeValues.get(n)!;
		this.checkValue(value, this.checker.getTypeAtLocation(n), n);
		if (value === null || typeof value !== 'object') return this.literal(value);
		const rt = this.typeAt(n);
		return this.temporary(this.value(value, rt, n), rt);
	}

	private identifier(n: ts.Identifier): E {
		const shared = this.sharedBinding(n);
		if (shared) {
			const whole = this.variable(shared.name, this.sharedType(shared));
			return shared.key ? this.member(whole, shared.key, n) : whole;
		}
		const declaration = this.checker.declaration(this.bindingSymbol(n));
		if (declaration && ts.isParameterDeclaration(declaration)) {
			const name = this.parameterName(declaration);
			const { rt, item } = this.parameter(declaration);
			return this.variable(item ? this.referenced(name) : name, rt);
		}
		if (n.text === 'undefined') return this.literal(undefined);
		if (n.text === 'props') return this.variable(this.referenced('props'), this.props);
		if (n.text === 'server') return this.variable('server', this.server);
		this.constantNamesUsed.add(n.text);
		if (!Object.hasOwn(this.constants, n.text)) return this.literal(undefined);
		const value = this.constants[n.text];
		this.checkValue(value, this.checker.getTypeAtLocation(n), n);
		if (value === null || typeof value !== 'object') return this.literal(value);
		const rt = this.typeAt(n, false);
		const name = this.staticName(n.text);
		if (!this.statics.has(name))
			this.statics.set(
				name,
				this.staticDeclaration(name, rt, () => this.value(value, rt, n)),
			);
		return this.variable(this.referenced(name), rt);
	}

	private element(n: ts.ElementAccessExpression): E {
		this.checkElementAccess(n);
		const base = this.typed(n.expression);
		const constant = this.staticValue(n.argumentExpression)?.value;
		const argument = () => this.typed(n.argumentExpression);
		return this.access(base, ts.isOptionalChain(n), (value) => {
			const { code, rt } = value;
			if (rt.k === 'vec')
				return this.temporary(this.item(code, this.num(argument())), option(rt.of));
			if (rt.k === 'map')
				return this.temporary(this.entry(code, this.key(argument().code)), option(rt.of));
			if (typeof constant === 'string') return this.member(value, constant, n);
			if (rt.k === 'json')
				return this.temporary(this.dataItem(code, argument().code), { k: 'json' });
			if (structOf(rt)?.extra) {
				// Declared properties and index-signature keys are both found by key.
				const found = option(this.typeAt(n, false));
				return this.temporary(this.lookup(code, this.key(argument().code), unwrap(found)), found);
			}
			return this.fail(n, 'Dynamic property access requires an array or dictionary.');
		});
	}

	protected conditional(n: ts.ConditionalExpression): E {
		const rt = this.typeAt(n);
		return this.temporary(
			this.choose(
				rt,
				this.condition(n.condition),
				this.emitAs(n.whenTrue, rt),
				this.emitAs(n.whenFalse, rt),
			),
			rt,
		);
	}

	private expression(n: ts.Expression): E {
		if (isMarkup(n)) {
			if (this.jsxValue) return this.temporary(this.jsxValue(n), STRING);
			return this.fail(n, 'JSX values require a component prop.');
		}
		if (ts.isParenthesizedExpression(n)) return this.typed(n.expression);
		if (ts.isAsExpression(n)) return this.typed(this.marked(n));
		if (ts.isCallExpression(n)) return this.call(n);
		if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return this.literal(n.text);
		if (ts.isTemplateExpression(n)) {
			const codes = this.templateParts(n).map((part) =>
				typeof part === 'string' ? this.literal(part).code : this.typed(part).code,
			);
			return this.temporary(
				codes.length === 1
					? this.string(codes[0])
					: codes.reduce((text, code) => this.concat(text, code)),
				STRING,
			);
		}
		if (ts.isNumericLiteral(n)) return this.literal(Number(n.text));
		if (n.kind === ts.SyntaxKind.TrueKeyword) return this.literal(true);
		if (n.kind === ts.SyntaxKind.FalseKeyword) return this.literal(false);
		if (n.kind === ts.SyntaxKind.NullKeyword) return this.literal(null);
		if (ts.isIdentifier(n)) return this.identifier(n);
		if (ts.isPropertyAccessExpression(n)) {
			this.checkPropertyAccess(n);
			const base = this.typed(n.expression);
			const name = n.name.text;
			const isLength = name === 'length' && unwrap(base.rt).k === 'vec';
			return this.access(base, ts.isOptionalChain(n), (value) =>
				isLength ? this.temporary(this.length(value.code), NUMBER) : this.member(value, name, n),
			);
		}
		if (ts.isElementAccessExpression(n)) return this.element(n);
		if (ts.isArrayLiteralExpression(n)) {
			this.checkArrayLiteral(n);
			const rt = this.typeAt(n);
			if (rt.k !== 'vec') return this.fail(n, 'Unsupported array literal.');
			return this.temporary(this.arrayLiteral(n, rt), rt);
		}
		if (ts.isObjectLiteralExpression(n)) {
			const rt = this.typeAt(n);
			if (rt.k !== 'map' && !structOf(rt)) return this.fail(n, 'Unsupported object literal.');
			return this.temporary(this.objectLiteral(n, rt), rt);
		}
		if (ts.isPrefixUnaryExpression(n)) {
			if (n.operator === ts.SyntaxKind.ExclamationToken)
				return this.temporary(`(!${this.condition(n.operand)})`, BOOL);
			const negative = n.operator === ts.SyntaxKind.MinusToken;
			if (
				(negative || n.operator === ts.SyntaxKind.PlusToken) &&
				this.is(n.operand, ts.TypeFlags.NumberLike)
			) {
				const operand = this.num(this.typed(n.operand));
				return this.temporary(negative ? `(-${operand})` : operand, NUMBER);
			}
			return this.fail(n, 'Unsupported unary operator.');
		}
		if (ts.isConditionalExpression(n)) return this.conditional(n);
		if (ts.isBinaryExpression(n)) return this.binary(n);
		return this.unsupported(n);
	}

	private binary(n: ts.BinaryExpression): E {
		const op = n.operatorToken.kind;
		const K = ts.SyntaxKind;
		const both = (flags: ts.TypeFlags) => this.is(n.left, flags) && this.is(n.right, flags);
		if (op === K.PlusToken && both(ts.TypeFlags.StringLike))
			return this.temporary(this.concat(this.typed(n.left).code, this.typed(n.right).code), STRING);
		const arithmetic = ARITHMETIC[op];
		const comparison = COMPARISON[op];
		if (arithmetic || comparison || op === K.AsteriskAsteriskToken) {
			if (!both(ts.TypeFlags.NumberLike))
				return this.fail(
					n,
					op === K.PlusToken
						? 'Addition requires two numbers or two strings.'
						: 'This operator requires numeric operands.',
				);
			const a = this.num(this.typed(n.left)),
				b = this.num(this.typed(n.right));
			if (op === K.AsteriskAsteriskToken) return this.temporary(this.power(a, b), NUMBER);
			return this.temporary(`(${a} ${arithmetic ?? comparison} ${b})`, comparison ? BOOL : NUMBER);
		}
		if (op === K.EqualsEqualsEqualsToken || op === K.ExclamationEqualsEqualsToken) {
			if (!both(SCALAR)) return this.fail(n, 'Strict comparisons support scalar values only.');
			const test = this.strictEqual(this.typed(n.left).code, this.typed(n.right).code);
			return this.temporary(op === K.ExclamationEqualsEqualsToken ? `(!${test})` : test, BOOL);
		}
		if (op === K.AmpersandAmpersandToken || op === K.BarBarToken) {
			const rt = this.typeAt(n);
			const left = this.typed(n.left);
			const name = this.temp('l');
			const kept = this.coerce(this.variable(name, left.rt, left.str), rt);
			const right = this.emitAs(n.right, rt);
			const [yes, no] = op === K.AmpersandAmpersandToken ? [right, kept] : [kept, right];
			return this.temporary(this.logical(left, name, yes, no, rt), rt);
		}
		if (op === K.QuestionQuestionToken) {
			const rt = this.typeAt(n);
			const left = this.typed(n.left);
			if (left.rt.k === 'unit') return this.temporary(this.emitAs(n.right, rt), rt);
			// A JSON null (from `any`/`unknown`) is nullish too, as on the PHP target.
			if (!isOption(left.rt) && left.rt.k !== 'json')
				return this.temporary(this.coerce(left, rt), rt);
			const name = this.temp('v');
			const held = isOption(left.rt)
				? this.variable(`(*${name})`, left.rt.of)
				: this.variable(name, left.rt);
			const kept = this.coerce(held, rt);
			return this.temporary(this.coalesce(left, name, kept, this.emitAs(n.right, rt), rt), rt);
		}
		return this.fail(n, 'Unsupported binary operator.');
	}
}

const ARITHMETIC: Partial<Record<ts.SyntaxKind, string>> = {
	[ts.SyntaxKind.PlusToken]: '+',
	[ts.SyntaxKind.MinusToken]: '-',
	[ts.SyntaxKind.AsteriskToken]: '*',
	[ts.SyntaxKind.SlashToken]: '/',
};
const COMPARISON: Partial<Record<ts.SyntaxKind, string>> = {
	[ts.SyntaxKind.LessThanToken]: '<',
	[ts.SyntaxKind.GreaterThanToken]: '>',
	[ts.SyntaxKind.LessThanEqualsToken]: '<=',
	[ts.SyntaxKind.GreaterThanEqualsToken]: '>=',
};
const SCALAR =
	ts.TypeFlags.StringLike |
	ts.TypeFlags.NumberLike |
	ts.TypeFlags.BooleanLike |
	ts.TypeFlags.Null |
	ts.TypeFlags.Undefined;
