import { createHash } from 'node:crypto';
import {
	TYPE_TOKEN,
	option,
	pascal,
	typeKey,
	typeModel,
	typeToken,
	type Field,
	type RT,
	type TypeModel,
} from '../value-types.js';

export { TYPE_TOKEN };

const model: TypeModel = typeModel('Go');
export const unionType: TypeModel['unionType'] = model.unionType;
export const contractType: TypeModel['contractType'] = model.contractType;
export const typeOf: TypeModel['typeOf'] = model.typeOf;

/** A shared type, written to the generated `types.xph.go`. */
export interface GoTypeDef {
	key: string;
	kind: 'struct' | 'enum' | 'union';
	/** The preferred name: a TypeScript interface or alias name, else a path such as `PageItems`. */
	suggested: string;
	/** Whether `suggested` comes from a declared TypeScript name. */
	named: boolean;
	fields?: { go: string; json: string; type: string; optional: boolean }[];
	/** Index-signature keys of a struct, next to its fields. */
	extra?: { go: string; type: string };
	/** Enum values, or union variants with their payload types and tags. */
	variants?: { go: string; json?: string; type?: string }[];
	/** The tag property of a tagged union. */
	tag?: string;
}

/** Words Go spells in capitals, as `golint` expects. */
const INITIALISMS = new Set(
	'api ascii css dns html http https id ip js json sql ssh tls ui uri url utf8 uuid xml'.split(' '),
);

/** An exported Go identifier for a JavaScript name: `pageTitle` → `PageTitle`, `id` → `ID`. */
export function exported(name: string): string {
	const words = name
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean);
	let text = words
		.map((w) =>
			INITIALISMS.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1),
		)
		.join('');
	if (!text) text = 'Field';
	return /^[0-9]/.test(text) ? 'V' + text : text;
}

/** Unique exported field names of a struct. */
export function fieldIdents(fields: Field[]): string[] {
	const used = new Set<string>();
	return fields.map((field) => {
		const base = exported(field.json);
		let ident = base;
		for (let i = 2; used.has(ident); i++) ident = base + i;
		used.add(ident);
		return ident;
	});
}

