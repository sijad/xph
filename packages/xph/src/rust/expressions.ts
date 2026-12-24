import { basename } from 'node:path';
import * as ts from '../ts.js';
import { Expressions, ReportedError, type ExpressionInput } from '../expressions.js';
import type { SharedExpressionPrograms } from '../typescript-host.js';
import type { Mapping } from '../types.js';
import { dataLiteral } from './data.js';
import {
	byValue,
	RustTypes,
	UnsupportedType,
	isOption,
	option,
	pascal,
	rustNumber,
	rustString,
	sameType,
	structOf,
	typeOf,
	fieldIdents,
	unionType,
	unwrap,
	type RT,
} from './types.js';

/** A Rust expression and the Rust type of its value. */
export interface Emitted {
	code: string;
	rt: RT;
	/** An lvalue that can be borrowed or cloned; otherwise an owned temporary. */
	place: boolean;
	/** A place inside a temporary, which ends with its statement or block. */
	temporary?: boolean;
	/** A `&'static str` literal, converted to the type it is used as. */
	str?: boolean;
}

const COPY = new Set(['number', 'bool', 'unit']);
const markupKinds = (n: ts.Node) =>
	ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);

/**
 * Template expressions as Rust. TypeScript has checked every expression, so emission follows
 * the Rust types of the values: props are fields of the generated `Props` struct, string
 * literal unions are enums and nullable values are `Option`s. Scalar operations go through
 * `xph::Value`, which reproduces JavaScript semantics for any scalar representation.
 */
export class RustExpressions extends Expressions {
	readonly types = new RustTypes();
	/** Hoisted composite constants: name → `static` declaration. */
	readonly statics = new Map<string, string>();
	/** Constant identifier to its static's name; distinct identifiers get distinct statics. */
	private readonly staticNames = new Map<string, string>();
	readonly hint: string;
	private counter = 0;
	private propsType?: Extract<RT, { k: 'local' }>;
	private serverType?: Extract<RT, { k: 'local' }>;

	constructor(
		prefix: string,
		inputs: ExpressionInput[],
		filename: string,
		prefixMappings: Mapping[] = [],
		serverMethods = new Set<string>(),
		shared?: SharedExpressionPrograms,
	) {
		super(prefix, inputs, filename, prefixMappings, serverMethods, shared);
		this.hint = pascal(basename(filename).replace(/\.xph$/, '')) || 'Component';
	}

	/** The component's `Props` struct, from the checker so declared type names are kept. */
	get props(): Extract<RT, { k: 'local' }> {
		return (this.propsType ??= this.local('Props', 'props'));
	}
	get server(): Extract<RT, { k: 'local' }> {
		return (this.serverType ??= this.local('Server', 'server'));
	}
	private local(name: 'Props' | 'Server', binding: string): Extract<RT, { k: 'local' }> {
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
			? typeOf(this.checker, this.checker.getTypeAtLocation(declaration.name), hint, {
					location: declaration,
				})
			: undefined;
		if (rt && rt.k !== 'struct') throw new UnsupportedType(`${name} must be an object type.`);
		return { k: 'local', name, of: rt ?? { k: 'struct', fields: [], hint: name } };
	}

	/** A Rust type for a TypeScript type at a node, reporting unsupported types there. */
	typeAt(node: ts.Node, widen = true, type = this.checker.getTypeAtLocation(node)): RT {
		try {
			return typeOf(this.checker, type, this.hint, { widen, location: node });
		} catch (e) {
			if (e instanceof UnsupportedType) return this.fail(node, e.message);
			throw e;
		}
	}

	/** `__XPH_<NAME>`, with a numeric suffix when another constant already took that name. */
	private staticName(identifier: string): string {
		const known = this.staticNames.get(identifier);
		if (known) return known;
		const base = `__XPH_${identifier.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()}`;
		const taken = new Set(this.staticNames.values());
		let name = base;
		for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
		this.staticNames.set(identifier, name);
		return name;
	}

