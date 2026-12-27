import * as ts from '../ts.js';
import { TypedExpressions, type TypedValue, type UnionArm } from '../typed/expressions.js';
import { isOption, option, sameType, type RT } from '../value-types.js';
import { dataLiteral } from './data.js';
import { byValue, RustTypes, rustNumber, rustString } from './types.js';

/** A Rust expression and the Rust type of its value. */
export interface Emitted extends TypedValue {
	/** An lvalue that can be borrowed or cloned; otherwise an owned temporary. */
	place: boolean;
	/** A place inside a temporary, which ends with its statement or block. */
	temporary?: boolean;
}

type Variant = ReturnType<RustTypes['unionVariants']>[number];

const COPY = new Set(['number', 'bool', 'unit']);

/**
 * Template expressions as Rust: string literal unions are enums and nullable values are
 * `Option`s. Scalar operations go through `xph::Value`, which reproduces JavaScript semantics
 * for any scalar representation. Values that props hold are cloned where they are needed owned.
 */
export class RustExpressions extends TypedExpressions<Emitted, RustTypes> {
	readonly types = new RustTypes();
	protected readonly nullCode = '::xph::Null';
	protected readonly undefinedCode = '::xph::Undefined';

	/** Rust has no literals for numbers that are not finite. */
	protected override folds(value: unknown) {
		return super.folds(value) && (typeof value !== 'number' || Number.isFinite(value));
	}

	protected temporary(code: string, rt: RT): Emitted {
		return { code, rt, place: false };
	}
	protected variable(code: string, rt: RT): Emitted {
		return { code, rt, place: true };
	}
	protected referenced(name: string) {
		return `(*${name})`;
	}
	protected part({ place, temporary }: Emitted, code: string, rt: RT): Emitted {
		return { code, rt, place, temporary };
	}
	protected text(value: string) {
		return rustString(value);
	}
	protected stringValue(value: string) {
		return `String::from(${rustString(value)})`;
	}
	protected number(value: number) {
		return rustNumber(value);
	}
	protected absent(rt: RT) {
		if (rt.k === 'option') return 'None';
		if (rt.k === 'unit') return '()';
		if (rt.k === 'json') return '::xph::Data::Null';
	}
	protected some(value: string) {
		return `Some(${value})`;
	}
	protected enumValue(rt: Extract<RT, { k: 'enum' }>, value: string) {
		return this.types.variant(rt, value);
	}
	protected scalarValue(value: unknown) {
		return typeof value === 'string'
			? `::xph::Scalar::Str(${this.stringValue(value)})`
			: typeof value === 'number'
				? `::xph::Scalar::Num(${rustNumber(value)})`
				: `::xph::Scalar::Bool(${!!value})`;
	}
	protected dataValue(value: unknown) {
		return dataLiteral(value);
	}
	protected unionValue(rt: RT, value: unknown) {
		return `<${this.types.code(rt)} as ::xph::FromData>::from_data(${dataLiteral(value)}).expect("a build-time value")`;
	}
	protected listLiteral(_of: RT, items: string[]) {
		return `vec![${items.join(', ')}]`;
	}
	protected override arrayLiteral(n: ts.ArrayLiteralExpression, rt: Extract<RT, { k: 'vec' }>) {
		// Rust cannot infer the item type of an empty `vec![]` everywhere.
		if (!n.elements.length) return `Vec::<${this.types.code(rt.of)}>::new()`;
		return super.arrayLiteral(n, rt);
	}
	protected mapLiteral(_of: RT, entries: [string, string][]) {
		return `::xph::IndexMap::from([${entries
			.map(([key, value]) => `(${this.stringValue(key)}, ${value})`)
			.join(', ')}])`;
	}
	structLiteral(type: string, entries: string[]) {
		return `${type} { ${entries.join(', ')} }`;
	}
	protected missing(rt: RT) {
		return rt.k === 'option' ? 'None' : 'Default::default()';
	}

