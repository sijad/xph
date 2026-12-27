/**
 * The browser side of islands: `<xph-island>` waits for its `client:*` directive, loads its
 * component and renderer, and mounts the component in place of the fallback inside it.
 */
import type { IslandMount, IslandRefresh } from 'xph';

export interface IslandModules {
	component: () => Promise<any>;
	renderer: () => Promise<{ default: IslandMount; refresh?: IslandRefresh }>;
}

/** Run `load` when the directive says so. Returns a function that stops waiting for it. */
function when(
	element: HTMLElement,
	directive: string | null,
	options: any,
	load: () => void,
): (() => void) | undefined {
	if (directive === 'idle') {
		if (typeof requestIdleCallback === 'function') {
			const id = requestIdleCallback(load, options);
			return () => cancelIdleCallback(id);
		}
		const id = setTimeout(load, options?.timeout ?? 200);
		return () => clearTimeout(id);
	}
	if (directive === 'media') {
		const query = matchMedia(options);
		if (!query.matches) {
			query.addEventListener('change', load, { once: true });
			return () => query.removeEventListener('change', load);
		}
	}
	if (directive === 'visible') {
		const observer = new IntersectionObserver((entries) => {
			if (!entries.some((entry) => entry.isIntersecting)) return;
			observer.disconnect();
			load();
		}, options);
		// The island itself is `display: contents`, which has no box to observe. One whose
		// fallback has none either, such as a hidden one, gets a box until it mounts.
		const boxes = [...element.children].filter((child) => child.getClientRects().length);
		if (!boxes.length) element.style.display = '';
		for (const target of boxes.length ? boxes : [element]) observer.observe(target);
		return () => observer.disconnect();
	}
	load();
}

/** Load a module. A request can fail for a moment, so try once more, as Astro does. */
const retried = async <T>(load: () => Promise<T>): Promise<T> => {
	try {
		return await load();
	} catch (error) {
		// Such as an error that the module itself throws.
		if (!(error instanceof TypeError)) throw error;
		await new Promise((resolve) => setTimeout(resolve, 1000));
		return load();
	}
};

/** What JSON lacks, as `revivalOf` in xph describes it. */
type Revival = any;

/** Restore dates and maps in parsed data whose keys have a prefix, which it removes. */
function revive(value: any, type: Revival): any {
	if (typeof value !== 'object' || value === null)
		return type === 'd' && value !== null ? new Date(value) : value;
	if (Array.isArray(value)) return value.map((item) => revive(item, type?.[1]));
	if (type?.[0] === 'u') type = type[2][value['_' + type[1]]];
	const [kind, first, last] = type ?? [];
	const entries = Object.entries(value).map(([prefixed, item]): [any, any] => {
		const key = prefixed.slice(1);
		if (kind === 'M') return [first ? Number(key) : key, revive(item, last)];
		const of = kind === 'm' ? first : kind === 'r' && Object.hasOwn(first, key) ? first[key] : last;
		return [key, revive(item, of)];
	});
	return kind === 'M' ? new Map(entries) : Object.fromEntries(entries);
}

/** An island's data, from its element. */
function propsOf(element: Element) {
	const json = element.getAttribute('props') ?? '{}';
	const types = element.getAttribute('types');
	if (!types) return JSON.parse(json);
	// Objects put keys that are numbers first, but a Map keeps the server's order.
	const prefixed = json.replace(/"(?:[^"\\]+|\\.)*"(:?)/g, (text, colon) =>
		colon ? '"_' + text.slice(1) : text,
	);
	return revive(JSON.parse(prefixed), JSON.parse(types));
}

/** The HTML of an island's slots. Those of islands in its fallback or slots are not its children. */
function slotsOf(element: Element) {
	const slots: Record<string, string> = {};
	// Mounting removes the templates. A copy of a mounted island, such as from a page cache, has
	// the slots that its component placed, which Astro reads from there too.
	for (const slot of element.querySelectorAll('xph-slot'))
		if (slot.closest('xph-island') === element && slot.innerHTML.trim())
			slots[slot.getAttribute('name') || 'default'] = slot.innerHTML;
	for (const child of element.children) {
		const name = child.getAttribute('data-xph-slot');
		if (name !== null && child.innerHTML.trim()) slots[name || 'default'] = child.innerHTML;
	}
	return slots;
}

class XphIsland extends HTMLElement {
	static known = new Map<string, IslandModules>();
	/** Islands on the page whose script has not run yet. */
	static waiting = new Set<XphIsland>();
	static observedAttributes = ['mounted'];

