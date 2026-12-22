import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { CompileResult, Config, Target } from 'xph';
import { targetOf } from 'xph';
import { GoClient } from './go.js';
import { JsClient } from './js.js';
import { PHPClient } from './php.js';
import { projectRoot } from './project.js';
import { RustClient } from './rust.js';
import type { Point, Range, TextEdit } from './edits.js';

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
	): Promise<TextEdit[]>;
	codeActions(uri: string, range: Range, context: unknown, version: number): Promise<unknown>;
	/** Completion, hover or definition at a point in a server block. */
	query(method: string, uri: string, point: Point, version: number): Promise<unknown>;
	/** Details of a completion item that `query` gave, such as its documentation and import. */
	resolve(item: unknown): Promise<unknown>;
	/** Diagnostics of each wanted component, by file, for `xph check`. */
	diagnose(components: Map<string, CheckedComponent>): Promise<Map<string, any[]>>;
	/** Files changed on disk; the client keeps those of its language. */
	filesChanged(changes: { uri: string; type: number }[]): void;
	close(uri: string): void;
	dispose(): void;
}

/** A component of a build, as `xph check` gives it to a server. */
export interface CheckedComponent {
	source: string;
	result: CompileResult;
	/** Whether to diagnose it; the others are its package or crate. */
	wanted: boolean;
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
	/** The config with the server installed on this machine, for `xph check` without a configured one. */
	installed?(config: Config): Config | undefined;
	/** The server to suggest installing. */
	server?: string;
	/** Logged when a server block is formatted without a client. */
	unavailable?: string;
}

/** An executable on PATH, or else in `directories`. */
function findExecutable(name: string, directories: string[] = []): string | undefined {
	const names = process.platform === 'win32' ? [name + '.exe', name + '.cmd'] : [name];
	return [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), ...directories]
		.flatMap((directory) => names.map((file) => join(directory, file)))
		.find((file) => existsSync(file));
}

/** Each target's server-block language server. Adding a target means adding its entry. */
const languages: Record<Target, ServerLanguage> = {
	php: {
		client: (config, host) =>
			config.php?.languageServer &&
			new PHPClient(config.php.languageServer, host.rootUri, host.diagnostics, host.log),
		installed(config) {
			const command = findExecutable('intelephense');
			return command
				? { ...config, php: { ...config.php, languageServer: { command } } }
				: undefined;
		},
		server: 'Intelephense',
		unavailable:
			'No PHP language server is configured or detected by the editor. Configure php.languageServer in xph.config.ts or install an editor-supported PHP backend. PHP contents are preserved exactly.',
	},
	rust: {
		// Opt-in: it runs a second rust-analyzer beside the editor's.
		client: (config, host) =>
			config.rust?.languageServer &&
			new RustClient(config, config.rust.languageServer, host.rootUri, host.diagnostics, host.log),
		installed(config) {
			const command = findExecutable('rust-analyzer', [join(homedir(), '.cargo', 'bin')]);
			return command
				? { ...config, rust: { ...config.rust, languageServer: { command } } }
				: undefined;
		},
		server: 'rust-analyzer',
		unavailable:
			'No Rust language server is configured or detected by the editor. Configure rust.languageServer in xph.config.ts or install rust-analyzer. Rust contents are preserved exactly.',
	},
	go: {
		// Opt-in: it runs a second gopls beside the editor's.
		client: (config, host) =>
			config.go?.languageServer &&
			new GoClient(config, config.go.languageServer, host.rootUri, host.diagnostics, host.log),
		installed(config) {
			// Where `go install` puts it, which is often not on PATH.
			const { GOBIN, GOPATH = join(homedir(), 'go') } = process.env;
			const command = findExecutable('gopls', [
				...(GOBIN ? [GOBIN] : []),
				...GOPATH.split(delimiter).map((path) => join(path, 'bin')),
			]);
			return command ? { ...config, go: { ...config.go, languageServer: { command } } } : undefined;
		},
		server: 'gopls',
		unavailable:
			'No Go language server is configured or detected by the editor. Configure go.languageServer in xph.config.ts or install gopls. Go contents are preserved exactly.',
	},
	js: {
		// Always there: xph itself needs TypeScript.
		client: (config, host) => new JsClient(projectRoot(config, host.rootUri), host.log),
	},
};

export const serverLanguage = (config: Config): ServerLanguage =>
	languages[targetOf(config.target).name];
