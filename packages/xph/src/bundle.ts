import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { Features, transform } from 'lightningcss';
import postcss, { type AcceptedPlugin, type AtRule, type ChildNode, type Root } from 'postcss';
import postcssImport from 'postcss-import';
import postcssModules from 'postcss-modules';
import loadPostcssConfig from 'postcss-load-config';
import type { OutputChunk, Plugin, RolldownOutput } from 'rolldown';
import { ResolverFactory } from 'rolldown/experimental';
import { resolveAlias } from './aliases.js';
import { pathFrom } from './paths.js';
import { compileSass, SassError, sassLanguage, type SassOptions } from './sass.js';

/** A module id that names no file: Rolldown's virtual `\0` ids and `<xph-...>` placeholders. */
const virtual = (id: string) => id.startsWith('\0') || id.includes('<xph-');

/** Files a Rolldown build read. */
export function bundleInputs(output: RolldownOutput): string[] {
	return output.output.flatMap((o) => (o.type === 'chunk' ? o.moduleIds.filter(isFile) : []));
}

/** Whether a module is a file of the project or a package, and not a virtual one or part of a file. */
export const isFile = (id: string) => !virtual(id) && isAbsolute(id) && !id.includes('?');

/** Files a failed Rolldown build reported errors in. */
export function errorInputs(error: unknown): string[] {
	const errors = (error as { errors?: { id?: string; loc?: { file?: string } }[] }).errors ?? [];
	return errors.flatMap((e) => {
		const file = e.loc?.file ?? e.id;
		return file && !virtual(file) && isAbsolute(file) ? [file] : [];
	});
}

/**
 * Pass CSS through as written: no lowering, no newer syntax. Lightning CSS picks the syntax it prints
 * from `targets`, and with none it assumes the newest browsers, rewriting `(min-width: 1px)`
 * as `(width>=1px)`. Old targets keep the printed syntax conservative, and excluding every
 * feature except the media query syntaxes stops it from lowering anything to suit them.
 */
const printing = {
	targets: { chrome: 40 << 16, firefox: 40 << 16, safari: 9 << 16 },
	exclude:
		Object.values(Features).reduce((all, feature) => all | feature, 0) &
		~(Features.MediaRangeSyntax | Features.MediaIntervalSyntax),
	errorRecovery: true,
};

/** Packages name their stylesheet in the `style` condition of `exports`, or in a `style` field. */
const packages = new ResolverFactory({
	conditionNames: ['style', 'node', 'require', 'default'],
	extensions: ['.css', '.js', '.json'],
	mainFields: ['style', 'main'],
});

/** Resolve a stylesheet `@import`: an alias, relative to its importer, or from node_modules. */
export function resolveCSS(specifier: string, directory: string): string {
	const aliased = resolveAlias(specifier, directory);
	if (aliased) return aliased;
	if (/^[./]/.test(specifier) || isAbsolute(specifier)) return resolve(directory, specifier);
	const { path } = packages.sync(directory, specifier);
	if (!path) throw new Error(`Could not resolve "${specifier}"`);
	return path;
}

/**
 * Of rules that stylesheets loaded one after another repeat, such as those of a file that several
 * import, keep the last copy: it is the one that wins the cascade. An earlier copy of a `@layer`
 * leaves its name, because the first one decides the order of the layers. The stylesheets in
 * `whole` are left as they are.
 */
export function dropRepeated(sheets: Root[], whole?: Set<Root>) {
	const seen = new Set<string>();
	for (const sheet of [...sheets].reverse())
		for (const node of [...sheet.nodes].reverse()) {
			if (node.type === 'atrule') {
				const name = node.name.toLowerCase();
				if (name === 'import' || name === 'charset') continue;
				// Statements only name layers, and each `@layer {}` is a layer of its own.
				if (name === 'layer' && (!node.nodes || !node.params)) continue;
			}
			const key = node.toString();
			if (!seen.has(key)) seen.add(key);
			else if (whole?.has(sheet)) continue;
			else if (node.type === 'atrule' && node.name.toLowerCase() === 'layer')
				node.replaceWith({ name: 'layer', params: node.params });
			else node.remove();
		}
}

/** The project's PostCSS config that applies to `directory`, or undefined when there is none. */
export async function loadPostCSS(directory: string) {
	try {
		return await loadPostcssConfig(
			{ cwd: directory, env: process.env.NODE_ENV ?? 'production' },
			directory,
		);
	} catch (error) {
		if (error instanceof Error && error.message.startsWith('No PostCSS Config found in:')) return;
		throw error;
	}
}

