import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as VueCompiler from 'vue/compiler-sfc';
import type { IslandCompiler } from 'xph';
import { shared } from '../shared.js';

// xph's tests run from source.
const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
const REFRESH = fileURLToPath(new URL('./refresh' + extension, import.meta.url));
const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 8);
/** Stands for a hash of the scripts that a component imports, until all are known. */
const IMPORTS = '__XPH_IMPORTS__';
const APP = 'xph:vue-app';
/** A component's stylesheet, as an id that ends in `.css`. */
const STYLE = /^(.+\.vue)\?xph-style=(\d+)\.css$/;

/** Files that Vue read for prop types. It caches them for as long as the process runs. */
const typeFiles = new Set<string>();

/** Compiles `.vue` files with the project's own Vue. */
const compiler: IslandCompiler = async ({
	root,
	dev,
	options,
	handles,
	importFromProject,
	resolveAlias,
	watch,
	compileStyle,
}) => {
	const vue: typeof VueCompiler = await importFromProject('vue/compiler-sfc');
	// Vue reads imported prop types with the TypeScript compiler API, which TypeScript 7 lacks.
	const ts = await importFromProject('typescript').then(
		(module) => module.default ?? module,
		() => undefined,
	);
	// Vue registers any version itself, and would call functions that are not there.
	vue.registerTS(() => (ts?.createSourceFile ? ts : undefined));
	for (const file of typeFiles) vue.invalidateTypeCache(file);
	typeFiles.clear();
	const fs = {
		fileExists: (file: string) => !!statSync(file, { throwIfNoEntry: false })?.isFile(),
		readFile(file: string) {
			typeFiles.add(file);
			watch(file);
			try {
				return readFileSync(file, 'utf8');
			} catch {
				return undefined;
			}
		},
		realpath: (file: string) => realpathSync(file),
	};
	const styles = new Map<string, string[]>();

	async function compile(
		source: string,
		filename: string,
	): Promise<{ code: string; lang: string }> {
		// Vue itself reads the files of imported prop types, and knows no aliases. A file that only
		// declares types cannot run, so imports that are left in the script get their package back.
		const declared = new Map<string, string>();
		source = source.replace(
			/(\bfrom\s*)(["'])([^"'\n]+)\2/g,
			(match, from: string, quote: string, specifier: string) => {
				let path = resolveAlias(specifier, filename);
				// Vue knows its own functions by where they come from.
				if (path === undefined && specifier !== 'vue') {
					path = resolveAlias(specifier, filename, true);
					if (path !== undefined) declared.set(path, specifier);
				}
				return path === undefined ? match : from + quote + path + quote;
			},
		);
		const { descriptor, errors } = vue.parse(source, { filename, sourceMap: false });
		const check = (list: (string | Error)[]) => {
			if (list.length)
				throw new Error(list.map((e) => (typeof e === 'string' ? e : e.message)).join('\n'));
		};
		check(errors);
		const { template, script, scriptSetup } = descriptor;
		const unsupported = (what: string) => {
			throw new Error(`${what} is unsupported in Vue islands.`);
		};
		for (const block of [template, script, scriptSetup, ...descriptor.styles])
			if (block?.src) unsupported(`<${block.type} src>`);
		if (template?.lang && template.lang !== 'html')
			unsupported(`<template lang="${template.lang}">`);
		// Vue has a JSX transform of its own; the bundler's is React's.
		for (const block of [script, scriptSetup])
			if (/^[jt]sx$/.test(block?.lang ?? '')) unsupported(`<script lang="${block!.lang}">`);
		for (const style of descriptor.styles) {
			if (style.module) unsupported('<style module>');
		}

		// Relative, so that the output is the same on every machine.
		const path = relative(root, filename).split(sep).join('/');
		const id = sha(path);
		const isProd = !dev;
		// In development, a separate render function can be swapped while `setup`'s state stays.
		const inlineTemplate = isProd && !!scriptSetup;
		const scoped = descriptor.styles.some((style) => style.scoped);
		const slotted = descriptor.slotted;
		let code = '';
		let bindings: VueCompiler.BindingMetadata | undefined;
		if (script || scriptSetup)
			try {
				({ content: code, bindings } = vue.compileScript(descriptor, {
					id,
					isProd,
					inlineTemplate,
					genDefaultAs: '__xph_component',
					templateOptions: { transformAssetUrls: false, scoped, slotted, isProd },
					fs,
				}));
			} catch (error) {
				if (!/TypeScript is required as a peer dep/.test((error as Error).message)) throw error;
				throw new Error(
					'Vue can read prop types from a package only with TypeScript 6 or older installed. Import them from a relative path, or declare them in the component.',
					{ cause: error },
				);
			}
		else code = 'const __xph_component = {};';
		if (declared.size)
			code = code.replace(
				/(\bfrom\s*)(["'])([^"'\n]+)\2/g,
				(_, from: string, quote: string, path: string) =>
					from + quote + (declared.get(path) ?? path) + quote,
			);
		const compiledScript = code;
		if (template && !inlineTemplate) {
			const compiled = vue.compileTemplate({
				source: template.content,
				filename,
				id,
				scoped,
				slotted,
				isProd,
				transformAssetUrls: false,
				compilerOptions: {
					bindingMetadata: bindings,
					expressionPlugins: scriptSetup?.lang === 'ts' ? ['typescript'] : [],
				},
			});
			check(compiled.errors);
			code += `\n${compiled.code.replace('export function render', 'function __xph_render')}\n__xph_component.render = __xph_render;`;
		}
		if (scoped) code += `\n__xph_component.__scopeId = "data-v-${id}";`;
		if (dev)
			code =
				`import { hot as __xph_hot } from ${JSON.stringify(REFRESH)};\n${code}\n` +
				`__xph_component.__file = ${JSON.stringify(path)};\n` +
				`__xph_hot(__xph_component, "${id}", "${sha(compiledScript)}${IMPORTS}", "${sha(template?.content ?? '')}");`;
		const sheets = await Promise.all(
			descriptor.styles.map((style) => compileStyle(style.content, filename, style.lang)),
		);
		styles.set(
			filename,
			descriptor.styles.map((style, i) => {
				const compiled = vue.compileStyle({
					source: sheets[i],
					filename,
					id: `data-v-${id}`,
					scoped: style.scoped,
					isProd,
				});
				check(compiled.errors);
				return compiled.code;
			}),
		);
		const imports = descriptor.styles.map(
			(_, i) => `import ${JSON.stringify(`${filename}?xph-style=${i}.css`)};\n`,
		);
		return {
			code: `${imports.join('')}${code}\nexport default __xph_component;\n`,
			lang: scriptSetup?.lang ?? script?.lang ?? 'js',
		};
	}

	return [
		...(dev ? [shared(root, ['vue'])] : []),
		{
			name: 'xph-vue',
			options: (input) => ({
				...input,
				transform: {
					...input.transform,
					define: {
						__VUE_OPTIONS_API__: 'true',
						__VUE_PROD_DEVTOOLS__: 'false',
						__VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
						...input.transform?.define,
					},
				},
			}),
			async resolveId(source, importer) {
				if (source === APP) return '\0' + APP;
				if (importer === '\0' + APP && !isAbsolute(source))
					return (
						(await this.resolve(source, join(root, 'package.json'), { skipSelf: true })) ??
						this.resolve(resolve(root, source), undefined, { skipSelf: true })
					);
				// `/src/app.ts` is in the project, as in Vite, but any absolute path works too.
				if (importer === '\0' + APP && source.startsWith('/'))
					return (
						(await this.resolve(join(root, source), undefined, { skipSelf: true })) ??
						this.resolve(source, undefined, { skipSelf: true })
					);
				if (STYLE.test(source)) return source;
			},
			load(id) {
				if (id === '\0' + APP)
					return options.appEntrypoint
						? // It may have no default export, and only matter for its side effects.
							`import * as entry from ${JSON.stringify(String(options.appEntrypoint))};
export default 'default' in entry ? entry.default : undefined;`
						: 'export default undefined;';
				const style = STYLE.exec(id);
				if (style) return { code: styles.get(style[1])![Number(style[2])], moduleType: 'js' };
			},
			async transform(source, id) {
				if (!handles(id)) return;
				const { code, lang } = await compile(source, id);
				return { code, moduleType: lang as 'js' | 'ts' };
			},
			renderChunk(code, chunk) {
				if (!dev || !code.includes(IMPORTS)) return;
				// A component whose imports changed starts over. Components it imports update
				// themselves, and packages do not change.
				const imports = new Map<string, string>();
				const visit = (id: string) => {
					const info = this.getModuleInfo(id);
					for (const imported of info?.importedIds ?? []) {
						if (imports.has(imported) || handles(imported) || imported.includes('?')) continue;
						if (imported === REFRESH || imported.split(/[/\\]/).includes('node_modules')) continue;
						imports.set(imported, this.getModuleInfo(imported)?.code ?? '');
						visit(imported);
					}
				};
				for (const id of chunk.moduleIds) if (handles(id)) visit(id);
				return code.replaceAll(IMPORTS, sha([...imports.values()].join('\0')));
			},
		},
	];
};
export default compiler;
