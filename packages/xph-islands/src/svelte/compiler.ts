import { relative, sep } from 'node:path';
import { transformSync } from 'rolldown/utils';
import type * as SvelteCompiler from 'svelte/compiler';
import type { IslandCompiler } from 'xph';

/** A component's stylesheet, as an id that ends in `.css`. */
const STYLE = /^(.+\.svelte)\?xph-style\.css$/;
/** A module that uses runes, such as `counter.svelte.ts`. */
const MODULE = /\.svelte\.[jt]s$/;

/** Compiles `.svelte` files with the project's own Svelte. */
const compiler: IslandCompiler = async ({
	root,
	dev,
	handles,
	importFromProject,
	compileStyle,
}) => {
	const module = await importFromProject('svelte/compiler');
	// Node may give the CommonJS build only a default export.
	const svelte: typeof SvelteCompiler = module.default ?? module;
	const styles = new Map<string, string>();
	return [
		{
			name: 'xph-svelte',
			// Svelte libraries publish their components under this condition.
			options: (input) => ({
				...input,
				resolve: {
					...input.resolve,
					conditionNames: [
						'svelte',
						...(input.resolve?.conditionNames ?? ['browser', 'import', 'default']),
					],
				},
			}),
			resolveId(source) {
				if (STYLE.test(source)) return source;
			},
			load(id) {
				const style = STYLE.exec(id);
				if (style) return { code: styles.get(style[1])!, moduleType: 'js' };
			},
			async transform(source, id) {
				if (MODULE.test(id)) {
					let code = source;
					if (id.endsWith('.ts')) {
						const result = transformSync(id, source, { lang: 'ts' });
						if (result.errors.length)
							throw new Error(result.errors.map((e) => e.message).join('\n'));
						({ code } = result);
					}
					const { js } = svelte.compileModule(code, {
						filename: id,
						generate: 'client',
						dev,
					});
					return { code: js.code, moduleType: 'js' };
				}
				if (!handles(id)) return;
				const { code: component } = await svelte.preprocess(source, {
					async style({ content, attributes: { lang } }) {
						if (typeof lang === 'string') return { code: await compileStyle(content, id, lang) };
					},
				});
				const { js, css } = svelte.compile(component, {
					filename: id,
					generate: 'client',
					css: 'external',
					dev,
					// Relative, so that the output is the same on every machine.
					cssHash: ({ hash }) => `svelte-${hash(relative(root, id).split(sep).join('/'))}`,
				});
				let { code } = js;
				if (css?.code) {
					styles.set(id, css.code);
					code = `import ${JSON.stringify(id + '?xph-style.css')};\n${code}`;
				}
				return { code, moduleType: 'js' };
			},
		},
	];
};
export default compiler;
