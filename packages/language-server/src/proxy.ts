import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
	position,
	offsetAt as offset,
	type CompileResult,
	type LanguageServerOptions,
	type Mapping,
} from 'xph';
import {
	applyEdits,
	CODE_ACTION_KINDS,
	formattedBlock,
	reindent,
	sourceEdit,
	wantsWholeBlock,
	type Point,
	type Range,
	type TextEdit,
} from './edits.js';
import { contractSpan } from './project.js';
import type { CheckedComponent, ServerLanguageClient } from './server-language.js';

/** How long `xph check` waits for the server to diagnose the project. */
const DIAGNOSE_TIMEOUT = 120_000;
/** How long a server publishes nothing before its diagnostics count as complete. */
const QUIET = 1500;

export type Virtual = {
	sourceUri: string;
	source: string;
	code: string;
	mappings: Mapping[];
	/** The component's version. */
	version: number;
	/** The version the server knows the document by: generated code can change on its own. */
	revision: number;
	diagnostics?: any[];
};
/** The generated code that holds a component's server block, as the proxied server sees it. */
export interface VirtualDocument {
	uri: string;
	code: string;
	/** Verbatim spans: source and generated text are equal, so positions map one to one. */
	mappings: Mapping[];
	/** Generated files the code depends on whose current content is not on disk. */
	companions?: Map<string, string>;
}

/**
 * A language server for server blocks, run by xph lsp over stdio. Each component's server
 * block is presented inside generated code; requests, results, edits and diagnostics map
 * through the verbatim spans. Subclasses say what the generated document is.
 */
export abstract class ProxyClient implements ServerLanguageClient {
	private child?: ChildProcessWithoutNullStreams;
	private ready?: Promise<unknown>;
	protected sequence = 0;
	private buffer = Buffer.alloc(0);
	private pending = new Map<
		number,
		{ resolve: (value: any) => void; timer: ReturnType<typeof setTimeout> }
	>();
	/** Virtual documents by their URI. */
	private documents = new Map<string, Virtual>();
	/** Component URI → its virtual document's URI. */
	private virtuals = new Map<string, string>();
	private revisions = new Map<string, number>();
	/** Open generated files that hold no component's server block, by URI. */
	private companions = new Map<string, { code: string; revision: number }>();
	/** The items of the last completion, which the server resolves in its own coordinates. */
	private completion?: { id: number; doc: Virtual; items: any[] };
	private stopped = false;
	/** Components whose missing generated code was logged. */
	protected warned = new Set<string>();
	/** Why the last component had no virtual document. */
	private problem?: string;
	/** When the server last published diagnostics. */
	private published = 0;
	private resolveActions = false;
	private resolveItems = false;
	/** The server provides diagnostics on request instead of, or besides, publishing them. */
	private pull = false;
	/** Display name, such as PHP. */
	protected abstract readonly label: string;
	/** LSP language id, also the source of mapped diagnostics. */
	protected abstract readonly languageId: string;
	/** The generated document for a component, or undefined when there is none to present. */
	protected abstract virtualDocument(
		uri: string,
		source: string,
		result: CompileResult,
	): Promise<VirtualDocument | undefined>;
	/** Whether a file changed on disk concerns the server. */
	protected abstract watches(uri: string): boolean;
	/**
	 * A server block's code as the server formats it, at any margin but with the indentation in
	 * `options`, or undefined to keep the block. Wrap it in a whole file for {@link formatFile}.
	 */
	protected abstract formatBlock(
		code: string,
		file: string,
		options: any,
	): Promise<string | undefined>;
	/** Lines that start inside a multiline literal, whose indentation is part of its value. */
	protected abstract literalLines(lines: string[]): Set<number>;
	/** Arguments when the config gives none. */
	protected readonly defaultArgs: string[] = ['--stdio'];
	/** Extra client capabilities for initialize. */
	protected capabilities(): Record<string, unknown> {
		return {};
	}
	/** Runs after initialization, before the first request. */
	protected async initialized(): Promise<void> {}
	/**
	 * Whether a definition in a virtual document, outside its server block, is valid on disk:
	 * only when the document is a real file and the range precedes the edited block.
	 */
	protected generatedLocation(_doc: { code: string; mappings: Mapping[] }, _range: Range) {
		return false;
	}
	/**
	 * Edits outside the server block, such as an added import, as edits of the block. Undefined
	 * when they have no place there.
	 */
	protected relocate(_doc: Virtual, _edits: TextEdit[]): TextEdit[] | undefined {
		return undefined;
	}
	/** An edit of the block's code with `newText` changed to fit it, such as its indentation. */
	protected adapt(_doc: Virtual, edit: TextEdit): string {
		return edit.newText;
	}
	/** A completion whose added import has no place in the block, changed to not need it. */
	protected withoutImport(_item: any, _edits: TextEdit[]): any {
		return undefined;
	}
	/**
	 * The contract member that a generated declaration stands for: `Props` or `Server`, and which
	 * name in the frontmatter it has.
	 */
	protected contractMember(
		_doc: Virtual,
		_range: Range,
	): { type: string; matches?: (name: string) => boolean } | undefined {
		return undefined;
	}
	/** Say once why a component has no virtual document. */
	protected warn(name: string, message: string) {
		if (!this.warned.has(name)) this.log(`${this.label} language server: ${message}`);
		this.warned.add(name);
		this.problem = message;
		return undefined;
	}
	/** Resolves when the server knows the project, where it diagnoses files before that. */
	protected async indexed(): Promise<void> {}
	/** A server notification other than diagnostics. */
	protected notification(_method: string, _params: any) {}

