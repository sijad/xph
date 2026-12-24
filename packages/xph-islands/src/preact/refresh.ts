/** Prefresh, Preact's Fast Refresh, for islands in development. */
import '@prefresh/core';
import { flush } from '@prefresh/utils';
import type { IslandRefresh } from 'xph';
import { isComponent } from '../component.js';

const prefresh = (self as any).__PREFRESH__;
/** The first name each component registered with, which its later versions share. */
const names = new WeakMap<object, string>();

function register(type: unknown, name: string) {
	if (typeof type !== 'function' || names.has(type)) return;
	names.set(type, name);
	prefresh.register(type, name);
}

/** What a module's compiled code calls to register its components. */
export const module = (file: string) => ({
	$RefreshReg$: (type: unknown, name: string) => register(type, `${file} ${name}`),
	// The function that Vite's Preact plugin defines for each module.
	$RefreshSig$() {
		let status = 'begin';
		let savedType: unknown;
		return (type: unknown, key: string, forceReset?: boolean, getCustomHooks?: () => unknown[]) => {
			savedType ??= type;
			status = prefresh.sign(type || savedType, key, forceReset, getCustomHooks, status);
			return type;
		};
	},
	exports(exports: Record<string, unknown>) {
		for (const [name, value] of Object.entries(exports))
			if (name === 'default' || isComponent(value)) register(value, `${file} export ${name}`);
	},
});

export const refresh: IslandRefresh = (before, after) => {
	const name = names.get(before);
	if (name === undefined || name !== names.get(after)) return false;
	flush();
	return true;
};
