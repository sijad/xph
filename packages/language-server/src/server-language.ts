import type { CompileResult, Config, Target } from 'xph';
import { targetOf } from 'xph';
import { GoClient } from './go.js';
import { JsClient } from './js.js';
import { PHPClient } from './php.js';
import { RustClient } from './rust.js';

type Point = { line: number; character: number };
type Range = { start: Point; end: Point };

/**
 * A language server for the code in `<script is:server>` blocks, which xph runs and proxies:
 * it sees each block through the component's generated code and maps results back.
 */
export interface ServerLanguageClient {
	start(): Promise<unknown>;
	/** Send the component's generated code for analysis. */
	sync(uri: string, source: string, version: number, result: CompileResult): Promise<void>;
	/** Edits that format each server block. */
	format(
		uri: string,
		source: string,
		blocks: { code: string; contentStart: number }[],
		options: unknown,
	): Promise<{ range: Range; newText: string }[]>;
	codeActions(uri: string, range: Range, context: unknown, version: number): Promise<unknown>;
	/** Completion, hover or definition at a point in a server block. */
	query(method: string, uri: string, point: Point, version: number): Promise<unknown>;
	/** Files changed on disk; the client keeps those of its language. */
	filesChanged(changes: { uri: string; type: number }[]): void;
	close(uri: string): void;
	dispose(): void;
}

export interface ServerLanguageHost {
	rootUri: string;
	/** Diagnostics the server published for a component version. */
	diagnostics(uri: string, version: number, items: unknown[]): void;
	log(message: string): void;
}

interface ServerLanguage {
	/** The client, or undefined when none is configured. */
	client(config: Config, host: ServerLanguageHost): ServerLanguageClient | undefined;
	/** Logged when a server block is formatted without a client. */
	unavailable?: string;
}

/** Each target's server-block language server. Adding a target means adding its entry. */
const languages: Record<Target, ServerLanguage> = {
	php: {
		client: (config, host) =>
			config.php?.languageServer &&
			new PHPClient(config.php.languageServer, host.rootUri, host.diagnostics, host.log),
		unavailable:
			'No PHP language server is configured or detected by the editor. Configure php.languageServer in xph.config.ts or install an editor-supported PHP backend. PHP contents are preserved exactly.',
	},
	rust: {
		// Opt-in: it runs a second rust-analyzer beside the editor's.
		client: (config, host) =>
			config.rust?.languageServer &&
			new RustClient(config, config.rust.languageServer, host.rootUri, host.diagnostics, host.log),
	},
	go: {
		// Opt-in: it runs a second gopls beside the editor's.
		client: (config, host) =>
			config.go?.languageServer &&
			new GoClient(config, config.go.languageServer, host.rootUri, host.diagnostics, host.log),
	},
	js: {
		// In-process: xph already runs TypeScript.
		client: () => new JsClient(),
	},
};

export const serverLanguage = (config: Config): ServerLanguage =>
	languages[targetOf(config.target).name];
