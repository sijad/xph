import { readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { Features, transform } from 'lightningcss';
import postcss, { type AcceptedPlugin, type AtRule, type ChildNode, type Root } from 'postcss';
import postcssImport from 'postcss-import';
import loadPostcssConfig from 'postcss-load-config';
import type { OutputChunk, Plugin, RolldownOutput } from 'rolldown';
import { ResolverFactory } from 'rolldown/experimental';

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

/** Resolve a stylesheet `@import` relative to its importer, else from node_modules. */
export function resolveCSS(specifier: string, directory: string): string {
	if (/^[./]/.test(specifier) || isAbsolute(specifier)) return resolve(directory, specifier);
	const { path } = packages.sync(directory, specifier);
	if (!path) throw new Error(`Could not resolve "${specifier}"`);
	return path;
}

/**
 * Of a stylesheet imported more than once, keep the last copy: it is the one that wins the
 * cascade. `@layer`s all stay, because the first one decides the order of the layers.
 */
function dropRepeated(css: Root) {
	const seen = new Set<string>();
	for (const node of [...css.nodes].reverse()) {
		if (node.type === 'atrule' && /^(?:layer|import|charset)$/i.test(node.name)) continue;
		const key = `${node.source?.input.file}:${node.source?.start?.offset}:${node}`;
		if (seen.has(key)) node.remove();
		else seen.add(key);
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
): Promise<Root> {
	const root = await runPostCSS(code, join(directory, '<xph-entry>.css'), [inlineImports(inputs)], {
		config: undefined,
		read() {},
		warn() {},
	});
	dropRepeated(root);
	return root;
}

/** Inline a stylesheet file's `@import`s and run the project's plugins, which resolve paths from the file. */
export async function bundleCSSFile(
	file: string,
	inputs: Set<string>,
	plugins: PostCSS,
): Promise<Root> {
	return runPostCSS(await readCSS(file, inputs), file, [inlineImports(inputs)], plugins);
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
	dropRepeated(root);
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
const inlineImports = (inputs: Set<string>) =>
	postcssImport({
		skipDuplicates: false,
		warnOnEmpty: false,
		resolve: resolveCSS,
		load: (file) => readCSS(file, inputs),
	});

async function readCSS(file: string, inputs: Set<string>): Promise<string> {
	inputs.add(file);
	try {
		return await readFile(file, 'utf8');
	} catch {
		throw new Error(`Could not resolve "${file}"`);
	}
}

/** Minify a stylesheet, after its imports are inlined and PostCSS plugins ran, as Vite does. */
export function minifyCSS(css: Root, filename: string): string {
	const code = Buffer.from(css.toString());
	return transform({ ...printing, filename, code, minify: true }).code + '\n';
}

/**
 * Rolldown no longer bundles CSS: this plugin emits one `[entry].css` asset per entry
 * chunk holding the stylesheets that chunk reaches through its static and dynamic imports.
 * As in Vite, the project's PostCSS plugins run on each stylesheet by itself, after its imports
 * are inlined and its framework scoped it.
 */
export function cssPlugin(inputs: Set<string>, loadPlugins?: () => Promise<PostCSS>): Plugin {
	const styles = new Set<string>();
	/** Stylesheets inside other files, such as a Vue component's, by id: `Card.vue?….css`. */
	const embedded = new Map<string, string>();
	const processed = new Map<string, Promise<Root>>();
	let plugins: Promise<PostCSS> | undefined;
	const process = (id: string) => {
		const run = async () => {
			plugins ??= loadPlugins?.() ?? Promise.resolve({ config: undefined, read() {}, warn() {} });
			const code = embedded.get(id);
			if (code === undefined) return bundleCSSFile(id, inputs, await plugins);
			// Plugins may cache by file name, so a part of a file has its own: `Card.vue?….css`.
			return runPostCSS(code, id, [inlineImports(inputs)], await plugins);
		};
		if (!processed.has(id)) processed.set(id, run());
		return processed.get(id)!;
	};
	return {
		name: 'xph-css',
		load(id) {
			if (!id.endsWith('.css') || virtual(id) || id.includes('?')) return;
			inputs.add(id);
			styles.add(id);
			return { code: '', moduleType: 'js', moduleSideEffects: true };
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
			for (const chunk of chunks.values()) {
				if (!chunk.isEntry) continue;
				const seen = new Set<string>();
				const css = new Set<string>();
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
						if (styles.has(id)) css.add(id);
						const info = this.getModuleInfo(id);
						for (const imported of [
							...(info?.importedIds ?? []),
							...(info?.dynamicallyImportedIds ?? []),
						])
							if (styles.has(imported)) css.add(imported);
					}
				};
				visit(chunk);
				if (!css.size) continue;
				const root = joinCSS(await Promise.all([...css].map(process)));
				const source = minifyCSS(root, chunk.name + '.css');
				this.emitFile({ type: 'asset', name: chunk.name + '.css', source });
			}
		},
	};
}
