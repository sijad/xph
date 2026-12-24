/**
 * The context of the current request, for server blocks. It needs the `nodejs_als` or
 * `nodejs_compat` compatibility flag.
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
