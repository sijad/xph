import { transformSync } from 'rolldown/utils';
import type { IslandCompiler } from 'xph';

/** Compiles JSX to calls of `importSource`'s runtime, whatever the project's tsconfig.json says. */
export const jsxCompiler =
	(importSource: string): IslandCompiler =>
	({ handles }) => [
		{
			name: `xph-${importSource}`,
			transform(code, id) {
				if (!handles(id)) return;
				const result = transformSync(id, code, {
					lang: id.endsWith('.tsx') ? 'tsx' : 'jsx',
					jsx: { runtime: 'automatic', importSource, development: false },
					sourcemap: true,
				});
				if (result.errors.length) throw new Error(result.errors.map((e) => e.message).join('\n'));
				return { code: result.code, map: result.map, moduleType: 'js' };
			},
		},
	];
