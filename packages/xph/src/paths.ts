import { relative, resolve, sep } from 'node:path';
import type { Config } from './types.js';

/** A path relative to `directory`, with `/` separators on every platform. */
export const pathFrom = (directory: string, file: string) =>
	relative(directory, file).split(sep).join('/');

/** A path from `directory`, as an import has it. */
export function importPath(directory: string, file: string): string {
	const path = pathFrom(directory, file);
	return path.startsWith('../') ? path : './' + path;
}

/** The id of a component: its path in srcDir without the extension. */
export const idFromPath = (srcDir: string, file: string) =>
	pathFrom(srcDir, file).replace(/\.xph$/, '');

/** Whether `path` is `directory` or inside it. */
export const isInside = (directory: string, path: string) =>
	path === directory || path.startsWith(directory + sep);

/** The absolute root and srcDir of a project. */
export function projectPaths(config: Partial<Config>) {
	const root = resolve(config.root ?? '.');
	return { root, srcDir: resolve(root, config.srcDir ?? 'src') };
}

/** The URL of the directory with the built assets, ending in a slash. */
export const assetBaseOf = (config: Pick<Config, 'assetBase'>) =>
	(config.assetBase ?? '/assets/').replace(/\/?$/, '/');
