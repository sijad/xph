import { resolve } from 'node:path';
import { outDirOf } from './build.js';
import { findConfig } from './config.js';
import { projectPaths } from './paths.js';
import type { Config } from './types.js';

/** The config a command is given, or else xph.config.ts in the working directory. */
export const configPath = (path?: string): string =>
	path ? resolve(path) : (findConfig(process.cwd()) ?? resolve('xph.config.ts'));

/**
 * For `dev`: loads the config again when a batch of changes has its file, and undefined otherwise.
 * The directories cannot change, since the watcher and the pages already use them.
 */
export function configReloader(
	path: string,
	config: Config,
	load: () => Promise<Config>,
	command: string,
) {
	const directories = (config: Config) => {
		const { root, srcDir } = projectPaths(config);
		return { srcDir, outDir: resolve(root, outDirOf(config)) };
	};
	const current = directories(config);
	return async (changed: string[]): Promise<Config | undefined> => {
		if (!changed.includes(path)) return undefined;
		const next = await load();
		const { srcDir, outDir } = directories(next);
		if (outDir !== current.outDir || srcDir !== current.srcDir)
			throw new Error(`Source or output directory changed. Restart ${command}.`);
		return next;
	};
}
