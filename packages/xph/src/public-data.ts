import * as ts from './ts.js';
import type { Expressions } from './expressions.js';
import { typeModel, type RT } from './value-types.js';

/**
 * Data that a template sends to the browser as JSON. The types are only checked when compiling:
 * JavaScript and PHP write a value as it is, with any fields that its type does not declare.
 */
export type PublicData =
	/**
	 * An object literal in the template. A missing value is left out if `optional`, or if it can only
	 * be undefined as its type has no null, such as `list[0]?.name`.
	 */
	| {
			kind: 'object';
			node: ts.Expression;
			entries: { key: string; value: PublicData; optional: boolean; nullable: boolean }[];
	  }
	| { kind: 'value'; node: ts.Expression; rt: RT };

// Its errors are replaced below, so it needs no language.
const model = typeModel('');

/** How errors name what writes the JSON: an island, or `JSON.stringify` in a template. */
const WRITERS = {
	island: { cannot: 'Islands cannot receive', needs: 'Data for an island needs' },
	stringify: { cannot: 'JSON.stringify cannot write', needs: 'JSON.stringify needs data of' },
};
type Writer = keyof typeof WRITERS;

/** What an expression makes public. Reports values that JSON cannot hold. */
export function publicData(
	expressions: Expressions,
	node: ts.Expression,
	writer: Writer = 'island',
): PublicData {
	const { checker } = expressions;
	const { cannot } = WRITERS[writer];
	if (ts.isParenthesizedExpression(node)) return publicData(expressions, node.expression, writer);
	if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node))
		return expressions.fail(node, `${cannot} markup.`);
	if (ts.isObjectLiteralExpression(node))
		return {
			kind: 'object',
			node,
			entries: node.properties.map((property) => {
				const shorthand = ts.isShorthandPropertyAssignment(property);
				if (
					!shorthand &&
					(!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name))
				)
					return expressions.fail(property, 'Only explicit object properties are supported.');
				const value = shorthand ? property.name : property.initializer;
				const types = ts.members(checker.getTypeAtLocation(value));
				return {
					key: (property.name as ts.Identifier).text,
					value: publicData(expressions, value, writer),
					optional: types.some((t) => !!(t.flags & ts.TypeFlags.Undefined)),
					nullable: types.some((t) => !!(t.flags & ts.TypeFlags.Null)),
				};
			}),
		};
	const type = checker.getTypeAtLocation(node);
	let rt: RT;
	try {
		rt = model.typeOf(checker, type, 'Island', { widen: true, location: node });
	} catch {
		return expressions.fail(node, `${cannot} a value of type ${checker.typeToString(type)}.`);
	}
	const problem = unsupported(rt, writer);
	if (problem) return expressions.fail(node, problem);
	return { kind: 'value', node, rt };
}

function unsupported(rt: RT, writer: Writer): string | undefined {
	const { cannot, needs } = WRITERS[writer];
	const visit = (rt: RT): string | undefined => {
		switch (rt.k) {
			case 'json':
				return `${needs} a declared type, not \`any\` or \`unknown\`.`;
			case 'fn':
				return `${cannot} functions.`;
			case 'map':
				// The browser restores an island's, but JavaScript writes one as `{}`.
				if (rt.key && writer === 'stringify') return `${cannot} a Map.`;
				return visit(rt.of);
			case 'option':
			case 'vec':
				return visit(rt.of);
			case 'struct':
				return [...rt.fields.map((field) => field.rt), ...(rt.extra ? [rt.extra] : [])]
					.map(visit)
					.find(Boolean);
			case 'union':
				return rt.variants.map((variant) => visit(variant.rt)).find(Boolean);
		}
	};
	return visit(rt);
}

/**
 * Where data has objects that PHP cannot tell from lists, as both are arrays: an empty one, and one
 * whose keys are numbers. `publicJson` in `runtime.php` reads it.
 */
export type Objects =
	/** A list of values that have them. */
	| ['a', Objects]
	/**
	 * An object's fields and its other keys that have them, and whether it may look like a list
	 * itself. A field without any is null if other keys have some.
	 */
	| ['r', Record<string, Objects | null>, Objects | null, boolean]
	/** Objects that a property tells apart. */
	| ['u', string, Record<string, Objects>];

