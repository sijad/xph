import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Config } from './types.js';

/** A path relative to `directory`, with `/` separators on every platform. */
export const pathFrom = (directory: string, file: string) =>
	relative(directory, file).split(sep).join('/');

/** A path from `directory`, as an import has it. */
export function importPath(directory: string, file: string): string {
	const path = pathFrom(directory, file);
	return path.startsWith('../') ? path : './' + path;
}

/**
 * The id of a component: its path in srcDir without the extension, or for a package's
 * `npm/<package>/<path>`, wherever it is installed.
 */
export function idFromPath(srcDir: string, file: string): string {
	const path = pathFrom(srcDir, file);
	const found = isPackagePath(path) ? packageOf(file) : undefined;
	return (found ? `npm/${found.name}/${pathFrom(found.directory, file)}` : path).replace(
		/\.xph$/,
		'',
	);
}

/** Whether a path from srcDir is not one of the project's own components. */
const isPackagePath = (path: string) =>
	path.startsWith('../') || isAbsolute(path) || path.split('/').includes('node_modules');

/** Whether `file` is in another package than the project. */
export function isPackageFile(root: string, srcDir: string, file: string): boolean {
	if (!isPackagePath(pathFrom(srcDir, file))) return false;
	const found = packageOf(file);
	return !!found && found.directory !== packageOf(resolve(root, 'package.json'))?.directory;
}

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

/** The package that a file is in, by the nearest package.json with a name. */
export function packageOf(file: string): { name: string; directory: string } | undefined {
	for (let directory = dirname(resolve(file)); ; directory = dirname(directory)) {
		try {
			const { name } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
			if (typeof name === 'string' && name) return { name, directory };
		} catch {
			// None here, or not a readable one.
		}
		if (dirname(directory) === directory) return;
	}
}
