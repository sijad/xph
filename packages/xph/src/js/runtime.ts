/**
 * The runtime of the JavaScript target. The build bundles it into `xph.js`, beside the components,
 * so it must not use Node. `runtime/xph.d.ts` declares its public part. `xph render` uses the
 * same helpers to preview components of every target.
 */
import type { Asset, Component, RenderError as Failure, Slots } from '../../runtime/xph.js';
import type { Shape } from '../public-data.js';
import { ATTRIBUTE_NAME, escapeHTML, staticAttribute, VOID_ELEMENTS } from '../static-html.js';

type Data = Record<string, unknown>;
export type SlotFunctions = Record<string, (...args: any[]) => string | Promise<string>>;

const UNSAFE = new Set(
	'script style base meta object embed iframe xmp plaintext noscript noembed noframes'.split(' '),
);

/** See `runtime/xph.d.ts`. */
export class RenderError extends Error {
	override readonly name = 'RenderError';
	readonly components: string[] = [];
	location?: Failure['location'];

	constructor(cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause), { cause });
	}

	details(): string {
		const { cause, components, location } = this;
		const message = cause instanceof Error ? cause.message : String(cause);
		const at = location ? `\nat ${location.component}.xph:${location.start.join(':')}` : '';
		const chain = components.map((id) => id + '.xph').join(' < ');
		return message + (chain && ` (in ${chain})`) + at;
	}
}

const asFailure = (error: unknown) =>
	error instanceof RenderError ? error : new RenderError(error);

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

/** `class={false}` is text, as other attributes are, but `class:list={[false]}` adds nothing. */
const classText = (value: unknown) => (typeof value === 'boolean' ? String(value) : value);

const isObject = (value: unknown): value is Data =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * How many fields of a value its shape declares, at any depth, or -1 when the value does not have
 * the shape. A union takes the alternative that declares the most, so that no field is lost to a
 * smaller one.
 */
function fit(shape: Shape, value: unknown): number {
	const when = (matches: boolean) => (matches ? 0 : -1);
	const sum = (counts: number[]) =>
		counts.includes(-1) ? -1 : counts.reduce((all, count) => all + count, 0);
	if (shape === 's') return when(typeof value === 'string');
	if (shape === 'n') return when(typeof value === 'number');
	if (shape === 'b') return when(typeof value === 'boolean');
	if (shape === 'v') return when(['string', 'number', 'boolean'].includes(typeof value));
	if (shape === 'z') return when(value == null);
	if (shape === 'd') return when(value instanceof Date || typeof value === 'string');
	const field = (of: Shape, item: unknown) => {
		const count = fit(of, item);
		return count < 0 ? -1 : count + 1;
	};
	switch (shape[0]) {
		case 'e':
			return when(shape[1].includes(value as string));
		case 'o':
			return value == null ? 0 : fit(shape[1], value);
		case 'a':
			return Array.isArray(value) ? sum(value.map((item) => fit(shape[1], item))) : -1;
		case 'm':
			if (value instanceof Map)
				return sum([...value.values()].map((item) => field(shape[1], item)));
			return isObject(value) ? sum(Object.values(value).map((item) => field(shape[1], item))) : -1;
		case 'r': {
			if (!isObject(value)) return -1;
			const [, fields, extra] = shape;
			const counts = fields.map(([key, of, omit]) => {
				const has = Object.hasOwn(value, key);
				const item = has ? value[key] : undefined;
				if (omit && item == null) return 0;
				return has ? field(of, item) : fit(of, item);
			});
			if (extra)
				for (const [key, item] of Object.entries(value))
					if (!fields.some((declared) => declared[0] === key)) counts.push(field(extra, item));
			return sum(counts);
		}
		case 'u':
			return Math.max(
				-1,
				...shape[2].map(([tag, of]) =>
					tag === null || (isObject(value) && value[shape[1]!] === tag) ? fit(of, value) : -1,
				),
			);
	}
}

/** The alternative of an untagged union that declares the most of a value; the first of equals. */
function bestFit<T extends [unknown, Shape]>(variants: T[], value: unknown): T | undefined {
	let found: T | undefined;
	let most = -1;
	for (const variant of variants) {
		const count = fit(variant[1], value);
		if (count > most) [found, most] = [variant, count];
	}
	return found;
}

