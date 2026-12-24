import * as ts from './ts.js';
import type { Diagnostic } from './types.js';
/**
 * Ambient declarations for browser scripts. Only CSS modules have exports; declaring other
 * stylesheets lets scripts load one lazily with `import('./x.css')` (side-effect imports are
 * never checked).
 */
const clientTypes = '/__xph_client__.d.ts';
/** Check browser programs independently from server and build-time bindings. */
export function checkBrowser(code: string, filename: string, offset: number): Diagnostic[] {
	const name = ts.typescriptName(filename);
	const program = ts.createProgram(
		new Map([
			[name, code],
			[
				clientTypes,
				// The first of two patterns that match wins.
				['css', 'scss', 'sass']
					.map(
						(extension) =>
							`declare module '*.module.${extension}' { const classes: { readonly [name: string]: string }; export default classes; }
declare module '*.${extension}' {}\n`,
					)
					.join(''),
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
		},
	);
	const { syntax, types } = program.diagnostics(name, []);
	const diagnostics = [...syntax, ...types].map((d): Diagnostic => ({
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
