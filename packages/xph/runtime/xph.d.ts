/** The runtime of components that xph compiled to JavaScript: https://xph.js.org/ */

/** A string of trusted or sanitized HTML, which templates write without escaping. */
export type SafeHTML = string & { readonly [Symbol.toStringTag]: 'SafeHTML' };

/** Trusted HTML, or a function that returns it, given the values a component passes to the slot. */
export type SlotContent = string | ((...args: any[]) => string | Promise<string>);

/** Slot content by name; `default` is the unnamed slot. */
export type Slots = Record<string, SlotContent | undefined>;

/** A built stylesheet or browser script. */
export interface Asset {
	readonly type: 'css' | 'js';
	readonly url: string;
}

/** `props` may be left out when every prop is optional. */
export type RenderArguments<Props> = {} extends Props
	? [props?: Props, slots?: Slots]
	: [props: Props, slots?: Slots];

/** A compiled component: the default export of each file in `components/`. */
export interface Component<Props = {}> {
	/** The component's path in srcDir without `.xph`, such as `ui/Button`. */
	readonly id: string;
	/** The assets of the component and those it renders, in load order. */
	readonly assets: readonly Asset[];
	/** Render to HTML. Rejects with a `RenderError`. */
	render(...args: RenderArguments<Props>): Promise<string>;
}

/**
 * A failed render. The message names only the outermost component, so that details such as
 * server data don't leak into pages by accident; `details()` and `cause` have the original error.
 */
export class RenderError extends Error {
	/** Ids of the components the failure passed through, innermost first. */
	readonly components: readonly string[];
	/** Where in a template it happened; only in builds with `debug: true`. */
	readonly location?: {
		component: string;
		start: [line: number, column: number];
		end: [line: number, column: number];
	};
	/** The original message and the component chain, such as `Missing (in Child.xph < Page.xph)`. */
	details(): string;
}

/** Renders components for one response and writes the tags of the assets they need. */
export class Renderer {
	constructor(components?: Iterable<Pick<Component, 'id' | 'assets'>>);
	/** Include components' assets before rendering them, such as before a layout writes styles. */
	prepare(...components: Pick<Component, 'id' | 'assets'>[]): void;
	/** Render a component and include its assets. */
	render<Props>(component: Component<Props>, ...args: RenderArguments<Props>): Promise<string>;
	/** `<link>` tags of the included stylesheets that were not written yet. */
	styles(): string;
	/** `<script>` tags of the included scripts that were not written yet. */
	scripts(): string;
	/** The included assets, to write the tags yourself. */
	assets(): Asset[];
}

/** A `Renderer` for one response. */
export function renderer(components?: Iterable<Pick<Component, 'id' | 'assets'>>): Renderer;
