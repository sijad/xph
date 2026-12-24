import {
	TYPE_TOKEN,
	UnsupportedType,
	isOption,
	option,
	pascal,
	sameType,
	structOf,
	typeKey,
	typeModel,
	typeToken,
	unwrap,
	type Field,
	type RT,
	type TypeModel,
	type Variant,
} from '../value-types.js';

export {
	TYPE_TOKEN,
	UnsupportedType,
	isOption,
	option,
	pascal,
	sameType,
	structOf,
	typeKey,
	typeToken,
	unwrap,
	type Field,
	type RT,
	type Variant,
};
const model: TypeModel = typeModel('Rust');
export const unionType: TypeModel['unionType'] = model.unionType;
export const contractType: TypeModel['contractType'] = model.contractType;
export const typeOf: TypeModel['typeOf'] = model.typeOf;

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

/** A Rust module name for a component id: `ui/PageHeader` becomes `ui_page_header`. */
export function moduleName(id: string): string {
	const ident = fieldIdent(id.replace(/\//g, '_').replace(/\.\.\./g, '_rest_')).replace(/^r#/, '');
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

/** Types whose values are copied, so that Server methods take them by value. */
const BY_VALUE = new Set<RT['k']>(['number', 'bool', 'unit', 'enum', 'date']);
export const byValue = (rt: RT): boolean => BY_VALUE.has(unwrap(rt).k);

/** `<A, B>`, or nothing for no parameters. */
export const generics = (params: string[]) => (params.length ? `<${params.join(', ')}>` : '');

/**
 * The methods of a Server and their type parameters: each is a closure of its own type, so
 * Rust infers whether a Server is `Send`, and calls don't go through a pointer.
 */
export function serverMethods<F extends { rt: RT; json: string }>(fields: F[]) {
	const used = new Set<string>();
	return fields
		.filter((f) => f.rt.k === 'fn')
		.map((field) => {
			let param = pascal(field.json) + 'Fn';
			for (let n = 2; used.has(param); n++) param = pascal(field.json) + n + 'Fn';
			used.add(param);
			return { field, param };
		});
}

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
				return '::xph::Data';
			case 'date':
				return '::xph::Date';
			case 'scalar':
				return '::xph::Scalar';
			case 'option':
				return `Option<${this.code(rt.of, lifetime)}>`;
			case 'vec':
				return `Vec<${this.code(rt.of, lifetime)}>`;
			case 'map':
				return `::xph::IndexMap<String, ${this.code(rt.of, lifetime)}>`;
			case 'fn':
				// A bound: Server methods are generic closures, as `serverMethods` declares them.
				return `Fn(${rt.params.map((p) => this.param(p.rt, lifetime)).join(', ')}) -> ${this.code(rt.returns, lifetime)}`;
			case 'local':
				return rt.name === 'Server'
					? `Server${generics(serverMethods(rt.of.fields).map(() => '_'))}`
					: rt.name;
			case 'enum':
			case 'struct':
			case 'union':
				return this.register(rt);
		}
	}

	/** The type of a Server method's parameter: borrowed, so that a call copies no data. */
	private param(rt: RT, lifetime?: string): string {
		if (byValue(rt)) return this.code(rt, lifetime);
		if (rt.k === 'option') return `Option<${this.param(rt.of, lifetime)}>`;
		if (rt.k === 'string') return '&str';
		if (rt.k === 'vec') return `&[${this.code(rt.of, lifetime)}]`;
		return `&${this.code(rt, lifetime)}`;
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
			date: 'Date',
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
