import { mount as mountComponent, unmount } from 'svelte';
import type { IslandMount } from 'xph';

const mount: IslandMount = (element, Component, props) => {
	// Svelte appends to the element.
	element.textContent = '';
	const component = mountComponent(Component, { target: element, props });
	return () => void unmount(component);
};
export default mount;
