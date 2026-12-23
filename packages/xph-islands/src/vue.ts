import type { Renderer } from 'xph';

export interface VueOptions {
	/** Only handle files matching these globs, relative to the project root, or regular expressions. */
	include?: Renderer['include'];
	/**
	 * A module, relative to the project root, whose default export receives each island's Vue app
	 * before it mounts, such as to install plugins: `(app) => app.use(createPinia())`.
	 */
	appEntrypoint?: string;
}

/** Use Vue components as islands. */
export default function vue({ include, ...options }: VueOptions = {}): Renderer {
	return {
		name: 'vue',
		extensions: ['.vue'],
		include,
		compiler: 'xph/vue/compiler',
		client: 'xph/vue/client',
		devClient: 'xph/vue/dev',
		options,
	};
}
