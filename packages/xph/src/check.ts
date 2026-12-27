import { build } from './build.js';
import type { Config, Diagnostic } from './types.js';
export { run, analyzePHP } from './php/check.js';

export interface CheckOptions {
	/** Report only on these components, by absolute path. Problems of the project always show. */
	files?: string[];
	/**
	 * Also report what the target's language server, such as gopls, says about server blocks. A
	 * server that is missing or fails is a warning with `auto`, and an error with `required`.
	 */
	lsp?: 'auto' | 'required';
}

export async function check(config: Config, options: CheckOptions = {}): Promise<Diagnostic[]> {
	const files = options.files && new Set(options.files);
	const { diagnostics, components } = await build(config, { write: false });
	for (const [file, { serverFile }] of components)
		if (serverFile && files?.has(file)) files.add(serverFile.path);
	if (options.lsp && [...components.values()].some((result) => result.hasServerBlock)) {
		const { checkServerBlocks } = await import('./lsp.js');
		// A syntax error is reported already, and makes the server report more that are not there.
		const broken = new Set(
			diagnostics
				.filter((d) => d.severity === 'error' && d.source === config.target)
				.map((d) => d.filename),
		);
		const reported = await checkServerBlocks(
			config,
			components,
			files,
			options.lsp === 'required' ? 'error' : 'warning',
		);
		diagnostics.push(...reported.filter((d) => !d.filename || !broken.has(d.filename)));
	}
	return files ? diagnostics.filter((d) => !d.filename || files.has(d.filename)) : diagnostics;
}