/** The part of a value that its shape declares: nothing else may reach the browser. */
function pick(shape: Shape, value: unknown): unknown {
	const mismatch = () => new Error('JSON data does not match its type');
	if (value == null) return null;
	// Data from JSON, as in `xph render`, has the date's text.
	if (shape === 'd' && value instanceof Date) return value.toISOString();
	if (typeof shape === 'string' || shape[0] === 'e') {
		if (!['string', 'number', 'boolean'].includes(typeof value)) throw mismatch();
		return value;
	}
	switch (shape[0]) {
		case 'o':
			return pick(shape[1], value);
		case 'a':
			if (!Array.isArray(value)) throw mismatch();
			return value.map((item) => pick(shape[1], item));
		case 'm':
			// Still a Map: an object would put keys that are numbers first.
			if (value instanceof Map)
				return new Map([...value].map(([key, item]) => [String(key), pick(shape[1], item)]));
			if (!isObject(value)) throw mismatch();
			return Object.fromEntries(
				Object.entries(value).map(([key, item]) => [key, pick(shape[1], item)]),
			);
		case 'r': {
			if (!isObject(value)) throw mismatch();
			const [, fields, extra] = shape;
			const entries: [string, unknown][] = [];
			for (const [key, of, omit] of fields) {
				const item = Object.hasOwn(value, key) ? value[key] : undefined;
				if (item != null || !omit) entries.push([key, pick(of, item)]);
			}
			if (extra)
				for (const [key, item] of Object.entries(value))
					if (!fields.some((field) => field[0] === key)) entries.push([key, pick(extra, item)]);
			return Object.fromEntries(entries);
		}
		case 'u': {
			const [, tag, variants] = shape;
			const found =
				tag === null
					? bestFit(variants, value)
					: variants.find(([name]) => isObject(value) && value[tag] === name);
			if (!found) throw mismatch();
			const picked = pick(found[1], value);
			return tag === null ? picked : { [tag]: found[0], ...(picked as Data) };
		}
	}
}

/**
 * JSON text. Infinity is `1e999`, which `JSON.parse` reads as Infinity: `JSON.stringify` would
 * write null.
 */
function toJSON(value: unknown): string {
	if (typeof value === 'number' && !Number.isFinite(value))
		return Number.isNaN(value) ? 'null' : value > 0 ? '1e999' : '-1e999';
	if (Array.isArray(value)) return `[${value.map(toJSON).join(',')}]`;
	if (typeof value !== 'object' || value === null) return JSON.stringify(value);
	return `{${[...(value instanceof Map ? value : Object.entries(value))]
		.map(([key, item]) => `${JSON.stringify(key)}:${toJSON(item)}`)
		.join(',')}}`;
}

