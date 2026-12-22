import type { Renderer } from 'xph';

export interface SvelteOptions {
	/** Only handle files matching these globs, relative to the project root, or regular expressions. */
	include?: Renderer['include'];
}

/** Use Svelte components as islands. */
export default function svelte({ include }: SvelteOptions = {}): Renderer {
	return {
		name: 'svelte',
		extensions: ['.svelte'],
		include,
		compiler: 'xph/svelte/compiler',
		client: 'xph/svelte/client',
	};
}