/** Runs a project's PostCSS plugins, and learns what they read and warn about. */
export interface PostCSS {
	config: Awaited<ReturnType<typeof loadPostCSS>>;
	read(file: string): void;
	warn(message: string): void;
}

/** Run `first`, then the project's plugins, on a stylesheet. `from` is its file, or its id if it is part of one. */
export async function runPostCSS(
	code: string,
	from: string,
	first: AcceptedPlugin[],
	{ config, read, warn }: PostCSS,
): Promise<Root> {
	if (config) read(config.file);
	const result = await postcss([...first, ...(config?.plugins ?? [])]).process(code, {
		...config?.options,
		from,
		map: false,
	});
	// Plugins report the files they read; directory dependencies such as Tailwind's
	// content scan would cover the whole project, so they are not tracked.
	for (const m of result.messages)
		if (m.type === 'dependency' && typeof m.file === 'string') read(m.file);
	for (const warning of result.warnings()) warn(`PostCSS: ${warning.toString()}`);
	// Stylesheets are single ones; postcss only produces a Document for custom syntaxes.
	return result.root as Root;
}

/**
 * Inline a stylesheet's `@import`s, except remote ones, and leave the rest as written: PostCSS
 * plugins may run on the result. `code` stands for a file in `directory`; `url()`s are not
 * rebased. Every file read is added to `inputs`, even when bundling fails.
 */
export async function bundleCSS(
	code: string,
	directory: string,
	inputs: Set<string>,
	sass: SassProject = { root: directory, warn() {} },
): Promise<Root> {
	const first = [inlineImports(inputs, sass)];
	const root = await runPostCSS(code, join(directory, '<xph-entry>.css'), first, {
		config: undefined,
		read() {},
		warn() {},
	});
	dropRepeated([root]);
	return root;
}

/** The project whose Sass compiles files, and what receives its warnings. */
type SassProject = Pick<SassOptions, 'root' | 'warn'>;

/** Whether a file is a CSS module, whose class names are its own. */
export const isCSSModule = (path: string) => /\.module\.(?:css|scss|sass)$/.test(path);

/** Whether a file is a stylesheet: CSS, or Sass that compiles to it. */
export const isStylesheet = (path: string) => /\.(?:css|scss|sass)$/.test(path);

export interface Stylesheet {
	css: Root;
	/** What a CSS module calls each of its classes: several names when a class composes others. */
	classes?: Record<string, string>;
	/** The CSS modules it composes from, whose stylesheets have to load before it. */
	composed: string[];
}

/**
 * Inline a stylesheet file's `@import`s and run the project's plugins, which resolve paths from the
 * file. The class names of a CSS module depend on its path from `root`, so that they are the same
 * on every machine and wherever it is imported.
 */
export async function bundleCSSFile(
	file: string,
	inputs: Set<string>,
	plugins: PostCSS,
	root: string,
): Promise<Stylesheet> {
	const sass = { root, warn: plugins.warn };
	const code = await readCSS(file, inputs, sass);
	const first: AcceptedPlugin[] = [inlineImports(inputs, sass)];
	const names = isCSSModule(file) ? await moduleNames(file, inputs, sass) : undefined;
	if (names) first.push(...names.plugins);
	const css = await runPostCSS(code, file, first, plugins);
	return { css, classes: names?.classes(), composed: names?.composed() ?? [] };
}

/** A file that a CSS module composes from. */
interface Composed {
	css: Root;
	classes: Record<string, string>;
	/** The files that it composes from itself. */
	files: string[];
}

