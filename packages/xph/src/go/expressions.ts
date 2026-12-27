import type { Expressions } from '../expressions.js';
import type * as ts from '../ts.js';
import { TypedExpressions, type TypedValue, type UnionArm } from '../typed/expressions.js';
import { isOption, option, sameType, type RT } from '../value-types.js';
import { GoTypes, goNumber, goString } from './types.js';

/** The compiling component's name in generated code; emission replaces it with its token. */
export const SELF = '__xph_self__';

type Variant = ReturnType<GoTypes['unionVariants']>[number];

/** A Go expression building `value` as an `xph.Data`, for build-time values. */
export function dataLiteral(value: unknown): string {
	if (value === null || value === undefined) return 'nil';
	if (typeof value === 'boolean') return String(value);
	if (typeof value === 'number') return goNumber(value);
	if (typeof value === 'string') return goString(value);
	if (Array.isArray(value)) return `[]xph.Data{${value.map(dataLiteral).join(', ')}}`;
	return `xph.Map[xph.Data]{${Object.entries(value as object)
		.map(([key, item]) => `{Key: ${goString(key)}, Value: ${dataLiteral(item)}}`)
		.join(', ')}}`;
}

/**
 * Template expressions as Go: string literal unions are string types and optional values are
 * pointers. Scalar operations go through the runtime, which reproduces JavaScript semantics. Go
 * has no conditional expression, so branching values are immediately invoked function literals,
 * which keep branches lazy. A failure inside an expression panics with `xph.Fail`; the component
 * reports it.
 */
export class GoExpressions extends TypedExpressions<TypedValue, GoTypes> {
	readonly types: GoTypes;
	/** Emitted code of Go type `string`, which output passes to Out's string methods unboxed. */
	readonly stringValues = new Set<string>();
	protected readonly nullCode = 'xph.Null{}';
	protected readonly undefinedCode = 'xph.Undefined{}';

	constructor(...args: ConstructorParameters<typeof Expressions>) {
		super(...args);
		this.types = new GoTypes(SELF);
	}

	override emit(n: ts.Expression): string {
		const emitted = this.typed(n);
		if (emitted.rt.k === 'string') this.stringValues.add(emitted.code);
		return emitted.code;
	}

	/** `func() T { …body… }()`: a value computed by statements. */
	private iife(rt: RT, body: string): string {
		return `func() ${this.types.code(rt)} { ${body} }()`;
	}

	protected temporary(code: string, rt: RT) {
		return { code, rt };
	}
	protected variable(code: string, rt: RT, str?: boolean) {
		return { code, rt, str };
	}
	protected referenced(name: string) {
		return name;
	}
	protected part(_whole: TypedValue, code: string, rt: RT) {
		return { code, rt };
	}
	protected text(value: string) {
		return goString(value);
	}
	protected stringValue(value: string) {
		return goString(value);
	}
	protected number(value: number) {
		return goNumber(value);
	}
	protected absent(rt: RT) {
		if (rt.k === 'option' || rt.k === 'json') return 'nil';
		if (rt.k === 'unit') return 'xph.Null{}';
	}
	protected some(value: string, of: RT) {
		return `xph.Ptr[${this.types.code(of)}](${value})`;
	}
	protected enumValue(rt: Extract<RT, { k: 'enum' }>, value: string) {
		return rt.values.includes(value) ? `${this.types.code(rt)}(${goString(value)})` : undefined;
	}
	protected scalarValue(value: unknown) {
		return `xph.Scalar(${typeof value === 'string' ? goString(value) : typeof value === 'number' ? goNumber(value) : String(!!value)})`;
	}
	protected dataValue(value: unknown) {
		return dataLiteral(value);
	}
	protected unionValue(rt: RT, value: unknown) {
		return `xph.Cast[${this.types.code(rt)}](${dataLiteral(value)})`;
	}
	protected listLiteral(of: RT, items: string[]) {
		return `[]${this.types.code(of)}{${items.join(', ')}}`;
	}
	protected mapLiteral(of: RT, entries: [string, string][]) {
		return `xph.Map[${this.types.code(of)}]{${entries
			.map(([key, value]) => `{Key: ${goString(key)}, Value: ${value}}`)
			.join(', ')}}`;
	}
	structLiteral(type: string, entries: string[]) {
		return `${type}{${entries.join(', ')}}`;
	}
	/** Fields that a literal leaves out have their zero values. */
	protected missing() {
		return undefined;
	}

