import { createHash } from 'node:crypto';
import ts from 'typescript';
import type { Contract } from '../types.js';

/**
 * A Rust representation of a TypeScript type. Object types become structs, string literal
 * unions become enums, `T | null | undefined` becomes `Option<T>` and mixed scalar unions
 * become `xph::Scalar`.
 */
export type RT =
	| { k: 'string' | 'number' | 'bool' | 'unit' | 'json' | 'scalar' }
	| { k: 'enum'; values: string[]; name?: string; hint: string }
	| { k: 'option'; of: RT }
	| { k: 'vec'; of: RT }
	| { k: 'map'; of: RT }
	/** `extra` holds the keys of an index signature next to declared properties. */
	| { k: 'struct'; fields: Field[]; extra?: RT; name?: string; hint: string }
	/**
	 * A union of different object or array types. With `tag`, a property whose literal value
	 * tells the variants apart, it is an internally tagged enum and the variants' structs
	 * omit the tag; otherwise serde picks the first variant that matches.
	 */
	| { k: 'union'; variants: Variant[]; tag?: string; name?: string; hint: string }
	| { k: 'fn'; params: { name: string; rt: RT }[]; returns: RT }
	/** A component's own Props or Server struct, declared in its module. */
	| { k: 'local'; name: 'Props' | 'Server'; of: Extract<RT, { k: 'struct' }> };
export interface Variant {
	rt: RT;
	/** The variant's tag value, for tagged unions. */
	tag?: string;
}
export interface Field {
	json: string;
	rt: RT;
	optional: boolean;
}

/** A shared type, written to the generated `types` module. */
export interface TypeDef {
	key: string;
	kind: 'struct' | 'enum' | 'union';
	/** The preferred name: a TypeScript interface or alias name, else a path such as `PageItems`. */
	suggested: string;
	/** Whether `suggested` comes from a declared TypeScript name. */
	named: boolean;
	fields?: { rust: string; json: string; type: string; optional: boolean }[];
	/** Index-signature keys of a struct, flattened next to its fields. */
	extra?: { rust: string; type: string };
	/** Enum values, or union variants with their payload types and tags. */
	variants?: { rust: string; json?: string; type?: string }[];
	/** The tag property of a tagged union. */
	tag?: string;
	default: boolean;
}

export class UnsupportedType extends Error {}

const KEYWORDS = new Set(
	'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while abstract become box do final gen macro override priv try typeof unsized virtual yield'.split(
		' ',
	),
);

/** A Rust identifier for a JavaScript property name: `pageTitle` becomes `page_title`. */
export function fieldIdent(name: string): string {
	let ident = name
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
		.replace(/[^A-Za-z0-9_]+/g, '_')
		.toLowerCase();
	if (!ident || ident === '_') ident = 'field';
	if (/^[0-9]/.test(ident)) ident = '_' + ident;
	if (['self', 'super', 'crate', 'Self'].includes(ident)) return ident + '_';
	return KEYWORDS.has(ident) ? 'r#' + ident : ident;
}

/** PascalCase, for type and variant names. */
export function pascal(name: string): string {
	const words = name
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean);
	const text = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
	return /^[0-9]/.test(text) ? 'V' + text : text;
}