export function objectsOf(data: PublicData): Objects | undefined {
	const record = (
		fields: { key: string; of?: Objects; required: boolean }[],
		extra?: Objects,
	): Objects | undefined => {
		const listed = fields.filter(({ of }) => of || extra).map(({ key, of }) => [key, of ?? null]);
		const listLike = !fields.some(({ key, required }) => required && !/^\d+$/.test(key));
		if (listed.length || extra || listLike)
			return ['r', Object.fromEntries(listed), extra ?? null, listLike];
	};
	const visit = (rt: RT, tag?: string): Objects | undefined => {
		switch (rt.k) {
			case 'option':
				return visit(rt.of);
			case 'vec': {
				const of = visit(rt.of);
				return of && ['a', of];
			}
			case 'map':
				return ['r', {}, visit(rt.of) ?? null, true];
			case 'struct':
				return record(
					[
						...rt.fields.map((field) => ({
							key: field.json,
							of: visit(field.rt),
							required: !field.optional,
						})),
						// The variant's own fields leave out the tag.
						...(tag === undefined ? [] : [{ key: tag, required: true }]),
					],
					rt.extra && visit(rt.extra),
				);
			case 'union': {
				const { tag } = rt;
				const variants = rt.variants.map((variant) => ({
					tag: variant.tag,
					of: visit(variant.rt, tag),
				}));
				if (tag !== undefined) {
					const found = variants.flatMap(({ tag, of }) => (of ? [[tag!, of]] : []));
					return found.length ? ['u', tag, Object.fromEntries(found)] : undefined;
				}
				// Nothing tells these apart when rendering, so take what any of them has. An array
				// that looks like a list is one if the type has a list.
				const records = variants.flatMap(({ of }) => (of?.[0] === 'r' ? [of] : []));
				if (!records.length) return variants.find(({ of }) => of)?.of;
				return [
					'r',
					Object.assign({}, ...records.map(([, fields]) => fields).reverse()),
					records.find(([, , extra]) => extra)?.[2] ?? null,
					!rt.variants.some((variant) => variant.rt.k === 'vec') &&
						records.some(([, , , listLike]) => listLike),
				];
			}
		}
	};
	if (data.kind === 'value') return visit(data.rt);
	return record(
		data.entries.map(({ key, value }) => ({ key, of: objectsOf(value), required: true })),
	);
}

/**
 * Where data has what JSON lacks, for the browser to restore it; see `revive` in
 * `xph-islands/src/runtime.ts`.
 */
export type Revival =
	/** A `Date`, from its text. */
	| 'd'
	/** A list and a dictionary of them. */
	| ['a' | 'm', Revival]
	/** A `Map`, whether its keys are numbers, and what its values are. */
	| ['M', boolean, Revival | null]
	/**
	 * An object's fields, and its other keys. A field that needs nothing is null if other keys
	 * need something, to not be taken for one of them.
	 */
	| ['r', Record<string, Revival | null>, Revival | null]
	/** Objects that a property tells apart. */
	| ['u', string, Record<string, Revival>];

/** What the browser must restore in public data, if anything. */
export function revivalOf(expressions: Expressions, data: PublicData): Revival | undefined {
	const record = (
		fields: [string, Revival | undefined][],
		extra?: Revival,
	): Revival | undefined => {
		const listed = fields.filter(([, of]) => of || extra).map(([key, of]) => [key, of ?? null]);
		return listed.length || extra ? ['r', Object.fromEntries(listed), extra ?? null] : undefined;
	};
	if (data.kind === 'object')
		return record(data.entries.map((entry) => [entry.key, revivalOf(expressions, entry.value)]));
	const visit = (rt: RT): Revival | undefined => {
		switch (rt.k) {
			case 'date':
				return 'd';
			case 'option':
				return visit(rt.of);
			case 'vec': {
				const of = visit(rt.of);
				return of && ['a', of];
			}
			case 'map': {
				const of = visit(rt.of);
				if (rt.key) return ['M', rt.key === 'number', of ?? null];
				return of && ['m', of];
			}
			case 'struct':
				return record(
					rt.fields.map((field) => [field.json, visit(field.rt)]),
					rt.extra && visit(rt.extra),
				);
			case 'union': {
				const variants = rt.variants.map((variant) => {
					const of = visit(variant.rt);
					// The variant's own fields leave out the tag.
					if (rt.tag !== undefined && of?.[0] === 'r' && of[2])
						(of[1] as Record<string, Revival | null>)[rt.tag] = null;
					return [variant.tag, of] as const;
				});
				const revived = variants.filter(([, of]) => of);
				if (!revived.length) return;
				if (rt.tag === undefined)
					return expressions.fail(
						data.node,
						'Islands cannot tell a Date or Map apart from the other types of a union. Give each object of the union a property with a different literal type.',
					);
				return ['u', rt.tag, Object.fromEntries(revived)];
			}
		}
	};
	return visit(data.rt);
}
