import { h, render } from 'preact';
import type { IslandMount } from 'xph';

const mount: IslandMount = (element, Component, props) => {
	// Preact would reuse the fallback's elements.
	element.textContent = '';
	render(h(Component, props), element);
	return () => render(null, element);
};
export default mount;