	constructor(
		protected config: LanguageServerOptions,
		protected rootUri: string | undefined,
		private diagnostics: (uri: string, version: number, items: any[]) => void,
		protected log: (message: string) => void,
	) {}
	protected send(method: string, params: any, id?: number) {
		const body = JSON.stringify({
			jsonrpc: '2.0',
			method,
			params,
			...(id === undefined ? {} : { id }),
		});
		this.child?.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
	}
	protected request(method: string, params: any, timeout = 10_000): Promise<any> {
		return new Promise((resolve) => {
			const id = ++this.sequence;
			const timer = setTimeout(() => {
				this.pending.delete(id);
				resolve(null);
			}, timeout);
			this.pending.set(id, { resolve, timer });
			this.send(method, params, id);
		});
	}
	start() {
		if (this.stopped)
			return Promise.reject(
				new Error(`${this.label} language server has stopped. Restart xph lsp to reconnect.`),
			);
		if (this.ready) return this.ready;
		this.child = spawn(this.config.command, this.config.args ?? this.defaultArgs, {
			shell: false,
			cwd: this.rootUri?.startsWith('file:') ? fileURLToPath(this.rootUri) : undefined,
		});
		this.child.stdin.on('error', () => {});
		this.child.stderr.on('data', (chunk) => this.log(chunk.toString()));
		this.child.on('error', (error) => {
			this.log(`${this.label} language server: ${error.message}`);
			this.dispose();
		});
		this.child.on('exit', () => this.dispose());
		this.child.stdout.on('data', (chunk: Buffer) => {
			this.buffer = Buffer.concat([this.buffer, chunk]);
			while (true) {
				const end = this.buffer.indexOf('\r\n\r\n');
				if (end < 0) return;
				const length = Number(
					/Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0, end).toString())?.[1],
				);
				if (!Number.isFinite(length)) {
					this.dispose();
					return;
				}
				if (this.buffer.length < end + 4 + length) return;
				const body = this.buffer.subarray(end + 4, end + 4 + length).toString();
				this.buffer = this.buffer.subarray(end + 4 + length);
				try {
					this.receive(JSON.parse(body));
				} catch (error) {
					this.log(String(error));
				}
			}
		});
		this.ready = this.request('initialize', {
			processId: process.pid,
			rootUri: this.rootUri ?? null,
			capabilities: {
				...this.capabilities(),
				// Servers ignore the settings they are sent unless they can ask for them.
				workspace: {
					...(this.capabilities().workspace as object | undefined),
					configuration: true,
				},
				textDocument: {
					...(this.capabilities().textDocument as object | undefined),
					synchronization: { dynamicRegistration: false },
					completion: {
						completionItem: {
							snippetSupport: true,
							documentationFormat: ['markdown', 'plaintext'],
							resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] },
						},
					},
					hover: { contentFormat: ['markdown', 'plaintext'] },
					codeAction: {
						codeActionLiteralSupport: { codeActionKind: { valueSet: CODE_ACTION_KINDS } },
						isPreferredSupport: true,
						disabledSupport: true,
						dataSupport: true,
						resolveSupport: { properties: ['edit'] },
					},
				},
			},
			initializationOptions: this.config.initializationOptions,
		}).then(async (result) => {
			if (!result) throw new Error(`${this.label} language server initialization failed.`);
			this.resolveItems = !!result.capabilities?.completionProvider?.resolveProvider;
			this.resolveActions = !!result.capabilities?.codeActionProvider?.resolveProvider;
			this.pull = !!result.capabilities?.diagnosticProvider;
			this.send('initialized', {});
			this.send('workspace/didChangeConfiguration', { settings: this.config.settings ?? {} });
			await this.initialized();
		});
		return this.ready;
	}
	private receive(message: any) {
		if (message.method && message.id !== undefined) {
			// The workspace changed, so every open document's diagnostics may have.
			if (message.method === 'workspace/diagnostic/refresh')
				for (const uri of this.documents.keys()) void this.pullDiagnostics(uri);
			const result =
				message.method === 'workspace/configuration'
					? message.params.items.map(
							(item: any) =>
								item.section
									?.split('.')
									.reduce((value: any, key: string) => value?.[key], this.config.settings) ?? null,
						)
					: null;
			const body = JSON.stringify({ jsonrpc: '2.0', id: message.id, result });
			this.child?.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
		} else if (message.id !== undefined) {
			const pending = this.pending.get(message.id);
			if (pending) {
				clearTimeout(pending.timer);
				pending.resolve(message.result ?? null);
				this.pending.delete(message.id);
			}
		} else if (message.method === 'textDocument/publishDiagnostics') {
			const { uri, version, diagnostics } = message.params;
			const doc = this.documents.get(uri);
			if (doc && (version === undefined || version === doc.revision))
				this.publishDiagnostics(doc, diagnostics);
		} else if (message.method) this.notification(message.method, message.params);
	}
	private publishDiagnostics(doc: Virtual, diagnostics: any[]) {
		doc.diagnostics = diagnostics;
		this.published = Date.now();
		this.diagnostics(doc.sourceUri, doc.version, this.mapDiagnostics(doc, diagnostics));
	}
	/**
	 * The diagnostics of components as they are on disk, by file. Every component with a server
	 * block gets an answer; the promise rejects when the server cannot give one.
	 */
	async diagnose(components: Map<string, CheckedComponent>): Promise<Map<string, any[]>> {
		await this.start();
		await this.indexed();
		const opened: [file: string, uri: string][] = [];
		for (const [file, { source, result, wanted }] of components) {
			if (!wanted) continue;
			const uri = pathToFileURL(file).href;
			this.problem = undefined;
			await this.sync(uri, source, 1, result);
			const target = this.virtuals.get(uri);
			if (!target) throw new Error(this.problem ?? `no generated code for ${file}.`);
			opened.push([file, target]);
		}
		const started = Date.now();
		const diagnostics = new Map<string, any[]>();
		for (const [file, target] of opened) {
			const doc = this.documents.get(target)!;
			if (this.pull) {
				let report: any;
				// A request is cancelled when the server's view of the project changes under it.
				for (let attempt = 0; !report && attempt < 10 && !this.stopped; attempt++) {
					if (attempt) await delay(500);
					const params = { textDocument: { uri: target } };
					report = await this.request('textDocument/diagnostic', params, DIAGNOSE_TIMEOUT);
				}
				if (report?.items) doc.diagnostics = report.items;
			} else
				// Servers publish quick results first, then better ones.
				while (
					!this.stopped &&
					Date.now() - started < DIAGNOSE_TIMEOUT &&
					(!doc.diagnostics || Date.now() - this.published < QUIET)
				)
					await delay(50);
			if (!doc.diagnostics || this.stopped) throw new Error(`no diagnostics for ${file}.`);
		}
		for (const [file, target] of opened) {
			const doc = this.documents.get(target)!;
			diagnostics.set(file, this.mapDiagnostics(doc, doc.diagnostics!));
		}
		return diagnostics;
	}
	/** Ask a pull-diagnostics server for a virtual document's diagnostics. */
	private async pullDiagnostics(uri: string) {
		const doc = this.documents.get(uri);
		if (!doc || !this.pull) return;
		const report = await this.request('textDocument/diagnostic', { textDocument: { uri } });
		// A newer version pulls its own; `unchanged` keeps what was published.
		if (this.documents.get(uri) === doc && report?.kind !== 'unchanged' && report?.items)
			this.publishDiagnostics(doc, report.items);
	}
	async sync(uri: string, source: string, version: number, result: CompileResult) {
		const revision = (this.revisions.get(uri) ?? 0) + 1;
		this.revisions.set(uri, revision);
		await this.start();
		if (this.stopped || this.revisions.get(uri) !== revision) return;
		const virtual = await this.virtualDocument(uri, source, result);
		if (this.stopped || this.revisions.get(uri) !== revision) return;
		const target = virtual?.uri;
		const opened = this.virtuals.get(uri);
		if (opened && opened !== target) this.closeVirtual(uri);
		if (!virtual || !target) return;
		const previous = this.documents.get(target);
		if (previous && previous.version > version) return;
		// Only verbatim spans can safely carry edits and positions.
		const mappings = virtual.mappings.filter(
			(m) =>
				source.slice(m.sourceStart, m.sourceEnd) ===
				virtual.code.slice(m.generatedStart, m.generatedEnd),
		);
		const related = this.syncCompanions(virtual.companions ?? new Map(), target);
		this.virtuals.set(uri, target);
		if (previous?.version === version && previous.code === virtual.code) {
			if (related) void this.pullDiagnostics(target);
			return;
		}
		const documentRevision = (previous?.revision ?? 0) + 1;
		this.documents.set(target, {
			sourceUri: uri,
			source,
			code: virtual.code,
			mappings,
			version,
			revision: documentRevision,
		});
		this.open(target, virtual.code, documentRevision);
		void this.pullDiagnostics(target);
	}
	/** Open a document in the server, or change it after its first revision. */
	private open(uri: string, text: string, version: number) {
		if (version === 1)
			this.send('textDocument/didOpen', {
				textDocument: { uri, version, languageId: this.languageId, text },
			});
		else
			this.send('textDocument/didChange', {
				textDocument: { uri, version },
				contentChanges: [{ text }],
			});
	}
	/** Give the server the generated files `target` needs; false when it had them. */
	private syncCompanions(files: Map<string, string>, target: string) {
		let changed = false;
		for (const uri of this.companions.keys())
			// The file on disk is current again, or is now a component's own document.
			if (!files.has(uri) || uri === target) {
				this.companions.delete(uri);
				this.send('textDocument/didClose', { textDocument: { uri } });
				changed = true;
			}
		for (const [uri, code] of files) {
			const known = this.companions.get(uri);
			if (uri === target || this.documents.has(uri) || known?.code === code) continue;
			const revision = (known?.revision ?? 0) + 1;
			this.companions.set(uri, { code, revision });
			this.open(uri, code, revision);
			changed = true;
		}
		return changed;
	}
	async format(
		uri: string,
		source: string,
		blocks: { code: string; contentStart: number }[],
		options: any,
	) {
		try {
			await this.start();
		} catch (error) {
			// The rest of the component can still be formatted.
			this.log(String(error));
			return [];
		}
		const edits: TextEdit[] = [];
		for (const block of blocks) {
			if (!block.code.trim()) continue;
			// Format each block independently so compiler wrapper indentation cannot leak into source.
			const formatted = await this.formatBlock(
				block.code,
				uri + `.format-${++this.sequence}`,
				options,
			);
			const edit = formattedBlock(source, block, formatted, options, (lines) =>
				this.literalLines(lines),
			);
			if (edit) edits.push(edit);
		}
		return edits;
	}
	/**
	 * Have the server format a whole file that only exists in the editor. It is next to the
	 * component, so the formatter finds the project's settings. Undefined when the server gives
	 * no edits. That can mean a syntax error or code that is already formatted, so a wrapper
	 * that needs an edit of its own, such as a double space, tells them apart.
	 */
	protected async formatFile(uri: string, code: string, options: any): Promise<string | undefined> {
		this.send('textDocument/didOpen', {
			textDocument: { uri, languageId: this.languageId, version: 1, text: code },
		});
		try {
			const response = await this.request('textDocument/formatting', {
				textDocument: { uri },
				options,
			});
			if (!response?.length) return undefined;
			return applyEdits(code, response);
		} finally {
			this.send('textDocument/didClose', { textDocument: { uri } });
		}
	}
	protected reindent(
		code: string,
		indentation: string,
		style: { width: number; unit: string; margin?: string },
	) {
		return reindent(code, indentation, style, (lines) => this.literalLines(lines));
	}
	/** Edits of a virtual document as edits of its component; undefined when one has no place there. */
	private mapEdits(doc: Virtual, edits: TextEdit[]): TextEdit[] | undefined {
		const inside: TextEdit[] = [];
		const outside: TextEdit[] = [];
		for (const { range, newText } of edits) {
			const mapped = this.mapRange(doc, range);
			if (mapped)
				inside.push({ range: mapped, newText: this.adapt(doc, { range: mapped, newText }) });
			else outside.push({ range, newText });
		}
		const moved = outside.length ? this.relocate(doc, outside) : [];
		return moved && [...inside, ...moved];
	}
	protected mapRange(doc: Virtual, range: Range): Range | null {
		const start = offset(doc.code, range.start),
			end = offset(doc.code, range.end);
		const mapping = doc.mappings.find((m) => start >= m.generatedStart && end <= m.generatedEnd);
		return mapping
			? {
					start: position(doc.source, mapping.sourceStart + start - mapping.generatedStart),
					end: position(doc.source, mapping.sourceStart + end - mapping.generatedStart),
				}
			: null;
	}
	/** The server's diagnostics in a range of a component, at their place there. */
	protected diagnosticsAt(uri: string, range: Range, version: number): any[] {
		const doc = this.documents.get(this.virtuals.get(uri) ?? '');
		if (!doc || doc.version !== version) return [];
		const start = offset(doc.source, range.start),
			end = offset(doc.source, range.end);
		return this.mapDiagnostics(doc, doc.diagnostics ?? []).filter(
			(item) =>
				offset(doc.source, item.range.end) >= start && offset(doc.source, item.range.start) <= end,
		);
	}
	private mapDiagnostics(doc: Virtual, diagnostics: any[]): any[] {
		return diagnostics.flatMap((item) => {
			const range = this.mapRange(doc, item.range);
			return range ? [{ ...item, range, source: this.languageId }] : [];
		});
	}
	async codeActions(uri: string, range: Range, context: any, version: number) {
		const target = this.virtuals.get(uri) ?? '',
			doc = this.documents.get(target);
		if (!doc || doc.version !== version) return [];
		const start = offset(doc.source, range.start),
			end = offset(doc.source, range.end);
		// Limit selection requests to one verbatim server block.
		const mapping = doc.mappings.find((m) => start >= m.sourceStart && end <= m.sourceEnd);
		const fixAll = wantsWholeBlock(context);
		if (!mapping && !fixAll) return [];
		const generatedRange = mapping
			? {
					start: position(doc.code, mapping.generatedStart + start - mapping.sourceStart),
					end: position(doc.code, mapping.generatedStart + end - mapping.sourceStart),
				}
			: { start: { line: 0, character: 0 }, end: position(doc.code, doc.code.length) };
		const diagnostics = (doc.diagnostics ?? []).filter((diagnostic) => {
			const mapped = this.mapRange(doc, diagnostic.range);
			return (
				mapped && offset(doc.source, mapped.end) >= start && offset(doc.source, mapped.start) <= end
			);
		});
		const response = await this.request('textDocument/codeAction', {
			textDocument: { uri: target },
			range: generatedRange,
			context: { diagnostics, only: context?.only, triggerKind: context?.triggerKind },
		});
		const actions = await Promise.all(
			(response ?? []).map(async (action: any) => {
				if (action.disabled) return;
				if (!action.edit && action.data !== undefined && this.resolveActions)
					action = await this.request('codeAction/resolve', action);
				// Commands run in the server, whose changes to generated code would be lost.
				if (!action?.edit || action.command) return;
				const changes = documentEdits(action.edit, target, doc.revision);
				const edits = changes && this.mapEdits(doc, changes);
				if (!edits?.length) return;
				return {
					title: action.title,
					kind: action.kind,
					isPreferred: action.isPreferred,
					diagnostics: action.diagnostics?.flatMap((diagnostic: any) => {
						const mapped = this.mapRange(doc, diagnostic.range);
						return mapped ? [{ ...diagnostic, range: mapped, source: this.languageId }] : [];
					}),
					edit: { documentChanges: [{ textDocument: { uri, version }, edits }] },
				};
			}),
		);
		return this.documents.get(target) === doc ? actions.filter((action) => !!action) : [];
	}
	async query(method: string, uri: string, point: Point, version: number) {
		const target = this.virtuals.get(uri) ?? '',
			doc = this.documents.get(target);
		if (!doc || doc.version !== version) return null;
		const sourceOffset = offset(doc.source, point);
		const mapping = doc.mappings.find(
			(m) => sourceOffset >= m.sourceStart && sourceOffset <= m.sourceEnd,
		);
		if (!mapping) return null;
		const response = await this.request(method, {
			textDocument: { uri: target },
			position: position(doc.code, mapping.generatedStart + sourceOffset - mapping.sourceStart),
		});
		if (this.documents.get(target) !== doc || !response) return null;
		if (method === 'textDocument/hover') {
			const range = response.range && this.mapRange(doc, response.range);
			return { ...response, range: range ?? undefined };
		}
		if (method === 'textDocument/definition') {
			const locations = (Array.isArray(response) ? response : [response]).flatMap(
				(location: any) => {
					const locationUri = location.uri ?? location.targetUri;
					const virtual = this.documents.get(locationUri);
					if (!virtual) return [location];
					const target = location.range ?? location.targetSelectionRange;
					const member = this.contractMember(virtual, target);
					const span = member && contractSpan(virtual.source, member.type, member.matches);
					const range = span
						? sourceEdit(virtual.source, span.start, span.end, '').range
						: this.mapRange(virtual, target);
					if (range) return [{ uri: virtual.sourceUri, range }];
					return this.generatedLocation(virtual, target)
						? [{ uri: locationUri, range: target }]
						: [];
				},
			);
			return locations.length ? locations : null;
		}
		const completion = {
			id: ++this.sequence,
			doc,
			items: Array.isArray(response) ? response : response.items,
		};
		this.completion = completion;
		const items = completion.items.flatMap((item: any, index: number) => {
			const mapped = this.mapCompletion(doc, item);
			if (!mapped) return [];
			const data = this.resolveItems ? { uri, completion: completion.id, index } : undefined;
			return [{ ...mapped, data }];
		});
		return { isIncomplete: response.isIncomplete ?? false, items };
	}
	/** A completion item of a virtual document in its component; undefined when it cannot apply there. */
	private mapCompletion(doc: Virtual, item: any): any {
		const mapEdit = (edit: any) => {
			if (edit.range) {
				const range = this.mapRange(doc, edit.range);
				return range ? { ...edit, range } : null;
			}
			const insert = this.mapRange(doc, edit.insert),
				replace = this.mapRange(doc, edit.replace);
			return insert && replace ? { ...edit, insert, replace } : null;
		};
		const textEdit = item.textEdit && mapEdit(item.textEdit);
		if (item.textEdit && !textEdit) return;
		const mapped = { ...item, textEdit, command: undefined };
		if (!item.additionalTextEdits?.length) return mapped;
		const additionalTextEdits = this.mapEdits(doc, item.additionalTextEdits);
		if (additionalTextEdits) return { ...mapped, additionalTextEdits };
		return this.withoutImport(
			{ ...mapped, additionalTextEdits: undefined },
			item.additionalTextEdits,
		);
	}
	async resolve(item: any) {
		const { completion, index } = item.data ?? {};
		const known = this.completion;
		const original = known?.id === completion ? known?.items[index] : undefined;
		if (!known || !original || this.stopped) return item;
		const resolved = await this.request('completionItem/resolve', original);
		const mapped = resolved && this.mapCompletion(known.doc, resolved);
		return mapped ? { ...mapped, data: item.data } : item;
	}
	/** Re-index files changed on disk, such as generated code. */
	filesChanged(changes: { uri: string; type: number }[]) {
		changes = changes.filter((change) => this.watches(change.uri));
		if (this.child && changes.length)
			// A failed start is reported where `ready` is awaited; don't reject unhandled here.
			this.ready?.then(
				() => this.send('workspace/didChangeWatchedFiles', { changes }),
				() => {},
			);
	}
	close(uri: string) {
		this.revisions.set(uri, (this.revisions.get(uri) ?? 0) + 1);
		this.closeVirtual(uri);
	}
	private closeVirtual(uri: string) {
		const target = this.virtuals.get(uri);
		this.virtuals.delete(uri);
		if (target && this.documents.delete(target))
			this.send('textDocument/didClose', { textDocument: { uri: target } });
	}
	dispose() {
		this.stopped = true;
		const child = this.child;
		this.child = undefined;
		child?.kill();
		for (const pending of this.pending.values()) {
			clearTimeout(pending.timer);
			pending.resolve(null);
		}
		this.pending.clear();
		this.documents.clear();
		this.companions.clear();
		this.virtuals.clear();
	}
}

/** The edits of a workspace edit, when it only changes version `version` of one document. */
function documentEdits(edit: any, uri: string, version: number): TextEdit[] | undefined {
	const edits: TextEdit[] = [];
	const add = (editUri: string, changes: any[], editVersion?: number | null) => {
		if (editUri !== uri || (editVersion != null && editVersion !== version)) return false;
		if (changes.some((change) => change.annotationId)) return false;
		edits.push(...changes);
		return true;
	};
	for (const [editUri, changes] of Object.entries(edit.changes ?? {}))
		if (!add(editUri, changes as any[])) return;
	for (const change of edit.documentChanges ?? [])
		if (
			!change.textDocument ||
			!add(change.textDocument.uri, change.edits, change.textDocument.version)
		)
			return;
	return edits;
}