/** A file name for a component id: `ui/PageHeader` → `ui_page_header`. */
export function moduleName(id: string): string {
	const name = id
		.replace(/\//g, '_')
		.replace(/\.\.\./g, '_rest_')
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
		.replace(/[^A-Za-z0-9_]+/g, '_')
		.toLowerCase();
	if (!name) return 'component';
	// types.xph.go and manifest.xph.go are the linker's.
	if (['types', 'manifest'].includes(name)) return name + '_';
	// go build ignores files starting with `_` or `.`, and builds a file whose name ends in
	// `_<GOOS>` or `_<GOARCH>` only on that platform.
	if (name.startsWith('_')) return 'x' + name;
	// A trailing `_test` is skipped before the check.
	const parts = name.split('_');
	if (parts.at(-1) === 'test') parts.pop();
	return parts.length > 1 && GO_PLATFORMS.has(parts.at(-1)!) ? name + '_' : name;
}

/** GOOS and GOARCH values that go build reads in file names. */
const GO_PLATFORMS = new Set(
	'aix android darwin dragonfly freebsd hurd illumos ios js linux nacl netbsd openbsd plan9 solaris unix wasip1 windows zos 386 amd64 amd64p32 arm armbe arm64 arm64be loong64 mips mipsle mips64 mips64le mips64p32 mips64p32le ppc ppc64 ppc64le riscv riscv64 s390 s390x sparc sparc64 wasm'.split(
		' ',
	),
);

/** The preferred Go name of a component: its file name, such as `Button` for `ui/Button`. */
export const componentName = (id: string) => exported(id.split('/').at(-1)!);

/** Placeholder for a component's Go name, resolved when components are linked. */
export const componentToken = (id: string) =>
	`__xph_comp_${createHash('sha256').update(id).digest('hex').slice(0, 12)}`;
export const COMPONENT_TOKEN = /__xph_comp_[0-9a-f]{12}/g;

/** Go types used by one component, and the shared types they need. */
export class GoTypes {
	readonly defs = new Map<string, GoTypeDef>();

	/** `component` is the token of the component whose Props and Server are local. */
	constructor(readonly component: string) {}

	/** Go type code; shared types are written as placeholders. */
	code(rt: RT): string {
		switch (rt.k) {
			case 'string':
				return 'string';
			case 'number':
				return 'float64';
			case 'bool':
				return 'bool';
			case 'unit':
				return 'xph.Null';
			case 'json':
				return 'xph.Data';
			case 'date':
				return 'xph.Date';
			case 'scalar':
				return 'xph.Scalar';
			case 'option':
				return `*${this.code(rt.of)}`;
			case 'vec':
				return `[]${this.code(rt.of)}`;
			case 'map':
				return `xph.Map[${this.code(rt.of)}]`;
			case 'fn': {
				const returns = this.code(rt.returns);
				return `func(${rt.params.map((p) => this.code(p.rt)).join(', ')}) ${returns}`;
			}
			case 'local':
				return this.component + rt.name;
			case 'enum':
			case 'struct':
			case 'union':
				return this.register(rt);
		}
	}

	/** The field holding a struct's index-signature keys, named apart from its fields. */
	extra(rt: Extract<RT, { k: 'struct' }>) {
		if (!rt.extra) return;
		const idents = new Set(fieldIdents(rt.fields));
		let go = 'Extra';
		while (idents.has(go)) go += '_';
		return { go, rt: rt.extra, type: `xph.Map[${this.code(rt.extra)}]` };
	}

	/** Fields of a struct with their Go names and types. */
	fields(rt: Extract<RT, { k: 'struct' }>) {
		const idents = fieldIdents(rt.fields);
		return rt.fields.map((f, i) => ({
			...f,
			go: idents[i],
			type: this.code(f.optional ? option(f.rt) : f.rt),
		}));
	}

	/** Variants of a union with their field names: tag values, else the payload's kind. */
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
					? exported(variant.tag) || 'Empty'
					: (kinds[variant.rt.k] ?? 'Value');
			let go = base;
			for (let i = 2; used.has(go); i++) go = base + i;
			used.add(go);
			return { ...variant, go };
		});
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
		const def: GoTypeDef = {
			key,
			kind: rt.k,
			suggested: pascal(rt.name ?? rt.hint) || 'Anonymous',
			named: !!rt.name,
		};
		this.defs.set(key, def);
		if (rt.k === 'enum') def.variants = rt.values.map((json) => ({ go: '', json }));
		else if (rt.k === 'union') {
			def.tag = rt.tag;
			def.variants = this.unionVariants(rt).map((v) => ({
				go: v.go,
				type: this.code(v.rt),
				...(v.tag === undefined ? {} : { json: v.tag }),
			}));
		} else {
			def.fields = this.fields(rt).map(({ go, json, type, optional }) => ({
				go,
				json,
				type,
				optional,
			}));
			const extra = this.extra(rt);
			if (extra) def.extra = { go: extra.go, type: extra.type };
		}
		return token;
	}
}

/** A Go string literal. */
export function goString(text: string): string {
	let out = '"';
	for (const char of text) {
		const code = char.codePointAt(0)!;
		if (char === '"') out += '\\"';
		else if (char === '\\') out += '\\\\';
		else if (char === '\n') out += '\\n';
		else if (char === '\r') out += '\\r';
		else if (char === '\t') out += '\\t';
		else if (code >= 0xd800 && code <= 0xdfff) out += '\\ufffd';
		else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`;
		else if (code === 0x2028 || code === 0x2029 || code === 0xfeff)
			out += `\\u${code.toString(16)}`;
		else out += char;
	}
	return out + '"';
}

/** A Go `float64` expression. */
export function goNumber(value: number): string {
	if (Number.isNaN(value)) return 'xph.NaN()';
	if (value === Infinity) return 'xph.Inf(1)';
	if (value === -Infinity) return 'xph.Inf(-1)';
	if (Object.is(value, -0)) return 'xph.NegZero()';
	const text = String(Math.abs(value)).replace('e+', 'e');
	const literal = `float64(${/[.e]/.test(text) ? text : text + '.0'})`;
	return value < 0 ? `(-${literal})` : literal;
}
