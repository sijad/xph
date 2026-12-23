import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import type * as VueCompiler from 'vue/compiler-sfc';
import type { IslandCompiler } from 'xph';

const APP = 'xph:vue-app';
/** A component's stylesheet, as an id that ends in `.css`. */
const STYLE = /^(.+\.vue)\?xph-style=(\d+)\.css$/;

/** Files that Vue read for prop types. It caches them for as long as the process runs. */
const typeFiles = new Set<string>();

/** Compiles `.vue` files with the project's own Vue. */
const compiler: IslandCompiler = async ({ root, options, handles, importFromProject, watch }) => {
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

	function compile(source: string, filename: string): { code: string; lang: string } {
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
		for (const style of descriptor.styles) {
			if (style.lang && style.lang !== 'css') unsupported(`<style lang="${style.lang}">`);
			if (style.module) unsupported('<style module>');
		}

		// Relative, so that the output is the same on every machine.
		const id = createHash('sha256')
			.update(relative(root, filename).split(sep).join('/'))
			.digest('hex')
			.slice(0, 8);
		const scoped = descriptor.styles.some((style) => style.scoped);
		const slotted = descriptor.slotted;
		let code = '';
		if (script || scriptSetup)
			try {
				code = vue.compileScript(descriptor, {
					id,
					isProd: true,
					inlineTemplate: true,
					genDefaultAs: '__xph_component',
					templateOptions: { transformAssetUrls: false, scoped, slotted, isProd: true },
					fs,
				}).content;
			} catch (error) {
				if (!/TypeScript is required as a peer dep/.test((error as Error).message)) throw error;
				throw new Error(
					'Vue can read prop types from a package or a path alias only with TypeScript 6 or older installed. Import them from a relative path, or declare them in the component.',
					{ cause: error },
				);
			}
		else code = 'const __xph_component = {};';
		// Only `<script setup>` has its template inlined.
		if (template && !scriptSetup) {
			const compiled = vue.compileTemplate({
				source: template.content,
				filename,
				id,
				scoped,
				slotted,
				isProd: true,
				transformAssetUrls: false,
			});
			check(compiled.errors);
			code += `\n${compiled.code.replace('export function render', 'function __xph_render')}\n__xph_component.render = __xph_render;`;
		}
		if (scoped) code += `\n__xph_component.__scopeId = "data-v-${id}";`;
		styles.set(
			filename,
			descriptor.styles.map((style) => {
				const compiled = vue.compileStyle({
					source: style.content,
					filename,
					id: `data-v-${id}`,
					scoped: style.scoped,
					isProd: true,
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
			resolveId(source) {
				if (source === APP) return '\0' + APP;
				if (STYLE.test(source)) return source;
			},
			load(id) {
				if (id === '\0' + APP)
					return options.appEntrypoint
						? `export { default } from ${JSON.stringify(resolve(root, String(options.appEntrypoint)))};`
						: 'export default undefined;';
				const style = STYLE.exec(id);
				if (style) return { code: styles.get(style[1])![Number(style[2])], moduleType: 'js' };
			},
			transform(source, id) {
				if (!handles(id)) return;
				const { code, lang } = compile(source, id);
				return { code, moduleType: lang as 'js' | 'jsx' | 'ts' | 'tsx' };
			},
		},
	];
};
export default compiler;
