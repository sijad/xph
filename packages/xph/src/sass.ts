import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { aliasTargets } from './aliases.js';
import { ResolverFactory } from 'rolldown/experimental';

/** What xph uses of the `sass` and `sass-embedded` packages. */
interface Sass {
	compileString(code: string, options: object): SassResult;
	compileStringAsync(code: string, options: object): Promise<SassResult>;
}
interface SassResult {
	css: string;
	loadedUrls: URL[];
}
interface SassException extends Error {
	sassMessage?: string;
	span?: { start: { line: number; column: number }; url?: URL };
}

export type SassLanguage = 'scss' | 'sass';

export interface SassOptions {
	/** The file that has the code, from which it imports others. */
	file: string;
	language: SassLanguage;
	/** The project, which installs Sass. */
	root: string;
	/** Receives the files that the code loads. */
	inputs: Set<string>;
	warn(message: string): void;
}

/** An error in the compiled code itself, at this offset. */
export class SassError extends Error {
	constructor(
		message: string,
		readonly offset: number,
	) {
		super(message);
	}
}

/** The language of a Sass file. */
export const sassLanguage = (path: string) =>
	/\.(scss|sass)$/.exec(path)?.[1] as SassLanguage | undefined;

const installed = new ResolverFactory({
	conditionNames: ['node', 'import', 'default'],
	mainFields: ['main'],
});

/** Packages name their Sass in the `sass` or `style` condition of `exports`, or in such a field. */
const packages = new ResolverFactory({
	conditionNames: ['sass', 'style', 'default'],
	extensions: ['.scss', '.sass', '.css'],
	mainFields: ['sass', 'style'],
});

const loaded = new Map<string, Promise<Sass>>();

/** The project's own Sass: `sass-embedded`, which is faster, or `sass`. */
async function loadSass(root: string): Promise<{ sass: Sass; embedded: boolean }> {
	let failure: unknown;
	for (const name of ['sass-embedded', 'sass']) {
		const { path } = installed.sync(root, name);
		if (!path) continue;
		if (!loaded.has(path)) loaded.set(path, import(pathToFileURL(path).href));
		try {
			return { sass: await loaded.get(path)!, embedded: name === 'sass-embedded' };
		} catch (error) {
			// `sass-embedded` has no binary for some platforms.
			loaded.delete(path);
			failure = error;
		}
	}
	throw failure ?? new Error('Cannot find "sass". Install it in your project to use Sass.');
}

/** The files that Sass may mean by a path: it adds extensions and underscores. */
const sassFiles = (path: string) =>
	[path, join(path, 'index')].flatMap((base) =>
		['', '_'].flatMap((prefix) =>
			['', '.scss', '.sass', '.css']
				.map((extension) => join(dirname(base), prefix + basename(base) + extension))
				.filter((name) => statSync(name, { throwIfNoEntry: false })?.isFile()),
		),
	);

/** Where an alias or a package keeps what `@use 'package/…'` names. */
function findSassFile(specifier: string, directory: string): URL | null {
	const aliased = aliasTargets(specifier, directory).find((path) => sassFiles(path).length);
	if (aliased) return pathToFileURL(aliased);
	if (/^(?:[./]|[a-z][a-z\d+.-]+:)/i.test(specifier)) return null;
	const { path } = packages.sync(directory, specifier);
	if (path && /\.(?:css|scss|sass)$/.test(path)) return pathToFileURL(path);
	const [, name, rest] = /^((?:@[^/]+\/)?[^/]+)(\/.+)?$/.exec(specifier) ?? [];
	if (!rest) return null;
	for (let parent = directory; ; parent = dirname(parent)) {
		const found = join(parent, 'node_modules', name);
		// Packages find their own dependencies from where they really are.
		if (existsSync(found)) return pathToFileURL(join(realpathSync(found), rest));
		if (parent === dirname(parent)) return null;
	}
}

/**
 * Add the files that Sass code loads to `inputs`, for when it does not compile: Sass then lists none,
 * and the error may be fixed in any of them. Names that are found but not loaded do no harm.
 */
function addLoaded(code: string, file: string, inputs: Set<string>, seen = new Set([file])) {
	const directory = dirname(file);
	const loads = /@(?:use|forward|import)\s+([^;\n]+(?:,\s*\n[^;\n]+)*)|load-css\(([^)]+)/g;
	for (const [, rule, call] of code.matchAll(loads))
		for (const words of (rule ?? call).matchAll(/"([^"]+)"|'([^']+)'|([^\s,"'()]+)/g)) {
			const specifier = words[1] ?? words[2] ?? words[3];
			let files = sassFiles(
				specifier.startsWith('file:') ? fileURLToPath(specifier) : resolve(directory, specifier),
			);
			if (!files.length) {
				const url = findSassFile(specifier, directory);
				if (url) files = sassFiles(fileURLToPath(url));
			}
			for (const path of files) {
				if (seen.has(path)) continue;
				seen.add(path);
				inputs.add(path);
				if (sassLanguage(path)) addLoaded(readFileSync(path, 'utf8'), path, inputs, seen);
			}
		}
}

/** Compile Sass to CSS with the project's compiler. */
export async function compileSass(
	code: string,
	{ file, language, root, inputs, warn }: SassOptions,
): Promise<string> {
	const { sass, embedded } = await loadSass(root);
	// Indented syntax cannot start indented, as it does in a `<style>` that follows the markup's.
	const indent = language === 'sass' ? (/^[^\S\r\n]+(?=\S)/m.exec(code)?.[0] ?? '') : '';
	const dedents =
		indent && code.split('\n').every((line) => !line.trim() || line.startsWith(indent));
	const source = dedents
		? code
				.split('\n')
				.map((line) => (line.startsWith(indent) ? line.slice(indent.length) : ''))
				.join('\n')
		: code;
	const url = pathToFileURL(file);
	const options = {
		url,
		syntax: language === 'sass' ? 'indented' : 'scss',
		// The CSS is joined with other stylesheets.
		charset: false,
		quietDeps: true,
		importers: [
			{
				findFileUrl: (specifier: string, { containingUrl }: { containingUrl: URL | null }) =>
					findSassFile(
						specifier,
						dirname(containingUrl?.protocol === 'file:' ? fileURLToPath(containingUrl) : file),
					),
			},
		],
		logger: {
			// Deprecations go on to links and migration steps.
			warn: (message: string) => warn(`Sass: ${message.split('\n')[0]}`),
		},
	};
	try {
		// The JavaScript compiler is slower when asynchronous.
		const { css, loadedUrls } = embedded
			? await sass.compileStringAsync(source, options)
			: sass.compileString(source, options);
		for (const { href, protocol } of loadedUrls)
			if (protocol === 'file:' && href !== url.href) inputs.add(fileURLToPath(href));
		return css;
	} catch (error) {
		addLoaded(code, file, inputs);
		const { sassMessage, span } = error as SassException;
		if (sassMessage === undefined || !span) throw error;
		const { line, column } = span.start;
		if (span.url && span.url.href !== url.href) {
			const other = span.url.protocol === 'file:' ? fileURLToPath(span.url.href) : span.url.href;
			if (span.url.protocol === 'file:') inputs.add(other);
			throw new Error(`${other}:${line + 1}:${column + 1}: ${sassMessage}`, { cause: error });
		}
		const before = code.split('\n').slice(0, line);
		throw new SassError(
			sassMessage,
			before.reduce((length, text) => length + text.length + 1, 0) +
				column +
				(dedents ? indent.length : 0),
		);
	}
}
