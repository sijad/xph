/**
 * The browser side of islands: `<xph-island>` waits for its `client:*` directive, loads its
 * component and renderer, and mounts the component in place of the fallback inside it.
 */
import type { IslandMount } from 'xph';

export interface IslandModules {
	component: () => Promise<any>;
	renderer: () => Promise<{ default: IslandMount }>;
}

const known = new Map<string, IslandModules>();
/** Islands on the page whose script has not run yet. */
const waiting = new Set<XphIsland>();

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

class XphIsland extends HTMLElement {
	/** Set while the island is on the page; stops waiting, loading or running. */
	private stop?: () => void;

	connectedCallback() {
		// Moving an island within the page keeps it running.
		if (!this.stop) this.start();
	}

	disconnectedCallback() {
		queueMicrotask(() => {
			if (this.isConnected) return;
			waiting.delete(this);
			this.stop?.();
			this.stop = undefined;
		});
	}

	start() {
		const modules = known.get(this.getAttribute('name')!);
		if (!modules) {
			waiting.add(this);
			return;
		}
		waiting.delete(this);
		let stopped = false;
		let unmount: (() => void) | undefined;
		let cancel: (() => void) | undefined;
		this.stop = () => {
			stopped = true;
			cancel?.();
			unmount?.();
		};
		const load = async () => {
			try {
				const [component, { default: mount }] = await Promise.all([
					modules.component(),
					modules.renderer(),
				]);
				if (stopped) return;
				this.style.display = 'contents';
				unmount = await mount(this, component, JSON.parse(this.getAttribute('props') ?? '{}'));
				if (stopped) unmount();
			} catch (error) {
				this.fail(error);
			}
		};
		try {
			const options = JSON.parse(this.getAttribute('options') ?? 'null') ?? undefined;
			cancel = when(this, this.getAttribute('client'), options, load);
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
	for (const [name, island] of Object.entries(modules)) known.set(name, island);
	if (!customElements.get('xph-island')) customElements.define('xph-island', XphIsland);
	for (const island of waiting) island.start();
}