	private temp(name: string) {
		return `__xph_${name}${this.counter++}`;
	}

	override emit(n: ts.Expression): string {
		return this.typed(n).code;
	}

	/** Emit with constant folding: known scalars become literals that emission can inline. */
	typed(n: ts.Expression): Emitted {
		const emitted = this.raw(n);
		if (!this.foldConstants) return emitted;
		const constant = this.staticValue(n);
		if (!constant) return emitted;
		const value = constant.value;
		if (typeof value === 'number' && !Number.isFinite(value)) return emitted;
		if (typeof value === 'object' && value !== null) return emitted;
		const literal = this.literal(value);
		this.staticValues.set(literal.code, constant);
		return literal;
	}

	/** A scalar literal, typed by its value. */
	literal(value: unknown): Emitted {
		if (typeof value === 'string')
			return { code: rustString(value), rt: { k: 'string' }, place: false, str: true };
		if (typeof value === 'number')
			return { code: rustNumber(value), rt: { k: 'number' }, place: false };
		if (typeof value === 'boolean') return { code: String(value), rt: { k: 'bool' }, place: false };
		return {
			code: value === null ? '::xph::Null' : '::xph::Undefined',
			rt: { k: 'unit' },
			place: false,
		};
	}

	override condition(node: ts.Expression): string {
		const e = this.typed(node);
		const test = e.rt.k === 'bool' ? e.code : `::xph::truthy(&(${e.code}))`;
		const constant = this.staticValue(node);
		if (constant && this.foldConstants) this.staticValues.set(test, { value: !!constant.value });
		return test;
	}

	override style(node: ts.Expression): string {
		this.styleType(this.checker.getTypeAtLocation(node), node);
		if (this.is(node, ts.TypeFlags.StringLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined))
			return this.emit(node);
		return `::xph::style(&(${this.typed(node).code}))?`;
	}

	/** Emit a value converted to the Rust type it is assigned to, such as a child's prop. */
	emitAs(n: ts.Expression, target: RT): string {
		if (ts.isParenthesizedExpression(n)) return this.emitAs(n.expression, target);
		if (ts.isConditionalExpression(n) && !this.constantNode(n))
			return `(if ${this.condition(n.condition)} { ${this.emitAs(n.whenTrue, target)} } else { ${this.emitAs(n.whenFalse, target)} })`;
		if (ts.isArrayLiteralExpression(n) && target.k === 'vec') return this.arrayLiteral(n, target);
		if (ts.isObjectLiteralExpression(n) && structOf(target)) return this.objectLiteral(n, target);
		return this.coerce(this.typed(n), target);
	}

