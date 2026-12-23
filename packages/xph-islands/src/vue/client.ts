import { createApp, h, Suspense } from 'vue';
import setup from 'xph:vue-app';
import type { IslandMount } from 'xph';

const mount: IslandMount = async (element, Component, props) => {
	const app = createApp({
		// In development, it renders again when an edit changed the component.
		render() {
			const component = h(Component, props);
			// A component with a top-level `await` renders only inside Suspense.
			const isAsync = Component.setup?.constructor.name === 'AsyncFunction';
			return isAsync ? h(Suspense, null, [component]) : component;
		},
	});
	await setup?.(app);
	app.mount(element);
	return () => app.unmount();
};
export default mount;
