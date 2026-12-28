import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { build } from './build.js';
import { eachScript } from './importers.js';
import { resolveModule } from './packages.js';
import { isInside, projectPaths } from './paths.js';
import { exec } from './process.js';
import * as ts from './ts.js';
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

/** Those of `files` that are build output: in the `outDir` of their tsconfig.json, or ignored by Git. */
async function builtFiles(files: string[], root: string): Promise<Set<string>> {
	const built = new Set(
		files.filter((file) => {
			const config = ts.findConfig(dirname(file));
			if (!config) return false;
			const { outDir } = ts.api().parseConfigFile(config).options;
			return !!outDir && isInside(resolve(dirname(config), outDir), resolve(file));
		}),
	);
	try {
		const { stdout } = await exec('git', ['check-ignore', '-z', '--stdin'], {
			cwd: root,
			input: files.join('\0'),
		});
		for (const file of stdout.split('\0')) if (file) built.add(file);
	} catch {
		// Git is not installed.
	}
	return built;
}

/**
 * Imports of components that do not exist in index files, also of those that no component uses:
 * TypeScript takes any path to an `.xph` file.
 */
async function missingComponents(config: Config, outDir: string): Promise<Diagnostic[]> {
	const { root, srcDir } = projectPaths(config);
	const found: Diagnostic[] = [];
	// Composer and Cargo keep dependencies and builds there.
	const ignore = (path: string) =>
		isInside(outDir, path) ||
		['vendor', 'target'].includes(basename(path)) ||
		// Another project, such as an example, whose dependencies may not be installed.
		(!isInside(path, srcDir) && !isInside(srcDir, path) && existsSync(join(path, 'package.json')));
	await eachScript(root, ignore, (file, code) => {
		if (!/\.xph['"]/.test(code)) return;
		const source = ts.parse(file, code);
		for (const n of source.statements) {
			const from =
				ts.isImportDeclaration(n) || ts.isExportDeclaration(n) ? n.moduleSpecifier : undefined;
			if (!from || !ts.isStringLiteral(from) || !from.text.endsWith('.xph')) continue;
			if (resolveModule(from.text, dirname(file), root).file) continue;
			found.push({
				source: 'xph',
				severity: 'error',
				message: `Cannot find the component "${from.text}".`,
				start: from.getStart(source),
				end: from.end,
				filename: file,
			});
		}
	});
	if (!found.length) return found;
	const built = await builtFiles([...new Set(found.map(({ filename }) => filename!))], root);
	return found
		.filter(({ filename }) => !built.has(filename!))
		.sort((a, b) => (a.filename! < b.filename! ? -1 : 1));
}

export async function check(config: Config, options: CheckOptions = {}): Promise<Diagnostic[]> {
	const files = options.files && new Set(options.files);
	const { diagnostics, components, outDir } = await build(config, { write: false });
	if (!files) diagnostics.push(...(await missingComponents(config, outDir)));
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