	/** Emit an argument of a Server method, which borrows what `byValue` types don't copy. */
	protected override argument(n: ts.Expression, target: RT): string {
		if (byValue(target)) return this.emitAs(n, target);
		const { borrowed, owned } = this.reference(n, target);
		if (borrowed) return borrowed;
		// A temporary, which lives until the call returns.
		if (target.k !== 'option') return `&(${owned})`;
		return `(${owned}).${['string', 'vec'].includes(target.of.k) ? 'as_deref' : 'as_ref'}()`;
	}

	/**
	 * A value as `emitAs` gives it, and a reference to it if it is stored already: in a
	 * `temporary`, or somewhere that outlives the call.
	 */
	private reference(
		n: ts.Expression,
		target: RT,
	): { borrowed?: string; temporary?: boolean; owned: string } {
		if (ts.isParenthesizedExpression(n)) return this.reference(n.expression, target);
		if (ts.isConditionalExpression(n) && !this.isConstant(n)) {
			const test = this.condition(n.condition);
			const yes = this.reference(n.whenTrue, target);
			const no = this.reference(n.whenFalse, target);
			const either = (a: string, b: string) => `(if ${test} { ${a} } else { ${b} })`;
			return {
				// A branch's temporaries end with it, so its value has to outlive them.
				borrowed:
					!yes.temporary && !no.temporary && yes.borrowed && no.borrowed
						? either(yes.borrowed, no.borrowed)
						: undefined,
				owned: either(yes.owned, no.owned),
			};
		}
		if (ts.isArrayLiteralExpression(n) || ts.isObjectLiteralExpression(n) || this.mapCall(n))
			return { owned: this.emitAs(n, target) };
		const e = this.typed(n);
		return {
			borrowed: this.borrow(e, target),
			temporary: e.temporary,
			owned: this.coerce(e, target),
		};
	}

	/** A reference to a stored value of the target type; undefined when it has to be converted. */
	private borrow(e: Emitted, target: RT): string | undefined {
		if (target.k === 'option') {
			if (e.rt.k === 'unit') return 'None';
			if (!isOption(e.rt)) {
				const some = this.borrow(e, target.of);
				return some && `Some(${some})`;
			}
			if (!e.place || !sameType(e.rt, target)) return;
			return `${e.code}.${['string', 'vec'].includes(target.of.k) ? 'as_deref' : 'as_ref'}()`;
		}
		if (e.str) return target.k === 'string' ? e.code : undefined;
		if (!e.place) return;
		if (isOption(e.rt)) return this.borrow(this.narrowed(e), target);
		if (target.k === 'string' && e.rt.k === 'enum') return `${e.code}.as_str()`;
		if (!sameType(e.rt, target)) return;
		if (target.k === 'string') return `${e.code}.as_str()`;
		if (target.k === 'vec') return `${e.code}.as_slice()`;
		return `&${e.code}`;
	}

	/** An owned value of an expression's own type. */
	owned(e: Emitted): string {
		if (e.str) return `String::from(${e.code})`;
		if (!e.place || COPY.has(e.rt.k)) return e.code;
		return `${e.code}.clone()`;
	}

	/** A value that can be borrowed: places are borrowed in place, temporaries are kept. */
	borrowable(e: Emitted): string {
		return e.place ? `&(${e.code})` : e.code;
	}

