import { rustNumber, rustString } from './types.js';

/**
 * `xph::ToData`/`xph::FromData` impls for generated types. Rendering converts values through
 * them wherever a type is erased (spreads, styles, slot arguments, casts between components),
 * so they define the JSON-like shape of every generated type. With `rust: { serde: true }`,
 * the serde derives from `serdeAttributes` must produce and accept the same shapes.
 */

export interface DataField {
	ident: string;
	json: string;
	type: string;
	optional: boolean;
}

const list = (values: string[]) => `&[${values.map(rustString).join(', ')}]`;

/** Impls for a struct: an object with its fields, then its index-signature keys. */
export function structData(
	name: string,
	fields: DataField[],
	extra: { ident: string } | undefined,
): string {
	return structToData(name, fields, extra) + structFromData(name, fields, extra);
}

/**
 * The `ToData` impl of a struct. `generics` declares the impl's lifetimes, such as `<'a>` for
 * a Server struct that holds methods; callers leave such fields out, since they are no data.
 */
export function structToData(
	name: string,
	fields: DataField[],
	extra: { ident: string } | undefined,
	generics = '',
): string {
	let to = `impl${generics} ::xph::ToData for ${name} {\n\tfn to_data(&self) -> ::xph::Data {\n\t\t#[allow(unused_mut)]\n\t\tlet mut map = ::xph::IndexMap::new();\n`;
	for (const f of fields)
		to += f.optional
			? `\t\tif let Some(value) = &self.${f.ident} {\n\t\t\tmap.insert(${rustString(f.json)}.to_owned(), ::xph::ToData::to_data(value));\n\t\t}\n`
			: `\t\tmap.insert(${rustString(f.json)}.to_owned(), ::xph::ToData::to_data(&self.${f.ident}));\n`;
	if (extra)
		to += `\t\tfor (key, value) in &self.${extra.ident} {\n\t\t\tmap.insert(key.clone(), ::xph::ToData::to_data(value));\n\t\t}\n`;
	to += `\t\t::xph::Data::Map(map)\n\t}\n}\n\n`;
	return to;
}

function structFromData(
	name: string,
	fields: DataField[],
	extra: { ident: string } | undefined,
): string {
	// Locals are numbered, so field names such as `map` can't shadow them.
	let from = `impl ::xph::FromData for ${name} {\n\tfn from_data(data: ::xph::Data) -> ::xph::Result<Self> {\n\t\t#[allow(unused_mut)]\n\t\tlet mut __xph_map = ::xph::de::object(data, ${rustString('struct ' + name)})?;\n`;
	const values: string[] = [];
	for (const [i, f] of fields.entries()) {
		from += `\t\tlet __xph_${i} = ::xph::de::field(&mut __xph_map, ${rustString(f.json)})?;\n`;
		values.push(`${f.ident}: __xph_${i}`);
	}
	if (extra) values.push(`${extra.ident}: ::xph::de::rest(__xph_map)?`);
	from += `\t\tOk(Self { ${values.join(', ')} })\n\t}\n}\n\n`;
	return from;
}

/** Impls for a string-literal enum: its values as strings. */
export function enumData(name: string, variants: { ident: string; json: string }[]): string {
	let code = `impl ::xph::ToData for ${name} {\n\tfn to_data(&self) -> ::xph::Data {\n\t\t::xph::Data::Str(self.as_str().to_owned())\n\t}\n}\n\n`;
	code += `impl ::xph::FromData for ${name} {\n\tfn from_data(data: ::xph::Data) -> ::xph::Result<Self> {\n\t\tlet value = ::xph::de::variant(data)?;\n\t\tmatch value.as_str() {\n`;
	for (const v of variants) code += `\t\t\t${rustString(v.json)} => Ok(Self::${v.ident}),\n`;
	code += `\t\t\tother => Err(::xph::unknown_variant(other, ${list(variants.map((v) => v.json))})),\n\t\t}\n\t}\n}\n\n`;
	return code;
}

/**
 * Impls for a union of object or array types. A tagged union puts the tag first and its
 * variant's fields after it; an untagged one takes the first variant that converts.
 */
