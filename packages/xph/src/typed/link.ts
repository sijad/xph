import { typeToken } from '../value-types.js';
import type { CompileResult } from '../types.js';
import type { TypeDef } from './types.js';

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Contract types come first, then declared names. */
const rank = (def: TypeDef) => (def.contract ? 0 : 2) + (def.named ? 0 : 1);

/**
 * Components in the order their types are named. The first name of an unnamed type is used, and
 * that is the one in the shared file that declares it, not one derived by a component that uses it.
 */
export const sharedFirst = <T extends { id: string; result: Pick<CompileResult, 'shared'> }>(
	components: T[],
): T[] => [
	...components.filter(({ result }) => result.shared).sort((a, b) => compare(a.id, b.id)),
	...components.filter(({ result }) => !result.shared),
];

/**
 * The shared types of all components with their final names, sorted by name, and the names by
 * placeholder. Types of Props and Server are named first, so that a template can't rename a type
 * that the application uses. Declared names win over path-derived ones; types with the same name
 * are numbered. `reserved` names get a suffix, and `taken` ones a number.
 */
export function linkTypes<D extends TypeDef>(
	components: Iterable<D[] | undefined>,
	reserved: Set<string>,
	taken: Iterable<string> = [],
): { types: { name: string; def: D }[]; names: Map<string, string> } {
	const defs = new Map<string, D>();
	for (const types of components)
		for (const def of types ?? []) {
			const existing = defs.get(def.key);
			if (!existing || rank(def) < rank(existing)) defs.set(def.key, def);
		}

	const types: { name: string; def: D }[] = [];
	const used = new Set(taken);
	const assign = (group: D[]) => {
		const wanted = (def: D) => def.suggested + (reserved.has(def.suggested) ? 'Type' : '');
		// A number must not produce the name of another type.
		const all = new Set(group.map(wanted));
		// Ties keep a stable order.
		group.sort((a, b) => rank(a) - rank(b) || compare(a.key, b.key));
		for (const def of group) {
			const base = wanted(def);
			let name = base;
			for (let n = 2; used.has(name) || (name !== base && all.has(name)); n++) name = base + n;
			used.add(name);
			types.push({ name, def });
		}
	};
	assign([...defs.values()].filter((def) => def.contract));
	assign([...defs.values()].filter((def) => !def.contract));
	types.sort((a, b) => compare(a.name, b.name));
	return { types, names: new Map(types.map(({ name, def }) => [typeToken(def.key), name])) };
}
