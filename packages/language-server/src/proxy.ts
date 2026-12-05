import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
	position,
	offsetAt as offset,
	type CompileResult,
	type LanguageServerOptions,
	type Mapping,
} from 'xph';
import type { ServerLanguageClient } from './server-language.js';

export type Point = { line: number; character: number };
export type Range = { start: Point; end: Point };
type Virtual = {
	sourceUri: string;
	source: string;
	code: string;
	mappings: Mapping[];
	version: number;
	diagnostics?: any[];
};
/** The generated code that holds a component's server block, as the proxied server sees it. */
export interface VirtualDocument {
	uri: string;
	code: string;
	/** Verbatim spans: source and generated text are equal, so positions map one to one. */
	mappings: Mapping[];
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
	private stopped = false;
	private resolveActions = false;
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
	abstract format(
		uri: string,
		source: string,
		blocks: { code: string; contentStart: number }[],
		options: any,
	): Promise<{ range: Range; newText: string }[]>;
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
	protected request(method: string, params: any): Promise<any> {
		return new Promise((resolve) => {
			const id = ++this.sequence;
			const timer = setTimeout(() => {
				this.pending.delete(id);
				resolve(null);
			}, 10000);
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
				textDocument: {
					...(this.capabilities().textDocument as object | undefined),
					synchronization: { dynamicRegistration: false },
					completion: { completionItem: { snippetSupport: true } },
					codeAction: {
						codeActionLiteralSupport: {
							codeActionKind: { valueSet: ['quickfix', 'source.fixAll'] },
						},
						resolveSupport: { properties: ['edit'] },
					},
				},
			},
			initializationOptions: this.config.initializationOptions,
		}).then(async (result) => {
			if (!result) throw new Error(`${this.label} language server initialization failed.`);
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
			if (doc && (version === undefined || version === doc.version))
				this.publishDiagnostics(doc, diagnostics);
		} else if (message.method) this.notification(message.method, message.params);
	}
	private publishDiagnostics(doc: Virtual, diagnostics: any[]) {
		doc.diagnostics = diagnostics;
		const items = diagnostics.flatMap((item: any) => {
			const range = this.mapRange(doc, item.range);
			return range ? [{ ...item, range, source: this.languageId }] : [];
		});
		this.diagnostics(doc.sourceUri, doc.version, items);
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
		if (previous && previous.version >= version) return;
		// Only verbatim spans can safely carry edits and positions.
		const mappings = virtual.mappings.filter(
			(m) =>
				source.slice(m.sourceStart, m.sourceEnd) ===
				virtual.code.slice(m.generatedStart, m.generatedEnd),
		);
		this.virtuals.set(uri, target);
		this.documents.set(target, { sourceUri: uri, source, code: virtual.code, mappings, version });
		this.send(
			previous ? 'textDocument/didChange' : 'textDocument/didOpen',
			previous
				? { textDocument: { uri: target, version }, contentChanges: [{ text: virtual.code }] }
				: {
						textDocument: { uri: target, version, languageId: this.languageId, text: virtual.code },
					},
		);
		void this.pullDiagnostics(target);
	}
	private mapRange(doc: Virtual, range: Range): Range | null {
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
	async codeActions(uri: string, range: Range, context: any, version: number) {
		const target = this.virtuals.get(uri) ?? '',
			doc = this.documents.get(target);
		if (!doc || doc.version !== version) return [];
		const start = offset(doc.source, range.start),
			end = offset(doc.source, range.end);
		// Limit selection requests to one verbatim server block.
		const mapping = doc.mappings.find((m) => start >= m.sourceStart && end <= m.sourceEnd);
		const fixAll = context?.only?.some(
			(kind: string) =>
				kind === 'source' || kind === 'source.fixAll' || kind.startsWith('source.fixAll.'),
		);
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
		const actions = [];
		for (let action of response ?? []) {
			if (this.documents.get(target) !== doc) return [];
			if (!action.edit && action.data !== undefined && this.resolveActions) {
				action = await this.request('codeAction/resolve', action);
			}
			if (!action?.edit || action.command || action.disabled) continue;
			const edits: any[] = [];
			let valid = true;
			const add = (editUri: string, changes: any[], editVersion?: number | null) => {
				if (editUri !== target || (editVersion != null && editVersion !== version)) {
					valid = false;
					return;
				}
				for (const edit of changes) {
					const mapped = this.mapRange(doc, edit.range);
					if (!mapped || edit.annotationId) {
						valid = false;
						return;
					}
					edits.push({ range: mapped, newText: edit.newText });
				}
			};
			for (const [editUri, changes] of Object.entries(action.edit.changes ?? {}))
				add(editUri, changes as any[]);
			for (const change of action.edit.documentChanges ?? []) {
				if (!change.textDocument) {
					valid = false;
					break;
				}
				add(change.textDocument.uri, change.edits, change.textDocument.version);
			}
			if (!valid || !edits.length) continue;
			actions.push({
				title: action.title,
				kind: action.kind,
				isPreferred: action.isPreferred,
				diagnostics: action.diagnostics?.flatMap((diagnostic: any) => {
					const mapped = this.mapRange(doc, diagnostic.range);
					return mapped ? [{ ...diagnostic, range: mapped, source: this.languageId }] : [];
				}),
				edit: { documentChanges: [{ textDocument: { uri, version }, edits }] },
			});
		}
		return this.documents.get(target) === doc ? actions : [];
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
					const range = this.mapRange(virtual, target);
					if (range) return [{ uri: virtual.sourceUri, range }];
					return this.generatedLocation(virtual, target)
						? [{ uri: locationUri, range: target }]
						: [];
				},
			);
			return locations.length ? locations : null;
		}
		const items = (Array.isArray(response) ? response : response.items).flatMap((item: any) => {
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
			const additionalTextEdits = item.additionalTextEdits?.map(mapEdit);
			if ((item.textEdit && !textEdit) || additionalTextEdits?.some((edit: any) => !edit))
				return [];
			return [{ ...item, textEdit, additionalTextEdits, command: undefined, data: undefined }];
		});
		return { isIncomplete: response.isIncomplete ?? false, items };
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
		this.virtuals.clear();
	}
}
