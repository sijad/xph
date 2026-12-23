import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'rolldown/utils';
import type { IslandCompiler } from 'xph';
import { shared } from './shared.js';

const SCRIPT = /\.[cm]?[jt]s$/;
// xph's tests run from source.
const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';

/**
 * Compiles JSX to calls of `importSource`'s runtime, whatever the project's tsconfig.json says.
 * In development, components also register with the framework's `refresh` module, which swaps
 * them on the page. As with Vite's plugins, every other script with hooks takes part, so that a
 * component whose hooks changed inside one starts over.
 */
export const jsxCompiler =
	(importSource: 'react' | 'preact', modules: string[] = []): IslandCompiler =>
	({ root, dev, handles }) => {
		const refresh = fileURLToPath(
			new URL(`./${importSource}/refresh${extension}`, import.meta.url),
		);
		const other = importSource === 'react' ? 'preact' : 'react';
		const importsOther = new RegExp(`\\bfrom\\s*["']${other}(?:/[^"']*)?["']`);
		const hasHooks = (code: string, id: string) =>
			SCRIPT.test(id) &&
			!/\.svelte\.[jt]s$/.test(id) &&
			/\buse[A-Z]/.test(code) &&
			// Another renderer's compiler may have been first.
			!code.includes('$RefreshSig$') &&
			!importsOther.test(code);
		return [
			...(dev && modules.length ? [shared(root, modules)] : []),
			{
				name: `xph-${importSource}`,
				transform(code, id) {
					const component = handles(id);
					const refreshed = dev && !id.split(/[/\\]/).includes('node_modules');
					if (!component && !(refreshed && hasHooks(code, id))) return;
					const typed = /\.(?:tsx|[cm]?ts)$/.test(id);
					const result = transformSync(id, code, {
						lang: component ? (typed ? 'tsx' : 'jsx') : typed ? 'ts' : 'js',
						jsx: { runtime: 'automatic', importSource, development: dev, refresh: refreshed },
						sourcemap: !dev,
					});
					if (result.errors.length) throw new Error(result.errors.map((e) => e.message).join('\n'));
					if (!dev) return { code: result.code, map: result.map, moduleType: 'js' };
					if (!refreshed) return { code: result.code, moduleType: 'js' };
					const name = JSON.stringify(relative(root, id).split(sep).join('/'));
					return {
						code: [
							`import { module as __xph_module } from ${JSON.stringify(refresh)};`,
							...(component ? [`import * as __xph_exports from ${JSON.stringify(id)};`] : []),
							`const { $RefreshReg$, $RefreshSig$ } = __xph_module(${name});`,
							result.code,
							// Also components that only their export names, such as `memo(…)`.
							...(component ? [`__xph_module(${name}).exports(__xph_exports);`] : []),
						].join('\n'),
						moduleType: 'js',
					};
				},
			},
		];
	};