	/** Convert a value to another Rust type that TypeScript proved compatible. */
	coerce(e: Emitted, target: RT): string {
		const t = this.types;
		if (e.str) {
			const text = e.code;
			if (target.k === 'string') return this.owned(e);
			if (target.k === 'option') return `Some(${this.coerce(e, target.of)})`;
			if (target.k === 'scalar') return `::xph::Scalar::from(${text})`;
			if (target.k === 'json') return `::xph::Data::from(${text})`;
			if (target.k === 'enum' && !text.startsWith('(if ')) {
				const variant = t.variant(target, JSON.parse(text));
				if (variant) return variant;
			}
			return `::xph::cast::<${t.code(target)}>(${text})?`;
		}
		if (e.rt.k === 'unit') {
			const absent = this.absent(target);
			if (absent) return absent;
		}
		if (sameType(e.rt, target)) return this.owned(e);
		if (target.k === 'option') {
			if (isOption(e.rt)) return `::xph::cast::<${t.code(target)}>(${this.borrowable(e)})?`;
			return `Some(${this.coerce(e, target.of)})`;
		}
		if (isOption(e.rt)) return this.coerce(this.narrowed(e), target);
		switch (target.k) {
			case 'string':
				return e.rt.k === 'enum' ? `${e.code}.as_str().to_owned()` : this.string(e.code);
			case 'number':
				return `::xph::num(&(${e.code}))`;
			case 'bool':
				return `::xph::boolean(&(${e.code}))`;
			case 'scalar':
				return `::xph::defined_scalar(&(${e.code}))?`;
			case 'json':
				return `::xph::to_data(&(${e.code}))`;
			case 'unit':
				return '()';
			case 'union': {
				const variant = this.sameVariant(target, e.rt);
				if (variant) return this.inVariant(target, variant, this.owned(e));
			}
		}
		return `::xph::cast::<${t.code(target)}>(&(${e.code}))?`;
	}

	/** The present value of an Option that TypeScript narrowed. */
	narrowed(e: Emitted): Emitted {
		if (!isOption(e.rt)) return e;
		return {
			code: `(*::xph::narrow(&(${e.code}))?)`,
			rt: e.rt.of,
			place: true,
			temporary: !e.place || e.temporary,
		};
	}

	protected truthy(code: string) {
		return `::xph::truthy(&(${code}))`;
	}
	protected num(e: Emitted) {
		return e.rt.k === 'number' ? `(${e.code})` : `::xph::num(&(${e.code}))`;
	}
	protected string(code: string) {
		return `::xph::string(&(${code}))`;
	}
	protected concat(a: string, b: string) {
		return `::xph::concat(&(${a}), &(${b}))`;
	}
	protected power(a: string, b: string) {
		return `::xph::pow(${a}, ${b})`;
	}
	protected strictEqual(a: string, b: string) {
		return `::xph::strict_equal(&(${a}), &(${b}))`;
	}
	protected styled(code: string) {
		return `::xph::style(&(${code}))?`;
	}
	protected length(list: string) {
		return `::xph::len(&(${list}))`;
	}
	protected item(list: string, index: string) {
		return `::xph::at(&(${list}), ${index}).cloned()`;
	}
	protected entry(map: string, key: string) {
		return `${map}.get(${key}).cloned()`;
	}
	/** A loop, as closures cannot fail with `?` or await. `match` keeps a temporary list alive. */
	protected mapped(list: Emitted, item: string, index: string | undefined, body: string, of: RT) {
		const [items, result, i] = [this.temp('items'), this.temp('list'), this.temp('i')];
		const head = index
			? `for (${i}, ${item}) in ${items}.iter().enumerate() { let ${index} = ${i} as f64; `
			: `for ${item} in ${items}.iter() { `;
		return `(match &(${list.code}) { ${items} => { let mut ${result} = Vec::<${this.types.code(of)}>::with_capacity(${items}.len()); ${head}${result}.push(${body}); } ${result} } })`;
	}
	protected key(code: string) {
		return `&::xph::key(&(${code}))`;
	}
	protected lookup(struct: string, key: string, rt: RT) {
		return `::xph::lookup::<${this.types.code(rt)}>(&(${struct}), ${key})?`;
	}
	protected dataMember(data: Emitted, name: string) {
		return this.part(data, `${data.code}[${rustString(name)}]`, { k: 'json' });
	}
	protected dataItem(data: string, key: string) {
		return `::xph::data_at(&(${data}), &(${key}))`;
	}

