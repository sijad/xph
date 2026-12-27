import { createHash } from 'node:crypto';
import type { loadPostCSS } from './bundle.js';
import type { CompileOptions, CompileResult, Diagnostic, ScopedStyleStrategy } from './types.js';

export const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);

/** State shared by the compiler stages of one component. */
export interface CompileContext {
	source: string;
	filename: string;
	options: CompileOptions;
	debug: boolean;
	/** Stable per-component hash for scoped selectors and keyframes. */
	id: string;
	strategy: ScopedStyleStrategy;
	/** `data-xph-<id>`, the attribute-strategy scope marker. */
	scopeAttribute: string;
	/** `xph-<id>`, the class and where strategies' scope marker. */
	scopeClass: string;
	/** The project's PostCSS config, once a stylesheet needs it. */
	postcss?: ReturnType<typeof loadPostCSS>;
	result: CompileResult;
	/** The name of the file that can hold the component's server code. */
	serverFileName: string;
	diagnostics: Diagnostic[];
	error(message: string, start?: number, end?: number): void;
}

/** Whether a file is in `node_modules`. */
export const isDependency = (file: string) => file.split(/[/\\]/).includes('node_modules');

/** Record files besides the component that compiling it read; dependencies are not tracked. */
export function addInputs(ctx: CompileContext, files: Iterable<string>) {
	const inputs = (ctx.result.inputs ??= []);
	for (const file of files)
		if (file !== ctx.filename && !isDependency(file) && !inputs.includes(file)) inputs.push(file);
}
