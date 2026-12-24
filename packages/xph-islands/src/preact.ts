import type { Renderer } from 'xph';

export interface PreactOptions {
	/** Only handle files matching these globs, relative to the project root, or regular expressions. */
	include?: Renderer['include'];
}

/** Use Preact components as islands. */
export default function preact(options: PreactOptions = {}): Renderer {
	return {
		name: 'preact',
		extensions: ['.jsx', '.tsx'],
		include: options.include,
		compiler: 'xph/preact/compiler',
		client: 'xph/preact/client',
		devClient: 'xph/preact/dev',
		typed: true,
	};
}
