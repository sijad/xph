import { createHash } from 'node:crypto';
import * as ts from './ts.js';
import type { Contract } from './types.js';
import { builtinOf } from './builtins.js';

/*
 * The type model shared by the statically typed targets (Rust and Go): TypeScript types and
 * contracts as target-neutral descriptions that each target turns into its own type code.
 */

/**
 * A typed-target representation of a TypeScript type. Object types become structs, string
 * literal unions become enums, `T | null | undefined` becomes an optional and mixed scalar
 * unions become a scalar type.
 */
export type RT =
	| { k: 'string' | 'number' | 'bool' | 'unit' | 'json' | 'scalar' | 'date' }
	| { k: 'enum'; values: string[]; name?: string; hint: string }
	| { k: 'option'; of: RT }
	| { k: 'vec'; of: RT }
	/** A dictionary. `key` marks a JavaScript `Map`, which is an object to the other languages. */
	| { k: 'map'; of: RT; key?: 'string' | 'number' }
	/**
	 * `extra` holds the keys of an index signature next to declared properties. `literal` marks the
	 * type of an object literal: TypeScript lets templates read what only other items of its list
	 * have, which is undefined.
	 */
	| {
			k: 'struct';
			fields: Field[];
			extra?: RT;
			literal?: boolean;
			name?: string;
			hint: string;
	  }
	/**
	 * A union of different object or array types. With `tag`, a property whose literal value
	 * tells the variants apart, it is an internally tagged enum and the variants' structs
	 * omit the tag; otherwise the first variant that converts is taken.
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

export class UnsupportedType extends Error {}

/** PascalCase, for type and variant names. */
export function pascal(name: string): string {
	const words = name
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean);
	const text = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
	return /^[0-9]/.test(text) ? 'V' + text : text;
}

