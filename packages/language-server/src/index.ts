import { readFile, realpath } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { CODE_ACTION_KINDS, wantsWholeBlock } from './edits.js';
import { componentId, projectRoot } from './project.js';
import { serverLanguage, type ServerLanguageClient } from './server-language.js';
import {
	htmlContext,
	htmlService,
	htmlVirtual,
	nativeTagDefinition,
	nativeAttributeDefinition,
} from './html.js';
import { formatComponent, FormattingSyntaxError, projectFormatOptions } from './format.js';
import { DiagnosticsWorker, type DiagnosticsRequest } from './diagnostics.js';
import { StylesheetLanguageService } from './css.js';
import { queryCSSModule, type ScriptRegion } from './css-modules.js';
import { ScriptLanguageService, scriptFile } from './scripts.js';
import {
	cssPropertyDeclarations,
	declarationsOf,
	spanOf,
	TypeScriptServer,
	optionsOf,
} from './typescript.js';
import {
	compile,
	targetOf,
	ts,
	position,
	offsetAt as sourceOffset,
	extractServerScript,
	forgetPackages,
	resolveModule,
	findFrontmatter,
	componentImports,
	bindingOf,
	type ComponentBinding,
	type CompileResult,
	type Config,
	type IR,
	type Target,
	explain,
} from 'xph';
import {
	islandDataProperty,
	islandFile,
	islandImports,
	islandOf,
	type IslandImport,
} from './islands.js';
type Document = {
	text: string;
	version: number;
	result?: CompileResult;
	timer?: ReturnType<typeof setTimeout>;
	abort?: AbortController;
	/** Diagnostics from the server-block language server. */
	serverDiagnostics?: any[];
	diagnostics?: any[];
	analysis?: { text: string; result: Promise<CompileResult> };
};

function moveDiagnostics(items: any[], before: string, after: string) {
	let start = 0;
	while (start < before.length && start < after.length && before[start] === after[start]) start++;
	let end = before.length;
	let newEnd = after.length;
	while (end > start && newEnd > start && before[end - 1] === after[newEnd - 1]) {
		end--;
		newEnd--;
	}
	const move = (offset: number, right: boolean) =>
		offset < start ? offset : offset >= end ? offset + newEnd - end : right ? newEnd : start;
	// Text joined onto a diagnostic, such as a completion inserted at a parse error, changes the
	// code it describes; whitespace beside it only moves it.
	const joined = /\S/.test(after.slice(start, newEnd));
	return items
		.filter((item) => {
			const from = sourceOffset(before, item.range.start);
			const to = sourceOffset(before, item.range.end);
			// A diagnostic on changed text no longer describes the current buffer.
			if (joined && from <= end && to >= start) return false;
			return start === end
				? !(from < start && to > start)
				: !(from < end && to > start) && !(from === to && from >= start && from < end);
		})
		.map((item) => ({
			...item,
			range: {
				start: position(after, move(sourceOffset(before, item.range.start), false)),
				end: position(after, move(sourceOffset(before, item.range.end), true)),
			},
		}));
}

/** Files that the analysis of components and their server blocks depends on. */
const WATCHED_FILES =
	'**/{*.xph,*.css,*.scss,*.sass,*.php,*.rs,*.go,*.ts,*.mts,*.cts,*.tsx,*.js,*.mjs,*.cjs,go.mod,go.sum,Cargo.toml,Cargo.lock,tsconfig.json}';

/** The project's config file, to load again when it changes. */
export interface ConfigSource {
	path: string;
	load(): Promise<Partial<Config>>;
}

/** The types of a component's template. */
function typeProgram(uri: string, result: CompileResult, unsaved: Map<string, string>) {
	const filename = ts.typescriptName(fileURLToPath(uri) + '.tsx');
	const program = ts.createProgram(
		new Map([[filename, result.virtual.code]]),
		optionsOf(filename),
		{
			unsaved,
		},
	);
	return { program, file: program.sourceFile(filename)! };
}

/** A position in a component, and what the component compiled to. */
interface TemplateQuery {
	uri: string;
	/** The virtual TypeScript file. */
	filename: string;
	doc: Document;
	offset: number;
	result: CompileResult;
}
/** The same position in the virtual TypeScript file. */
interface VirtualPosition {
	file: ts.SourceFile;
	checker: ReturnType<typeof typeProgram>['program']['checker'];
	pos: number;
	/** What TypeScript's language server says to the query. */
	ask(): Promise<any>;
}

/** TypeScript for the templates of every component. Auto-imports would have no place in them. */
const typescript = new TypeScriptServer({ typescript: { suggest: { autoImports: false } } });

