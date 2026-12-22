/**
 * The runtime of the JavaScript target. The build bundles it into `xph.js`, beside the components,
 * so it must not use Node. `runtime/xph.d.ts` declares its public part. `xph render` uses the
 * same helpers to preview components of every target.
 */
import type { Asset, Component, RenderError as Failure, Slots } from '../../runtime/xph.js';
import { escapeHTML, staticAttribute } from '../static-html.js';

type Data = Record<string, unknown>;
export type SlotFunctions = Record<string, (...args: any[]) => string | Promise<string>>;

const VOID = new Set(
	'area base br col embed hr img input link meta param source track wbr'.split(' '),
);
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

/** Internal: a component, from its generated module. */
export function component(definition: {
	id: string;
	assets: Asset[];
	/** The components its template renders. */
	uses: Component<any>[];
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
		[self, ...definition.uses].map((item) => [item.id, internal.get(item)!]),
	);
	const $ = {
		...helpers,
		render: (id: string, props: Data, slots?: SlotFunctions) => components.get(id)!(props, slots),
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
