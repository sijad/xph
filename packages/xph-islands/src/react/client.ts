import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { IslandMount } from 'xph';

const mount: IslandMount = (element, Component, props) => {
	const root = createRoot(element);
	root.render(createElement(Component, props));
	return () => root.unmount();
};
export default mount;