export class LanguageServer {
	documents = new Map<string, Document>();
	config: Partial<Config> = { srcDir: 'src' };
	private serverClient?: ServerLanguageClient;
	private rootUri?: string;
	private initializationOptions: any = {};
	private reloads = 0;
	private watchFiles = false;
	private formatting = 0;
	private stylesheets = new StylesheetLanguageService();
	private readonly scripts = new ScriptLanguageService();
	private diagnosticsWorker = new DiagnosticsWorker(
		// Source-based tests use the built worker, just as CLI transport tests do.
		new URL(
			import.meta.url.endsWith('/src/index.ts') ? '../dist/index.js' : import.meta.url,
			import.meta.url,
		),
	);
	private backgroundDiagnostics(uri: string, signal: AbortSignal) {
		return this.diagnosticsWorker.run(
			{
				uri,
				config: {
					root: this.config.root ?? projectRoot(this.config, this.rootUri),
					srcDir: this.config.srcDir,
					php: this.config.php,
					debug: this.config.debug,
					target: targetOf(this.config.target).name,
					rust: this.config.rust,
					go: this.config.go,
					renderers: this.config.renderers,
				},
				documents: [...this.documents].map(([uri, doc]) => [
					uri,
					{ text: doc.text, version: doc.version },
				]),
			},
			signal,
		);
	}
	static runDiagnosticsWorker() {
		const port = parentPort!;
		const jobs = new Map<number, AbortController>();
		let queue = Promise.resolve();
		port.on('message', (message: DiagnosticsRequest & { id: number; cancel?: number }) => {
			if (message.cancel !== undefined) {
				jobs.get(message.cancel)?.abort();
				return;
			}
			const abort = new AbortController();
			jobs.set(message.id, abort);
			queue = queue.then(async () => {
				try {
					if (abort.signal.aborted) return;
					const server = new LanguageServer(() => {}, message.config);
					server.documents = new Map(message.documents);
					const doc = server.documents.get(message.uri)!;
					const result = await server.analyzeDocument(message.uri, doc);
					if (abort.signal.aborted) return;
					const native =
						(await targetOf(message.config.target).check?.one(
							result,
							message.config,
							abort.signal,
						)) ?? [];
					if (!abort.signal.aborted)
						port.postMessage({
							id: message.id,
							result: { ...result, diagnostics: [...result.diagnostics, ...native] },
						});
				} catch (error) {
					if (!abort.signal.aborted) port.postMessage({ id: message.id, error: String(error) });
				} finally {
					jobs.delete(message.id);
				}
			});
		});
	}
	/** How the target's `<script is:server>` blocks are scanned. */
	private get serverBlock() {
		return targetOf(this.config.target).serverBlock;
	}
	/** The target's server-block language server, started on first use; undefined without one. */
	private languageClient() {
		const config = { ...this.config, target: targetOf(this.config.target).name };
		if (this.serverClient) return this.serverClient;
		const client = serverLanguage(config).client(config, {
			rootUri: this.rootUri ?? pathToFileURL(this.config.root ?? process.cwd()).href,
			diagnostics: (uri, version, items) => {
				const doc = this.documents.get(uri);
				// A client that a config change replaced may still publish.
				if (this.serverClient !== client || !doc || doc.version !== version) return;
				doc.serverDiagnostics = items;
				if (doc.result) this.publish(uri, doc, doc.result);
			},
			log: (message) =>
				this.send({ jsonrpc: '2.0', method: 'window/logMessage', params: { type: 1, message } }),
		});
		return (this.serverClient = client);
	}
	/** A project config with the editor's options and the language servers it found. */
	private withEditorOptions(project: Partial<Config>): Partial<Config> {
		const {
			phpLanguageServerFallback,
			rustLanguageServerFallback,
			goLanguageServerFallback,
			...options
		} = this.initializationOptions;
		const config: Partial<Config> = { ...project, ...options };
		// Only a project of its target starts each one: the server-language table picks by target.
		if (phpLanguageServerFallback && !config.php?.languageServer)
			config.php = { ...config.php, languageServer: phpLanguageServerFallback };
		if (rustLanguageServerFallback && !config.rust?.languageServer)
			config.rust = { ...config.rust, languageServer: rustLanguageServerFallback };
		if (goLanguageServerFallback && !config.go?.languageServer)
			config.go = { ...config.go, languageServer: goLanguageServerFallback };
		return config;
	}
	private async isConfig(uri: string) {
		if (!this.source || !uri.startsWith('file:')) return false;
		// The editor may name the project through a symlink.
		const real = (path: string) => realpath(path).catch(() => path);
		return (await real(fileURLToPath(uri))) === (await real(this.source.path));
	}
	/** Use the config file as it is now. One that does not load, as while editing it, changes nothing. */
	private async reloadConfig() {
		const reload = ++this.reloads;
		const log = (type: number, message: string) =>
			this.send({ jsonrpc: '2.0', method: 'window/logMessage', params: { type, message } });
		let project: Partial<Config>;
		try {
			project = await this.source!.load();
		} catch (error) {
			if (reload === this.reloads)
				log(1, `Config not reloaded: ${error instanceof Error ? error.message : error}`);
			return;
		}
		if (reload !== this.reloads) return;
		this.config = this.withEditorOptions(project);
		this.serverClient?.dispose();
		this.serverClient = undefined;
		for (const [uri, doc] of this.documents) {
			doc.serverDiagnostics = undefined;
			doc.result = undefined;
			this.schedule(uri);
		}
		this.diagnosticsWorker.dispose();
		log(3, 'Config reloaded.');
	}
	constructor(
		readonly send: (message: unknown) => void,
		config: Partial<Config> = { srcDir: 'src' },
		private readonly problem = "Set `target` in xph.config.ts to 'js', 'php', 'rust' or 'go'.",
		private readonly source?: ConfigSource,
	) {
		this.config = config;
	}
	/** Say why a component gets no analysis: without a target, its language is unknown. */
	private publishProblem(uri: string) {
		this.send({
			jsonrpc: '2.0',
			method: 'textDocument/publishDiagnostics',
			params: {
				uri,
				diagnostics: [
					{
						range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
						severity: 1,
						source: 'xph',
						message: this.problem,
					},
				],
			},
		});
	}
	private async component(uri: string, source: string, recover = false): Promise<CompileResult> {
		const filename = fileURLToPath(uri);
		const target = targetOf(this.config.target).name;
		const root = projectRoot(this.config, this.rootUri);
		const { renderers } = this.config;
		const id = (file: string) => componentId(this.config, root, file);
		// Packages may have been installed since.
		forgetPackages();
		const first = await compile(source, {
			filename,
			contractsOnly: true,
			recover,
			target,
			renderers,
			root,
		});
		// Usage is checked against each import's contract, which a contracts-only compile
		// provides; the import's own template and imports are irrelevant here.
		const components: Record<string, ComponentBinding> = {};
		// The full compile below reports the first compile's own diagnostics again.
		const importErrors: CompileResult['diagnostics'] = [];
		for (const { name, file } of componentImports(filename, first)) {
			try {
				if (file === filename) throw new Error('Circular component import.');
				const text =
					this.documents.get(pathToFileURL(file).href)?.text ?? (await readFile(file, 'utf8'));
				const result = await compile(text, {
					filename: file,
					contractsOnly: true,
					target,
					renderers,
					root,
				});
				components[name] = bindingOf(file, id(file), result);
			} catch (e) {
				importErrors.push({
					message: (e as Error).message,
					severity: 'error',
					source: 'xph',
					...(first.importSpans?.[name] ?? { start: 0, end: 1 }),
				});
			}
		}
		const result = await compile(source, {
			filename,
			components,
			recover,
			target,
			renderers,
			root,
			scopeId: id(filename),
			rust: this.config.rust,
			go: this.config.go,
			debug: this.config.debug,
		});
		const native = htmlVirtual(source, result.ir, result.virtual);
		result.virtual.code += native.code;
		result.virtual.mappings.push(...native.mappings);
		if (!recover && native.mappings.length) {
			const { program, file } = typeProgram(uri, result, this.unsaved());
			for (const diagnostic of program.diagnostics(file.fileName).types) {
				if (diagnostic.code === 17001 || diagnostic.code === 2783) continue;
				const mapping = native.mappings.find(
					(m) => diagnostic.pos >= m.generatedStart && diagnostic.pos < m.generatedEnd,
				);
				if (mapping) {
					const start = mapping.sourceStart + diagnostic.pos - mapping.generatedStart;
					const end = Math.min(
						mapping.sourceEnd,
						start + Math.max(1, diagnostic.end - diagnostic.pos),
					);
					const message = ts.message(diagnostic).replaceAll('__xph_', '');
					if (
						!result.diagnostics.some(
							(item) =>
								item.source === 'typescript' &&
								item.start === start &&
								item.end === end &&
								item.message === message,
						)
					)
						result.diagnostics.push({
							source: 'typescript',
							severity: 'error',
							message,
							start,
							end,
						});
				}
			}
		}
		result.diagnostics.push(...importErrors);
		result.diagnostics.sort((a, b) => a.start - b.start || a.end - b.end);
		return result;
	}
	/** The open TypeScript and JavaScript files, which components can import. */
	private unsaved() {
		const files = new Map<string, string>();
		for (const [uri, { text }] of this.documents)
			if (uri.startsWith('file:') && /\.[cm]?[jt]sx?$/.test(uri))
				files.set(ts.typescriptName(fileURLToPath(uri)), text);
		return files;
	}
	private async contractDefinitions(
		uri: string,
		component: string,
		contract: 'props' | 'server',
		name: string,
	) {
		const targetUri = pathToFileURL(resolve(dirname(fileURLToPath(uri)), component)).href;
		const text =
			this.documents.get(targetUri)?.text ??
			(await readFile(fileURLToPath(targetUri), 'utf8').catch(() => undefined));
		if (text === undefined) return [];
		const result = await this.component(targetUri, text);
		const { program, file } = typeProgram(targetUri, result, this.unsaved());
		const { checker } = program;
		const value = file.statements
			.flatMap((statement) =>
				ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [],
			)
			.find(
				(declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === contract,
			);
		if (!value) return [];
		const property = checker.getPropertyOfType(checker.getTypeAtLocation(value), name);
		return declarationsOf(property).flatMap((declaration) => {
			const target = declaration.getSourceFile();
			const node =
				'name' in declaration && declaration.name ? (declaration.name as ts.Node) : declaration;
			const start = node.getStart(target);
			if (target === file) {
				const mapping = result.virtual.mappings.find(
					(m) => start >= m.generatedStart && start < m.generatedEnd,
				);
				if (!mapping) return [];
				const offset = mapping.sourceStart + start - mapping.generatedStart;
				return [
					{
						uri: targetUri,
						range: {
							start: position(text, offset),
							end: position(text, Math.min(mapping.sourceEnd, offset + node.getWidth(target))),
						},
					},
				];
			}
			return [
				{
					uri: pathToFileURL(target.fileName).href,
					range: { start: position(target.text, start), end: position(target.text, node.end) },
				},
			];
		});
	}
	private analyzeDocument(uri: string, doc: Document) {
		if (doc.analysis?.text === doc.text) return doc.analysis.result;
		const text = doc.text;
		const result = this.component(uri, text);
		const analysis = { text, result };
		doc.analysis = analysis;
		void result.catch(() => {
			if (doc.analysis === analysis) doc.analysis = undefined;
		});
		return result;
	}
	private publish(uri: string, doc: Document, result: CompileResult) {
		this.publishDiagnostics(uri, doc, [
			...result.diagnostics
				.map((d) => explain(d, doc.text))
				.map((d) => ({
					range: { start: position(doc.text, d.start), end: position(doc.text, d.end) },
					severity: d.severity === 'error' ? 1 : 2,
					source: d.source,
					...(d.code && d.code !== 'xph' ? { code: d.code } : {}),
					message: d.hint ? `${d.message}\n${d.hint}` : d.message,
				})),
			...(doc.serverDiagnostics ?? []),
		]);
	}
	private publishDiagnostics(uri: string, doc: Document, diagnostics: any[]) {
		doc.diagnostics = diagnostics;
		this.send({
			jsonrpc: '2.0',
			method: 'textDocument/publishDiagnostics',
			params: {
				uri,
				version: doc.version,
				diagnostics,
			},
		});
	}
	schedule(uri: string) {
		const doc = this.documents.get(uri);
		if (!doc) return;
		doc.analysis = undefined;
		clearTimeout(doc.timer);
		doc.abort?.abort();
		const abort = new AbortController();
		doc.abort = abort;
		const version = doc.version;
		doc.timer = setTimeout(async () => {
			// Diagnostics can do synchronous TypeScript work. Give save-time formatting
			// the event loop until both external formatters have finished.
			if (this.formatting) {
				this.schedule(uri);
				return;
			}
			try {
				const result = await this.backgroundDiagnostics(uri, abort.signal);
				if (this.documents.get(uri) !== doc || doc.version !== version || abort.signal.aborted)
					return;
				doc.analysis = { text: doc.text, result: Promise.resolve(result) };
				doc.result = result;
				this.publish(uri, doc, result);
				void this.languageClient()
					?.sync(uri, doc.text, version, result)
					.catch((error) => {
						this.send({
							jsonrpc: '2.0',
							method: 'window/logMessage',
							params: { type: 1, message: String(error) },
						});
					});
			} catch (e) {
				if (!abort.signal.aborted)
					this.send({
						jsonrpc: '2.0',
						method: 'window/logMessage',
						params: { type: 1, message: String(e) },
					});
			}
		}, 150);
	}
	async handle(message: any): Promise<void> {
		const { id, method, params } = message;
		// The editor's response to a request of ours.
		if (method === undefined) return;
		let value: unknown = null;
		try {
			switch (method) {
				case 'initialize':
					this.rootUri = params.rootUri;
					this.watchFiles =
						!!params.capabilities?.workspace?.didChangeWatchedFiles?.dynamicRegistration;
					this.initializationOptions = params.initializationOptions ?? {};
					this.config = this.withEditorOptions(this.config);
					value = {
						capabilities: {
							textDocumentSync: 1,
							completionProvider: {
								resolveProvider: true,
								triggerCharacters: [
									'.',
									'$',
									'>',
									':',
									'\\',
									'<',
									' ',
									'"',
									"'",
									'=',
									'-',
									'@',
									'#',
									'/',
								],
							},
							hoverProvider: true,
							documentFormattingProvider: true,
							definitionProvider: true,
							codeActionProvider: { codeActionKinds: CODE_ACTION_KINDS },
						},
						serverInfo: { name: 'xph', version: '0.1.0' },
					};
					break;
				case 'initialized':
					// Editors that watch files themselves, such as VS Code's extension, do not ask for this.
					if (this.watchFiles)
						this.send({
							jsonrpc: '2.0',
							id: 'xph-watch',
							method: 'client/registerCapability',
							params: {
								registrations: [
									{
										id: 'xph-watch',
										method: 'workspace/didChangeWatchedFiles',
										registerOptions: { watchers: [{ globPattern: WATCHED_FILES }] },
									},
								],
							},
						});
					return;
				case 'textDocument/didOpen': {
					const d = params.textDocument;
					this.documents.set(d.uri, { text: d.text, version: d.version });
					if (!this.config.target) {
						this.publishProblem(d.uri);
						return;
					}
					// Load optional formatter modules and start the server language before the first save.
					void formatComponent(
						'',
						fileURLToPath(d.uri),
						{ tabSize: 2, insertSpaces: true },
						undefined,
						this.config.target,
					).catch(() => {});
					if (extractServerScript(d.text, this.serverBlock).blocks.length)
						void this.languageClient()
							?.start()
							.catch(() => {});
					this.schedule(d.uri);
					return;
				}
				case 'textDocument/didChange': {
					const d = this.documents.get(params.textDocument.uri);
					if (d && !this.config.target) {
						d.text = params.contentChanges.at(-1).text;
						d.version = params.textDocument.version;
						return;
					}
					if (d) {
						const text = params.contentChanges.at(-1).text;
						// Remove diagnostics on edited text immediately, and move unaffected
						// results while fresh analysis is pending.
						const diagnostics = moveDiagnostics(d.diagnostics ?? [], d.text, text);
						d.serverDiagnostics = extractServerScript(text, this.serverBlock).blocks.length
							? moveDiagnostics(d.serverDiagnostics ?? [], d.text, text)
							: [];
						d.text = text;
						d.version = params.textDocument.version;
						// Never combine a new PHP publication with an older compiler result.
						d.result = undefined;
						this.publishDiagnostics(params.textDocument.uri, d, diagnostics);
					}
					for (const uri of this.documents.keys()) this.schedule(uri);
					return;
				}
				case 'workspace/didChangeWatchedFiles':
					for (const { uri } of params.changes)
						if (await this.isConfig(uri)) {
							await this.reloadConfig();
							break;
						}
					if (!this.config.target) return;
					// The server-block language server runs under xph, so it only hears of file changes from here.
					this.serverClient?.filesChanged(params.changes);
					typescript.changed(params.changes);
					this.scripts.changed(params.changes);
					// Components, imported TypeScript (such as ACF group types) and PHP the native
					// diagnostics see (such as a regenerated acf.generated.php) all affect open documents.
					if (
						params.changes.some((change: { uri: string }) =>
							/\.(?:xph|php|css|scss|sass|[cm]?[jt]sx?)$/.test(change.uri),
						)
					)
						for (const uri of this.documents.keys()) this.schedule(uri);
					return;
				case 'textDocument/didClose': {
					const uri = params.textDocument.uri,
						d = this.documents.get(uri);
					clearTimeout(d?.timer);
					d?.abort?.abort();
					this.serverClient?.close(uri);
					this.documents.delete(uri);
					this.stylesheets.close(uri);
					this.scripts.close(uri);
					if (uri.startsWith('file:')) typescript.forget(fileURLToPath(uri) + '.tsx');
					if (!this.documents.size) this.diagnosticsWorker.dispose();
					this.send({
						jsonrpc: '2.0',
						method: 'textDocument/publishDiagnostics',
						params: { uri, diagnostics: [] },
					});
					return;
				}
				case 'shutdown':
					this.serverClient?.dispose();
					typescript.dispose();
					this.scripts.dispose();
					for (const d of this.documents.values()) {
						clearTimeout(d.timer);
						d.abort?.abort();
					}
					this.diagnosticsWorker.dispose();
					break;
				case 'exit':
					this.serverClient?.dispose();
					typescript.dispose();
					this.scripts.dispose();
					this.diagnosticsWorker.dispose();
					process.exit(0);
					break;
				case 'textDocument/formatting':
				case 'textDocument/codeAction':
				case 'textDocument/completion':
				case 'textDocument/hover':
				case 'textDocument/definition':
					value = await this.query(method, params);
					break;
				case 'completionItem/resolve':
					value =
						params.data && this.serverClient ? await this.serverClient.resolve(params) : params;
					break;
				case '$/cancelRequest':
					return;
				default:
					if (id !== undefined)
						this.send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
					return;
			}
			if (id !== undefined) this.send({ jsonrpc: '2.0', id, result: value });
		} catch (e) {
			if (id !== undefined)
				this.send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e) } });
		}
	}
	async query(method: string, params: any) {
		const uri = params.textDocument.uri,
			doc = this.documents.get(uri);
		if (!doc || !this.config.target) return null;
		if (method === 'textDocument/formatting')
			return this.formatDocument(uri, doc, params.options, this.config.target);
		const queryPosition = params.position ?? params.range?.start;
		const offset = sourceOffset(doc.text, queryPosition);
		const block = extractServerScript(doc.text, this.serverBlock).blocks.find(
			(block) => offset >= block.contentStart && offset <= block.contentStart + block.code.length,
		);
		if (block || (method === 'textDocument/codeAction' && wantsWholeBlock(params.context)))
			return this.queryServerBlock(method, uri, doc, params);
		if (method === 'textDocument/codeAction') return [];
		const html = htmlContext(uri, doc.text, offset, this.serverBlock);
		const embedded = await this.queryEmbedded(method, uri, doc, queryPosition, offset, html);
		if (embedded) return embedded.answer;
		return this.queryTemplate(method, uri, doc, offset, html);
	}
	/** The edit that formats a component: its server blocks first, then the rest. */
	private async formatDocument(uri: string, doc: Document, options: any, target: Target) {
		this.formatting++;
		try {
			const version = doc.version,
				source = doc.text;
			const blocks = extractServerScript(source, this.serverBlock).blocks;
			const client = blocks.length ? this.languageClient() : undefined;
			const unavailable = serverLanguage({ ...this.config, target }).unavailable;
			if (blocks.length && !client && unavailable)
				this.send({
					jsonrpc: '2.0',
					method: 'window/logMessage',
					params: { type: 3, message: unavailable },
				});
			const edits = client
				? await client.format(
						uri,
						source,
						blocks,
						await projectFormatOptions(fileURLToPath(uri), options),
					)
				: [];
			let text = source;
			for (const edit of [...edits].reverse()) {
				text =
					text.slice(0, sourceOffset(source, edit.range.start)) +
					edit.newText +
					text.slice(sourceOffset(source, edit.range.end));
			}
			text = await formatComponent(
				text,
				fileURLToPath(uri),
				options,
				(message) =>
					this.send({
						jsonrpc: '2.0',
						method: 'window/logMessage',
						params: { type: 3, message },
					}),
				target,
			);
			if (doc.version !== version || this.documents.get(uri) !== doc || text === source) return [];
			return [
				{
					range: { start: { line: 0, character: 0 }, end: position(source, source.length) },
					newText: text,
				},
			];
		} catch (error) {
			// Incomplete markup is normal while editing. Leave the entire buffer
			// untouched, including any server-block edits computed before Astro parsing.
			if (error instanceof FormattingSyntaxError) return [];
			throw error;
		} finally {
			this.formatting--;
		}
	}
	/** Ask the target's language server about a server block. */
	private async queryServerBlock(method: string, uri: string, doc: Document, params: any) {
		const client = this.languageClient();
		if (!client) return null;
		const { version, text } = doc;
		const current = () => doc.version === version && this.documents.get(uri) === doc;
		const result = await this.analyzeDocument(uri, doc);
		if (!current()) return null;
		await client.sync(uri, text, version, result);
		const response =
			method === 'textDocument/codeAction'
				? await client.codeActions(uri, params.range, params.context, version)
				: await client.query(method, uri, params.position, version);
		return current() ? response : null;
	}
	/** Answer in a style, a script, the frontmatter's CSS modules or plain HTML; undefined elsewhere. */
	private async queryEmbedded(
		method: string,
		uri: string,
		doc: Document,
		queryPosition: { line: number; character: number },
		offset: number,
		html: ReturnType<typeof htmlContext>,
	): Promise<{ answer: unknown } | undefined> {
		if (html?.embedded === 'style')
			return {
				answer: await this.stylesheets.query(
					method,
					uri,
					doc.text,
					doc.version,
					queryPosition,
					html.html,
					html.node,
				),
			};
		const front = findFrontmatter(doc.text);
		const frontmatter = front && { start: front.start, end: front.codeEnd };
		let script: ScriptRegion | false | undefined;
		if (html?.embedded === 'script')
			script = { start: html.node.startTagEnd!, end: html.node.endTagStart ?? html.node.end };
		else if (frontmatter && (offset <= frontmatter.end || html?.expression)) script = frontmatter;
		if (script) {
			const { text } = doc;
			const answer = await queryCSSModule(
				method,
				text,
				offset,
				script,
				fileURLToPath(uri),
				projectRoot(this.config, this.rootUri),
				this.unsaved(),
			);
			if (answer) return { answer: doc.text === text ? answer : null };
		}
		if (method === 'textDocument/definition') {
			const file = scriptFile(fileURLToPath(uri), doc.text, offset);
			const start = { line: 0, character: 0 };
			if (file)
				return { answer: [{ uri: pathToFileURL(file).href, range: { start, end: start } }] };
		}
		if (html?.embedded === 'script') {
			const { text } = doc;
			const response = await this.scripts.query(
				method,
				uri,
				text,
				queryPosition,
				html.node,
				this.unsaved(),
			);
			return { answer: doc.text === text ? response : null };
		}
		if (
			html &&
			!html.expression &&
			(html.tag === '' || /^[a-z]/.test(html.tag)) &&
			!html.tag.includes('.')
		) {
			if (method === 'textDocument/completion') {
				const completions = htmlService.doComplete(html.document, queryPosition, html.html);
				completions.items = completions.items.filter((item) => !/^on/i.test(item.label));
				return { answer: completions };
			}
			if (method === 'textDocument/hover')
				return { answer: htmlService.doHover(html.document, queryPosition, html.html) };
		}
	}
	/** Answer from TypeScript, and what the compiler knows of tags, in the template and frontmatter. */
	private async queryTemplate(
		method: string,
		uri: string,
		doc: Document,
		offset: number,
		html: ReturnType<typeof htmlContext>,
	) {
		// Complete a trailing dot before handing the template to the strict Astro parser.
		let completionSource =
			method === 'textDocument/completion' &&
			doc.text.slice(0, offset).endsWith('.') &&
			!/\w/.test(doc.text[offset] ?? '')
				? doc.text.slice(0, offset) + '__xph_completion' + doc.text.slice(offset)
				: doc.text;
		if (
			method === 'textDocument/completion' &&
			html &&
			!html.expression &&
			!html.node.startTagEnd &&
			offset === doc.text.length
		)
			completionSource += ' />';
		const result = await (method === 'textDocument/completion'
			? this.component(uri, completionSource, true)
			: this.analyzeDocument(uri, doc));
		const filename = fileURLToPath(uri) + '.tsx';
		const query: TemplateQuery = { uri, filename, doc, offset, result };
		if (method === 'textDocument/definition') {
			const definition = await this.tagDefinition(query);
			if (definition !== undefined) return definition;
		}
		const mapping = result.virtual.mappings.find(
			(m) => offset >= m.sourceStart && offset <= m.sourceEnd,
		);
		if (!mapping) return null;
		const pos = mapping.generatedStart + offset - mapping.sourceStart;
		const { code } = result.virtual;
		const { program, file } = typeProgram(uri, result, this.unsaved());
		const ask = async () => {
			await typescript.use(new Map([[filename, code]]), optionsOf(filename));
			typescript.edit(this.unsaved());
			typescript.refresh(program.imported);
			return typescript.request(method, filename, { position: position(code, pos) });
		};
		const at: VirtualPosition = { file, checker: program.checker, pos, ask };
		if (method === 'textDocument/completion') return this.templateCompletion(query, at);
		if (method === 'textDocument/definition') return this.templateDefinition(query, at);
		const info = await ask();
		if (!info) return null;
		const { contents } = info;
		return { contents: { ...contents, value: contents.value.replaceAll('__xph_', '') } };
	}
	/** The file of a component by the name that the template calls it. */
	private componentLocation({ uri, result }: TemplateQuery, name: string) {
		const path = name === 'xph.self' ? fileURLToPath(uri) : result.imports[name];
		return path
			? {
					uri: pathToFileURL(resolve(dirname(fileURLToPath(uri)), path)).href,
					range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
				}
			: null;
	}
	/** Where an island is defined: its export if TypeScript reads the file, else the file. */
	private async islandLocations(
		{ uri, filename, result }: TemplateQuery,
		{ path, exported }: IslandImport,
	) {
		const { code } = result.virtual;
		const component = `typeof import(${JSON.stringify(path)}).`;
		const at = exported ? code.indexOf(`<${component}${exported}>`) : -1;
		if (at >= 0) {
			const { program } = typeProgram(uri, result, this.unsaved());
			await typescript.use(new Map([[filename, code]]), optionsOf(filename));
			typescript.edit(this.unsaved());
			typescript.refresh(program.imported);
			const found = await typescript.request('textDocument/definition', filename, {
				position: position(code, at + 1 + component.length + exported!.lastIndexOf('.') + 1),
			});
			const locations = [found ?? []].flat().map(({ uri, range }: any) => ({ uri, range }));
			if (locations.length) return locations;
		}
		const file = islandFile(fileURLToPath(uri), path);
		const start = { line: 0, character: 0 };
		return file ? [{ uri: pathToFileURL(file).href, range: { start, end: start } }] : null;
	}
	/** Where a tag or an import of a component or island is defined; undefined for anything else. */
	private async tagDefinition(query: TemplateQuery) {
		const { uri, doc, offset, result } = query;
		const islands = islandImports(fileURLToPath(uri), doc.text, this.config);
		const contains = (start: number, end: number) => offset >= start && offset <= end;
		let namespace = 'html';
		let island: IslandImport | undefined;
		const findTag = (
			nodes: IR[],
			parentNamespace = 'html',
		): Extract<IR, { kind: 'element' | 'shared' }> | undefined => {
			for (const node of nodes) {
				const currentNamespace =
					node.kind === 'element' && (node.name === 'svg' || node.name === 'math')
						? node.name
						: parentNamespace;
				// Shared server code that is read by its import has no tag.
				if (node.kind === 'element' || (node.kind === 'shared' && doc.text[node.start] === '<')) {
					const opening = node.start + 1;
					// An island is an `<xph-island>`, which the source calls by the component's name.
					const name =
						(node.name === 'xph-island' && /^[\w$.]+/.exec(doc.text.slice(opening))?.[0]) ||
						node.name;
					const closing = doc.text.lastIndexOf('</' + name, node.end);
					if (
						contains(opening, opening + name.length) ||
						(closing >= node.start && contains(closing + 2, closing + 2 + name.length))
					) {
						namespace = currentNamespace;
						island = islandOf(name, islands);
						return node;
					}
				}
				if ('children' in node) {
					const name = findTag(
						node.children,
						node.kind === 'element' && node.name === 'foreignObject' ? 'html' : currentNamespace,
					);
					if (name) return name;
				}
				if (node.kind === 'branch') {
					const name = findTag([...node.yes, ...node.no], currentNamespace);
					if (name) return name;
				}
			}
		};
		const tag = findTag(result.ir);
		if (island) return this.islandLocations(query, island);
		if (tag?.component) return this.componentLocation(query, tag.name);
		if (tag?.kind === 'element' && !tag.tag && !tag.fragment)
			return nativeTagDefinition(tag.name, namespace);
		const front = findFrontmatter(doc.text);
		if (front) {
			const { start } = front;
			const file = ts.parse('/frontmatter.ts', front.code);
			for (const statement of file.statements) {
				if (!ts.isImportDeclaration(statement)) continue;
				const { name, namedBindings } = statement.importClause ?? {};
				const at = (node: ts.Node) => contains(start + node.getStart(file), start + node.end);
				const inPath = at(statement.moduleSpecifier);
				if (name && result.imports[name.text] && (at(name) || inPath))
					return this.componentLocation(query, name.text);
				if (!namedBindings) continue;
				const names = ts.isNamespaceImport(namedBindings) ? [] : [...namedBindings.elements];
				const named = names.find((binding) => result.imports[binding.name.text] && at(binding));
				if (named) return this.componentLocation(query, named.name.text);
				// The index file of components.
				const local = ts.isNamespaceImport(namedBindings)
					? [namedBindings.name.text]
					: names.map((binding) => binding.name.text);
				if (
					(inPath || (ts.isNamespaceImport(namedBindings) && at(namedBindings))) &&
					Object.keys(result.imports).some((tag) => local.includes(tag.split('.')[0]))
				) {
					const { file: index } = resolveModule(
						(statement.moduleSpecifier as ts.StringLiteral).text,
						dirname(fileURLToPath(uri)),
						projectRoot(this.config, this.rootUri),
					);
					const top = { line: 0, character: 0 };
					if (index) return [{ uri: pathToFileURL(index).href, range: { start: top, end: top } }];
				}
			}
		}
		// Imports that the virtual file has, such as those of helpers and types, are TypeScript's.
		if (!result.virtual.mappings.some((m) => contains(m.sourceStart, m.sourceEnd))) {
			const imported = islands.find(({ spans }) =>
				spans.some(([start, end]) => contains(start, end)),
			);
			if (imported) return this.islandLocations(query, imported);
			const path = islands.find(({ specifier: [start, end] }) => contains(start, end));
			if (path) return this.islandLocations(query, { ...path, exported: undefined });
		}
	}
	private async templateCompletion(
		{ doc, offset }: TemplateQuery,
		{ file, checker, pos, ask }: VirtualPosition,
	) {
		const completions = await ask();
		let entries: any[] = (completions?.items ?? completions ?? [])
			// The virtual file's own names.
			.filter((item: any) => !item.label.startsWith('__xph'))
			.map((item: any) => ({
				...item,
				// Optional properties end with a question mark.
				label: item.label.replace(/\?$/, ''),
			}));
		let receiver: ts.Expression | undefined;
		const findReceiver = (node: ts.Node) => {
			if (
				ts.isPropertyAccessExpression(node) &&
				pos >= node.name.getFullStart() &&
				pos <= node.name.end
			)
				receiver = node.expression;
			ts.forEachChild(node, findReceiver);
		};
		findReceiver(file);
		const frontEnd = findFrontmatter(doc.text)?.end ?? 0;
		if (receiver && offset > frontEnd) {
			const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
			const types = ts.members(type);
			entries = entries.filter((entry) =>
				types.every((part) => {
					if (checker.isArrayType(part)) return entry.label === 'length' || entry.label === 'map';
					if (
						part.flags &
						(ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)
					)
						return false;
					const property = checker.getPropertyOfType(part, entry.label);
					return (
						!!property &&
						(!property.declarations.length ||
							property.declarations.some(({ path }) => !ts.isLibrary(path)))
					);
				}),
			);
		}
		return {
			isIncomplete: false,
			items: entries.map((e) => ({
				label: e.label,
				// Properties are fields to TypeScript.
				kind: e.kind === 5 ? 10 : 6,
				sortText: e.sortText,
			})),
		};
	}
	private async templateDefinition(
		query: TemplateQuery,
		{ file, checker, pos, ask }: VirtualPosition,
	) {
		const { uri, filename, doc, offset, result } = query;
		const { code } = result.virtual;
		let cssProperty: ts.PropertyAssignment | undefined;
		const findCSSProperty = (node: ts.Node) => {
			if (
				ts.isPropertyAssignment(node) &&
				pos >= node.name.getStart(file) &&
				pos <= node.name.end &&
				ts.isObjectLiteralExpression(node.parent)
			) {
				const type = checker.getContextualType(node.parent);
				const types = type ? ts.members(type) : [];
				if (types.some((part) => part.getSymbol()?.name === 'CSSProperties')) cssProperty = node;
			}
			ts.forEachChild(node, findCSSProperty);
		};
		findCSSProperty(file);
		if (cssProperty) {
			const name = cssProperty.name;
			const key = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
			const declarations = key ? cssPropertyDeclarations(key) : [];
			if (declarations?.length)
				return declarations.map((declaration) => {
					const source = declaration.getSourceFile();
					const target = ts.isPropertySignatureDeclaration(declaration)
						? declaration.name
						: declaration;
					return {
						uri: pathToFileURL(source.fileName).href,
						range: {
							start: position(source.text, target.getStart(source)),
							end: position(source.text, target.end),
						},
					};
				});
		}
		// The file has the data twice: by itself, and in the element, which knows its type.
		const data = result.virtual.mappings
			.filter((m) => offset >= m.sourceStart && offset <= m.sourceEnd)
			.map((m) => m.generatedStart + offset - m.sourceStart)
			.map((at) => islandDataProperty(file, checker, at))
			.find((nodes) => nodes.length);
		if (data)
			return data.map((node) => {
				const source = node.getSourceFile();
				return {
					uri: pathToFileURL(source.fileName).href,
					range: {
						start: position(source.text, node.getStart(source)),
						end: position(source.text, node.end),
					},
				};
			});
		let attribute: ts.JsxAttribute | undefined;
		const findAttribute = (node: ts.Node) => {
			if (ts.isJsxAttribute(node) && pos >= node.name.getStart(file) && pos <= node.name.end)
				attribute = node;
			ts.forEachChild(node, findAttribute);
		};
		findAttribute(file);
		if (attribute) {
			const tag = (attribute.parent.parent as ts.JsxOpeningElement).tagName.getText(file);
			if (result.imports[tag]) {
				const locations = await this.contractDefinitions(
					uri,
					result.imports[tag],
					'props',
					attribute.name.getText(file),
				);
				if (locations.length) return locations;
			} else {
				const location = nativeAttributeDefinition(tag, attribute.name.getText(file));
				if (location) return [location];
			}
		}
		let member: ts.PropertyAccessExpression | undefined;
		const findMember = (node: ts.Node) => {
			if (
				ts.isPropertyAccessExpression(node) &&
				pos >= node.name.getStart(file) &&
				pos <= node.name.end
			)
				member = node;
			ts.forEachChild(node, findMember);
		};
		findMember(file);
		if (member && ts.isIdentifier(member.expression)) {
			// A method of shared server code, as `App.name()`.
			const { text } = member.expression;
			const declaration = checker.declaration(checker.getSymbolAtLocation(member.expression));
			if (
				result.imports[text] &&
				declaration &&
				!ts.isParameterDeclaration(declaration) &&
				!ts.isBindingElement(declaration)
			) {
				const found = await this.contractDefinitions(
					uri,
					result.imports[text],
					'server',
					member.name.text,
				);
				if (found.length) return found;
			}
		}
		const locations: { uri: string; range: unknown }[] = [];
		for (const definition of (await ask()) ?? []) {
			if (definition.uri !== pathToFileURL(filename).href) {
				locations.push({ uri: definition.uri, range: definition.range });
				continue;
			}
			const { start: at, length } = spanOf(code, definition.range);
			const target = result.virtual.mappings.find(
				(m) => at >= m.generatedStart && at < m.generatedEnd,
			);
			if (!target) {
				const location = this.componentLocation(query, code.slice(at, at + length));
				// TypeScript finds an import of shared server code and its call signature.
				if (location && !locations.some(({ uri }) => uri === location.uri))
					locations.push(location);
				continue;
			}
			const start = target.sourceStart + at - target.generatedStart;
			locations.push({
				uri,
				range: {
					start: position(doc.text, start),
					end: position(doc.text, Math.min(target.sourceEnd, start + length)),
				},
			});
		}
		return locations.length ? locations : null;
	}
}
export { checkServerBlocks } from './check.js';
if (workerData?.xphDiagnostics) LanguageServer.runDiagnosticsWorker();
export function start(
	input: NodeJS.ReadableStream = process.stdin,
	output: NodeJS.WritableStream = process.stdout,
	config: Partial<Config> = { srcDir: 'src' },
	problem?: string,
	source?: ConfigSource,
) {
	const server = new LanguageServer(
		(message) => {
			const body = JSON.stringify(message);
			output.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
		},
		config,
		problem,
		source,
	);
	let buffer = Buffer.alloc(0);
	input.on('data', (chunk: Buffer) => {
		buffer = Buffer.concat([buffer, chunk]);
		while (true) {
			const end = buffer.indexOf('\r\n\r\n');
			if (end < 0) return;
			const size = /Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, end).toString());
			if (!size) {
				buffer = Buffer.alloc(0);
				return;
			}
			const length = Number(size[1]);
			if (buffer.length < end + 4 + length) return;
			const body = buffer.subarray(end + 4, end + 4 + length);
			buffer = buffer.subarray(end + 4 + length);
			try {
				void server.handle(JSON.parse(body.toString()));
			} catch {
				const body = JSON.stringify({
					jsonrpc: '2.0',
					id: null,
					error: { code: -32700, message: 'Parse error' },
				});
				output.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
			}
		}
	});
	return server;
}
