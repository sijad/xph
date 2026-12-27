import type { CompileContext } from './context.js';
import { escapeHTML, knownKind, mergedAttributes, staticAttribute } from './static-html.js';
import type { IR } from './types.js';

type Element = Extract<IR, { kind: 'element' }>;
type StaticValues = ReadonlyMap<string, { value: unknown }>;

/**
 * Serialize the constant attributes of elements whose names are known, reporting unsafe values.
 * `kinds` classifies the attributes of all elements that are not merged and have a supported name.
 */
export function serializeAttributes(
	roots: IR[][],
	staticValues: StaticValues,
	error: CompileContext['error'],
) {
	const html = new WeakMap<object, string>();
	const kinds = new WeakMap<object, number>();
	const visit = (nodes: IR[]) => {
		for (const n of nodes) {
			if (n.kind === 'branch') {
				visit(n.yes);
				visit(n.no);
				continue;
			}
			if (n.kind === 'element' && !n.component)
				for (const a of mergedAttributes(n.attributes, staticValues) ? [] : n.attributes) {
					const constant = n.tag ? undefined : staticValues.get(a.code);
					try {
						const kind = knownKind(n, a);
						if (kind !== undefined) kinds.set(a, kind);
						if (constant) html.set(a, staticAttribute(a.name!, constant.value, n.name, kind));
					} catch (e) {
						// Dynamic unsupported names retain the generic runtime rejection.
						if (constant) error((e as Error).message, a.start ?? n.start, a.end ?? n.end);
					}
				}
			if ('children' in n) visit(n.children);
		}
	};
	for (const nodes of roots) visit(nodes);
	return { html, kinds };
}

/** Whether nodes render anything, as far as is known at compile time. */
export function hasWork(nodes: IR[], staticValues: StaticValues): boolean {
	return nodes.some((node) => {
		if (node.kind === 'text') return node.value !== '';
		if (node.kind === 'expression' && staticValues.has(node.code))
			return escapeHTML(staticValues.get(node.code)!.value) !== '';
		if (node.kind === 'element' && node.fragment && node.html === undefined)
			return hasWork(node.children, staticValues);
		return true;
	});
}

/** The content that a component is given for one slot. */
export interface SlotContent {
	key: string;
	/** What the slot renders: the children, or what their callback returns. */
	nodes: IR[];
	/** The children as they are grouped, with the callback itself. */
	children: IR[];
	/** The callback's parameters. */
	parameters: string[];
}

/**
 * A component's children by slot; `keyOf` gives the key for the code of a `slot` attribute. An
 * unnamed Fragment contributes its children directly. Each slot is checked when it is reached.
 */
export function* slotContents(
	n: Element,
	keyOf: (code: string | undefined) => string,
	error: CompileContext['error'],
): Generator<SlotContent> {
	const groups = new Map<string, IR[]>();
	for (const child of n.children) {
		let key = keyOf(undefined);
		let content = [child];
		if (child.kind === 'element') {
			key = keyOf(child.attributes.find((a) => a.name === 'slot')?.code);
			content =
				child.fragment && child.html === undefined
					? child.children
					: [{ ...child, attributes: child.attributes.filter((a) => a.name !== 'slot') }];
		}
		groups.set(key, [...(groups.get(key) ?? []), ...content]);
	}
	for (const [key, children] of groups) {
		const callback = children.find((c) => c.kind === 'slot-callback');
		if (callback && children.some((c) => c !== callback && !(c.kind === 'text' && !c.value.trim())))
			error('A slot callback cannot be combined with other content in the same slot.', n.start);
		else
			yield {
				key,
				children,
				nodes: callback?.children ?? children,
				parameters: callback?.parameters ?? [],
			};
	}
}
