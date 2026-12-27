import * as ts from './ts.js';
import type { Expressions } from './expressions.js';
import { sameType, typeModel, unwrap, type Field, type RT } from './value-types.js';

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
 * What PHP cannot tell from data alone: which arrays are objects, as an empty one and one whose keys
 * are numbers look like lists, and which fields are optional, as PHP has no undefined. `publicJson`
 * in `runtime.php` reads it.
 */
export type Objects =
	/** A list, by its items. */
	| ['a', Objects]
	/**
	 * An object, by its fields and its other keys, whether it may look like a list itself, the fields
	 * to leave out when they are null, and the items if the value may also be a list. A field that
	 * needs nothing is null if other keys need something.
	 */
	| [
			'r',
			fields: Record<string, Objects | null>,
			extra: Objects | null,
			listLike: boolean,
			optional: string[],
			items: Objects | null,
	  ]
	/** Objects that a property tells apart. */
	| ['u', string, Record<string, Objects>];

export function objectsOf(data: PublicData): Objects | undefined {
	const record = (
		fields: { key: string; of?: Objects; omit?: boolean }[],
		extra: Objects | undefined,
		listLike: boolean,
		items?: Objects,
	): Objects | undefined => {
		const listed = fields.filter(({ of }) => of || extra).map(({ key, of }) => [key, of ?? null]);
		const optional = fields.filter(({ omit }) => omit).map(({ key }) => key);
		if (listed.length || extra || listLike || optional.length)
			return ['r', Object.fromEntries(listed), extra ?? null, listLike, optional, items ?? null];
		return items && ['a', items];
	};
	/** An empty object looks like a list, and so does one whose keys are all numbers. */
	const looksLikeList = (required: string[]) => required.every((key) => /^\d+$/.test(key));
	/**
	 * What a value of any of these types needs. Nothing tells them apart when rendering, so types that
	 * share a field are merged there too. An array that looks like a list is one if any has a list.
	 */
	const visit = (types: RT[]): Objects | undefined => {
		const lists: RT[] = [];
		const objects: { fields: Field[]; extra?: RT }[] = [];
		const add = (rt: RT): void => {
			switch (rt.k) {
				case 'option':
					return add(rt.of);
				case 'vec':
					lists.push(rt.of);
					return;
				case 'map':
					objects.push({ fields: [], extra: rt.of });
					return;
				case 'struct':
					objects.push(rt);
					return;
				case 'union':
					for (const variant of rt.variants)
						if (rt.tag !== undefined && variant.rt.k === 'struct')
							objects.push(withTag(variant.rt, rt.tag));
						else add(variant.rt);
			}
		};
		const present = types.map(unwrap).filter((rt) => rt.k !== 'unit');
		const [first] = present;
		if (
			first?.k === 'union' &&
			first.tag !== undefined &&
			present.every((rt) => sameType(rt, first))
		) {
			const { tag } = first;
			const found = first.variants.flatMap(({ tag: value, rt }) => {
				const of = visit([rt.k === 'struct' ? withTag(rt, tag) : rt]);
				return of ? [[value!, of]] : [];
			});
			return found.length ? ['u', tag, Object.fromEntries(found)] : undefined;
		}
		for (const rt of present) add(rt);
		const items = lists.length ? visit(lists) : undefined;
		const extras = objects.flatMap(({ extra }) => (extra ? [extra] : []));
		const keys = new Set(objects.flatMap(({ fields }) => fields.map((field) => field.json)));
		return record(
			[...keys].map((key) => {
				const found = objects.flatMap(({ fields, extra }) => {
					const field = fields.find((field) => field.json === key);
					return field ? [field] : extra ? [{ rt: extra, optional: false }] : [];
				});
				return {
					key,
					of: visit(found.map(({ rt }) => rt)),
					// A null stays if a type that requires the field allows it.
					omit:
						found.some(({ optional }) => optional) &&
						!found.some(({ rt, optional }) => !optional && ['option', 'unit'].includes(rt.k)),
				};
			}),
			extras.length ? visit(extras) : undefined,
			!lists.length &&
				objects.some(({ fields }) =>
					looksLikeList(fields.filter(({ optional }) => !optional).map(({ json }) => json)),
				),
			items,
		);
	};
	if (data.kind === 'value') return visit([data.rt]);
	return record(
		data.entries.map(({ key, value }) => ({ key, of: objectsOf(value) })),
		undefined,
		looksLikeList(data.entries.map(({ key }) => key)),
	);
}

/** A variant's own fields leave out the tag. */
const withTag = (rt: Extract<RT, { k: 'struct' }>, tag: string) => ({
	...rt,
	fields: [...rt.fields, { json: tag, rt: { k: 'string' } as RT, optional: false }],
});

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
