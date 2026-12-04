import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { bundleAsync, Features, transform } from 'lightningcss';
import type { OutputChunk, Plugin, RolldownOutput } from 'rolldown';

/** A module id that names no file: Rolldown's virtual `\0` ids and `<xph-...>` placeholders. */
const virtual = (id: string) => id.startsWith('\0') || id.includes('<xph-');

/** Files a Rolldown build read. */
export function bundleInputs(output: RolldownOutput): string[] {
	return output.output.flatMap((o) =>
		o.type === 'chunk' ? o.moduleIds.filter((id) => !virtual(id) && isAbsolute(id)) : [],
	);
}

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

/** Resolve a stylesheet `@import` relative to its importer, else from node_modules. */
function resolveCSS(specifier: string, from: string): string {
	if (/^[./]/.test(specifier) || isAbsolute(specifier)) return resolve(dirname(from), specifier);
	try {
		return createRequire(from).resolve(specifier);
	} catch {
		throw new Error(`Could not resolve "${specifier}"`);
	}
}

/**
 * Inline a stylesheet's `@import`s. `code` stands for a file in `directory`; `url()`s are kept
 * as written. Every file read is added to `inputs`, even when bundling fails.
 */
export async function bundleCSS(
	code: string,
	directory: string,
	inputs: Set<string>,
	minify = false,
): Promise<string> {
	const entry = join(directory, '<xph-entry>.css');
	const { code: out } = await bundleAsync({
		...printing,
		filename: entry,
		minify,
		resolver: {
			async read(file) {
				if (file === entry) return code;
				inputs.add(file);
				try {
					return await readFile(file, 'utf8');
				} catch {
					throw new Error(`Could not resolve "${file}"`);
				}
			},
			resolve: resolveCSS,
		},
	});
	return minify ? out.toString() + '\n' : out.toString();
}

/** Minify a stylesheet that has no `@import`s left. */
export function minifyCSS(code: string, filename: string): string {
	return transform({ ...printing, filename, code: Buffer.from(code), minify: true }).code + '\n';
}

/**
 * Rolldown no longer bundles CSS: this plugin bundles each imported stylesheet with
 * Lightning CSS and emits one `[entry].css` asset per entry chunk holding the CSS that
 * chunk reaches through its static and dynamic imports.
 */
export function cssPlugin(inputs: Set<string>): Plugin {
	const styles = new Map<string, string>();
	return {
		name: 'xph-css',
		async load(id) {
			if (!id.endsWith('.css') || virtual(id)) return;
			inputs.add(id);
			styles.set(id, await bundleCSS(await readFile(id, 'utf8'), dirname(id), inputs));
			return { code: '', moduleType: 'js', moduleSideEffects: true };
		},
		generateBundle(_, bundle) {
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
				if (css.size)
					this.emitFile({
						type: 'asset',
						name: chunk.name + '.css',
						source: minifyCSS([...css].map((id) => styles.get(id)).join('\n'), chunk.name + '.css'),
					});
			}
		},
	};
}
