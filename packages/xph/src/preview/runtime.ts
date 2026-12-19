import vm from 'node:vm';
import { escapeHTML, staticAttribute } from '../static-html.js';

type Data = Record<string, unknown>;
type Slots = Record<string, (...args: unknown[]) => string>;

export interface PreviewComponent {
	/** The component's function, from `emitJS`. */
	code: string;
	/** The data its server block would return. */
	server: () => Data;
}

/** A failure while rendering, with the component and source range it happened in. */
export class RenderError extends Error {
	constructor(
		message: string,
		readonly component: string,
		readonly range: [start: number, end: number],
	) {
		super(message);
	}
}

const VOID = new Set(
	'area base br col embed hr img input link meta param source track wbr'.split(' '),
);
const UNSAFE = new Set(
	'script style base meta object embed iframe xmp plaintext noscript noembed noframes'.split(' '),
);

function classList(value: unknown): string {
	if (!value || value === true) return '';
	if (typeof value !== 'object') return String(value);
	return (
		Array.isArray(value)
			? value.map(classList)
			: Object.entries(value).map(([name, on]) => (on ? name : ''))
	)
		.filter(Boolean)
		.join(' ');
}

/** Mirrors `runtime.php`; serialization is shared with the compiler's static HTML. */
const helpers = {
	classList,
	escape: escapeHTML,
	attribute: staticAttribute,
	get(base: unknown, key: string | number, optional: boolean): unknown {
		if (base == null) {
			if (optional) return undefined;
			throw new Error('Property access on a nullish value');
		}
		return Object.hasOwn(base as object, key) ? (base as Data)[key] : undefined;
	},
	/** `===`, with `null` and `undefined` both meaning "no value". */
	equal: (a: unknown, b: unknown) => a === b || (a == null && b == null),
	raw: (value: unknown) =>
		value == null || value === false ? '' : value === true ? '1' : String(value),
	slot: (slots: Slots, name: string, args?: unknown[]) => slots[name]?.(...(args ?? [])) ?? '',
	ordered(value: unknown, keys: string[]): unknown {
		if (typeof value !== 'object' || value === null) return value;
		const data = value as Data;
		const declared = keys.filter((key) => Object.hasOwn(data, key));
		return { ...Object.fromEntries(declared.map((key) => [key, data[key]])), ...data };
	},
	classProps(props: Data, scope?: string): Data {
		const { 'class:list': list, ...rest } = props;
		return { ...rest, class: classList([props.class, list, scope]) || null };
	},
	attributes(props: Data, tag: string): string {
		return Object.entries(props)
			.map(([name, value]) => {
				if (!/^[a-zA-Z_][\w.-]*$/.test(name) || /^on/i.test(name) || name === 'slot')
					throw new Error('Unsupported spread attribute');
				return staticAttribute(name, value, tag);
			})
			.join('');
	},
	elementName(value: unknown): string {
		if (typeof value !== 'string' || !/^[a-zA-Z][a-zA-Z0-9:._-]*$/.test(value))
			throw new Error('Invalid dynamic element name.');
		if (UNSAFE.has(value.toLowerCase())) throw new Error('Unsafe dynamic element name.');
		return value;
	},
	close: (tag: string) => (VOID.has(tag.toLowerCase()) ? '' : `</${tag}>`),
	/** The innermost component and range win as the error passes outward. */
	failed: (error: unknown, component: string, range: [number, number]) =>
		error instanceof RenderError
			? error
			: new RenderError(error instanceof Error ? error.message : String(error), component, range),
};

/** Render `id` from the compiled components of a project. Throws a `RenderError`. */
export function run(
	components: Map<string, PreviewComponent>,
	id: string,
	props: Data,
	slots: Slots,
): string {
	const functions = new Map<string, (...args: unknown[]) => string>();
	const $ = {
		...helpers,
		render(id: string, props: Data, slots: Slots): string {
			const { code, server } = components.get(id)!;
			let render = functions.get(id);
			if (!render) functions.set(id, (render = vm.runInThisContext(`(${code})`)));
			// Without a prototype, so a slot named `constructor` is empty unless given.
			return render!($, props, server(), Object.assign(Object.create(null), slots));
		},
	};
	return $.render(id, props, slots);
}