export function unionData(
	name: string,
	variants: { ident: string; json?: string; type?: string }[],
	tag: string | undefined,
): string {
	let to = `impl ::xph::ToData for ${name} {\n\tfn to_data(&self) -> ::xph::Data {\n\t\tmatch self {\n`;
	for (const v of variants)
		to +=
			tag === undefined
				? `\t\t\tSelf::${v.ident}(value) => ::xph::ToData::to_data(value),\n`
				: `\t\t\tSelf::${v.ident}(value) => {\n\t\t\t\tlet mut map = ::xph::IndexMap::new();\n\t\t\t\tmap.insert(${rustString(tag)}.to_owned(), ::xph::Data::Str(${rustString(v.json!)}.to_owned()));\n\t\t\t\tif let ::xph::Data::Map(fields) = ::xph::ToData::to_data(value) {\n\t\t\t\t\tmap.extend(fields);\n\t\t\t\t}\n\t\t\t\t::xph::Data::Map(map)\n\t\t\t}\n`;
	to += `\t\t}\n\t}\n}\n\n`;

	let from = `impl ::xph::FromData for ${name} {\n\tfn from_data(data: ::xph::Data) -> ::xph::Result<Self> {\n`;
	if (tag === undefined) {
		for (const v of variants)
			from += `\t\tif let Ok(value) = <${v.type} as ::xph::FromData>::from_data(data.clone()) {\n\t\t\treturn Ok(Self::${v.ident}(value));\n\t\t}\n`;
		from += `\t\tErr(::xph::de::no_variant(${rustString(name)}))\n`;
	} else {
		from += `\t\tlet mut map = ::xph::de::object(data, ${rustString('internally tagged enum ' + name)})?;\n`;
		from += `\t\tlet tag = match map.shift_remove(${rustString(tag)}) {\n\t\t\tSome(tag) => ::xph::de::variant(tag)?,\n\t\t\tNone => return Err(::xph::Error::new(${rustString('missing field `' + tag + '`')})),\n\t\t};\n`;
		from += `\t\tlet data = ::xph::Data::Map(map);\n\t\tmatch tag.as_str() {\n`;
		for (const v of variants)
			from += `\t\t\t${rustString(v.json!)} => Ok(Self::${v.ident}(::xph::FromData::from_data(data)?)),\n`;
		from += `\t\t\tother => Err(::xph::unknown_variant(other, ${list(variants.map((v) => v.json!))})),\n\t\t}\n`;
	}
	from += `\t}\n}\n\n`;
	return to + from;
}

/** A Rust expression building `value` as an `xph::Data`, for build-time values. */
export function dataLiteral(value: unknown): string {
	if (value === null || value === undefined) return '::xph::Data::Null';
	if (typeof value === 'boolean') return `::xph::Data::Bool(${value})`;
	if (typeof value === 'number') return `::xph::Data::Num(${rustNumber(value)})`;
	if (typeof value === 'string') return `::xph::Data::Str(String::from(${rustString(value)}))`;
	if (Array.isArray(value)) return `::xph::Data::List(vec![${value.map(dataLiteral).join(', ')}])`;
	const entries = Object.entries(value as object).map(
		([key, item]) => `(String::from(${rustString(key)}), ${dataLiteral(item)})`,
	);
	return `::xph::Data::Map(::xph::IndexMap::from([${entries.join(', ')}]))`;
}

/** The serde derive for `rust: { serde: true }`, matching the `Data` shapes above. */
export const SERDE_DERIVE = '::xph::serde::Serialize, ::xph::serde::Deserialize';

/** serde attributes of a struct field, matching `structData`. */
export function serdeFieldAttributes(f: { ident: string; json: string; optional: boolean }) {
	const attrs = [];
	if (f.ident.replace(/^r#/, '') !== f.json) attrs.push(`rename = ${rustString(f.json)}`);
	if (f.optional) attrs.push('default', 'skip_serializing_if = "Option::is_none"');
	return attrs.length ? `\t#[serde(${attrs.join(', ')})]\n` : '';
}