/** What compiled templates call as `$`, mirroring `runtime.php`. */
export const helpers = {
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
	/** The JSON text of an island's data. */
	publicJSON: (shape: Shape, value: unknown) => toJSON(pick(shape, value)),
	raw: (value: unknown) =>
		value == null || value === false ? '' : value === true ? '1' : String(value),
	slot: async (slots: SlotFunctions, name: string, args?: unknown[]) =>
		(await slots[name]?.(...(args ?? []))) ?? '',
	ordered(value: unknown, keys: string[]): unknown {
		if (typeof value !== 'object' || value === null) return value;
		const data = value as Data;
		const declared = keys.filter((key) => Object.hasOwn(data, key));
		return { ...Object.fromEntries(declared.map((key) => [key, data[key]])), ...data };
	},
	classProps(props: Data, scope?: string): Data {
		const { 'class:list': list, ...rest } = props;
		return { ...rest, class: classList([classText(props.class), list, scope]) || null };
	},
	attributes(props: Data, tag: string): string {
		return Object.entries(props)
			.map(([name, value]) => {
				if (!ATTRIBUTE_NAME.test(name) || /^on/i.test(name) || name === 'slot')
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
	close: (tag: string) => (VOID_ELEMENTS.has(tag.toLowerCase()) ? '' : `</${tag}>`),
	/** The failure with its place in a template; the innermost place wins as it passes outward. */
	located(error: unknown, component: string, at: [start: any, end: any] | undefined): RenderError {
		const failure = asFailure(error);
		// A failure that already left a component happened in that one, not at this call of it.
		if (at && !failure.location && !failure.components.length)
			failure.location = { component, start: at[0], end: at[1] };
		return failure;
	},
};

/** Record that a failure passed through a component, whose name becomes the message. */
export function failedIn(error: unknown, id: string): RenderError {
	const failure = asFailure(error);
	failure.components.push(id);
	failure.message = `Render failed for component ${id}.xph`;
	return failure;
}

type Html = string | Promise<string>;

/** Slots as functions, without a prototype: a slot named `constructor` is empty unless given. */
export function slotFunctions(slots: Slots = {}): SlotFunctions {
	const functions: SlotFunctions = Object.create(null);
	for (const [name, content] of Object.entries(slots))
		if (content != null) functions[name] = typeof content === 'string' ? () => content : content;
	return functions;
}

const NO_SLOTS = slotFunctions();

/**
 * How components render each other: without a promise unless there is something to wait for, as
 * a page may render thousands. It may throw, unlike the public `render()`, which rejects.
 */
const internal = new WeakMap<Component<any>, (props: Data, slots?: SlotFunctions) => Html>();

/** The server blocks of shared server code. */
const blocks = new WeakMap<object, (props: Data) => Promise<Data>>();

/** Internal: shared server code, from its generated module. */
export function shared(definition: { id: string; server: (props: Data) => unknown }): {
	id: string;
} {
	const { id, server } = definition;
	const self = { id };
	blocks.set(self, async (props) => {
		try {
			return ((await server(props)) ?? {}) as Data;
		} catch (error) {
			throw failedIn(error, id);
		}
	});
	return self;
}

/** Internal: a component, from its generated module. */
export function component(definition: {
	id: string;
	assets: Asset[];
	/** The components its template renders, and the shared server code it uses. */
	uses: { id: string }[];
	/** Its server block. */
	server?: (props: Data) => unknown;
	render: ($: object, props: Data, server: Data, slots: SlotFunctions) => Html;
}): Component<any> {
	const { id, assets, server, render } = definition;
	const failed = (error: unknown): never => {
		throw failedIn(error, id);
	};
	const renderHtml = (props: Data, slots: SlotFunctions = NO_SLOTS): Html => {
		if (server) return renderWithServer(server, props, slots).catch(failed);
		try {
			const html = render($, props, {}, slots);
			return typeof html === 'string' ? html : html.catch(failed);
		} catch (error) {
			return failed(error);
		}
	};
	const renderWithServer = async (
		load: NonNullable<typeof server>,
		props: Data,
		slots: SlotFunctions,
	) => render($, props, ((await load(props)) ?? {}) as Data, slots);
	const self: Component<any> = {
		id,
		assets,
		async render(props: Data = {}, slots?: Slots) {
			return renderHtml(props, slotFunctions(slots));
		},
	};
	internal.set(self, renderHtml);
	const components = new Map(
		[self, ...definition.uses].map((item) => [item.id, internal.get(item as Component<any>)!]),
	);
	const loaders = new Map(definition.uses.map((item) => [item.id, blocks.get(item)!]));
	const $ = {
		...helpers,
		render: (id: string, props: Data, slots?: SlotFunctions) => components.get(id)!(props, slots),
		shared: (id: string, props: Data) => loaders.get(id)!(props),
	};
	return self;
}

/** See `runtime/xph.d.ts`. */
export class Renderer {
	private included = new Map<string, Asset>();
	private written = new Set<string>();
	private stylesClosed = false;

	constructor(components: Iterable<Pick<Component, 'id' | 'assets'>> = []) {
		this.prepare(...components);
	}

	prepare(...components: Pick<Component, 'id' | 'assets'>[]): void {
		const added = components
			.flatMap((item) => item.assets)
			.filter((asset) => !this.included.has(asset.url));
		if (this.stylesClosed && added.some((asset) => asset.type === 'css'))
			throw new Error(
				'Cannot prepare new CSS after styles() has been called. Prepare components before emitting styles.',
			);
		for (const asset of added) this.included.set(asset.url, asset);
	}

	async render(item: Component<any>, props?: Data, slots?: Slots): Promise<string> {
		this.prepare(item);
		return item.render(props, slots);
	}

	styles(): string {
		this.stylesClosed = true;
		return this.tags('css', (asset) => {
			return `<link rel="stylesheet"${staticAttribute('href', asset.url, 'link')}>`;
		});
	}

	scripts(): string {
		return this.tags('js', (asset) => {
			return `<script type="module"${staticAttribute('src', asset.url, 'script')}></script>`;
		});
	}

	assets(): Asset[] {
		return [...this.included.values()];
	}

	private tags(type: Asset['type'], tag: (asset: Asset) => string): string {
		let tags = '';
		for (const asset of this.included.values()) {
			if (asset.type !== type || this.written.has(asset.url)) continue;
			this.written.add(asset.url);
			tags += tag(asset);
		}
		return tags;
	}
}

export const renderer = (components?: Iterable<Pick<Component, 'id' | 'assets'>>) =>
	new Renderer(components);
