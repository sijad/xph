import { h, render, type VNode } from 'preact';
import type { IslandMount } from 'xph';
import { slotProp } from '../slots.js';

let mounted = 0;

const slot = (html: string, name?: string) =>
	h('xph-slot', { name, style: 'display:contents', dangerouslySetInnerHTML: { __html: html } });

const mount: IslandMount = (element, Component, props, { default: children, ...named }) => {
	const slots: Record<string, VNode<any>> = {};
	for (const [name, html] of Object.entries(named)) slots[slotProp(name)] = slot(html, name);
	if (children) slots.children = slot(children);
	// Preact would reuse the fallback's elements.
	element.textContent = '';
	const root = h(Component, { ...props, ...slots }) as any;
	// `useId` counts from here, by default the same in every island. `__m` in Preact's builds.
	root._mask = root.__m = [++mounted, 0];
	render(root, element);
	return () => render(null, element);
};
export default mount;
