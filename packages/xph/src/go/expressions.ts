import { basename } from 'node:path';
import * as ts from '../ts.js';
import { Expressions, ReportedError, type ExpressionInput } from '../expressions.js';
import type { SharedExpressionPrograms } from '../typescript-host.js';
import type { Mapping } from '../types.js';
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
import { GoTypes, fieldIdents, goNumber, goString, typeOf, unionType } from './types.js';

/** A Go expression and the type of its value. */
export interface Emitted {
	code: string;
	rt: RT;
	/** An untyped string constant, converted to the type it is used as. */
	str?: boolean;
}

/** The compiling component's name in generated code; emission replaces it with its token. */
export const SELF = '__xph_self__';

const markupKinds = (n: ts.Node) =>
	ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);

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
 * Template expressions as Go. TypeScript has checked every expression, so emission follows
 * the Go types of values: props are fields of the generated props struct, string literal
 * unions are string types and optional values are pointers. Scalar operations go through the
 * runtime, which reproduces JavaScript semantics. Go has no conditional expression, so
 * branching values are immediately invoked function literals, which keep branches lazy.
 * A failure inside an expression panics with `xph.Fail`; the component reports it.
 */
export class GoExpressions extends Expressions {
	readonly types: GoTypes;
	/** Hoisted composite constants: name → package-level `var` declaration. */
	readonly statics = new Map<string, string>();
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
		this.types = new GoTypes(SELF);
	}

	/** The component's props struct, from the checker so declared type names are kept. */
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

	/** A Go type for a TypeScript type at a node, reporting unsupported types there. */
	typeAt(node: ts.Node, widen = true, type = this.checker.getTypeAtLocation(node)): RT {
		try {
			return typeOf(this.checker, type, this.hint, { widen, location: node });
		} catch (e) {
			if (e instanceof UnsupportedType) return this.fail(node, e.message);
			throw e;
		}
	}

	/** A package-level name for a constant, unique within the component. */
	private staticName(identifier: string): string {
		const known = this.staticNames.get(identifier);
		if (known) return known;
		const base = `xph${SELF}_${identifier.replace(/[^A-Za-z0-9_]/g, '_')}`;
		const taken = new Set(this.staticNames.values());
		let name = base;
		for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
		this.staticNames.set(identifier, name);
		return name;
	}

	temp(name: string) {
		return `__xph_${name}${this.counter++}`;
	}

	/** Emitted code of Go type `string`, which output passes to Out's string methods unboxed. */
	readonly stringValues = new Set<string>();

	override emit(n: ts.Expression): string {
		const emitted = this.typed(n);
		if (emitted.rt.k === 'string') this.stringValues.add(emitted.code);
		return emitted.code;
	}

	/** Emit with constant folding: known scalars become literals that emission can inline. */
	typed(n: ts.Expression): Emitted {
		const emitted = this.raw(n);
		if (!this.foldConstants) return emitted;
		const constant = this.staticValue(n);
		if (!constant) return emitted;
		const value = constant.value;
		if (typeof value === 'object' && value !== null) return emitted;
		// Non-finite numbers fold too: Go rejects constant division by zero.
		const literal = this.literal(value);
		this.staticValues.set(literal.code, constant);
		return literal;
	}

	/** A scalar literal, typed by its value. */
	literal(value: unknown): Emitted {
		if (typeof value === 'string') return { code: goString(value), rt: { k: 'string' }, str: true };
		if (typeof value === 'number') return { code: goNumber(value), rt: { k: 'number' } };
		if (typeof value === 'boolean') return { code: String(value), rt: { k: 'bool' } };
		return { code: value === null ? 'xph.Null{}' : 'xph.Undefined{}', rt: { k: 'unit' } };
	}

	override condition(node: ts.Expression): string {
		const e = this.typed(node);
		const test = e.rt.k === 'bool' ? e.code : `xph.Truthy(${e.code})`;
		const constant = this.staticValue(node);
		if (constant && this.foldConstants) this.staticValues.set(test, { value: !!constant.value });
		return test;
	}

	override style(node: ts.Expression): string {
		this.styleType(this.checker.getTypeAtLocation(node), node);
		if (this.is(node, ts.TypeFlags.StringLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined))
			return this.emit(node);
		return `xph.Style(${this.typed(node).code})`;
	}

	/** `func() T { …body… }()`: a value computed by statements. */
	private iife(rt: RT, body: string): string {
		return `func() ${this.types.code(rt)} { ${body} }()`;
	}

	/** Emit a value converted to the Go type it is assigned to, such as a child's prop. */
	emitAs(n: ts.Expression, target: RT): string {
		if (ts.isParenthesizedExpression(n)) return this.emitAs(n.expression, target);
		if (ts.isConditionalExpression(n) && !this.constantNode(n))
			return this.iife(
				target,
				`if ${this.condition(n.condition)} { return ${this.emitAs(n.whenTrue, target)} }; return ${this.emitAs(n.whenFalse, target)}`,
			);
		if (ts.isArrayLiteralExpression(n) && target.k === 'vec') return this.arrayLiteral(n, target);
		if (ts.isObjectLiteralExpression(n) && structOf(target)) return this.objectLiteral(n, target);
		return this.coerce(this.typed(n), target);
	}

	private constantNode(n: ts.Expression) {
		return this.foldConstants && !!this.staticValue(n);
	}

	/** `xph.Ptr[T](value)`: an optional holding a value. */
	private some(value: string, of: RT) {
		return `xph.Ptr[${this.types.code(of)}](${value})`;
	}

	/** Convert a value to another Go type that TypeScript proved compatible. */
	coerce(e: Emitted, target: RT): string {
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
			if (target.k === 'option' || target.k === 'json') return 'nil';
			if (target.k === 'unit') return 'xph.Null{}';
		}
		if (sameType(e.rt, target)) return e.code;
		if (target.k === 'option') {
			if (isOption(e.rt)) return `xph.Cast[${t.code(target)}](${e.code})`;
			return this.some(this.coerce(e, target.of), target.of);
		}
		if (isOption(e.rt)) return this.coerce(this.narrowed(e), target);
		switch (target.k) {
			case 'string':
				return e.rt.k === 'enum' ? `string(${e.code})` : `xph.String(${e.code})`;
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
		}
		return `xph.Cast[${t.code(target)}](${e.code})`;
	}

	/** The present value of an optional that TypeScript narrowed. */
	narrowed(e: Emitted): Emitted {
		if (!isOption(e.rt)) return e;
		return { code: `xph.Narrow(${e.code})`, rt: e.rt.of };
	}

	/** A `float64` for an arithmetic operand. */
	private num(e: Emitted): string {
		return e.rt.k === 'number' ? e.code : `xph.Num(${e.code})`;
	}

	/**
	 * Apply an access to a value: an optional chain maps over an optional, a narrowed optional
	 * is dereferenced, and anything else is accessed directly.
	 */
	private access(base: Emitted, optional: boolean, op: (value: Emitted) => Emitted): Emitted {
		if (!isOption(base.rt)) return op(base);
		if (!optional) return op(this.narrowed(base));
		const name = this.temp('v');
		const inner = op({ code: `(*${name})`, rt: base.rt.of });
		const rt = option(inner.rt);
		const some =
			isOption(inner.rt) || inner.rt.k === 'unit'
				? this.coerce(inner, rt)
				: this.some(this.coerce(inner, inner.rt), inner.rt);
		return {
			code: this.iife(
				rt,
				`if ${name} := ${base.code}; ${name} != nil { return ${some} }; return nil`,
			),
			rt,
		};
	}

	private member(base: Emitted, name: string, n: ts.Node): Emitted {
		const struct = structOf(base.rt);
		if (struct) {
			const index = struct.fields.findIndex((f) => f.json === name);
			const extra = this.types.extra(struct);
			if (index < 0 && extra)
				return {
					code: `xph.Get(${base.code}.${extra.go}, ${goString(name)})`,
					rt: option(extra.rt),
				};
			if (index < 0) return this.fail(n, `Unknown property ${name}.`);
			const field = struct.fields[index];
			return {
				code: `${base.code}.${fieldIdents(struct.fields)[index]}`,
				rt: field.optional ? option(field.rt) : field.rt,
			};
		}
		if (base.rt.k === 'map')
			return { code: `xph.Get(${base.code}, ${goString(name)})`, rt: option(base.rt.of) };
		if (base.rt.k === 'json')
			return { code: `xph.DataAt(${base.code}, ${goString(name)})`, rt: { k: 'json' } };
		if (base.rt.k === 'union') return this.unionMember(base, base.rt, name, n);
		return this.fail(n, 'Unsupported property access.');
	}

	/**
	 * A property of a union value: a switch over the variants that have it. TypeScript allows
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
		const arms: { field: string; result: Emitted; tag?: string }[] = [];
		for (const variant of this.types.unionVariants(rt)) {
			const field = `${value}.${variant.go}`;
			if (rt.tag === name && variant.tag !== undefined) {
				arms.push({ field, result: this.literal(variant.tag), tag: variant.tag });
				continue;
			}
			const payload: Emitted = { code: `(*${field})`, rt: variant.rt };
			const struct = structOf(variant.rt);
			if (struct?.fields.some((f) => f.json === name) || struct?.extra)
				arms.push({ field, result: this.member(payload, name, n) });
			else if (variant.rt.k === 'vec' && name === 'length')
				arms.push({ field, result: { code: `xph.Len(${payload.code})`, rt: { k: 'number' } } });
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
					values: arms.map((arm) => arm.tag!),
					hint: this.hint + pascal(name),
				}
			: result;
		const cases = arms
			.map((arm) => `case ${arm.field} != nil: return ${this.coerce(arm.result, resultType)}`)
			.join('; ');
		return {
			code: this.iife(
				resultType,
				`${value} := ${base.code}; switch { ${cases} }; panic(xph.NewError(${goString(`Property ${name} is not set on this value`)}))`,
			),
			rt: resultType,
		};
	}

	/** The Go type of a template parameter. */
	parameter(declaration: ts.ParameterDeclaration): RT {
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
			if (arrow.parameters[1] === declaration) return { k: 'number' };
			const items = this.typed(call.expression.expression).rt;
			const list = isOption(items) ? items.of : items;
			if (list.k !== 'vec') return this.fail(declaration, 'map requires an array.');
			return list.of;
		}
		const type = declaration.type
			? this.checker.getTypeFromTypeNode(declaration.type)
			: this.checker.getTypeAtLocation(declaration);
		return this.typeAt(declaration, false, type);
	}

	/** A Go value for a build-time value. */
	value(value: unknown, rt: RT, at: ts.Node): string {
		const t = this.types;
		if (value === null || value === undefined) {
			if (rt.k === 'option' || rt.k === 'json') return 'nil';
			if (rt.k === 'unit') return 'xph.Null{}';
			return this.fail(at, 'A build-time value is missing.');
		}
		switch (rt.k) {
			case 'option':
				return this.some(this.value(value, rt.of, at), rt.of);
			case 'string':
				return goString(String(value));
			case 'number':
				return goNumber(Number(value));
			case 'bool':
				return String(!!value);
			case 'enum':
				if (!rt.values.includes(String(value)))
					return this.fail(at, `Unexpected value ${String(value)}.`);
				return `${t.code(rt)}(${goString(String(value))})`;
			case 'scalar':
				return `xph.Scalar(${typeof value === 'string' ? goString(value) : typeof value === 'number' ? goNumber(value) : String(!!value)})`;
			case 'json':
				return dataLiteral(value);
			case 'vec':
				if (!Array.isArray(value)) return this.fail(at, 'Expected an array build-time value.');
				return `${t.code(rt)}{${value.map((item) => this.value(item, rt.of, at)).join(', ')}}`;
			case 'map':
				return `${t.code(rt)}{${Object.entries(value as object)
					.map(([k, v]) => `{Key: ${goString(k)}, Value: ${this.value(v, rt.of, at)}}`)
					.join(', ')}}`;
			case 'struct':
			case 'local': {
				const struct = structOf(rt)!;
				const record = value as Record<string, unknown>;
				const fields = t.fields(struct);
				const extra = t.extra(struct);
				const entries = fields.map(
					(f) =>
						`${f.go}: ${this.value(Object.hasOwn(record, f.json) ? record[f.json] : undefined, f.optional ? option(f.rt) : f.rt, at)}`,
				);
				if (extra)
					entries.push(
						`${extra.go}: ${extra.type}{${Object.entries(record)
							.filter(([key]) => !fields.some((f) => f.json === key))
							.map(
								([key, item]) =>
									`{Key: ${goString(key)}, Value: ${this.value(item, extra.rt, at)}}`,
							)
							.join(', ')}}`,
					);
				return `${t.code(rt)}{${entries.join(', ')}}`;
			}
			case 'union':
				// The runtime picks the variant, as it does for props.
				return `xph.Cast[${t.code(rt)}](${dataLiteral(value)})`;
			default:
				return this.fail(at, 'Unsupported build-time value.');
		}
	}

	private arrayLiteral(n: ts.ArrayLiteralExpression, rt: Extract<RT, { k: 'vec' }>): string {
		return `${this.types.code(rt)}{${n.elements
			.map((element) => {
				if (ts.isSpreadElement(element) || ts.isOmittedExpression(element))
					return this.fail(element, 'Array spreads are unsupported.');
				return this.emitAs(element, rt.of);
			})
			.join(', ')}}`;
	}

	private objectLiteral(n: ts.ObjectLiteralExpression, rt: RT): string {
		const values = new Map<string, ts.Expression>();
		for (const p of n.properties) {
			if (ts.isPropertyAssignment(p)) values.set(this.propertyKey(p), p.initializer);
			else if (ts.isShorthandPropertyAssignment(p)) values.set(p.name.text, p.name);
			else return this.fail(p, 'Only explicit object properties are supported.');
		}
		if (rt.k === 'map')
			return `${this.types.code(rt)}{${[...values].map(([key, value]) => `{Key: ${goString(key)}, Value: ${this.emitAs(value, rt.of)}}`).join(', ')}}`;
		const struct = structOf(rt)!;
		const fields = this.types.fields(struct);
		const extra = this.types.extra(struct);
		const entries: string[] = [];
		for (const f of fields) {
			const value = values.get(f.json);
			if (value) entries.push(`${f.go}: ${this.emitAs(value, f.optional ? option(f.rt) : f.rt)}`);
		}
		if (extra)
			entries.push(
				`${extra.go}: ${extra.type}{${[...values]
					.filter(([key]) => !fields.some((f) => f.json === key))
					.map(([key, value]) => `{Key: ${goString(key)}, Value: ${this.emitAs(value, extra.rt)}}`)
					.join(', ')}}`,
			);
		return `${this.types.code(rt)}{${entries.join(', ')}}`;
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
			if (this.jsxValue) return { code: this.jsxValue(n as ts.JsxElement), rt: string };
			return this.fail(n, 'JSX values require a component prop.');
		}
		if (ts.isCallExpression(n) && this.isSlotRender(n)) {
			const name = this.typed(n.arguments[0]);
			const list = n.arguments[1];
			const args = !list
				? 'nil'
				: ts.isArrayLiteralExpression(list)
					? `[]xph.Data{${list.elements
							.map((item) => `xph.ToData(${this.typed(item).code})`)
							.join(', ')}}`
					: `xph.Args(${this.typed(list).code})`;
			return {
				code: `out.SlotString(slots, ${name.rt.k === 'string' ? name.code : `xph.String(${name.code})`}, ${args})`,
				rt: string,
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
				this.emitAs(argument, fn.params[i]?.rt ?? { k: 'json' }),
			);
			return {
				code: `server.${fieldIdents(this.server.of.fields)[index]}(${args.join(', ')})`,
				rt: fn.returns,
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
				return { code: this.value(value, rt, n), rt };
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
						? codes.map((code) => `xph.String(${code})`)[0]
						: codes.reduce((text, code) => `xph.Concat(${text}, ${code})`),
				rt: string,
			};
		}
		if (ts.isNumericLiteral(n)) return this.literal(Number(n.text));
		if (n.kind === ts.SyntaxKind.TrueKeyword) return this.literal(true);
		if (n.kind === ts.SyntaxKind.FalseKeyword) return this.literal(false);
		if (n.kind === ts.SyntaxKind.NullKeyword) return this.literal(null);
		if (ts.isIdentifier(n)) {
			const declaration = this.checker.declaration(this.bindingSymbol(n));
			if (declaration && ts.isParameterDeclaration(declaration))
				return { code: this.parameterName(declaration), rt: this.parameter(declaration) };
			if (n.text === 'undefined') return this.literal(undefined);
			if (n.text === 'props') return { code: 'props', rt: this.props };
			if (n.text === 'server') return { code: 'server', rt: this.server };
			this.constantNamesUsed.add(n.text);
			if (!Object.hasOwn(this.constants, n.text)) return this.literal(undefined);
			const value = this.constants[n.text];
			this.checkValue(value, this.checker.getTypeAtLocation(n), n);
			if (value === null || typeof value !== 'object') return this.literal(value);
			const rt = this.typeAt(n, false);
			const name = this.staticName(n.text);
			if (!this.statics.has(name))
				this.statics.set(name, `var ${name} = ${this.value(value, rt, n)}`);
			return { code: name, rt };
		}
		if (ts.isPropertyAccessExpression(n)) {
			this.checkPropertyAccess(n);
			const base = this.typed(n.expression);
			const name = n.name.text;
			const list = isOption(base.rt) ? base.rt.of : base.rt;
			if (name === 'length' && list.k === 'vec')
				return this.access(base, ts.isOptionalChain(n), (value) => ({
					code: `xph.Len(${value.code})`,
					rt: { k: 'number' },
				}));
			return this.access(base, ts.isOptionalChain(n), (value) => this.member(value, name, n));
		}
		if (ts.isElementAccessExpression(n)) {
			this.checkElementAccess(n);
			const base = this.typed(n.expression);
			const key = this.staticValue(n.argumentExpression)?.value;
			return this.access(base, ts.isOptionalChain(n), (value) => {
				if (value.rt.k === 'vec')
					return {
						code: `xph.At(${value.code}, ${this.num(this.typed(n.argumentExpression))})`,
						rt: option(value.rt.of),
					};
				if (value.rt.k === 'map')
					return {
						code: `xph.Get(${value.code}, xph.Key(${this.typed(n.argumentExpression).code}))`,
						rt: option(value.rt.of),
					};
				if (typeof key === 'string') return this.member(value, key, n);
				if (value.rt.k === 'json')
					return {
						code: `xph.DataAt(${value.code}, ${this.typed(n.argumentExpression).code})`,
						rt: { k: 'json' },
					};
				const struct = structOf(value.rt);
				if (struct?.extra) {
					// Declared properties and index-signature keys are both found by key.
					const rt = option(this.typeAt(n, false));
					return {
						code: `xph.Lookup[${this.types.code(unwrap(rt))}](${value.code}, xph.Key(${this.typed(n.argumentExpression).code}))`,
						rt,
					};
				}
				return this.fail(n, 'Dynamic property access requires an array or dictionary.');
			});
		}
		if (ts.isArrayLiteralExpression(n)) {
			this.checkArrayLiteral(n);
			const rt = this.typeAt(n);
			if (rt.k !== 'vec') return this.fail(n, 'Unsupported array literal.');
			return { code: this.arrayLiteral(n, rt), rt };
		}
		if (ts.isObjectLiteralExpression(n)) {
			const rt = this.typeAt(n);
			if (rt.k !== 'map' && !structOf(rt)) return this.fail(n, 'Unsupported object literal.');
			return { code: this.objectLiteral(n, rt), rt };
		}
		if (ts.isPrefixUnaryExpression(n)) {
			if (n.operator === ts.SyntaxKind.ExclamationToken)
				return { code: `(!${this.condition(n.operand)})`, rt: { k: 'bool' } };
			if (
				[ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(n.operator) &&
				this.is(n.operand, ts.TypeFlags.NumberLike)
			) {
				const operand = this.num(this.typed(n.operand));
				return {
					code: n.operator === ts.SyntaxKind.MinusToken ? `(-${operand})` : operand,
					rt: { k: 'number' },
				};
			}
			return this.fail(n, 'Unsupported unary operator.');
		}
		if (ts.isConditionalExpression(n)) {
			const rt = this.typeAt(n);
			return {
				code: this.iife(
					rt,
					`if ${this.condition(n.condition)} { return ${this.emitAs(n.whenTrue, rt)} }; return ${this.emitAs(n.whenFalse, rt)}`,
				),
				rt,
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
					code: `xph.Concat(${this.typed(n.left).code}, ${this.typed(n.right).code})`,
					rt: { k: 'string' },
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
				return { code: `xph.Pow(${a}, ${b})`, rt: { k: 'number' } };
			return {
				code: `(${a} ${arithmetic[op] ?? comparison[op]} ${b})`,
				rt: comparison[op] ? { k: 'bool' } : { k: 'number' },
			};
		}
		if (op === K.EqualsEqualsEqualsToken || op === K.ExclamationEqualsEqualsToken) {
			if (!this.is(n.left, scalarFlags) || !this.is(n.right, scalarFlags))
				return this.fail(n, 'Strict comparisons support scalar values only.');
			const test = `xph.StrictEqual(${this.typed(n.left).code}, ${this.typed(n.right).code})`;
			return {
				code: op === K.ExclamationEqualsEqualsToken ? `(!${test})` : test,
				rt: { k: 'bool' },
			};
		}
		if (op === K.AmpersandAmpersandToken || op === K.BarBarToken) {
			const rt = this.typeAt(n);
			const left = this.typed(n.left);
			const name = this.temp('l');
			const kept = this.coerce({ code: name, rt: left.rt, str: left.str }, rt);
			const right = this.emitAs(n.right, rt);
			const truthy = left.rt.k === 'bool' ? name : `xph.Truthy(${name})`;
			const [yes, no] = op === K.AmpersandAmpersandToken ? [right, kept] : [kept, right];
			return {
				code: this.iife(
					rt,
					`${name} := ${left.code}; if ${truthy} { return ${yes} }; return ${no}`,
				),
				rt,
			};
		}
		if (op === K.QuestionQuestionToken) {
			const rt = this.typeAt(n);
			const left = this.typed(n.left);
			if (left.rt.k === 'unit') return { code: this.emitAs(n.right, rt), rt };
			const name = this.temp('v');
			if (left.rt.k === 'json') {
				// A JSON null (from `any`/`unknown`) is nullish too, as on the PHP target.
				const kept = this.coerce({ code: name, rt: left.rt }, rt);
				return {
					code: this.iife(
						rt,
						`if ${name} := ${left.code}; ${name} != nil { return ${kept} }; return ${this.emitAs(n.right, rt)}`,
					),
					rt,
				};
			}
			if (!isOption(left.rt)) return { code: this.coerce(left, rt), rt };
			return {
				code: this.iife(
					rt,
					`if ${name} := ${left.code}; ${name} != nil { return ${this.coerce({ code: `(*${name})`, rt: left.rt.of }, rt)} }; return ${this.emitAs(n.right, rt)}`,
				),
				rt,
			};
		}
		return this.fail(n, 'Unsupported binary operator.');
	}
}

export { ReportedError };
