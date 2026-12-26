import {
	option,
	pascal,
	typeKey,
	typeToken,
	type Field,
	type RT,
	type TypeModel,
} from '../value-types.js';

/** A field, or a variant, with its name in the generated code. */
export interface TypeDefField {
	ident: string;
	json: string;
	type: string;
	optional: boolean;
}

/** A shared type of the generated code, which linking names and declares. */
export interface TypeDef {
	key: string;
	kind: 'struct' | 'enum' | 'union';
	/** The preferred name: a TypeScript interface or alias name, else a path such as `PageItems`. */
	suggested: string;
	/** Whether `suggested` comes from a declared TypeScript name. */
	named: boolean;
	/** Whether Props or Server use the type, so that the application may name it. */
	contract: boolean;
	fields?: TypeDefField[];
	/** Index-signature keys of a struct, next to its fields. */
	extra?: { ident: string; type: string };
	/** Enum values, or union variants with their payload types and tags. */
	variants?: { ident: string; json?: string; type?: string }[];
	/** The tag property of a tagged union. */
	tag?: string;
}

type Shared = Extract<RT, { k: 'enum' | 'struct' | 'union' }>;

/** Names of union variants without a tag, by the kind of their payload. */
const KINDS: Partial<Record<RT['k'], string>> = {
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

/** The names, each made unique by a number where an earlier one is the same. */
export function uniqueNames(names: string[], separator = ''): string[] {
	const used = new Set<string>();
	return names.map((name) => {
		let unique = name;
		for (let i = 2; used.has(unique); i++) unique = name + separator + i;
		used.add(unique);
		return unique;
	});
}

/** The types that one component uses in a statically typed language, and the shared ones they need. */
export abstract class TypedTypes<D extends TypeDef = TypeDef> {
	readonly defs = new Map<string, D>();
	private inContract = false;
	/** Converts TypeScript types and contracts for the target. */
	abstract readonly model: TypeModel;
	/** The name of the field with a struct's index-signature keys. */
	protected abstract readonly extraName: string;

	/** The code of a type; shared types are written as placeholders. */
	abstract code(rt: RT): string;
	/** Field names of a struct, unique within it. */
	abstract fieldIdents(fields: Field[]): string[];
	/** The name of a union variant with this tag value. */
	protected abstract variantName(tag: string): string;
	protected abstract enumVariants(
		rt: Extract<RT, { k: 'enum' }>,
	): { ident: string; json: string }[];
	/** A new shared type, before its members are known. */
	protected abstract define(def: TypeDef, rt: Shared): D;

	/** Register the types of Props or Server, before the template's: it must not name them. */
	declareContract(rt: Extract<RT, { k: 'struct' }>) {
		this.inContract = true;
		try {
			this.fields(rt);
			this.extra(rt);
		} finally {
			this.inContract = false;
		}
	}

	/** The field holding a struct's index-signature keys, named apart from its fields. */
	extra(rt: Extract<RT, { k: 'struct' }>) {
		if (!rt.extra) return;
		const idents = new Set(this.fieldIdents(rt.fields));
		let ident = this.extraName;
		while (idents.has(ident)) ident += '_';
		return { ident, rt: rt.extra, type: this.code({ k: 'map', of: rt.extra }) };
	}

	/** Fields of a struct with their names and types in the generated code. */
	fields(rt: Extract<RT, { k: 'struct' }>) {
		const idents = this.fieldIdents(rt.fields);
		return rt.fields.map((f, i) => ({
			...f,
			ident: idents[i],
			type: this.code(f.optional ? option(f.rt) : f.rt),
		}));
	}

	/** Variants of a union with their names: tag values, else the payload's kind. */
	unionVariants(rt: Extract<RT, { k: 'union' }>) {
		const idents = uniqueNames(
			rt.variants.map(({ tag, rt }) =>
				tag !== undefined ? this.variantName(tag) || 'Empty' : (KINDS[rt.k] ?? 'Value'),
			),
		);
		return rt.variants.map((variant, i) => ({ ...variant, ident: idents[i] }));
	}

	/** Record a shared type, and return the placeholder of its name. */
	protected register(rt: Shared): string {
		const key = typeKey(rt);
		const token = typeToken(key);
		const existing = this.defs.get(key);
		if (existing) {
			if (!existing.named && rt.name && existing.contract === this.inContract) {
				existing.suggested = pascal(rt.name);
				existing.named = true;
			}
			return token;
		}
		const def = this.define(
			{
				key,
				kind: rt.k,
				suggested: pascal(rt.name ?? rt.hint) || 'Anonymous',
				named: !!rt.name,
				contract: this.inContract,
			},
			rt,
		);
		// Before its members, which may use the type too.
		this.defs.set(key, def);
		if (rt.k === 'enum') def.variants = this.enumVariants(rt);
		else if (rt.k === 'union') {
			def.tag = rt.tag;
			def.variants = this.unionVariants(rt).map((v) => ({
				ident: v.ident,
				type: this.code(v.rt),
				...(v.tag === undefined ? {} : { json: v.tag }),
			}));
		} else {
			def.fields = this.fields(rt).map(({ ident, json, type, optional }) => ({
				ident,
				json,
				type,
				optional,
			}));
			const extra = this.extra(rt);
			if (extra) def.extra = { ident: extra.ident, type: extra.type };
		}
		return token;
	}
}
