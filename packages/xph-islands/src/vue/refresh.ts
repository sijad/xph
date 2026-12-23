/** Hot updates of Vue components, for islands in development. */
import 'vue';
import type { IslandRefresh } from 'xph';

const versions = new Map<string, { script: string; template: string }>();

/**
 * What a component's compiled code calls. As with Vite's Vue plugin, a new template keeps the
 * state of the component, and a new script starts it over. Modules also run again when only a
 * component they import changed, which updates itself.
 */
export function hot(component: any, id: string, script: string, template: string) {
	// Part of development builds of Vue.
	const runtime = (globalThis as any).__VUE_HMR_RUNTIME__;
	const last = versions.get(id);
	versions.set(id, { script, template });
	component.__hmrId = id;
	if (runtime.createRecord(id, component) || !last) return;
	if (last.script !== script) runtime.reload(id, component);
	else if (last.template !== template) runtime.rerender(id, component.render);
}

export const refresh: IslandRefresh = (before, after) =>
	before.__hmrId !== undefined && before.__hmrId === after.__hmrId;
