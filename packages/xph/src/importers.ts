import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

const SCRIPT = /\.[cm]?[jt]sx?$/;
const TEST = /\.(?:test|spec|stories)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const TYPE_IMPORT =
	/\b(?:import|export)\s+type\s+(?!from\b)[\w$\s{},*]+?\bfrom\s*(?:'[^']*'|"[^"]*")/g;
const IMPORT = /\b(?:from|import|require)\s*\(?\s*(?:'([^'\n]+)'|"([^"\n]+)")/g;

/** What an import may call a file: without its extension, and a folder for its index file. */
const moduleName = (path: string) => path.replace(SCRIPT, '').replace(/[/\\]index$/, '');

/**
 * Visit the project's scripts, without tests, dependencies and what `ignore` picks. Directories and
 * files that cannot be read, such as a database's, are skipped.
 */
export async function eachScript(
	directory: string,
	ignore: (path: string) => boolean,
	visit: (file: string, code: string) => void,
): Promise<void> {
	await Promise.all(
		(await readdir(directory, { withFileTypes: true }).catch(() => [])).map(async (entry) => {
			const file = join(directory, entry.name);
			if (entry.name === 'node_modules' || entry.name.startsWith('.') || ignore(file)) return;
			if (entry.isDirectory()) return eachScript(file, ignore, visit);
			if (!entry.isFile() || !SCRIPT.test(file) || TEST.test(file)) return;
			const code = await readFile(file, 'utf8').catch(() => undefined);
			if (code !== undefined) visit(file, code);
		}),
	);
}

/**
 * Those of `files` that the project's scripts outside `bundle` import, directly or through files
 * of the bundle: an app's server, for one, which xph knows nothing else about.
 */
export async function importedElsewhere(
	files: string[],
	bundle: Set<string>,
	root: string,
	ignore: (path: string) => boolean,
): Promise<string[]> {
	if (!files.length) return [];
	/** What each script imports: paths, and the last part of what may be an alias. */
	const scripts = new Map<string, { paths: Set<string>; aliases: Set<string> }>();
	await eachScript(root, ignore, (file, code) => {
		const paths = new Set<string>();
		const aliases = new Set<string>();
		for (const [, single, double] of code.replace(TYPE_IMPORT, '').matchAll(IMPORT)) {
			const specifier = single ?? double;
			if (specifier.startsWith('.')) paths.add(moduleName(resolve(dirname(file), specifier)));
			else if (/^[^\w]|\//.test(specifier)) aliases.add(basename(moduleName(specifier)));
		}
		scripts.set(file, { paths, aliases });
	});
	const isImported = (file: string, seen: Set<string>): boolean => {
		if (seen.has(file)) return false;
		seen.add(file);
		const name = moduleName(file);
		for (const [importer, { paths, aliases }] of scripts)
			if (
				(paths.has(name) || aliases.has(basename(name))) &&
				(!bundle.has(importer) || isImported(importer, seen))
			)
				return true;
		return false;
	};
	return files.filter((file) => isImported(file, new Set()));
}
