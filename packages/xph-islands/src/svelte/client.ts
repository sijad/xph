import { createRawSnippet, mount as mountComponent, unmount } from 'svelte';
import type { IslandMount } from 'xph';

const mount: IslandMount = (element, Component, props, html) => {
	const snippets: Record<string, unknown> = {};
	// What `<slot>` reads, in components written for Svelte 4.
	const $$slots: Record<string, unknown> = {};
	for (const [name, content] of Object.entries(html)) {
		const isDefault = name === 'default';
		const slot = document.createElement('xph-slot');
		if (!isDefault) slot.setAttribute('name', name);
		slot.style.display = 'contents';
		const [start, end] = slot.outerHTML.split(/(?=<\/)/);
		const snippet = createRawSnippet(() => ({ render: () => start + content + end }));
		snippets[isDefault ? 'children' : name] = snippet;
		$$slots[name] = isDefault || snippet;
	}
	// Svelte appends to the element.
	element.textContent = '';
	const component = mountComponent(Component, {
		target: element,
		props: { ...props, ...snippets, $$slots },
	});
	return () => void unmount(component);
};
export default mount;
