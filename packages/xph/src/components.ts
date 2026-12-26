import { dirname, resolve } from 'node:path';
import type { CompileOptions, CompileResult } from './types.js';

/** Whether a path is that of shared server code, such as `Format.server.xph`, not of a component. */
export const isShared = (path: string) => path.endsWith('.server.xph');

/**
 * Components in the order their types are named. The first name of an unnamed type is used, and
 * that is the one in the shared file that declares it, not one derived by a component that uses it.
 */
export const sharedFirst = <T extends { id: string; result: Pick<CompileResult, 'shared'> }>(
	components: T[],
): T[] => [
	...components
		.filter(({ result }) => result.shared)
		.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
	...components.filter(({ result }) => !result.shared),
];

/** What a component's final compile needs to know about each component it renders. */
export type ComponentBinding = NonNullable<CompileOptions['components']>[string];

/**
 * Each `.xph` import of `file`, resolved to an absolute path. Components compile in two
 * passes: a contracts-only pass finds these imports, then the final compile type-checks
 * their usage against the bindings built from each import's contract.
 */
export function componentImports(file: string, result: Pick<CompileResult, 'imports'>) {
	return Object.entries(result.imports).map(([name, path]) => ({
		name,
		file: resolve(dirname(file), path),
	}));
}

/** What compiling a file's importers needs to know about it, from its contracts. */
export const bindingOf = (
	file: string,
	id: string,
	{ props, server }: Pick<CompileResult, 'props' | 'server'>,
): ComponentBinding => ({ id, props, ...(isShared(file) ? { server } : {}) });