	/** Emit an argument of a Server method, which borrows what `byValue` types don't copy. */
	private argument(n: ts.Expression, target: RT): string {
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
		if (ts.isConditionalExpression(n) && !this.constantNode(n)) {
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
		if (ts.isArrayLiteralExpression(n) || ts.isObjectLiteralExpression(n))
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

	private constantNode(n: ts.Expression) {
		return this.foldConstants && !!this.staticValue(n);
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
			if (target.k === 'string') return `String::from(${text})`;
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
			if (target.k === 'option') return 'None';
			if (target.k === 'unit') return '()';
			if (target.k === 'json') return '::xph::Data::Null';
		}
		if (sameType(e.rt, target)) return this.owned(e);
		if (target.k === 'option') {
			if (isOption(e.rt)) return `::xph::cast::<${t.code(target)}>(${this.borrowable(e)})?`;
			return `Some(${this.coerce(e, target.of)})`;
		}
		if (isOption(e.rt)) return this.coerce(this.narrowed(e), target);
		switch (target.k) {
			case 'string':
				return e.rt.k === 'enum' ? `${e.code}.as_str().to_owned()` : `::xph::string(&(${e.code}))`;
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

	/** An `f64` for an arithmetic operand. */
	private num(e: Emitted): string {
		return e.rt.k === 'number' ? `(${e.code})` : `::xph::num(&(${e.code}))`;
	}

	/**
	 * Apply an access to a value: an optional chain maps over an Option, a narrowed Option is
	 * unwrapped, and anything else is accessed directly.
	 */
	private access(base: Emitted, optional: boolean, op: (value: Emitted) => Emitted): Emitted {
		if (!isOption(base.rt)) return op(base);
		if (!optional) return op(this.narrowed(base));
		const name = this.temp('v');
		const inner = op({ code: `(*${name})`, rt: base.rt.of, place: true });
		const some = isOption(inner.rt) ? this.owned(inner) : `Some(${this.owned(inner)})`;
		return {
			code: `(match &(${base.code}) { Some(${name}) => ${some}, None => None })`,
			rt: option(inner.rt),
			place: false,
		};
	}

	private member(base: Emitted, name: string, n: ts.Node): Emitted {
		const struct = structOf(base.rt);
		if (struct) {
			const index = struct.fields.findIndex((f) => f.json === name);
			const extra = this.types.extra(struct);
			if (index < 0 && extra)
				return {
					code: `${base.code}.${extra.rust}.get(${rustString(name)}).cloned()`,
					rt: option(extra.rt),
					place: false,
				};
			if (index < 0) return this.fail(n, `Unknown property ${name}.`);
			const field = struct.fields[index];
			return {
				code: `${base.code}.${fieldIdents(struct.fields)[index]}`,
				rt: field.optional ? option(field.rt) : field.rt,
				place: base.place,
				temporary: base.temporary,
			};
		}
		if (base.rt.k === 'map')
			return {
				code: `${base.code}.get(${rustString(name)}).cloned()`,
				rt: option(base.rt.of),
				place: false,
			};
		if (base.rt.k === 'json')
			return {
				code: `${base.code}[${rustString(name)}]`,
				rt: { k: 'json' },
				place: base.place,
				temporary: base.temporary,
			};
		if (base.rt.k === 'union') return this.unionMember(base, base.rt, name, n);
		return this.fail(n, 'Unsupported property access.');
	}

	/**
	 * A property of a union value: a match over the variants that have it. TypeScript allows
	 * reading a property that only some variants have after narrowing the value, such as
	 * `block.kind === 'image' && block.src`, so the other variants are unreachable and fail.
	 */
	private unionMember(
		base: Emitted,
		rt: Extract<RT, { k: 'union' }>,
		name: string,
		n: ts.Node,
	): Emitted {
		const value = this.temp('u');
		const arms: { path: string; result: Emitted }[] = [];
		for (const variant of this.types.unionVariants(rt)) {
			if (rt.tag === name && variant.tag !== undefined) {
				arms.push({ path: `${variant.path}(_)`, result: this.literal(variant.tag) });
				continue;
			}
			const payload: Emitted = { code: `(*${value})`, rt: variant.rt, place: true };
			const struct = structOf(variant.rt);
			if (struct?.fields.some((f) => f.json === name) || struct?.extra)
				arms.push({ path: `${variant.path}(${value})`, result: this.member(payload, name, n) });
			else if (variant.rt.k === 'vec' && name === 'length')
				arms.push({
					path: `${variant.path}(${value})`,
					result: { code: `::xph::len(&${value})`, rt: { k: 'number' }, place: false },
				});
		}
		if (!arms.length) return this.fail(n, `Unknown property ${name}.`);
		const result = unionType(
			arms.map((arm) => (arm.result.str ? { k: 'string' as const } : arm.result.rt)),
			this.hint + pascal(name),
		);
		const tags = rt.tag === name && arms.length === rt.variants.length;
		const resultType: RT = tags
			? {
					k: 'enum',
					values: arms.map((arm) => JSON.parse(arm.result.code)),
					hint: this.hint + pascal(name),
				}
			: result;
		const cases = arms.map((arm) => `${arm.path} => ${this.coerce(arm.result, resultType)}`);
		if (arms.length < rt.variants.length)
			cases.push(
				`_ => return Err(::xph::Error::new(${rustString(`Property ${name} is not set on this value`)}))`,
			);
		return {
			code: `(match &(${base.code}) { ${cases.join(', ')} })`,
			rt: resultType,
			place: false,
		};
	}

	/** The Rust type and binding of a template parameter: map items borrow, others own. */
	parameter(declaration: ts.ParameterDeclaration): { rt: RT; ref: boolean } {
		const arrow = declaration.parent;
		const call = arrow.parent;
		if (
			ts.isArrowFunction(arrow) &&
			ts.isCallExpression(call) &&
			call.arguments[0] === arrow &&
			ts.isPropertyAccessExpression(call.expression) &&
			call.expression.name.text === 'map' &&
			this.checker.isArrayType(this.checker.getTypeAtLocation(call.expression.expression))
		) {
			if (arrow.parameters[1] === declaration) return { rt: { k: 'number' }, ref: false };
			const items = this.typed(call.expression.expression).rt;
			const list = isOption(items) ? items.of : items;
			if (list.k !== 'vec') return this.fail(declaration, 'map requires an array.');
			return { rt: list.of, ref: true };
		}
		const type = declaration.type
			? this.checker.getTypeFromTypeNode(declaration.type)
			: this.checker.getTypeAtLocation(declaration);
		return { rt: this.typeAt(declaration, false, type), ref: false };
	}

	/** A Rust value for a build-time value. */
	value(value: unknown, rt: RT, at: ts.Node): string {
		const t = this.types;
		if (value === null || value === undefined) {
			if (rt.k === 'option') return 'None';
			if (rt.k === 'unit') return '()';
			if (rt.k === 'json') return '::xph::Data::Null';
			return this.fail(at, 'A build-time value is missing.');
		}
		switch (rt.k) {
			case 'option':
				return `Some(${this.value(value, rt.of, at)})`;
			case 'string':
				return `String::from(${rustString(String(value))})`;
			case 'number':
				return rustNumber(Number(value));
			case 'bool':
				return String(!!value);
			case 'enum':
				return t.variant(rt, String(value)) ?? this.fail(at, `Unexpected value ${String(value)}.`);
			case 'scalar':
				return typeof value === 'string'
					? `::xph::Scalar::Str(String::from(${rustString(value)}))`
					: typeof value === 'number'
						? `::xph::Scalar::Num(${rustNumber(value)})`
						: `::xph::Scalar::Bool(${!!value})`;
			case 'json':
				return dataLiteral(value);
			case 'vec':
				if (!Array.isArray(value)) return this.fail(at, 'Expected an array build-time value.');
				return `vec![${value.map((item) => this.value(item, rt.of, at)).join(', ')}]`;
			case 'map':
				return `::xph::IndexMap::from([${Object.entries(value as object)
					.map(([k, v]) => `(String::from(${rustString(k)}), ${this.value(v, rt.of, at)})`)
					.join(', ')}])`;
			case 'struct':
			case 'local': {
				const struct = structOf(rt)!;
				const record = value as Record<string, unknown>;
				const fields = t.fields(struct);
				const extra = t.extra(struct);
				const entries = fields.map(
					(f) =>
						`${f.rust}: ${this.value(Object.hasOwn(record, f.json) ? record[f.json] : undefined, f.optional ? option(f.rt) : f.rt, at)}`,
				);
				if (extra)
					entries.push(
						`${extra.rust}: ::xph::IndexMap::from([${Object.entries(record)
							.filter(([key]) => !fields.some((f) => f.json === key))
							.map(
								([key, item]) =>
									`(String::from(${rustString(key)}), ${this.value(item, extra.rt, at)})`,
							)
							.join(', ')}])`,
					);
				return `${t.code(rt)} { ${entries.join(', ')} }`;
			}
			case 'union':
				// Serde picks the variant, as it does for props.
				return `<${t.code(rt)} as ::xph::FromData>::from_data(${dataLiteral(value)}).expect("a build-time value")`;
			default:
				return this.fail(at, 'Unsupported build-time value.');
		}
	}

	private arrayLiteral(n: ts.ArrayLiteralExpression, rt: Extract<RT, { k: 'vec' }>): string {
		// Rust cannot infer the item type of an empty `vec![]` everywhere.
		if (!n.elements.length) return `Vec::<${this.types.code(rt.of)}>::new()`;
		return `vec![${n.elements
			.map((element) => {
				if (ts.isSpreadElement(element) || ts.isOmittedExpression(element))
					return this.fail(element, 'Array spreads are unsupported.');
				return this.emitAs(element, rt.of);
			})
			.join(', ')}]`;
	}

	private objectLiteral(n: ts.ObjectLiteralExpression, rt: RT): string {
		const values = new Map<string, ts.Expression>();
		for (const p of n.properties) {
			if (ts.isPropertyAssignment(p)) values.set(this.propertyKey(p), p.initializer);
			else if (ts.isShorthandPropertyAssignment(p)) values.set(p.name.text, p.name);
			else return this.fail(p, 'Only explicit object properties are supported.');
		}
		if (rt.k === 'map')
			return `::xph::IndexMap::from([${[...values].map(([key, value]) => `(String::from(${rustString(key)}), ${this.emitAs(value, rt.of)})`).join(', ')}])`;
		const struct = structOf(rt)!;
		const fields = this.types.fields(struct);
		const extra = this.types.extra(struct);
		const entries = fields.map((f) => {
			const target = f.optional ? option(f.rt) : f.rt;
			const value = values.get(f.json);
			return `${f.rust}: ${value ? this.emitAs(value, target) : target.k === 'option' ? 'None' : 'Default::default()'}`;
		});
		if (extra)
			entries.push(
				`${extra.rust}: ::xph::IndexMap::from([${[...values]
					.filter(([key]) => !fields.some((f) => f.json === key))
					.map(
						([key, value]) => `(String::from(${rustString(key)}), ${this.emitAs(value, extra.rt)})`,
					)
					.join(', ')}])`,
			);
		return `${this.types.code(rt)} { ${entries.join(', ')} }`;
	}

	private raw(n: ts.Expression): Emitted {
		try {
			return this.rawEmit(n);
		} catch (e) {
			if (e instanceof UnsupportedType) return this.fail(n, e.message);
			throw e;
		}
	}

	private rawEmit(n: ts.Expression): Emitted {
		const string = { k: 'string' } as const;
		if (markupKinds(n)) {
			if (this.jsxValue)
				return {
					code: this.jsxValue(n as ts.JsxElement),
					rt: string,
					place: false,
				};
			return this.fail(n, 'JSX values require a component prop.');
		}
		if (ts.isCallExpression(n) && this.isSlotRender(n)) {
			const name = this.typed(n.arguments[0]);
			const list = n.arguments[1];
			const args = !list
				? 'vec![]'
				: ts.isArrayLiteralExpression(list)
					? `vec![${list.elements
							.map((item) => {
								return `::xph::to_data(&(${this.typed(item).code}))`;
							})
							.join(', ')}]`
					: `::xph::args(&(${this.typed(list).code}))?`;
			return {
				code: `slots.render_to_string(&::xph::string(&(${name.code})), ${args}).await?`,
				rt: string,
				place: false,
			};
		}
		if (
			ts.isCallExpression(n) &&
			ts.isPropertyAccessExpression(n.expression) &&
			ts.isIdentifier(n.expression.expression) &&
			n.expression.expression.text === 'server'
		) {
			const method = n.expression.name.text;
			const root = this.checker.declaration(
				this.checker.getSymbolAtLocation(n.expression.expression),
			);
			if (!this.serverMethods.has(method) || (root && ts.isParameterDeclaration(root)))
				return this.fail(n, 'Only declared Server methods can be called.');
			if (
				ts.isOptionalChain(n) ||
				ts.isOptionalChain(n.expression) ||
				n.typeArguments?.length ||
				n.arguments.some(ts.isSpreadElement)
			)
				return this.fail(n, 'Server methods require direct calls with positional arguments.');
			const field = this.server.of.fields.find((f) => f.json === method);
			if (!field || field.rt.k !== 'fn')
				return this.fail(n, 'Only declared Server methods can be called.');
			const index = this.server.of.fields.indexOf(field);
			const fn = field.rt;
			const args = n.arguments.map((argument, i) =>
				this.argument(argument, fn.params[i]?.rt ?? { k: 'json' }),
			);
			return {
				code: `(server.${fieldIdents(this.server.of.fields)[index]})(${args.join(', ')})`,
				rt: fn.returns,
				place: false,
			};
		}
		if (ts.isParenthesizedExpression(n)) return this.typed(n.expression);
		if (ts.isCallExpression(n)) {
			const evaluate = this.buildTimeCalls.get(n);
			if (evaluate) {
				evaluate();
				const value = this.buildTimeValues.get(n)!.value;
				this.checkValue(value, this.checker.getTypeAtLocation(n), n);
				if (value === null || typeof value !== 'object') return this.literal(value);
				const rt = this.typeAt(n);
				return { code: this.value(value, rt, n), rt, place: false };
			}
		}
		if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return this.literal(n.text);
		if (ts.isTemplateExpression(n)) {
			const codes = this.templateParts(n).map((part) =>
				typeof part === 'string' ? this.literal(part).code : this.typed(part).code,
			);
			return {
				code:
					codes.length === 1
						? codes.map((code) => `::xph::string(&(${code}))`)[0]
						: codes.reduce((text, code) => `::xph::concat(&(${text}), &(${code}))`),
				rt: string,
				place: false,
			};
		}
		if (ts.isNumericLiteral(n)) return this.literal(Number(n.text));
		if (n.kind === ts.SyntaxKind.TrueKeyword) return this.literal(true);
		if (n.kind === ts.SyntaxKind.FalseKeyword) return this.literal(false);
		if (n.kind === ts.SyntaxKind.NullKeyword) return this.literal(null);
		if (ts.isIdentifier(n)) {
			const declaration = this.checker.declaration(this.bindingSymbol(n));
			if (declaration && ts.isParameterDeclaration(declaration)) {
				const name = this.parameterName(declaration);
				const { rt, ref } = this.parameter(declaration);
				return { code: ref ? `(*${name})` : name, rt, place: true };
			}
			if (n.text === 'undefined') return this.literal(undefined);
			if (n.text === 'props') return { code: '(*props)', rt: this.props, place: true };
			if (n.text === 'server') return { code: 'server', rt: this.server, place: true };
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
					`static ${name}: ::std::sync::LazyLock<${this.types.code(rt, "'static")}> = ::std::sync::LazyLock::new(|| ${this.value(value, rt, n)});`,
				);
			return { code: `(*${name})`, rt, place: true };
		}
		if (ts.isPropertyAccessExpression(n)) {
			this.checkPropertyAccess(n);
			const base = this.typed(n.expression);
			const name = n.name.text;
			const list = isOption(base.rt) ? base.rt.of : base.rt;
			if (name === 'length') {
				if (list.k === 'vec')
					return this.access(base, ts.isOptionalChain(n), (value) => ({
						code: `::xph::len(&(${value.code}))`,
						rt: { k: 'number' },
						place: false,
					}));
			}
			return this.access(base, ts.isOptionalChain(n), (value) => this.member(value, name, n));
		}
		if (ts.isElementAccessExpression(n)) {
			this.checkElementAccess(n);
			const base = this.typed(n.expression);
			const key = this.staticValue(n.argumentExpression)?.value;
			return this.access(base, ts.isOptionalChain(n), (value) => {
				if (value.rt.k === 'vec')
					return {
						code: `::xph::at(&(${value.code}), ${this.num(this.typed(n.argumentExpression))}).cloned()`,
						rt: option(value.rt.of),
						place: false,
					};
				if (value.rt.k === 'map')
					return {
						code: `${value.code}.get(&::xph::key(&(${this.typed(n.argumentExpression).code}))).cloned()`,
						rt: option(value.rt.of),
						place: false,
					};
				if (typeof key === 'string') return this.member(value, key, n);
				if (value.rt.k === 'json')
					return {
						code: `::xph::data_at(&(${value.code}), &(${this.typed(n.argumentExpression).code}))`,
						rt: { k: 'json' },
						place: false,
					};
				const struct = structOf(value.rt);
				if (struct?.extra) {
					// Declared properties and index-signature keys are both found by key.
					const rt = option(this.typeAt(n, false));
					return {
						code: `::xph::lookup::<${this.types.code(unwrap(rt))}>(&(${value.code}), &::xph::key(&(${this.typed(n.argumentExpression).code})))?`,
						rt,
						place: false,
					};
				}
				return this.fail(n, 'Dynamic property access requires an array or dictionary.');
			});
		}
		if (ts.isArrayLiteralExpression(n)) {
			this.checkArrayLiteral(n);
			const rt = this.typeAt(n);
			if (rt.k !== 'vec') return this.fail(n, 'Unsupported array literal.');
			return { code: this.arrayLiteral(n, rt), rt, place: false };
		}
		if (ts.isObjectLiteralExpression(n)) {
			const rt = this.typeAt(n);
			if (rt.k !== 'map' && !structOf(rt)) return this.fail(n, 'Unsupported object literal.');
			return { code: this.objectLiteral(n, rt), rt, place: false };
		}
		if (ts.isPrefixUnaryExpression(n)) {
			if (n.operator === ts.SyntaxKind.ExclamationToken)
				return { code: `(!${this.condition(n.operand)})`, rt: { k: 'bool' }, place: false };
			if (
				[ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(n.operator) &&
				this.is(n.operand, ts.TypeFlags.NumberLike)
			) {
				const operand = this.num(this.typed(n.operand));
				return {
					code: n.operator === ts.SyntaxKind.MinusToken ? `(-${operand})` : operand,
					rt: { k: 'number' },
					place: false,
				};
			}
			return this.fail(n, 'Unsupported unary operator.');
		}
		if (ts.isConditionalExpression(n)) {
			const rt = this.typeAt(n);
			const literal = (e: ts.Expression): boolean =>
				ts.isParenthesizedExpression(e)
					? literal(e.expression)
					: ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e);
			// Choosing between literals needs no allocation; uses convert it like a literal.
			if (rt.k === 'string' && literal(n.whenTrue) && literal(n.whenFalse))
				return {
					code: `(if ${this.condition(n.condition)} { ${this.typed(n.whenTrue).code} } else { ${this.typed(n.whenFalse).code} })`,
					rt,
					place: false,
					str: true,
				};
			return {
				code: `(if ${this.condition(n.condition)} { ${this.emitAs(n.whenTrue, rt)} } else { ${this.emitAs(n.whenFalse, rt)} })`,
				rt,
				place: false,
			};
		}
		if (ts.isBinaryExpression(n)) return this.binary(n);
		return this.unsupported(n);
	}

	private binary(n: ts.BinaryExpression): Emitted {
		const op = n.operatorToken.kind;
		const K = ts.SyntaxKind;
		const numeric = () =>
			this.is(n.left, ts.TypeFlags.NumberLike) && this.is(n.right, ts.TypeFlags.NumberLike);
		const scalarFlags =
			ts.TypeFlags.StringLike |
			ts.TypeFlags.NumberLike |
			ts.TypeFlags.BooleanLike |
			ts.TypeFlags.Null |
			ts.TypeFlags.Undefined;
		if (op === K.PlusToken) {
			if (this.is(n.left, ts.TypeFlags.StringLike) && this.is(n.right, ts.TypeFlags.StringLike))
				return {
					code: `::xph::concat(&(${this.typed(n.left).code}), &(${this.typed(n.right).code}))`,
					rt: { k: 'string' },
					place: false,
				};
			if (!numeric()) return this.fail(n, 'Addition requires two numbers or two strings.');
		}
		const arithmetic: Partial<Record<ts.SyntaxKind, string>> = {
			[K.PlusToken]: '+',
			[K.MinusToken]: '-',
			[K.AsteriskToken]: '*',
			[K.SlashToken]: '/',
		};
		const comparison: Partial<Record<ts.SyntaxKind, string>> = {
			[K.LessThanToken]: '<',
			[K.GreaterThanToken]: '>',
			[K.LessThanEqualsToken]: '<=',
			[K.GreaterThanEqualsToken]: '>=',
		};
		if (arithmetic[op] || comparison[op] || op === K.AsteriskAsteriskToken) {
			if (!numeric())
				return this.fail(
					n,
					op === K.PlusToken
						? 'Addition requires two numbers or two strings.'
						: 'This operator requires numeric operands.',
				);
			const a = this.num(this.typed(n.left)),
				b = this.num(this.typed(n.right));
			if (op === K.AsteriskAsteriskToken)
				return { code: `::xph::pow(${a}, ${b})`, rt: { k: 'number' }, place: false };
			return {
				code: `(${a} ${arithmetic[op] ?? comparison[op]} ${b})`,
				rt: comparison[op] ? { k: 'bool' } : { k: 'number' },
				place: false,
			};
		}
		if (op === K.EqualsEqualsEqualsToken || op === K.ExclamationEqualsEqualsToken) {
			if (!this.is(n.left, scalarFlags) || !this.is(n.right, scalarFlags))
				return this.fail(n, 'Strict comparisons support scalar values only.');
			const test = `::xph::strict_equal(&(${this.typed(n.left).code}), &(${this.typed(n.right).code}))`;
			return {
				code: op === K.ExclamationEqualsEqualsToken ? `(!${test})` : test,
				rt: { k: 'bool' },
				place: false,
			};
		}
		if (op === K.AmpersandAmpersandToken || op === K.BarBarToken) {
			const rt = this.typeAt(n);
			const left = this.typed(n.left);
			const name = this.temp('l');
			const kept = this.coerce({ code: name, rt: left.rt, place: true }, rt);
			const right = this.emitAs(n.right, rt);
			const [yes, no] = op === K.AmpersandAmpersandToken ? [right, kept] : [kept, right];
			return {
				code: `({ let ${name} = ${this.owned(left)}; if ::xph::truthy(&${name}) { ${yes} } else { ${no} } })`,
				rt,
				place: false,
			};
		}
		if (op === K.QuestionQuestionToken) {
			const rt = this.typeAt(n);
			const left = this.typed(n.left);
			if (left.rt.k === 'unit') return { code: this.emitAs(n.right, rt), rt, place: false };
			if (left.rt.k === 'json') {
				// A JSON `null` (from `any`/`unknown`) is nullish too, as on the PHP target.
				const name = this.temp('v');
				const kept = this.coerce({ code: name, rt: left.rt, place: true }, rt);
				return {
					code: `({ let ${name} = ${this.owned(left)}; if ${name}.is_null() { ${this.emitAs(n.right, rt)} } else { ${kept} } })`,
					rt,
					place: false,
				};
			}
			if (!isOption(left.rt)) return { code: this.coerce(left, rt), rt, place: false };
			const name = this.temp('v');
			return {
				code: `(match &(${left.code}) { Some(${name}) => ${this.coerce({ code: `(*${name})`, rt: left.rt.of, place: true }, rt)}, None => ${this.emitAs(n.right, rt)} })`,
				rt,
				place: false,
			};
		}
		return this.fail(n, 'Unsupported binary operator.');
	}
}

export { ReportedError };
