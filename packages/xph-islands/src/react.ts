import type { Renderer } from 'xph';

export interface ReactOptions {
	/** Only handle files matching these globs, relative to the project root, or regular expressions. */
	include?: Renderer['include'];
}

/** Use React components as islands. */
export default function react(options: ReactOptions = {}): Renderer {
	return {
		name: 'react',
		extensions: ['.jsx', '.tsx'],
		include: options.include,
		compiler: 'xph/react/compiler',
		client: 'xph/react/client',
		devClient: 'xph/react/dev',
		typed: true,
	};
}