	/** In development, after a rebuild: update the component if its code changed. */
	refresh?: () => void;
	/** What the server sent, which mounting replaces, and the slots in it. */
	private html?: string;
	private slots?: Record<string, string>;
	/** Set while the island is on the page; stops waiting, loading or running. */
	private stop?: () => void;
	/** A mount that was not done when the island stopped, and the HTML to put back after it. */
	private late?: { html: string };

	connectedCallback() {
		// Moving an island within the page keeps it running.
		if (!this.stop) this.start();
	}

	disconnectedCallback() {
		queueMicrotask(() => {
			if (this.isConnected) return;
			XphIsland.waiting.delete(this);
			this.reset();
		});
	}

	/**
	 * The server's HTML has no `mounted`, so it goes when a library such as Turbo, htmx or Livewire
	 * morphs the page into new HTML. They change attributes before children, so the framework can
	 * still remove its own elements. Mount again with what the server sent this time.
	 */
	attributeChangedCallback(_name: string, _old: string | null, value: string | null) {
		if (value !== null || !this.stop) return;
		// Leave the island empty: Alpine and Livewire do not update what is in a `<template>`.
		this.html = '';
		this.reset();
		queueMicrotask(() => {
			if (this.isConnected && !this.stop) this.start();
		});
	}

	/** Stop the island, and put back what the server sent, which page caches such as Turbo's copy. */
	private reset() {
		const { stop, html } = this;
		this.stop = this.refresh = this.slots = this.html = undefined;
		stop?.();
		if (html === undefined) return;
		this.innerHTML = html;
		this.removeAttribute('mounted');
	}

	start() {
		if (this.late) {
			// It would replace what this start mounts. It starts the island again once it is done.
			this.late.html = this.innerHTML;
			return;
		}
		const name = this.getAttribute('name')!;
		if (!XphIsland.known.has(name)) {
			XphIsland.waiting.add(this);
			return;
		}
		XphIsland.waiting.delete(this);
		let stopped = false;
		let unmount: (() => void) | undefined;
		let cancel: (() => void) | undefined;
		let current: { component: any; mount: IslandMount } | undefined;
		let loading: Promise<void> | undefined;
		let mounting: { html: string } | undefined;
		this.stop = () => {
			stopped = true;
			cancel?.();
			unmount?.();
			this.late = mounting;
		};
		const load = async () => {
			try {
				// Looked up only now: a rebuild may have replaced them while the island waited.
				const modules = XphIsland.known.get(name)!;
				const [component, { default: mount, refresh }] = await Promise.all([
					retried(modules.component),
					retried(modules.renderer),
				]);
				if (stopped || (current?.component === component && current?.mount === mount)) return;
				// The framework may update what is on the page, and keep its state.
				const updated =
					unmount && current?.mount === mount && refresh?.(current.component, component);
				current = { component, mount };
				if (updated) return;
				unmount?.();
				unmount = undefined;
				this.style.display = 'contents';
				this.html ??= this.innerHTML;
				this.slots ??= slotsOf(this);
				this.setAttribute('mounted', '');
				mounting = { html: this.html };
				unmount = await mount(this, component, propsOf(this), this.slots);
				if (stopped) unmount();
			} catch (error) {
				this.fail(error);
			}
			const late = stopped && mounting;
			mounting = undefined;
			if (!late) return;
			this.late = undefined;
			this.innerHTML = late.html;
			if (this.isConnected) this.start();
		};
		this.refresh = () => {
			loading = loading?.then(load);
		};
		try {
			const options = JSON.parse(this.getAttribute('options') ?? 'null') ?? undefined;
			cancel = when(this, this.getAttribute('client'), options, () => {
				loading = load();
			});
		} catch (error) {
			// Such as a `rootMargin` that the browser rejects.
			this.fail(error);
		}
	}

	private fail(error: unknown) {
		const event = new CustomEvent('xph:island-error', {
			bubbles: true,
			cancelable: true,
			detail: { error },
		});
		if (this.dispatchEvent(event))
			console.error(`[xph] Island ${this.getAttribute('name')} failed`, error);
	}
}

/** Make a component's islands known, by the name in their `name` attribute. */
export function islands(modules: Record<string, IslandModules>) {
	// A rebuilt script can bring its own copy of this module: the page's element stays in charge.
	const defined = customElements.get('xph-island') as typeof XphIsland | undefined;
	const { known, waiting } = defined ?? XphIsland;
	for (const [name, island] of Object.entries(modules)) known.set(name, island);
	if (!defined) customElements.define('xph-island', XphIsland);
	for (const island of waiting) island.start();
}
