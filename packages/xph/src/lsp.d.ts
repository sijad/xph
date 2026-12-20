// dist/lsp.js is the language server (packages/language-server) bundled by scripts/bundle-lsp.mjs,
// so `xph lsp` works from a single install. This declares the entry point the CLI loads.
import type { CompileResult, Config, Diagnostic } from './types.js';
export declare function start(
	input?: NodeJS.ReadableStream,
	output?: NodeJS.WritableStream,
	config?: Partial<Config>,
	/** Why `config` has no target, shown in components. */
	problem?: string,
	/** The config file, loaded again when the editor reports a change to it. */
	source?: { path: string; load(): Promise<Partial<Config>> },
): void;
/** The target's language server's errors and warnings in the server blocks of a build's components. */
export declare function checkServerBlocks(
	config: Config,
	components: Map<string, CompileResult>,
	files?: Set<string>,
	/** The severity of a server that is missing or fails. */
	failed?: Diagnostic['severity'],
): Promise<Diagnostic[]>;