/** A canonical description, equal for structurally identical types regardless of names. */
export function typeKey(rt: RT): string {
	switch (rt.k) {
		case 'enum':
			return `enum(${rt.values.map((v) => JSON.stringify(v)).join(',')})`;
		case 'option':
		case 'vec':
			return `${rt.k}(${typeKey(rt.of)})`;
		case 'map':
			return `map${rt.key ? `[${rt.key}]` : ''}(${typeKey(rt.of)})`;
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

/** Placeholder for a shared type, resolved to its final name when components are linked. */
export const typeToken = (key: string) =>
	`__xph_type_${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
export const TYPE_TOKEN = /__xph_type_[0-9a-f]{12}/g;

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
 * Type conversions for one target; `language` names it in unsupported-type errors, such as
 * "Tuples are unsupported by the Go target."
 */
export interface TypeModel {
	/**
	 * Combine union members: nullable members make an optional, scalars merge or become a
	 * scalar, and different object or array types become a union.
	 */
	unionType(members: RT[], hint: string, name?: string): RT;
	/** A target type for a contract, as declared by Props, Server or a child component. */
	contractType(c: Contract, hint: string, enums?: boolean): RT;
	/**
	 * A target type for a TypeScript type. `widen` turns literal types into their base types,
	 * for values computed in templates rather than declared by a contract.
	 */
	typeOf(
		checker: ts.Checker,
		type: ts.Type,
		hint: string,
		options?: { widen?: boolean; location?: ts.Node },
		seen?: Set<ts.Type>,
	): RT;
}

export function typeModel(language: string): TypeModel {
	/**
	 * Combine union members: nullable members make an Option, scalars merge or become Scalar,
	 * and different object or array types become a union enum.
	 */
	function unionType(members: RT[], hint: string, name?: string): RT {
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
			throw new UnsupportedType(`Unions of functions are unsupported by the ${language} target.`);
		else rt = objectUnion(rest, hint, name);
		return nullable ? option(rt) : rt;
	}

	/** A target type for a contract, as declared by Props, Server or a child component. */
	function contractType(c: Contract, hint: string, enums = true): RT {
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
			case 'date':
				return { k: 'date' };
			case 'map':
				return { k: 'map', key: c.key, of: contractType(c.value, hint + 'Value', enums) };
			case 'union':
				return unionType(
					c.types.map((t) => (isNullish(t) ? { k: 'unit' } : contractType(t, hint, enums))),
					hint,
				);
			case 'function':
				return {
					k: 'fn',
					params: c.parameters.map((p) => {
						const rt = contractType(p.type, hint + pascal(p.name), enums);
						return { name: p.name, rt: p.optional ? option(rt) : rt };
					}),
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
	 * A target type for a TypeScript type. `widen` turns literal types into their base types, for
	 * values computed in templates rather than declared by a contract.
	 */
	function typeOf(
		checker: ts.Checker,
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
		if (type.isIntersectionType()) {
			// Branded primitives, such as JSX.Element (`string & { __xphMarkup }`), are primitives.
			const primitive = type
				.getTypes()
				.find(
					(part) =>
						!!(
							part.flags &
							(ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)
						),
				);
			if (primitive) return typeOf(checker, primitive, hint, { ...options, widen: true }, seen);
		}
		if (seen.has(type))
			throw new UnsupportedType(`Recursive types are unsupported by the ${language} target.`);
		const next = new Set(seen).add(type);
		checker.load([type]);
		const alias = type.getAliasSymbol()?.name;
		if (type.isUnionType())
			return unionType(
				type.getTypes().map((t) => typeOf(checker, t, alias ?? hint, options, next)),
				alias ?? hint,
				alias,
			);
		if (
			checker.isArrayType(type) ||
			(type.getSymbol()?.name === 'ReadonlyArray' && f & ts.TypeFlags.Object)
		) {
			const item = checker.getTypeArguments(type as ts.TypeReference)[0];
			// The type of `[]`: any item type will do, as there are no items.
			if (item.flags & ts.TypeFlags.Never) return { k: 'vec', of: { k: 'unit' } };
			return { k: 'vec', of: typeOf(checker, item, hint + 'Item', options, next) };
		}
		if (checker.isTupleType(type))
			throw new UnsupportedType(`Tuples are unsupported by the ${language} target.`);
		const builtin = builtinOf(checker, type);
		if (builtin?.kind === 'date') return { k: 'date' };
		if (builtin)
			return {
				k: 'map',
				key: builtin.key,
				of: typeOf(checker, builtin.value, hint + 'Value', options, next),
			};
		if (f & ts.TypeFlags.Object || type.isIntersectionType()) {
			const signatures = type.getCallSignatures();
			if (signatures.length) {
				const signature = signatures[0];
				const parameters = signature.getParameters();
				const types = checker.getTypesOfSymbols(parameters);
				const declaration = signature.declaration?.resolve() as ts.SignatureDeclaration | undefined;
				return {
					k: 'fn',
					params: parameters.map((p, i) => {
						const optional = !!declaration?.parameters[i]?.questionToken;
						// As for an optional field, the type without `undefined` keeps its name.
						const type = optional ? checker.getNonNullableType(types[i]) : types[i];
						const rt = typeOf(checker, type, hint + pascal(p.name), options, next);
						return { name: p.name, rt: optional ? option(rt) : rt };
					}),
					returns: typeOf(checker, signature.getReturnType(), hint + 'Result', options, next),
				};
			}
			const symbolName = type.getSymbol()?.name;
			const name = alias ?? (symbolName && !symbolName.startsWith('__') ? symbolName : undefined);
			const indexes = checker.getIndexInfosOfType(type);
			const properties = type.getProperties();
			const extra = indexes.length
				? typeOf(checker, indexes[0].valueType, (name ?? hint) + 'Value', options, next)
				: undefined;
			if (extra && !properties.length) return { k: 'map', of: extra };
			const types = checker.getTypesOfSymbols(properties);
			checker.load(types);
			const literal = symbolName === '__object';
			const fields: Field[] = properties.flatMap((property, i) => {
				let value = types[i];
				let optional = !!(property.flags & ts.SymbolFlags.Optional);
				if (!optional && literal) {
					// JSON leaves out `b` of `{ a, b: undefined }`, as it does an optional property.
					const flags = ts.members(value).map((member) => member.flags);
					optional =
						flags.length > 1 &&
						flags.some((flag) => flag & ts.TypeFlags.Undefined) &&
						!flags.some((flag) => flag & ts.TypeFlags.Null);
				}
				if (optional) value = checker.getNonNullableType(value);
				// TypeScript adds `b?: undefined` to `{ a: 1 }` in a list that also has `{ b: 2 }`.
				if (optional && value.flags & ts.TypeFlags.Never) return [];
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
			return {
				k: 'struct',
				fields,
				hint,
				...(name ? { name } : {}),
				...(extra ? { extra } : {}),
				...(literal ? { literal } : {}),
			};
		}
		throw new UnsupportedType(
			`Unsupported type for the ${language} target: ${checker.typeToString(type)}.`,
		);
	}

	return { unionType, contractType, typeOf };
}
