import type { Context } from './runtime.js';

/**
 * How a request is answered with its context. `context.ts` replaces it when a project imports it:
 * keeping the context needs `AsyncLocalStorage`, and so a compatibility flag, which projects that
 * don't read the context can do without.
 */
export const scope: { run<T>(context: Context, answer: () => T): T } = {
	run: (_, answer) => answer(),
};
