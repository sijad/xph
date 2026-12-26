import { TypedTypes, uniqueNames, type TypeDef } from '../typed/types.js';
import { pascal, typeModel, unwrap, type Field, type RT } from '../value-types.js';

/** A shared type, written to the generated `types` module. */
export interface RustTypeDef extends TypeDef {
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
	const methods = fields.filter((f) => f.rt.k === 'fn');
	const used = new Set<string>();
	return methods.map((field) => {
		let param = pascal(field.json) + 'Fn';
		for (let n = 2; used.has(param); n++) param = pascal(field.json) + n + 'Fn';
		used.add(param);
		return { field, param };
	});
}

/** Rust types used by one component, and the shared types they need. */
export class RustTypes extends TypedTypes<RustTypeDef> {
	readonly model = typeModel('Rust');
	protected readonly extraName = 'extra';

	/** Rust type code; shared types are written as placeholders. */
	code(rt: RT): string {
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
				return `Option<${this.code(rt.of)}>`;
			case 'vec':
				return `Vec<${this.code(rt.of)}>`;
			case 'map':
				return `::xph::IndexMap<String, ${this.code(rt.of)}>`;
			case 'fn':
				// A bound: Server methods are generic closures, as `serverMethods` declares them.
				return `Fn(${rt.params.map((p) => this.param(p.rt)).join(', ')}) -> ${this.code(rt.returns)}`;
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
	private param(rt: RT): string {
		if (byValue(rt)) return this.code(rt);
		if (rt.k === 'option') return `Option<${this.param(rt.of)}>`;
		if (rt.k === 'string') return '&str';
		if (rt.k === 'vec') return `&[${this.code(rt.of)}]`;
		return `&${this.code(rt)}`;
	}

	fieldIdents(fields: Field[]) {
		return uniqueNames(
			fields.map((field) => fieldIdent(field.json)),
			'_',
		);
	}
	protected variantName(tag: string) {
		return pascal(tag);
	}
	override unionVariants(rt: Extract<RT, { k: 'union' }>) {
		return super
			.unionVariants(rt)
			.map((variant) => ({ ...variant, path: `${this.code(rt)}::${variant.ident}` }));
	}
	protected enumVariants(rt: Extract<RT, { k: 'enum' }>) {
		const idents = uniqueNames(rt.values.map((value) => pascal(value) || 'Empty'));
		return rt.values.map((json, i) => ({ json, ident: idents[i] }));
	}
	protected define(def: TypeDef, rt: RT) {
		return { ...def, default: rt.k === 'struct' && hasDefault(rt) };
	}

	/** A variant path of an enum. */
	variant(rt: Extract<RT, { k: 'enum' }>, value: string): string | undefined {
		const found = this.enumVariants(rt).find((v) => v.json === value);
		return found && `${this.code(rt)}::${found.ident}`;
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
