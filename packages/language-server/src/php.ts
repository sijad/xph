import { setTimeout as delay } from 'node:timers/promises';
import type { CompileResult } from 'xph';
import type { Point, Range, TextEdit } from './edits.js';
import { ProxyClient, type VirtualDocument } from './proxy.js';

/** A PHP language server, such as Intelephense: it sees each component as its compiled PHP. */
export class PHPClient extends ProxyClient {
	protected readonly label = 'PHP';
	protected readonly languageId = 'php';
	protected async virtualDocument(
		uri: string,
		_source: string,
		result: CompileResult,
	): Promise<VirtualDocument> {
		return { uri: uri + '.php', code: result.php ?? '', mappings: result.mappings };
	}
	protected watches(uri: string) {
		return uri.endsWith('.php');
	}
	protected async formatBlock(code: string, file: string, options: any) {
		const formatted = await this.formatFile(file + '.php', '<?php\n' + code, options);
		return formatted?.startsWith('<?php') ? formatted.slice(5) : undefined;
	}
	private indexing = false;
	private indexingStarted?: () => void;
	/** Resolves when the server starts indexing, or after the time in which Intelephense would. */
	private readonly started = new Promise<void>((resolve) => (this.indexingStarted = resolve));
	protected override async initialized() {
		setTimeout(() => this.indexingStarted?.(), 500).unref();
	}
	protected override notification(method: string) {
		if (method === 'indexingStarted') {
			this.indexing = true;
			this.indexingStarted?.();
		}
		if (method === 'indexingEnded') this.indexing = false;
	}
	/** Intelephense reports classes it has not indexed yet as undefined. */
	protected override async indexed() {
		await this.started;
		for (let waited = 0; this.indexing && waited < 120_000; waited += 100) await delay(100);
	}
	/**
	 * Intelephense keeps its answer at a position, so one from before the project is indexed
	 * would stay empty.
	 */
	override async query(method: string, uri: string, point: Point, version: number) {
		if (method === 'textDocument/completion') {
			await this.started;
			if (this.indexing) return { isIncomplete: true, items: [] };
		}
		return super.query(method, uri, point, version);
	}
	/** A block runs inside a function, where PHP allows no `use`: name the class in full instead. */
	protected override withoutImport(item: any, edits: TextEdit[]) {
		const added = edits.map(({ newText }) => newText.trim()).filter(Boolean);
		const use = /^(?:<\?php\s+)?use\s+(?:function\s+|const\s+)?\\?([\w\\]+)\s*;$/.exec(
			added[0] ?? '',
		);
		if (!use || added.length > 1) return undefined;
		const name = use[1].split('\\').at(-1)!;
		const text: string = item.textEdit?.newText ?? item.insertText ?? item.label;
		if (!text.startsWith(name)) return undefined;
		// `\\` is a backslash in a snippet.
		const separator = item.insertTextFormat === 2 ? '\\\\' : '\\';
		const newText = separator + use[1].split('\\').join(separator) + text.slice(name.length);
		return item.textEdit
			? { ...item, textEdit: { ...item.textEdit, newText } }
			: { ...item, insertText: newText };
	}
	/**
	 * Beside the server's own actions, which Intelephense only has with a licence: name an
	 * undefined class or function in full.
	 */
	override async codeActions(uri: string, range: Range, context: any, version: number) {
		const actions = await super.codeActions(uri, range, context, version);
		const only: string[] | undefined = context?.only;
		if (only && !only.some((kind) => kind === '' || kind === 'quickfix')) return actions;
		for (const diagnostic of this.diagnosticsAt(uri, range, version)) {
			const name = /^Undefined (?:type|function|constant) '([^'\\]+)'/.exec(
				diagnostic.message,
			)?.[1];
			if (!name) continue;
			const completion: any = await this.query(
				'textDocument/completion',
				uri,
				diagnostic.range.end,
				version,
			);
			const full = new Set<string>(
				(completion?.items ?? [])
					.filter((item: any) => item.label.replace(/\(.*$/, '') === name)
					.map((item: any) => /^(?:\\\w+)+/.exec(item.textEdit?.newText ?? '')?.[0]),
			);
			for (const newText of full)
				if (newText?.endsWith('\\' + name))
					actions.push({
						title: `Use ${newText}`,
						kind: 'quickfix',
						isPreferred: full.size === 1,
						diagnostics: [diagnostic],
						edit: {
							documentChanges: [
								{
									textDocument: { uri, version },
									edits: [{ range: diagnostic.range, newText }],
								},
							],
						},
					});
		}
		return actions;
	}
	protected literalLines(lines: string[]) {
		return phpLiteralLines(lines);
	}
}

function phpLiteralLines(lines: string[]) {
	const literal = new Set<number>();
	let quote = '';
	let comment = false;
	let heredoc = '';
	for (let line = 0; line < lines.length; line++) {
		const text = lines[line];
		if (quote || heredoc) literal.add(line);
		if (heredoc) {
			const end = new RegExp('^[ \\t]*' + heredoc + '(?=[; ,)\\r\\n]|$)').exec(text);
			if (!end) continue;
			heredoc = '';
		}
		for (let i = 0; i < text.length; i++) {
			if (quote) {
				if (text[i] === '\\') i++;
				else if (text[i] === quote) quote = '';
			} else if (comment) {
				if (text.startsWith('*/', i)) {
					comment = false;
					i++;
				}
			} else if (text.startsWith('//', i) || (text[i] === '#' && text[i + 1] !== '[')) {
				break;
			} else if (text.startsWith('/*', i)) {
				comment = true;
				i++;
			} else if (text[i] === '"' || text[i] === "'" || text[i] === '`') {
				quote = text[i];
			} else if (text.startsWith('<<<', i)) {
				const match = /^<<<[ \t]*['"]?([a-zA-Z_]\w*)['"]?[ \t]*$/.exec(text.slice(i));
				if (match) {
					heredoc = match[1];
					break;
				}
			}
		}
	}
	return literal;
}
