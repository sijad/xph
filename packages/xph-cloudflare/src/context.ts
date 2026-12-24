/**
 * The context of the current request, for server blocks. It needs a
 * compatibility date of 2026-08-04 or later, or the `nodejs_als` compatibility flag.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context } from './runtime.js';
import { scope } from './scope.js';

const storage = new AsyncLocalStorage<Context>();
scope.run = (context, answer) => storage.run(context, answer);

/**
 * The request being answered, with its URL, cookies and the page's response:
 * `context().url.searchParams.get('q')`.
 */
export function context(): Context {
	const current = storage.getStore();
	if (!current) throw new Error('context() is only available while a request is answered.');
	return current;
}