/** A Rust module name for a component id: `ui/PageHeader` becomes `ui_page_header`. */
export function moduleName(id: string): string {
	const ident = fieldIdent(id.replace(/\//g, '_')).replace(/^r#/, '');
	return KEYWORDS.has(ident) || ['types', 'manifest'].includes(ident) ? ident + '_' : ident;
}

/** The unit struct implementing `xph::Component`: `ui/Button` becomes `Button`. */
export function componentStruct(id: string): string {
	const name = pascal(id.split('/').at(-1)!) || 'Component';
	return ['Props', 'Server', 'Slots', 'Out'].includes(name) ? name + 'Component' : name;
}

/** Field identifiers of a struct, unique within it. */
export function fieldIdents(fields: Field[]): string[] {
	const used = new Set<string>();
	return fields.map((field) => {
		let ident = fieldIdent(field.json);
		for (let i = 2; used.has(ident); i++) ident = fieldIdent(field.json) + '_' + i;
		used.add(ident);
		return ident;
	});
}

function variantIdents(values: string[]): string[] {
	const used = new Set<string>();
	return values.map((value) => {
		const base = pascal(value) || 'Empty';
		let ident = base;
		for (let i = 2; used.has(ident); i++) ident = base + i;
		used.add(ident);
		return ident;
	});
}

/** A canonical description, equal for structurally identical types regardless of names. */
export function typeKey(rt: RT): string {
	switch (rt.k) {
		case 'enum':
			return `enum(${rt.values.map((v) => JSON.stringify(v)).join(',')})`;
		case 'option':
		case 'vec':
		case 'map':
			return `${rt.k}(${typeKey(rt.of)})`;
		case 'struct':
			return `struct{${[...rt.fields]
				.sort((a, b) => (a.json < b.json ? -1 : a.json > b.json ? 1 : 0))
				.map((f) => `${JSON.stringify(f.json)}${f.optional ? '?' : ''}:${typeKey(f.rt)}`)
				.join(',')}${rt.extra ? `,...:${typeKey(rt.extra)}` : ''}}`;
		case 'union':
			return `union${rt.tag === undefined ? '' : `[${JSON.stringify(rt.tag)}]`}(${rt.variants
				.map((v) => (v.tag === undefined ? '' : JSON.stringify(v.tag) + ':') + typeKey(v.rt))
				.join('|')})`;
		case 'fn':
			return `fn(${rt.params.map((p) => typeKey(p.rt)).join(',')})->${typeKey(rt.returns)}`;
		case 'local':
			return 'local:' + rt.name;
		default:
			return rt.k;
	}
}

export const sameType = (a: RT, b: RT) => typeKey(a) === typeKey(b);
export const isOption = (rt: RT): rt is Extract<RT, { k: 'option' }> => rt.k === 'option';
export const option = (rt: RT): RT =>
	rt.k === 'option' || rt.k === 'unit' ? rt : { k: 'option', of: rt };
export const unwrap = (rt: RT): RT => (rt.k === 'option' ? rt.of : rt);
/** The struct behind a shared or local struct type. */
export function structOf(rt: RT): Extract<RT, { k: 'struct' }> | undefined {
	if (rt.k === 'struct') return rt;
	if (rt.k === 'local') return rt.of;
}
/** Whether a type has a `Default`, so its structs can derive one. */
export function hasDefault(rt: RT): boolean {
	switch (rt.k) {
		case 'enum':
		case 'scalar':
		case 'fn':
		case 'union':
			return false;
		case 'struct':
			return rt.fields.every((f) => f.optional || hasDefault(f.rt));
		case 'local':
			return hasDefault(rt.of);
		default:
			return true;
	}
}

/** Placeholder for a shared type, resolved to its final name when components are linked. */
export const typeToken = (key: string) =>
	`__xph_type_${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
export const TYPE_TOKEN = /__xph_type_[0-9a-f]{12}/g;

/** Rust types used by one component, and the shared types they need. */
export class RustTypes {
	readonly defs = new Map<string, TypeDef>();

	/** Rust type code; shared types are written as placeholders. */
	code(rt: RT, lifetime = "'_"): string {
		switch (rt.k) {
			case 'string':
				return 'String';
			case 'number':
				return 'f64';
			case 'bool':
				return 'bool';
			case 'unit':
				return '()';
			case 'json':
				return '::xph::serde_json::Value';
			case 'scalar':
				return '::xph::Scalar';
			case 'option':
				return `Option<${this.code(rt.of, lifetime)}>`;
			case 'vec':
				return `Vec<${this.code(rt.of, lifetime)}>`;
			case 'map':
				return `::xph::IndexMap<String, ${this.code(rt.of, lifetime)}>`;
			case 'fn':
				return `Box<dyn Fn(${rt.params.map((p) => this.code(p.rt, lifetime)).join(', ')}) -> ${this.code(rt.returns, lifetime)} + ${lifetime}>`;
			case 'local':
				return rt.name === 'Server' && rt.of.fields.some((f) => f.rt.k === 'fn')
					? `Server<${lifetime}>`
					: rt.name;
			case 'enum':
			case 'struct':
			case 'union':
				return this.register(rt);
		}
	}

	/** The field holding a struct's index-signature keys, named apart from its fields. */
	extra(rt: Extract<RT, { k: 'struct' }>, lifetime?: string) {
		if (!rt.extra) return;
		const idents = new Set(fieldIdents(rt.fields));
		let rust = 'extra';
		while (idents.has(rust)) rust += '_';
		return {
			rust,
			rt: rt.extra,
			type: `::xph::IndexMap<String, ${this.code(rt.extra, lifetime)}>`,
		};
	}

	/** Variants of a union with their Rust names: tag values, else the payload's kind. */
	unionVariants(rt: Extract<RT, { k: 'union' }>) {
		const used = new Set<string>();
		const kinds: Partial<Record<RT['k'], string>> = {
			struct: 'Object',
			vec: 'List',
			map: 'Map',
			string: 'String',
			enum: 'String',
			number: 'Number',
			bool: 'Bool',
			scalar: 'Scalar',
			json: 'Json',
		};
		return rt.variants.map((variant) => {
			const base =
				variant.tag !== undefined
					? pascal(variant.tag) || 'Empty'
					: (kinds[variant.rt.k] ?? 'Value');
			let rust = base;
			for (let i = 2; used.has(rust); i++) rust = base + i;
			used.add(rust);
			return { ...variant, rust, path: `${this.code(rt)}::${rust}` };
		});
	}

	/** Fields of a struct with their Rust identifiers and types. */
	fields(rt: Extract<RT, { k: 'struct' }>, lifetime?: string) {
		const idents = fieldIdents(rt.fields);
		return rt.fields.map((f, i) => ({
			...f,
			rust: idents[i],
			type: this.code(f.optional ? option(f.rt) : f.rt, lifetime),
		}));
	}

	variants(rt: Extract<RT, { k: 'enum' }>) {
		const idents = variantIdents(rt.values);
		return rt.values.map((json, i) => ({ json, rust: idents[i] }));
	}

	/** A variant path of an enum. */
	variant(rt: Extract<RT, { k: 'enum' }>, value: string): string | undefined {
		const found = this.variants(rt).find((v) => v.json === value);
		return found && `${this.code(rt)}::${found.rust}`;
	}

	private register(rt: Extract<RT, { k: 'enum' | 'struct' | 'union' }>): string {
		const key = typeKey(rt);
		const token = typeToken(key);
		const existing = this.defs.get(key);
		if (existing) {
			if (!existing.named && rt.name) {
				existing.suggested = pascal(rt.name);
				existing.named = true;
			}
			return token;
		}
		const def: TypeDef = {
			key,
			kind: rt.k,
			suggested: pascal(rt.name ?? rt.hint) || 'Anonymous',
			named: !!rt.name,
			default: rt.k === 'struct' && hasDefault(rt),
		};
		this.defs.set(key, def);
		if (rt.k === 'enum') def.variants = this.variants(rt);
		else if (rt.k === 'union') {
			def.tag = rt.tag;
			def.variants = this.unionVariants(rt).map((v) => ({
				rust: v.rust,
				type: this.code(v.rt),
				...(v.tag === undefined ? {} : { json: v.tag }),
			}));
		} else {
			def.fields = this.fields(rt).map(({ rust, json, type, optional }) => ({
				rust,
				json,
				type,
				optional,
			}));
			const extra = this.extra(rt);
			if (extra) def.extra = { rust: extra.rust, type: extra.type };
		}
		return token;
	}
}

const isNullish = (c: Contract) => c.kind === 'null';

const byKey = (a: { key: string }, b: { key: string }) =>
	a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

/** A tagged or untagged union of distinct object and array types. */
function objectUnion(members: RT[], hint: string, alias?: string): RT {
	const memberNames = members.map((m) => (m.k === 'struct' ? m.name : undefined));
	// A union of named types is named after them, such as `ImageOrText`.
	const name =
		alias ?? (memberNames.every(Boolean) ? [...new Set(memberNames)].sort().join('Or') : undefined);
	const distinct = members.filter((m, i) => members.findIndex((other) => sameType(other, m)) === i);
	const structs = distinct.flatMap((m) => (m.k === 'struct' ? [m] : []));
	if (structs.length === distinct.length) {
		// A tag is a required property whose single literal value differs in every member.
		const tags = structs[0].fields.filter((field) =>
			structs.every((struct) => {
				const f = struct.fields.find((other) => other.json === field.json);
				return f && !f.optional && f.rt.k === 'enum' && f.rt.values.length === 1;
			}),
		);
		const value = (struct: Extract<RT, { k: 'struct' }>, tag: string) =>
			(struct.fields.find((f) => f.json === tag)!.rt as Extract<RT, { k: 'enum' }>).values[0];
		const tag = tags.find(
			(field) =>
				new Set(structs.map((struct) => value(struct, field.json))).size === structs.length,
		)?.json;
		if (tag !== undefined)
			return {
				k: 'union',
				tag,
				hint,
				...(name ? { name } : {}),
				variants: structs
					.map((struct) => ({
						tag: value(struct, tag),
						rt: { ...struct, fields: struct.fields.filter((f) => f.json !== tag) },
					}))
					.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0)),
			};
	}
	return {
		k: 'union',
		hint,
		...(name ? { name } : {}),
		variants: distinct
			.map((rt) => ({ rt, key: typeKey(rt) }))
			.sort(byKey)
			.map(({ rt }) => ({ rt })),
	};
}

/**
 * Combine union members: nullable members make an Option, scalars merge or become Scalar,
 * and different object or array types become a union enum.
 */
export function unionType(members: RT[], hint: string, name?: string): RT {
	const nullable = members.some((m) => m.k === 'unit' || m.k === 'option');
	const rest = members.flatMap((m) => (m.k === 'option' ? [m.of] : m.k === 'unit' ? [] : [m]));
	let rt: RT;
	const all = (k: RT['k']) => rest.every((m) => m.k === k);
	if (!rest.length) return { k: 'unit' };
	if (all('enum'))
		rt = {
			k: 'enum',
			values: [...new Set(rest.flatMap((m) => (m.k === 'enum' ? m.values : [])))].sort(),
			hint,
		};
	else if (rest.every((m) => m.k === 'enum' || m.k === 'string')) rt = { k: 'string' };
	else if (rest.every((m) => sameType(m, rest[0]))) rt = rest[0];
	else if (rest.every((m) => ['enum', 'string', 'number', 'bool', 'scalar'].includes(m.k)))
		rt = { k: 'scalar' };
	else if (rest.some((m) => m.k === 'json')) rt = { k: 'json' };
	else if (rest.some((m) => m.k === 'fn'))
		throw new UnsupportedType('Unions of functions are unsupported by the Rust target.');
	else rt = objectUnion(rest, hint, name);
	return nullable ? option(rt) : rt;
}

/** A Rust type for a contract, as declared by Props, Server or a child component. */
export function contractType(c: Contract, hint: string, enums = true): RT {
	switch (c.kind) {
		case 'string':
			return { k: 'string' };
		case 'number':
			return { k: 'number' };
		case 'boolean':
			return { k: 'bool' };
		case 'null':
			return { k: 'unit' };
		case 'literal':
			if (typeof c.value === 'string')
				return enums ? { k: 'enum', values: [c.value], hint } : { k: 'string' };
			return typeof c.value === 'number' ? { k: 'number' } : { k: 'bool' };
		case 'array':
			return { k: 'vec', of: contractType(c.element, hint + 'Item', enums) };
		case 'union':
			return unionType(
				c.types.map((t) => (isNullish(t) ? { k: 'unit' } : contractType(t, hint, enums))),
				hint,
			);
		case 'function':
			return {
				k: 'fn',
				params: c.parameters.map((p) => ({
					name: p.name,
					rt: contractType(p.type, hint + pascal(p.name), enums),
				})),
				returns: contractType(c.returns, hint + 'Result', enums),
			};
		case 'object': {
			const fields = Object.entries(c.fields).map(([json, f]) => ({
				json,
				optional: f.optional,
				rt: contractType(f.type, hint + pascal(json), enums),
			}));
			const extra = c.index && contractType(c.index.value, hint + 'Value', enums);
			if (extra && !fields.length) return { k: 'map', of: extra };
			return { k: 'struct', fields, hint, ...(extra ? { extra } : {}) };
		}
	}
}

/**
 * A Rust type for a TypeScript type. `widen` turns literal types into their base types, for
 * values computed in templates rather than declared by a contract.
 */
export function typeOf(
	checker: ts.TypeChecker,
	type: ts.Type,
	hint: string,
	options: { widen?: boolean; location?: ts.Node } = {},
	seen = new Set<ts.Type>(),
): RT {
	const { widen = false } = options;
	const f = type.flags;
	if (f & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return { k: 'json' };
	if (f & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)) return { k: 'unit' };
	if (f & ts.TypeFlags.StringLiteral)
		return widen
			? { k: 'string' }
			: { k: 'enum', values: [(type as ts.StringLiteralType).value], hint };
	if (f & (ts.TypeFlags.String | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping))
		return { k: 'string' };
	if (f & ts.TypeFlags.NumberLike) return { k: 'number' };
	if (f & ts.TypeFlags.BooleanLike) return { k: 'bool' };
	if (type.isIntersection()) {
		// Branded primitives, such as JSX.Element (`string & { __xphMarkup }`), are primitives.
		const primitive = type.types.find(
			(part) =>
				!!(
					part.flags &
					(ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)
				),
		);
		if (primitive) return typeOf(checker, primitive, hint, { ...options, widen: true }, seen);
	}
	if (seen.has(type))
		throw new UnsupportedType('Recursive types are unsupported by the Rust target.');
	const next = new Set(seen).add(type);
	const alias = type.aliasSymbol?.name;
	if (type.isUnion())
		return unionType(
			type.types.map((t) => typeOf(checker, t, alias ?? hint, options, next)),
			alias ?? hint,
			alias,
		);
	if (
		checker.isArrayType(type) ||
		(type.getSymbol()?.name === 'ReadonlyArray' && f & ts.TypeFlags.Object)
	)
		return {
			k: 'vec',
			of: typeOf(
				checker,
				checker.getTypeArguments(type as ts.TypeReference)[0],
				hint + 'Item',
				options,
				next,
			),
		};
	if (checker.isTupleType(type))
		throw new UnsupportedType('Tuples are unsupported by the Rust target.');
	if (f & ts.TypeFlags.Object || type.isIntersection()) {
		const signatures = type.getCallSignatures();
		if (signatures.length) {
			const signature = signatures[0];
			const declaration = signature.getDeclaration();
			return {
				k: 'fn',
				params: signature.parameters.map((p) => ({
					name: p.name,
					rt: typeOf(
						checker,
						checker.getTypeOfSymbolAtLocation(p, declaration ?? options.location!),
						hint + pascal(p.name),
						options,
						next,
					),
				})),
				returns: typeOf(checker, signature.getReturnType(), hint + 'Result', options, next),
			};
		}
		const symbolName = type.getSymbol()?.name;
		const name = alias ?? (symbolName && !symbolName.startsWith('__') ? symbolName : undefined);
		const indexes = checker.getIndexInfosOfType(type);
		const properties = type.getProperties();
		const extra = indexes.length
			? typeOf(checker, indexes[0].type, (name ?? hint) + 'Value', options, next)
			: undefined;
		if (extra && !properties.length) return { k: 'map', of: extra };
		const fields: Field[] = properties.map((property) => {
			const optional = !!(property.flags & ts.SymbolFlags.Optional);
			let value = checker.getTypeOfSymbolAtLocation(
				property,
				property.valueDeclaration ?? options.location!,
			);
			if (optional) value = checker.getNonNullableType(value);
			// Declared fields keep literal types so they become enums.
			return {
				json: property.name,
				optional,
				rt: typeOf(
					checker,
					value,
					(name && name !== 'Props' && name !== 'Server' ? name : hint) + pascal(property.name),
					{ ...options, widen: false },
					next,
				),
			};
		});
		return { k: 'struct', fields, hint, ...(name ? { name } : {}), ...(extra ? { extra } : {}) };
	}
	throw new UnsupportedType(`Unsupported type for the Rust target: ${checker.typeToString(type)}.`);
}

/** A Rust string literal. */
export function rustString(text: string): string {
	let out = '"';
	for (const char of text) {
		const code = char.codePointAt(0)!;
		if (char === '"') out += '\\"';
		else if (char === '\\') out += '\\\\';
		else if (char === '\n') out += '\\n';
		else if (char === '\r') out += '\\r';
		else if (char === '\t') out += '\\t';
		else if (code >= 0xd800 && code <= 0xdfff) out += '\\u{fffd}';
		else if (code < 0x20 || code === 0x7f) out += `\\u{${code.toString(16)}}`;
		else out += char;
	}
	return out + '"';
}

/** A Rust `f64` literal. */
export function rustNumber(value: number): string {
	if (Number.isNaN(value)) return 'f64::NAN';
	if (value === Infinity) return 'f64::INFINITY';
	if (value === -Infinity) return 'f64::NEG_INFINITY';
	if (Object.is(value, -0)) return '(-0.0_f64)';
	const text = String(Math.abs(value)).replace('e+', 'e');
	const literal = (/[.e]/.test(text) ? text : text + '.0') + '_f64';
	return value < 0 ? `(-${literal})` : literal;
}