/** The plugins that give a CSS module names of its own, and what they find once they ran. */
async function moduleNames(file: string, inputs: Set<string>, sass: SassProject) {
	// Also the files that `composes` reads: symlinks must not change a name.
	const paths = new Map<string, string>();
	const base = await realpath(sass.root);
	const locate = async (path: string) => {
		const real = await realpath(path).catch(() => path);
		paths.set(path, pathFrom(base, real));
		return real;
	};
	const read = new Map<string, Composed>();
	/** Scope the names of `from`, which the files of `ancestors` compose from. */
	const scope = (from: string, ancestors: string[]) => {
		const found = { classes: {} as Record<string, string>, files: [] as string[] };
		const missing: string[] = [];
		const plugin = postcssModules({
			getJSON(_, json) {
				if (missing.length) throw new Error(`${from}: ${missing.join(' ')}`);
				found.classes = json;
			},
			// As Vite does, and so Astro.
			generateScopedName: (name, path) =>
				`_${name.replace(/[^\w-]+/g, '-')}_${createHash('sha256')
					.update(`${paths.get(path) ?? path}\0${name}`)
					.digest('hex')
					.slice(0, 8)}`,
			// Its own loader reads files as plain CSS, and puts `undefined` for a name that one lacks.
			Loader: class {
				async fetch(specifier: string) {
					const path = resolveCSS(specifier, dirname(from));
					found.files.push(path);
					const { classes } = await compose(path, ancestors);
					return new Proxy(classes, {
						get(_, name) {
							if (typeof name === 'string' && Object.hasOwn(classes, name)) return classes[name];
							// Promises look for a `then` in what they resolve to.
							if (typeof name === 'string' && name !== 'then')
								missing.push(
									`Cannot find "${name}" in "${specifier}". It has: ${Object.keys(classes).join(', ') || 'none'}.`,
								);
						},
					});
				}
			},
		});
		return { plugin, found };
	};
	const compose = async (path: string, ancestors: string[]): Promise<Composed> => {
		const real = await locate(path);
		if (ancestors.includes(real))
			throw new Error(`Circular dependency: ${[...ancestors, real].join(' -> ')}`);
		// Only finished files: waiting for one that waits for this one would never end.
		const known = read.get(path);
		if (known) return known;
		// A module is also a stylesheet of its own, which warns.
		const own = isCSSModule(path) ? { ...sass, warn() {} } : sass;
		const code = await readCSS(path, inputs, own);
		const { plugin, found } = scope(path, [...ancestors, real]);
		const css = await runPostCSS(code, path, [inlineImports(inputs, own), plugin], {
			config: undefined,
			read() {},
			warn: own.warn,
		});
		const composed = { css, ...found };
		read.set(path, composed);
		return composed;
	};
	const { plugin, found } = scope(file, [await locate(file)]);
	/** Every composed file, after those that it composes from. */
	const all = (files = found.files, seen = new Set<string>()): Set<string> => {
		for (const path of files)
			if (!seen.has(path)) {
				all(read.get(path)!.files, seen);
				seen.add(path);
			}
		return seen;
	};
	return {
		plugins: [
			plugin,
			// Composed modules are stylesheets of their own: the project's plugins run on them, and a
			// page loads them once, since a second copy would override what composed the first. Others
			// have scoped names only here.
			{
				postcssPlugin: 'xph-composed',
				OnceExit(css: Root) {
					const plain = [...all()].filter((path) => !isCSSModule(path));
					css.prepend(plain.flatMap((path) => read.get(path)!.css.nodes));
				},
			},
		],
		classes: () => found.classes,
		composed: () => [...all()].filter(isCSSModule),
	};
}

/** A stylesheet file, after those of the CSS modules it composes from. */
export async function bundleCSSFiles(
	file: string,
	inputs: Set<string>,
	plugins: PostCSS,
	root: string,
) {
	const sheets = new Map<string, Root>();
	const visit = async (path: string) => {
		const { css, classes, composed } = await bundleCSSFile(path, inputs, plugins, root);
		for (const other of composed) if (!sheets.has(other)) await visit(other);
		sheets.set(path, css);
		return classes;
	};
	const classes = await visit(file);
	return { sheets, classes };
}

/** The class names of a CSS module, and the files that they come from, for editors. */
export async function cssClasses(file: string, root: string) {
	const inputs = new Set<string>();
	const config = await loadPostCSS(dirname(file));
	const { classes } = await bundleCSSFile(file, inputs, { config, read() {}, warn() {} }, root);
	return { names: Object.keys(classes ?? {}), inputs: [...inputs] };
}

/** A CSS module as a script imports it: the classes by name, also as exports where the name can be one. */
function classesModule({ classes = {}, composed }: Stylesheet): string {
	const named = Object.entries(classes).filter(
		([name]) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'default',
	);
	return [
		...composed.map((path) => `import ${JSON.stringify(path)};`),
		...named.map(([, value], i) => `const __xph_${i} = ${JSON.stringify(value)};`),
		`export { ${named.map(([name], i) => `__xph_${i} as ${name}`).join(', ')} };`,
		// Computed, because a class can be called `__proto__`.
		`export default { ${Object.entries(classes)
			.map(([name, value]) => `[${JSON.stringify(name)}]: ${JSON.stringify(value)}`)
			.join(', ')} };`,
	].join('\n');
}

/** Whether a stylesheet is on another server, and so stays an `@import`. */
export const isRemote = (specifier: string) => /^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(specifier);

/** A stylesheet that only imports a remote one. */
export const remoteCSS = (url: string): Root =>
	postcss.root().append({ name: 'import', params: JSON.stringify(url) });

/** The layer that an `@import` puts its stylesheet in, or an empty string. */
const importLayer = ({ params }: AtRule) =>
	/^(?:url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)|"[^"]*"|'[^']*')\s*layer\(([^)]*)\)/i.exec(
		params,
	)?.[1] ?? '';