	coerce(e: TypedValue, target: RT): string {
		const t = this.types;
		if (e.str) {
			if (target.k === 'string') return e.code;
			if (target.k === 'option') return this.some(this.coerce(e, target.of), target.of);
			if (target.k === 'scalar') return `xph.Scalar(${e.code})`;
			if (target.k === 'json') return `xph.Data(${e.code})`;
			if (target.k === 'enum') return `${t.code(target)}(${e.code})`;
			return `xph.Cast[${t.code(target)}](${e.code})`;
		}
		if (e.rt.k === 'unit') {
			const absent = this.absent(target);
			if (absent) return absent;
		}
		if (sameType(e.rt, target)) return e.code;
		if (target.k === 'option') {
			if (isOption(e.rt)) return `xph.Cast[${t.code(target)}](${e.code})`;
			return this.some(this.coerce(e, target.of), target.of);
		}
		if (isOption(e.rt)) return this.coerce(this.narrowed(e), target);
		switch (target.k) {
			case 'string':
				return e.rt.k === 'enum' ? `string(${e.code})` : this.string(e.code);
			case 'number':
				return `xph.Num(${e.code})`;
			case 'bool':
				return `xph.Bool(${e.code})`;
			case 'scalar':
				return `xph.DefinedScalar(${e.code})`;
			case 'json':
				return `xph.ToData(${e.code})`;
			case 'unit':
				return 'xph.Null{}';
			case 'union': {
				const variant = this.sameVariant(target, e.rt);
				if (variant) return this.inVariant(target, variant, e.code);
			}
		}
		return `xph.Cast[${t.code(target)}](${e.code})`;
	}
	narrowed(e: TypedValue): TypedValue {
		return isOption(e.rt) ? { code: `xph.Narrow(${e.code})`, rt: e.rt.of } : e;
	}

	protected truthy(code: string) {
		return `xph.Truthy(${code})`;
	}
	protected num(e: TypedValue) {
		return e.rt.k === 'number' ? e.code : `xph.Num(${e.code})`;
	}
	protected string(code: string) {
		return `xph.String(${code})`;
	}
	protected concat(a: string, b: string) {
		return `xph.Concat(${a}, ${b})`;
	}
	protected power(a: string, b: string) {
		return `xph.Pow(${a}, ${b})`;
	}
	protected strictEqual(a: string, b: string) {
		return `xph.StrictEqual(${a}, ${b})`;
	}
	protected styled(code: string) {
		return `xph.Style(${code})`;
	}
	protected length(list: string) {
		return `xph.Len(${list})`;
	}
	protected item(list: string, index: string) {
		return `xph.At(${list}, ${index})`;
	}
	protected entry(map: string, key: string) {
		return `xph.Get(${map}, ${key})`;
	}
	protected mapped(
		list: TypedValue,
		item: string,
		index: string | undefined,
		body: string,
		of: RT,
	) {
		const [items, result, i] = [this.temp('items'), this.temp('list'), this.temp('i')];
		const head = index
			? `for ${i}, ${item} := range ${items} { _ = ${item}; ${index} := float64(${i}); _ = ${index}; `
			: `for _, ${item} := range ${items} { _ = ${item}; `;
		return this.iife(
			{ k: 'vec', of },
			`${items} := ${list.code}; ${result} := make([]${this.types.code(of)}, 0, len(${items})); ${head}${result} = append(${result}, ${body}) }; return ${result}`,
		);
	}
	protected key(code: string) {
		return `xph.Key(${code})`;
	}
	protected lookup(struct: string, key: string, rt: RT) {
		return `xph.Lookup[${this.types.code(rt)}](${struct}, ${key})`;
	}
	protected dataMember(data: TypedValue, name: string): TypedValue {
		return { code: this.dataItem(data.code, goString(name)), rt: { k: 'json' } };
	}
	protected dataItem(data: string, key: string) {
		return `xph.DataAt(${data}, ${key})`;
	}

