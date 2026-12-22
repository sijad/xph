import { createApp, h, Suspense } from 'vue';
import setup from 'xph:vue-app';
import type { IslandMount } from 'xph';

const mount: IslandMount = async (element, Component, props) => {
	// A component with a top-level `await` renders only inside Suspense.
	const isAsync = Component.setup?.constructor.name === 'AsyncFunction';
	const app = createApp({
		render: () => (isAsync ? h(Suspense, null, [h(Component, props)]) : h(Component, props)),
	});
	await setup?.(app);
	app.mount(element);
	return () => app.unmount();
};
export default mount;