/** One stylesheet of several, which are left as they are. */
export function joinCSS(sheets: Root[]): Root {
	const root = postcss.root();
	for (const sheet of sheets) root.append(sheet.clone().nodes);
	dropRepeated([root]);
	// Remote imports are only valid before every rule but `@layer` statements, and those only before
	// the first import. The first mention of a layer decides its place, so the layers mentioned
	// before the last import are declared up front, in order.
	const imports: ChildNode[] = [];
	const layers = new Set<string>();
	let declared: string[] = [];
	let statements: ChildNode[] = [];
	const hoisted: ChildNode[] = [];
	for (const node of root.nodes) {
		if (node.type !== 'atrule') continue;
		const name = node.name.toLowerCase();
		const mentions = name === 'layer' ? node.params : name === 'import' ? importLayer(node) : '';
		if (name === 'import') {
			imports.push(node);
			declared = [...layers];
			hoisted.push(...statements);
			statements = [];
		} else if (name === 'layer' && !node.nodes) statements.push(node);
		for (const layer of mentions.split(',')) if (layer.trim()) layers.add(layer.trim());
	}
	for (const node of hoisted) node.remove();
	root.prepend(imports);
	if (declared.length) root.prepend({ name: 'layer', params: declared.join(', ') });
	return root;
}

/** The plugin that inlines `@import`s, and adds the files it reads to `inputs`. */
const inlineImports = (inputs: Set<string>, sass: SassProject) =>
	postcssImport({
		skipDuplicates: false,
		warnOnEmpty: false,
		resolve: resolveCSS,
		load: (file) => readCSS(file, inputs, sass),
	});

/** The CSS of a stylesheet file, compiled if it is Sass. */
async function readCSS(file: string, inputs: Set<string>, sass: SassProject): Promise<string> {
	inputs.add(file);
	let code: string;
	try {
		code = await readFile(file, 'utf8');
	} catch {
		throw new Error(`Could not resolve "${file}"`);
	}
	const language = sassLanguage(file);
	if (!language) return code;
	try {
		return await compileSass(code, { ...sass, file, language, inputs });
	} catch (error) {
		if (!(error instanceof SassError)) throw error;
		const lines = code.slice(0, error.offset).split('\n');
		throw new Error(`${file}:${lines.length}:${lines.at(-1)!.length + 1}: ${error.message}`, {
			cause: error,
		});
	}
}

/** Minify a stylesheet, after its imports are inlined and PostCSS plugins ran, as Vite does. */
export function minifyCSS(css: Root, filename: string): string {
	const code = Buffer.from(css.toString());
	return transform({ ...printing, filename, code, minify: true }).code + '\n';
}

export interface CSSOutput {
	/** The project's PostCSS plugins. */
	plugins(): Promise<PostCSS>;
	/** Minified stylesheets that pages also load without the bundle. */
	known: Set<string>;
	/** Receives the stylesheets of an entry, in order. */
	emit(entry: string, stylesheets: string[]): void;
}

/**
 * Rolldown no longer bundles CSS: this plugin collects the stylesheets that each entry chunk
 * reaches through its static and dynamic imports. Those that several entries share, or that pages
 * load anyway, are stylesheets of their own, the same for each, so that a page loads them once.
 * As in Vite, the project's PostCSS plugins run on each stylesheet by itself, after its imports
 * are inlined and its framework scoped it. `root` is the project's.
 */
