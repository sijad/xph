import * as ts from './ts.js';
import type { Expressions } from './expressions.js';
import { typeModel, type RT } from './value-types.js';

/**
 * Data that a template sends to the browser as JSON. Every target writes the same JSON, holding
 * only what the types declare: a target that doesn't check values at request time, such as PHP,
 * drops or rejects the rest, so an undeclared field never becomes public.
 */
export type PublicData =
	/** An object literal in the template; `omit` leaves out an entry whose value is missing. */
	| {
			kind: 'object';
			node: ts.Expression;
			entries: { key: string; value: PublicData; omit: boolean }[];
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
				const type = checker.getTypeAtLocation(value);
				return {
					key: (property.name as ts.Identifier).text,
					value: publicData(expressions, value, writer),
					omit: ts.members(type).some((t) => !!(t.flags & ts.TypeFlags.Undefined)),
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
 * A type as data, for targets that check values as they write them. The runtimes of JavaScript
 * and PHP read it; see `publicJSON` in `js/runtime.ts`.
 */
export type Shape =
	/** A string, number, boolean, any of those, null, or a `Date`. */
	| 's'
	| 'n'
	| 'b'
	| 'v'
	| 'z'
	| 'd'
	/** One of these strings. */
	| ['e', string[]]
	/** A value or null, a list, and a dictionary, which may be a `Map`. */
	| ['o' | 'a' | 'm', Shape]
	/** An object's fields, whether each is left out when missing, and the type of other keys. */
	| ['r', [key: string, shape: Shape, omit: boolean][], Shape | null]
	/** Alternatives, with the property and values that tell them apart, if any. */
	| ['u', string | null, [tag: string | null, shape: Shape][]];

export function shapeOf(data: PublicData): Shape {
	if (data.kind === 'object')
		return ['r', data.entries.map((entry) => [entry.key, shapeOf(entry.value), entry.omit]), null];
	return typeShape(data.rt);
}

function typeShape(rt: RT): Shape {
	switch (rt.k) {
		case 'string':
			return 's';
		case 'number':
			return 'n';
		case 'bool':
			return 'b';
		case 'scalar':
			return 'v';
		case 'unit':
			return 'z';
		case 'date':
			return 'd';
		case 'enum':
			return ['e', rt.values];
		case 'option':
			return ['o', typeShape(rt.of)];
		case 'vec':
			return ['a', typeShape(rt.of)];
		case 'map':
			return ['m', typeShape(rt.of)];
		case 'struct':
			return [
				'r',
				rt.fields.map((field) => [field.json, typeShape(field.rt), field.optional]),
				rt.extra ? typeShape(rt.extra) : null,
			];
		case 'union':
			return ['u', rt.tag ?? null, rt.variants.map((v) => [v.tag ?? null, typeShape(v.rt)])];
		default:
			throw new Error('Unsupported island data: ' + rt.k);
	}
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
