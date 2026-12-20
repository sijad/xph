import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { extractServerScript, targetOf, type Target } from 'xph';
import { pathToFileURL } from 'node:url';
import type { Options, Plugin } from 'prettier';

/** Invalid buffer contents; configuration and formatter failures remain ordinary errors. */
export class FormattingSyntaxError extends SyntaxError {}

type Prettier = typeof import('prettier');

/** The editor's options, with the indentation that the project's Prettier gives the component. */
export async function projectFormatOptions<T extends { tabSize: number; insertSpaces: boolean }>(
	filename: string,
	options: T,
): Promise<T> {
	const path = resolveProjectPackage('prettier', filename);
	if (!path) return options;
	const module = await import(pathToFileURL(path).href);
	const prettier: Prettier = module.default ?? module;
	const config = await prettier.resolveConfig(filename, { editorconfig: true });
	return {
		...options,
		tabSize: config?.tabWidth ?? options.tabSize,
		insertSpaces: config?.useTabs === undefined ? options.insertSpaces : !config.useTabs,
	};
}

/** Format a JavaScript server block with the project's Prettier; undefined without one, or when it does not parse. */
export async function formatScript(
	code: string,
	filename: string,
	options: { tabSize: number; insertSpaces: boolean },
): Promise<string | undefined> {
	const path = resolveProjectPackage('prettier', filename);
	if (!path) return;
	const module = await import(pathToFileURL(path).href);
	const prettier: Prettier = module.default ?? module;
	const config = await prettier.resolveConfig(filename, { editorconfig: true });
	const margin = /^(?:[ \t]*\r?\n)*([ \t]*)/
		.exec(code)![1]
		.replaceAll('\t', ' '.repeat(options.tabSize));
	try {
		return await prettier.format(code.replace(/\r\n/g, '\n'), {
			...config,
			tabWidth: options.tabSize,
			useTabs: !options.insertSpaces,
			endOfLine: 'lf',
			// Lines are as long in the component as the project has them elsewhere.
			printWidth: Math.max(20, (config?.printWidth ?? 80) - margin.length),
			// Unlike the `typescript` parser, this one allows `return` outside a function.
			parser: 'babel-ts',
			plugins: [],
		});
	} catch (error) {
		if (error instanceof SyntaxError) return;
		throw error;
	}
}

/**
 * Format a component with the project's Prettier, keeping server blocks as written. The
 * project's prettier-plugin-xph does the formatting; projects without it fall back to
 * prettier-plugin-astro, with server blocks kept opaque to its JavaScript parser.
 */
export async function formatComponent(
	source: string,
	filename: string,
	options: { tabSize: number; insertSpaces: boolean },
	log: (message: string) => void = () => {},
	target: Target,
) {
	const prettierPath = resolveProjectPackage('prettier', filename);
	const xphPlugin = xphPluginEntry(filename);
	const astroPath = xphPlugin
		? undefined
		: resolveProjectPackage('prettier-plugin-astro', filename);
	if (!prettierPath || (!xphPlugin && !astroPath)) {
		log(
			'Component formatting requires project dependencies: prettier (3+) and prettier-plugin-xph. Server blocks can still be formatted.',
		);
		return source;
	}
	const prettierModule = await import(pathToFileURL(prettierPath).href);
	const prettier: Prettier = prettierModule.default ?? prettierModule;
	if (Number(prettier.version.split('.')[0]) < 3)
		throw new Error('xph formatting requires project Prettier 3 or newer.');
	const { blocks, diagnostics } = extractServerScript(source, targetOf(target).serverBlock);
	if (diagnostics.length) throw new FormattingSyntaxError(diagnostics[0].message);
	const [config, configFile] = await Promise.all([
		prettier.resolveConfig(filename, { editorconfig: true }),
		prettier.resolveConfigFile(filename),
	]);
	const configRequire = createRequire(configFile ?? filename);
	const base: Options = {
		tabWidth: options.tabSize,
		useTabs: !options.insertSpaces,
		endOfLine: source.includes('\r\n') ? 'crlf' : 'lf',
		...config,
		filepath: filename,
		// The component plugin is added below, from where the project installed it.
		plugins: (config?.plugins ?? [])
			.filter((plugin) => plugin !== 'prettier-plugin-astro' && plugin !== 'prettier-plugin-xph')
			.map((plugin) => (typeof plugin === 'string' ? configRequire.resolve(plugin) : plugin)),
	};
	const format = (text: string, extra: Options) =>
		prettier.format(text, { ...base, ...extra }).catch((error: unknown) => {
			// Prettier parser errors carry a source location. Do not hide plugin failures.
			if (error instanceof SyntaxError && 'loc' in error)
				throw new FormattingSyntaxError(error.message, { cause: error });
			throw error;
		});

	if (xphPlugin)
		return format(source, {
			parser: 'xph',
			plugins: [...base.plugins!, pathToFileURL(xphPlugin).href],
			// The editor knows the project's target; the plugin would read the config.
			xphTarget: target,
		} as Options);

	const astroModule = await import(pathToFileURL(astroPath!).href);
	const astro: Plugin = astroModule.default ?? astroModule;
	let prefix = 'xph-server-format';
	while (source.includes(prefix)) prefix += 'x';
	let masked = source;
	for (let i = blocks.length - 1; i >= 0; i--) {
		const block = blocks[i];
		masked =
			masked.slice(0, block.start) + `<div data-${prefix}="${i}"></div>` + masked.slice(block.end);
	}
	let formatted = await format(masked, {
		parser: 'astro',
		plugins: [
			...base.plugins!,
			{
				parsers: astro.parsers,
				printers: astro.printers,
				options: astro.options,
				defaultOptions: astro.defaultOptions,
			},
		],
	});
	// Restore every server block exactly once; never risk emitting a placeholder into source.
	for (let i = 0; i < blocks.length; i++) {
		const marker = `<div data-${prefix}="${i}"></div>`;
		if (formatted.split(marker).length !== 2)
			throw new Error('Astro formatter did not preserve a server block.');
		const block = blocks[i];
		formatted = formatted.replace(marker, () => source.slice(block.start, block.end));
	}
	return formatted;
}

/** The entry point of the project's prettier-plugin-xph, which is ESM-only. */
function xphPluginEntry(filename: string): string | undefined {
	for (let directory = dirname(filename); ; directory = dirname(directory)) {
		const root = join(directory, 'node_modules', 'prettier-plugin-xph');
		if (existsSync(join(root, 'package.json'))) {
			const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
			const entry = manifest.exports?.['.']?.import ?? manifest.exports?.['.']?.default;
			return resolve(root, entry ?? manifest.main ?? 'index.js');
		}
		if (dirname(directory) === directory) return undefined;
	}
}

// Do not fall back to globally injected NODE_PATH modules or the language server's packages.
function resolveProjectPackage(name: string, filename: string): string | undefined {
	let directory = dirname(filename);
	while (true) {
		if (existsSync(join(directory, 'node_modules', name, 'package.json'))) {
			return createRequire(filename).resolve(name, { paths: [directory] });
		}
		const parent = dirname(directory);
		if (parent === directory) return undefined;
		directory = parent;
	}
}
