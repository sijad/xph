import { join } from 'node:path';
import type { Plugin } from 'rolldown';

/**
 * Keeps a framework's files the same in development, whatever islands import and in whichever
 * order: a second copy of the framework would lose their state. It comes first in the bundle, with
 * every export.
 */
export function shared(root: string, modules: string[]): Plugin {
	const entry = `\0xph-shared/${modules[0]}`;
	return {
		name: `xph-shared-${modules[0]}`,
		options: (input) => ({
			...input,
			input: { [`shared-${modules[0]}`]: entry, ...(input.input as Record<string, string>) },
		}),
		resolveId(source, importer) {
			if (source === entry) return entry;
			if (importer === entry)
				return this.resolve(source, join(root, 'package.json'), { skipSelf: true });
		},
		load(id) {
			if (id === entry)
				return modules.map((module) => `export * from ${JSON.stringify(module)};`).join('\n');
		},
	};
}
