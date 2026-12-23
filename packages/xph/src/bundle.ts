import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { Features, transform } from 'lightningcss';
import postcss, { type Root } from 'postcss';
import postcssImport from 'postcss-import';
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
function resolveCSS(specifier: string, directory: string): string {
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
	const { root } = await postcss([
		postcssImport({
			skipDuplicates: false,
			warnOnEmpty: false,
			resolve: resolveCSS,
			async load(file) {
				inputs.add(file);
				try {
					return await readFile(file, 'utf8');
				} catch {
					throw new Error(`Could not resolve "${file}"`);
				}
			},
		}),
	]).process(code, { from: join(directory, '<xph-entry>.css'), map: false });
	dropRepeated(root as Root);
	return root as Root;
}

/** Minify a stylesheet, after its imports are inlined and PostCSS plugins ran, as Vite does. */
export function minifyCSS(css: Root, filename: string): string {
	const code = Buffer.from(css.toString());
	return transform({ ...printing, filename, code, minify: true }).code + '\n';
}

/**
 * Rolldown no longer bundles CSS: this plugin emits one `[entry].css` asset per entry
 * chunk holding the stylesheets that chunk reaches through its static and dynamic imports.
 */
export function cssPlugin(inputs: Set<string>): Plugin {
	const styles = new Set<string>();
	/** Stylesheets inside other files, such as a Vue component's, by id: `Card.vue?….css`. */
	const embedded = new Map<string, string>();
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
				// Files next to each other are bundled together, to drop the ones they repeat.
				const parts: { code: string; directory: string; file: boolean }[] = [];
				for (const id of css) {
					const code = embedded.get(id);
					const last = parts.at(-1);
					if (code !== undefined)
						parts.push({ code, directory: dirname(id.slice(0, id.indexOf('?'))), file: false });
					else if (last?.file) last.code += `\n@import ${JSON.stringify(id)};`;
					else
						parts.push({
							code: `@import ${JSON.stringify(id)};`,
							directory: process.cwd(),
							file: true,
						});
				}
				const [root, ...rest] = await Promise.all(
					parts.map((part) => bundleCSS(part.code, part.directory, inputs)),
				);
				for (const other of rest) root.append(other.nodes);
				if (rest.length) {
					// Remote imports are only valid before every rule.
					const remote = root.nodes.filter((n) => n.type === 'atrule' && n.name === 'import');
					root.prepend(remote);
				}
				const source = minifyCSS(root, chunk.name + '.css');
				this.emitFile({ type: 'asset', name: chunk.name + '.css', source });
			}
		},
	};
}