export function cssPlugin(inputs: Set<string>, root: string, output?: CSSOutput): Plugin {
	const styles = new Set<string>();
	/** Stylesheets inside other files, such as a Vue component's, by id: `Card.vue?….css`. */
	const embedded = new Map<string, string>();
	const processed = new Map<string, Promise<Stylesheet>>();
	let plugins: Promise<PostCSS> | undefined;
	const process = (id: string) => {
		const run = async (): Promise<Stylesheet> => {
			plugins ??= output?.plugins() ?? Promise.resolve({ config: undefined, read() {}, warn() {} });
			const code = embedded.get(id);
			if (code === undefined) return bundleCSSFile(id, inputs, await plugins, root);
			// Plugins may cache by file name, so a part of a file has its own: `Card.vue?….css`.
			const { warn } = await plugins;
			const css = await runPostCSS(
				code,
				id,
				[inlineImports(inputs, { root, warn })],
				await plugins,
			);
			return { css, composed: [] };
		};
		if (!processed.has(id)) processed.set(id, run());
		return processed.get(id)!;
	};
	return {
		name: 'xph-css',
		async load(id) {
			if (!isStylesheet(id) || virtual(id) || id.includes('?')) return;
			inputs.add(id);
			styles.add(id);
			const code = isCSSModule(id) ? classesModule(await process(id)) : '';
			return { code, moduleType: 'js', moduleSideEffects: true };
		},
		transform(code, id) {
			if (!id.endsWith('.css') || virtual(id) || !id.includes('?')) return;
			embedded.set(id, code);
			styles.add(id);
			return { code: '', moduleType: 'js', moduleSideEffects: true };
		},
		async generateBundle(_, bundle) {
			const chunks = new Map(
				Object.values(bundle).flatMap((o) => (o.type === 'chunk' ? [[o.fileName, o]] : [])),
			) as Map<string, OutputChunk>;
			const entries = new Map<string, string[]>();
			for (const chunk of chunks.values()) {
				if (!chunk.isEntry) continue;
				const seen = new Set<string>();
				const css = new Set<string>();
				const modules = new Set<string>();
				const add = (id: string) => {
					if (!styles.has(id) || css.has(id)) return;
					// What a CSS module composes from comes first.
					if (isCSSModule(id)) this.getModuleInfo(id)?.importedIds.forEach(add);
					css.add(id);
				};
				const visit = (c: OutputChunk | undefined) => {
					// External imports have no chunk in this bundle.
					if (!c || seen.has(c.fileName)) return;
					seen.add(c.fileName);
					// Lazily loaded chunks' CSS goes in the entry's stylesheet too: nothing loads it later.
					for (const file of [...c.imports, ...c.dynamicImports]) visit(chunks.get(file));
					// Stylesheet stand-ins render no code, so chunks don't list them: find them as
					// static or dynamic imports, or as modules of the chunk itself (a dynamically
					// imported stylesheet gets a chunk of its own).
					for (const id of c.moduleIds) {
						if (styles.has(id) && isCSSModule(id)) {
							modules.add(id);
							continue;
						}
						add(id);
						const info = this.getModuleInfo(id);
						for (const imported of [
							...(info?.importedIds ?? []),
							...(info?.dynamicallyImportedIds ?? []),
						])
							add(imported);
					}
				};
				visit(chunk);
				// CSS modules do render code, before what imports them. Their place among the stylesheets is
				// that of the import, unless a module without code of its own has it.
				modules.forEach(add);
				if (css.size) entries.set(chunk.name, [...css]);
			}
			const roots = new Map<string, Root>();
			for (const id of new Set([...entries.values()].flat()))
				roots.set(id, (await process(id)).css);
			if (!output) return;
			for (const [entry, groups] of groupStyles(entries, (id) =>
				output.known.has(minifyCSS(joinCSS([roots.get(id)!]), id)),
			)) {
				const sheets = groups.map(({ ids }) => joinCSS(ids.map((id) => roots.get(id)!)));
				dropRepeated(sheets, new Set(sheets.filter((_, i) => groups[i].shared)));
				output.emit(
					entry,
					sheets
						.filter((sheet) => sheet.nodes.length)
						.map((sheet) => minifyCSS(sheet, entry + '.css')),
				);
			}
		},
	};
}

/**
 * Split each entry's stylesheets into those to join. Adjacent ones are joined when the same entries
 * have them, all in that order; ones that are `known` elsewhere stay by themselves.
 */
function groupStyles(entries: Map<string, string[]>, isKnown: (id: string) => boolean) {
	const users = new Map<string, string[]>();
	for (const [entry, ids] of entries)
		for (const id of ids) users.set(id, [...(users.get(id) ?? []), entry]);
	const known = new Set([...users.keys()].filter(isKnown));
	const runs = new Map<string, string[][]>();
	for (const [entry, ids] of entries) {
		const found: string[][] = [];
		for (const id of ids) {
			const last = found.at(-1);
			const joins =
				last &&
				!known.has(id) &&
				!known.has(last[0]) &&
				users.get(last[0])!.join('\0') === users.get(id)!.join('\0');
			if (joins) last.push(id);
			else found.push([id]);
		}
		runs.set(entry, found);
	}
	const has = (entry: string, run: string[]) =>
		runs.get(entry)!.some((other) => other.join('\0') === run.join('\0'));
	return [...runs].map(([entry, found]): [string, { ids: string[]; shared: boolean }[]] => [
		entry,
		found.flatMap((run) => {
			const shared = known.has(run[0]) || users.get(run[0])!.length > 1;
			return users.get(run[0])!.every((user) => has(user, run))
				? [{ ids: run, shared }]
				: run.map((id) => ({ ids: [id], shared }));
		}),
	]);
}
