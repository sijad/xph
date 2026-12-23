import { type App, camelize, type ComponentOptions, createApp, h, Suspense } from 'vue';
import setup from 'xph:vue-app';
import type { IslandMount } from 'xph';

/** Attributes that are safe to set on any element, whoever chose them. */
const SAFE = /^(?:class|id|(?:data|aria)-[\w-]+)$/;

/** Add the names of the props that a component declares, itself or through what it extends. */
function declared(component: ComponentOptions, names = new Set<string>()): Set<string> {
	const { props, mixins = [], extends: base } = component;
	for (const name of Array.isArray(props) ? props : Object.keys(props ?? {}))
		names.add(camelize(name));
	for (const part of base ? [base, ...mixins] : mixins) declared(part, names);
	return names;
}

/**
 * Vue sets props that a component doesn't declare on its root element, where one such as
 * `innerHTML` or `onclick` runs scripts. Users may have chosen the keys, so drop those.
 */
function safeProps(app: App, component: ComponentOptions, props: Record<string, unknown>) {
	const names = declared({ extends: component, mixins: app._context.mixins });
	return Object.fromEntries(
		Object.entries(props).filter(([key]) => names.has(camelize(key)) || SAFE.test(key)),
	);
}

const mount: IslandMount = async (element, Component, data) => {
	const app = createApp({
		// In development, it renders again when an edit changed the component.
		render() {
			// Here, as setup can add mixins that declare props.
			const component = h(Component, safeProps(app, Component, data));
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
