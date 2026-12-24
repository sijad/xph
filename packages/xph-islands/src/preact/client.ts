import { h, render } from 'preact';
import type { IslandMount } from 'xph';

let mounted = 0;

const mount: IslandMount = (element, Component, props) => {
	// Preact would reuse the fallback's elements.
	element.textContent = '';
	const root = h(Component, props) as any;
	// `useId` counts from here, by default the same in every island. `__m` in Preact's builds.
	root._mask = root.__m = [++mounted, 0];
	render(root, element);
	return () => render(null, element);
};
export default mount;
