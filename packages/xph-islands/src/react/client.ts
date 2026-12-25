import { createElement, memo, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { IslandMount } from 'xph';
import { slotProp } from '../slots.js';

/** A slot's HTML. Memoized, as React would write it again and restart the islands inside. */
const Slot = memo(({ name, html }: { name?: string; html: string }) =>
	createElement('xph-slot', {
		name,
		style: { display: 'contents' },
		dangerouslySetInnerHTML: { __html: html },
	}),
);

const mount: IslandMount = (element, Component, props, { default: children, ...named }) => {
	const slots: Record<string, ReactElement> = {};
	for (const [name, html] of Object.entries(named))
		slots[slotProp(name)] = createElement(Slot, { name, html });
	if (children) slots.children = createElement(Slot, { html: children });
	const root = createRoot(element);
	root.render(createElement(Component, { ...props, ...slots }));
	return () => root.unmount();
};
export default mount;
