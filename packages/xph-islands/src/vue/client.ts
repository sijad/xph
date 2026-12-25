import { createApp, h, Suspense } from 'vue';
import setup from 'xph:vue-app';
import type { IslandMount } from 'xph';

let mounted = 0;

const mount: IslandMount = async (element, Component, props, html) => {
	const slots = Object.fromEntries(
		Object.entries(html).map(([name, innerHTML]) => [
			name,
			() =>
				h('xph-slot', {
					name: name === 'default' ? undefined : name,
					style: 'display:contents',
					innerHTML,
				}),
		]),
	);
	const app = createApp({
		// In development, it renders again when an edit changed the component.
		render() {
			const component = h(Component, props, slots);
			// A component with a top-level `await` renders only inside Suspense.
			const isAsync = Component.setup?.constructor.name === 'AsyncFunction';
			return isAsync ? h(Suspense, null, [component]) : component;
		},
	});
	// For `useId`, which counts in each app.
	app.config.idPrefix = `v${++mounted}`;
	await setup?.(app);
	app.mount(element);
	return () => app.unmount();
};
export default mount;
