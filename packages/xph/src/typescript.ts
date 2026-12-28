import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SVG_TYPE } from './images.js';
import { pathOptions } from './aliases.js';
import { isDependency } from './context.js';
import * as ts from './ts.js';
import type { Diagnostic } from './types.js';
/**
 * Ambient declarations for browser scripts. Of stylesheets, only CSS modules have exports; declaring other
 * stylesheets lets scripts load one lazily with `import('./x.css')` (side-effect imports are
 * never checked).
 */
const ambientTypes = '/__xph_client__.d.ts';
/** The same for editors and projects: what they import as `xph/client`. */
export const clientTypes = fileURLToPath(new URL('../runtime/client.d.ts', import.meta.url));
/** Check browser programs independently from server and build-time bindings. */
export function checkBrowser(code: string, filename: string, offset: number): Diagnostic[] {
	const name = ts.typescriptName(filename);
	const program = ts.createProgram(
		new Map([
			[name, code],
			[
				ambientTypes,
				// The first of two patterns that match wins.
				['css', 'scss', 'sass']
					.map(
						(extension) =>
							`declare module '*.module.${extension}' { const classes: { readonly [name: string]: string }; export default classes; }
declare module '*.${extension}' {}\n`,
					)
					.join('') +
					`declare module '*.svg' { const image: ${SVG_TYPE}; export default image; }\n`,
			],
		]),
		{
			strict: true,
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			noEmit: true,
			allowJs: true,
			allowImportingTsExtensions: true,
			skipLibCheck: true,
			types: [],
			lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
			...pathOptions(dirname(filename)),
		},
	);
	const { syntax, types } = program.diagnostics(name, []);
	// As in server blocks, type errors of packages are not the project's.
	const reported = isDependency(filename) ? syntax : [...syntax, ...types];
	const diagnostics = reported.map((d): Diagnostic => ({
		message: ts.message(d),
		severity: 'error',
		source: 'typescript',
		code: `TS${d.code}`,
		start: offset + d.pos,
		end: offset + Math.max(d.end, d.pos + 1),
	}));
	program.dispose();
	return diagnostics;
}
