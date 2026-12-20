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

/** The indentation of the first line with code. */
export const indentationOf = (code: string) => /^(?:[ \t]*\r?\n)*([ \t]*)/.exec(code)![1];

/** One level of indentation in LSP formatting options. */
export const indentationUnit = (options: { tabSize: number; insertSpaces: boolean }) =>
	options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';

/** Write each level, a tab or `width` spaces, as `unit`. Spaces short of a level align code. */
function convertIndentation(space: string, width: number, unit: string) {
	let levels = 0;
	let rest = 0;
	for (const c of space) {
		if (c === '\t' || ++rest === width) {
			levels++;
			rest = 0;
		}
	}
	return unit.repeat(levels) + ' '.repeat(rest);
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
		const edits: { range: Range; newText: string }[] = [];
		const eol = source.includes('\r\n') ? '\r\n' : '\n';
		for (const block of blocks) {
			if (!block.code.trim()) continue;
			// Format each block independently so compiler wrapper indentation cannot leak into source.
			const formatted = await this.formatBlock(
				block.code,
				uri + `.format-${++this.sequence}`,
				options,
			);
			const body = formatted?.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
			if (!body) continue;
			const leading = /^[ \t]*\r?\n/.exec(block.code)?.[0] ?? /^[ \t]*/.exec(block.code)?.[0] ?? '';
			const trailing =
				/\r?\n[ \t]*$/.exec(block.code)?.[0] ?? /[ \t]*$/.exec(block.code)?.[0] ?? '';
			// Restore the embedding margin after external formatting.
			const style = { width: options.tabSize, unit: indentationUnit(options) };
			const margin = indentationOf(block.code);
			const indentation = convertIndentation(margin, style.width, style.unit);
			const embedded = this.reindent(body, indentation, style);
			const content = leading.includes('\n') ? embedded : embedded.slice(indentation.length);
			const newText = leading + content.replace(/\r?\n/g, eol) + trailing;
			if (newText !== block.code)
				edits.push({
					range: {
						start: position(source, block.contentStart),
						end: position(source, block.contentStart + block.code.length),
					},
					newText,
				});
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
			// Last edit first; edits at the same position apply in the order given.
			const changes = (response as any[])
				.map((edit, index) => ({
					start: offset(code, edit.range.start),
					end: offset(code, edit.range.end),
					text: edit.newText,
					index,
				}))
				.sort((a, b) => b.start - a.start || b.index - a.index);
			let formatted = code,
				boundary = code.length;
			for (const change of changes) {
				if (change.start < 0 || change.end < change.start || change.end > boundary)
					return undefined;
				formatted = formatted.slice(0, change.start) + change.text + formatted.slice(change.end);
				boundary = change.start;
			}
			return formatted;
		} finally {
			this.send('textDocument/didClose', { textDocument: { uri } });
		}
	}
	/**
	 * Replace the code's margin, its first line's indentation, and write each level inside it as
	 * `unit`. `width` is how many spaces are a level now. Literal contents are never reindented.
	 */
	protected reindent(
		code: string,
		indentation: string,
		{ width, unit, margin = indentationOf(code) }: { width: number; unit: string; margin?: string },
	) {
		const lines = code.split(/\r?\n/);
		const literal = this.literalLines(lines);
		return lines
			.map((line, i) => {
				if (literal.has(i) || !line.trim()) return line;
				const space = /^[ \t]*/.exec(line)![0];
				const inner = space.startsWith(margin)
					? convertIndentation(space.slice(margin.length), width, unit)
					: convertIndentation(space, width, unit).slice(
							convertIndentation(margin, width, unit).length,
						);
				return indentation + inner + line.slice(space.length);
			})
			.join('\n');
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