	protected choose(_rt: RT, test: string, yes: string, no: string) {
		return `(if ${test} { ${yes} } else { ${no} })`;
	}
	protected override conditional(n: ts.ConditionalExpression): Emitted {
		const literal = (e: ts.Expression): boolean =>
			ts.isParenthesizedExpression(e)
				? literal(e.expression)
				: ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e);
		const rt = this.typeAt(n);
		if (rt.k !== 'string' || !literal(n.whenTrue) || !literal(n.whenFalse))
			return super.conditional(n);
		// Choosing between literals needs no allocation; uses convert it like a literal.
		const [yes, no] = [n.whenTrue, n.whenFalse].map((e) => this.typed(e).code);
		return {
			...this.temporary(this.choose(rt, this.condition(n.condition), yes, no), rt),
			str: true,
		};
	}
	protected chain(base: Emitted, access: (value: Emitted) => Emitted): Emitted {
		const name = this.temp('v');
		const inner = access(this.variable(`(*${name})`, (base.rt as Extract<RT, { k: 'option' }>).of));
		const some = isOption(inner.rt) ? this.owned(inner) : `Some(${this.owned(inner)})`;
		return this.temporary(this.matchOption(base, name, some, 'None'), option(inner.rt));
	}
	/** `some` with a reference to what an `Option` holds as `name`, or else `none`. */
	private matchOption(value: Emitted, name: string, some: string, none: string) {
		return `(match &(${value.code}) { Some(${name}) => ${some}, None => ${none} })`;
	}
	protected logical(left: Emitted, name: string, yes: string, no: string) {
		return `({ let ${name} = ${this.owned(left)}; if ::xph::truthy(&${name}) { ${yes} } else { ${no} } })`;
	}
	protected coalesce(left: Emitted, name: string, kept: string, right: string) {
		if (isOption(left.rt)) return this.matchOption(left, name, kept, right);
		return `({ let ${name} = ${this.owned(left)}; if ${name}.is_null() { ${right} } else { ${kept} } })`;
	}

	protected match(
		base: Emitted,
		name: string,
		arms: UnionArm<Emitted, Variant>[],
		rt: RT,
		union: Extract<RT, { k: 'union' }>,
		property: string,
	) {
		const cases = arms.map(
			({ variant, result, tag }) =>
				`${variant.path}(${tag === undefined ? name : '_'}) => ${this.coerce(result, rt)}`,
		);
		if (arms.length < union.variants.length)
			cases.push(
				`_ => return Err(::xph::Error::new(${rustString(`Property ${property} is not set on this value`)}))`,
			);
		return `(match &(${base.code}) { ${cases.join(', ')} })`;
	}
	protected inVariant(_union: RT, variant: Variant, code: string) {
		return `${variant.path}(${code})`;
	}
	protected payload(name: string, variant: Variant) {
		return this.variable(`(*${name})`, variant.rt);
	}
	protected payloadLength(payload: Emitted) {
		return this.length(payload.code);
	}

	protected slotString(name: Emitted, args: string | string[] | undefined) {
		const list = Array.isArray(args)
			? `vec![${args.map((code) => `::xph::to_data(&(${code}))`).join(', ')}]`
			: args === undefined
				? 'vec![]'
				: `::xph::args(&(${args}))?`;
		return `slots.render_to_string(&${this.string(name.code)}, ${list}).await?`;
	}
	protected serverCall(server: string, method: string, args: string[]) {
		return `(${server}.${method})(${args.join(', ')})`;
	}

	protected staticBase(identifier: string) {
		return `__XPH_${identifier.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()}`;
	}
	protected staticDeclaration(name: string, rt: RT, value: () => string) {
		return `static ${name}: ::std::sync::LazyLock<${this.types.code(rt)}> = ::std::sync::LazyLock::new(|| ${value()});`;
	}
}
