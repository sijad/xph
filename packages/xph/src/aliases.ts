import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Plugin } from 'rolldown';
import * as ts from './ts.js';

/*
 * The `paths` of a project's tsconfig.json, which name its files in scripts, styles and
 * component imports, as in Astro.
 */

export interface Aliases {
	/** The absolute paths that each pattern, such as `~/*`, stands for. */
	paths: Record<string, string[]>;
	/** The nearest tsconfig.json and those it extends. */
	files: string[];
}

const NONE: Aliases = { paths: {}, files: [] };
const read = new Map<string, { version: string; aliases: Aliases }>();

/** A tsconfig.json and the files it extends. */
export function configFiles(config: string, found = new Set<string>()): Set<string> {
	if (found.has(config)) return found;
	found.add(config);
	const bases = [
		(ts.api().readConfigFile(config).config as { extends?: unknown } | undefined)?.extends ?? [],
	].flat() as unknown[];
	for (const base of bases) {
		if (typeof base !== 'string') continue;
		const local = /^\.\.?(?:[/\\]|$)/.test(base) || isAbsolute(base);
		const path = local ? resolve(dirname(config), base) : base;
		for (const candidate of [path, path + '.json', path + '/tsconfig.json'])
			try {
				const file = local ? candidate : createRequire(config).resolve(candidate);
				if (!file.endsWith('.json') || !existsSync(file)) continue;
				configFiles(file, found);
				break;
			} catch {
				// Not in the package, or not exported by it.
			}
		// It may be created where it is missing.
		if (local && !existsSync(path)) found.add(path.endsWith('.json') ? path : path + '.json');
	}
	return found;
}

const textOf = (file: string) => {
	try {
		return readFileSync(file, 'utf8');
	} catch {
		return '';
	}
};

/** The aliases that files in `directory` can use. Packages have none. */
export function aliasesOf(directory: string): Aliases {
	if (directory.split(/[/\\]/).includes('node_modules')) return NONE;
	const config = ts.findConfig(directory);
	if (!config) return NONE;
	const known = read.get(config);
	const versionOf = (files: string[]) => files.map(textOf).join('\0');
	if (known && known.version === versionOf(known.aliases.files)) return known.aliases;
	const files = [...configFiles(config)].map((file) => resolve(file));
	const options = ts.api().parseConfigFile(config).options as {
		paths?: Record<string, string[]>;
		pathsBasePath?: string;
	};
	const base = options.pathsBasePath ?? dirname(config);
	const paths = Object.fromEntries(
		Object.entries(options.paths ?? {}).map(([pattern, targets]) => [
			pattern,
			targets.map((target) => resolve(base, target)),
		]),
	);
	const aliases = { paths, files };
	read.set(config, { version: versionOf(files), aliases });
	return aliases;
}

/** The compiler option for the aliases of `directory`, if it has any. */
export function pathOptions(directory: string): Pick<ts.CompilerOptions, 'paths'> {
	const { paths } = aliasesOf(directory);
	return Object.keys(paths).length ? { paths } : {};
}

/** What a specifier may name through an alias, in order. */
export function aliasTargets(specifier: string, directory: string): string[] {
	if (/^\.\.?(?:\/|$)/.test(specifier)) return [];
	let best: { prefix: string; matched: string; targets: string[] } | undefined;
	for (const [pattern, targets] of Object.entries(aliasesOf(directory).paths)) {
		if (pattern === specifier) return targets;
		const star = pattern.indexOf('*');
		if (star < 0) continue;
		const [prefix, suffix] = [pattern.slice(0, star), pattern.slice(star + 1)];
		if (
			specifier.length >= prefix.length + suffix.length &&
			specifier.startsWith(prefix) &&
			specifier.endsWith(suffix) &&
			// As TypeScript does, the longest prefix wins.
			(!best || prefix.length > best.prefix.length)
		)
			best = {
				prefix,
				matched: specifier.slice(prefix.length, specifier.length - suffix.length),
				targets,
			};
	}
	return best ? best.targets.map((target) => target.replace('*', () => best.matched)) : [];
}

export const isExistingFile = (path: string) =>
	!!statSync(path, { throwIfNoEntry: false })?.isFile();

/** The file that a specifier with an extension names through an alias. */
export const resolveAlias = (specifier: string, directory: string) =>
	aliasTargets(specifier, directory).find(isExistingFile);

/** A specifier as a path from `directory` if it is an alias of a file, or as it is. */
export function withoutAlias(specifier: string, directory: string): string {
	const file = resolveAlias(specifier, directory);
	return file ? relativePath(directory, file) : specifier;
}

/** A path from `directory`, as an import has it. */
export function relativePath(directory: string, file: string): string {
	const path = relative(directory, file).split(sep).join('/');
	return path.startsWith('../') ? path : './' + path;
}

/** What an import may leave out, in the order in which bundlers and TypeScript look. */
const MODULE_ENDS = ['.ts', '.js', '.mts', '.mjs', '.tsx', '.jsx'];

/** The file that an import without an extension names by an absolute path. */
export const moduleFile = (path: string) =>
	[path, join(path, 'index')]
		.flatMap((base) => MODULE_ENDS.map((end) => base + end))
		.find(isExistingFile);

/** Whether a file only declares types, so that nothing can run it. */
const isDeclaration = (path: string) => /\.d\.[cm]?ts$/.test(path);

/**
 * An import of a module as a relative path, still without an extension, if it is an alias. A file
 * that only declares types counts with `types`: values come from the package it describes.
 */
export function moduleAlias(
	specifier: string,
	directory: string,
	types = false,
): string | undefined {
	const target = aliasTargets(specifier, directory).find(
		(path) =>
			(isExistingFile(path) && (types || !isDeclaration(path))) ||
			(types && isExistingFile(path + '.d.ts')) ||
			moduleFile(path),
	);
	return target && relativePath(directory, target);
}

/** Resolves aliases in a bundle, whose virtual modules have an `importer` on disk. */
export function aliasPlugin(
	inputs: Set<string>,
	fileOf: (importer: string) => string | undefined = () => undefined,
): Plugin {
	return {
		name: 'xph-aliases',
		async resolveId(source, importer) {
			if (!importer || /^[.\0]/.test(source)) return;
			const file = fileOf(importer) ?? importer.replace(/\?.*$/, '');
			if (!isAbsolute(file)) return;
			const directory = dirname(file);
			const targets = aliasTargets(source, directory);
			if (targets.length) for (const config of aliasesOf(directory).files) inputs.add(config);
			for (const target of targets) {
				const found = await this.resolve(target, file, { skipSelf: true });
				if (found && !isDeclaration(found.id)) return found;
			}
		},
	};
}