	protected choose(rt: RT, test: string, yes: string, no: string) {
		return this.iife(rt, `if ${test} { return ${yes} }; return ${no}`);
	}
	protected chain(base: TypedValue, access: (value: TypedValue) => TypedValue): TypedValue {
		const name = this.temp('v');
		const inner = access({ code: `(*${name})`, rt: (base.rt as Extract<RT, { k: 'option' }>).of });
		const rt = option(inner.rt);
		const some =
			isOption(inner.rt) || inner.rt.k === 'unit'
				? this.coerce(inner, rt)
				: this.some(this.coerce(inner, inner.rt), inner.rt);
		return { code: this.present(base, name, some, 'nil', rt), rt };
	}
	/** `some` if the pointer or data that `value` gives, as `name`, is not nil; or else `none`. */
	private present(value: TypedValue, name: string, some: string, none: string, rt: RT) {
		return this.iife(
			rt,
			`if ${name} := ${value.code}; ${name} != nil { return ${some} }; return ${none}`,
		);
	}
	protected logical(left: TypedValue, name: string, yes: string, no: string, rt: RT) {
		const test = left.rt.k === 'bool' ? name : this.truthy(name);
		return this.iife(rt, `${name} := ${left.code}; if ${test} { return ${yes} }; return ${no}`);
	}
	protected coalesce(left: TypedValue, name: string, kept: string, right: string, rt: RT) {
		return this.present(left, name, kept, right, rt);
	}

	protected match(
		base: TypedValue,
		name: string,
		arms: UnionArm<TypedValue, Variant>[],
		rt: RT,
		_union: RT,
		property: string,
	) {
		const cases = arms
			.map(
				({ variant, result }) =>
					`case ${name}.${variant.ident} != nil: return ${this.coerce(result, rt)}`,
			)
			.join('; ');
		return this.iife(
			rt,
			`${name} := ${base.code}; switch { ${cases} }; panic(xph.NewError(${goString(`Property ${property} is not set on this value`)}))`,
		);
	}
	protected inVariant(union: RT, variant: Variant, code: string) {
		return `${this.types.code(union)}{${variant.ident}: ${this.some(code, variant.rt)}}`;
	}
	protected payload(name: string, variant: Variant) {
		return { code: `(*${name}.${variant.ident})`, rt: variant.rt };
	}
	protected payloadLength(payload: TypedValue) {
		return this.length(payload.code);
	}

	protected slotString(name: TypedValue, args: string | string[] | undefined) {
		const list = Array.isArray(args)
			? `[]xph.Data{${args.map((code) => `xph.ToData(${code})`).join(', ')}}`
			: args === undefined
				? 'nil'
				: `xph.Args(${args})`;
		return `out.SlotString(slots, ${name.rt.k === 'string' ? name.code : this.string(name.code)}, ${list})`;
	}
	protected serverCall(server: string, method: string, args: string[]) {
		return `${server}.${method}(${args.join(', ')})`;
	}

	protected staticBase(identifier: string) {
		return `xph${SELF}_${identifier.replace(/[^A-Za-z0-9_]/g, '_')}`;
	}
	protected staticDeclaration(name: string, _rt: RT, value: () => string) {
		return `var ${name} = ${value()}`;
	}
}
