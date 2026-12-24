/** React Fast Refresh, for islands in development. Runs before React DOM, which looks for it. */
import runtime from 'react-refresh/runtime';
import type { IslandRefresh } from 'xph';
import { isComponent } from '../component.js';

runtime.injectIntoGlobalHook(window);

/** What a module's compiled code calls to register its components. */
export const module = (file: string) => ({
	$RefreshReg$: (type: unknown, name: string) => runtime.register(type, `${file} ${name}`),
	$RefreshSig$: runtime.createSignatureFunctionForTransform,
	exports(exports: Record<string, unknown>) {
		for (const [name, value] of Object.entries(exports))
			if (name === 'default' ? /^(?:function|object)$/.test(typeof value) : isComponent(value))
				runtime.register(value, `${file} export ${name}`);
	},
});

export const refresh: IslandRefresh = (before, after) => {
	const family = runtime.getFamilyByType(before);
	if (!family || family !== runtime.getFamilyByType(after)) return false;
	runtime.performReactRefresh();
	return true;
};
