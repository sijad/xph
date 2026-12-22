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

/** What an expression makes public. Reports values that JSON cannot hold. */
export function publicData(expressions: Expressions, node: ts.Expression): PublicData {
	const { checker } = expressions;
	if (ts.isParenthesizedExpression(node)) return publicData(expressions, node.expression);
	if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node))
		return expressions.fail(node, 'Islands cannot receive markup.');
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
					value: publicData(expressions, value),
					omit: ts.members(type).some((t) => !!(t.flags & ts.TypeFlags.Undefined)),
				};
			}),
		};
	const type = checker.getTypeAtLocation(node);
	let rt: RT;
	try {
		rt = model.typeOf(checker, type, 'Island', { widen: true, location: node });
	} catch {
		return expressions.fail(
			node,
			`Islands cannot receive a value of type ${checker.typeToString(type)}.`,
		);
	}
	const problem = unsupported(rt);
	if (problem) return expressions.fail(node, problem);
	return { kind: 'value', node, rt };
}

function unsupported(rt: RT): string | undefined {
	switch (rt.k) {
		case 'json':
			return 'Data for an island needs a declared type, not `any` or `unknown`.';
		case 'fn':
			return 'Islands cannot receive functions.';
		case 'option':
		case 'vec':
		case 'map':
			return unsupported(rt.of);
		case 'struct':
			return [...rt.fields.map((field) => field.rt), ...(rt.extra ? [rt.extra] : [])]
				.map(unsupported)
				.find(Boolean);
		case 'union':
			return rt.variants.map((variant) => unsupported(variant.rt)).find(Boolean);
	}
}

/**
 * A type as data, for targets that check values as they write them. The runtimes of JavaScript
 * and PHP read it; see `publicJSON` in `js/runtime.ts`.
 */
export type Shape =
	/** A string, number, boolean, any of those, or null. */
	| 's'
	| 'n'
	| 'b'
	| 'v'
	| 'z'
	/** One of these strings. */
	| ['e', string[]]
	/** A value or null, a list, and a dictionary. */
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
