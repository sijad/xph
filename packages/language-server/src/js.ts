import { readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
	extractServerScript,
	offsetAt,
	position,
	serverModuleOf,
	serverOptions,
	targetOf,
	ts,
	type CompileResult,
	type Mapping,
	type ServerModule,
} from 'xph';
import {
	applyEdits,
	deletion,
	formattedBlock,
	insertImports,
	sourceEdit,
	wantsWholeBlock,
	type Point,
	type Range,
	type TextEdit,
} from './edits.js';
import { formatScript } from './format.js';
import type { ServerLanguageClient } from './server-language.js';
import { spanOf, TypeScriptServer } from './typescript.js';

interface Document {
	uri: string;
	source: string;
	version: number;
	module: ServerModule;
	block: { code: string; contentStart: number };
	/** Where the frontmatter's types are in the component. */
	typeMappings: Mapping[];
}

/** How many of the project's files auto-imports can come from, besides those already in use. */
const PROJECT_FILES = 2000;

/** Only import declarations, each on lines of its own. */
const IMPORTS =
	/^(?:\s*import\s[^;]*?(?:from\s*)?(?:"[^"\n]*"|'[^'\n]*')[^\S\n]*;?[^\S\n]*(?:\n|$))+\s*$/;

/** The name that an error about an unknown one suggests. */
const SPELLING = /Did you mean '([\w$]+)'\?/;

/** Directories whose files are not the project's own. */
const EXCLUDED = /^(?:node_modules|dist|vendor|\..*)$/;

/**
 * TypeScript's language server for the server blocks of the JavaScript target. It sees the modules
 * that `xph check` type-checks, whose diagnostics come with the component's own.
 */
export class JsClient implements ServerLanguageClient {
	private documents = new Map<string, Document>();
	/** The project's own TypeScript and JavaScript files, which auto-imports can come from. */
	private files?: string[];
	private typescript: TypeScriptServer;
	/** The items of the last completion, as the server gave them. */
	private completion?: { id: number; doc: Document; items: any[] };
	private completions = 0;

	constructor(
		private root: string,
		log: (message: string) => void,
	) {
		this.typescript = new TypeScriptServer({}, log);
	}

	async start() {}

	async sync(uri: string, source: string, version: number, result: CompileResult) {
		const module = uri.startsWith('file:')
			? serverModuleOf(fileURLToPath(uri), source, result)
			: undefined;
		const block = extractServerScript(source, targetOf('js').serverBlock).blocks[0];
		if (module && block) {
			const previous = this.documents.get(uri);
			if (previous && previous.module.file !== module.file) this.close(uri);
			this.documents.set(uri, {
				uri,
				source,
				version,
				module,
				block,
				typeMappings: result.virtual.mappings,
			});
		} else this.close(uri);
	}

	/** With the project's Prettier, or else TypeScript's own formatter. */
	async format(
		uri: string,
		source: string,
		blocks: { code: string; contentStart: number }[],
		options: any,
	) {
		const edits: TextEdit[] = [];
		for (const block of blocks) {
			if (!block.code.trim()) continue;
			const formatted =
				(await formatScript(block.code, fileURLToPath(uri), options)) ??
				(await this.formatBlock(block.code, fileURLToPath(uri) + '.format.ts', options));
			const edit = formattedBlock(source, block, formatted, options, (lines) =>
				scriptLiteralLines(lines.join('\n')),
			);
			if (edit) edits.push(edit);
		}
		return edits;
	}

	/** TypeScript's quick fixes and import cleanup, when they only edit the block. */
	async codeActions(uri: string, range: Range, context: any, version: number) {
		const doc = this.documents.get(uri);
		if (!doc || doc.version !== version) return [];
		const wants = (kind: string) =>
			context?.only
				? context.only.some((only: string) => !only || kind === only || kind.startsWith(only + '.'))
				: !kind.startsWith('source.');
		const actions = new Map<string, unknown>();
		const add = (title: string, kind: string, edits: TextEdit[] | undefined, extra = {}) => {
			if (edits?.length)
				actions.set(JSON.stringify([title, edits]), {
					title,
					kind,
					...extra,
					edit: { documentChanges: [{ textDocument: { uri, version }, edits }] },
				});
		};
		const start = offsetAt(doc.source, range.start),
			end = offsetAt(doc.source, range.end);
		if (wants('quickfix')) await this.quickFixes(doc, start, end, add);
		if (wants('source.fixAll')) {
			await this.focus(doc);
			const { file, code } = doc.module;
			for (const { edits } of await this.actions(file, code, 'source.fixAll'))
				add('Fix all fixable problems', 'source.fixAll', this.blockEdits(doc, edits));
		}
		if (wants('source.organizeImports'))
			add('Organize imports', 'source.organizeImports', await this.organizeImports(doc));
		// The component changed meanwhile.
		if (this.documents.get(uri) !== doc) return [];
		return wantsWholeBlock(context) || this.inBlock(doc, start, end) ? [...actions.values()] : [];
	}

	private inBlock({ block }: Document, start: number, end: number) {
		return start >= block.contentStart && end <= block.contentStart + block.code.length;
	}

	/** The server's code actions for a file, with the edits of those that only change it. */
	private async actions(
		file: string,
		code: string,
		kind: string,
		diagnostics: { range: Range }[] = [],
	): Promise<{ title: string; edits: TextEdit[] }[]> {
		const whole = { start: position(code, 0), end: position(code, code.length) };
		const found = await this.typescript.request('textDocument/codeAction', file, {
			range: diagnostics[0]?.range ?? whole,
			context: { diagnostics, only: [kind] },
		});
		const uri = pathToFileURL(file).href;
		const actions = await Promise.all(
			(found ?? []).map(async (action: any) => {
				if (!action.edit && action.data !== undefined)
					action = await this.typescript.resolve('codeAction/resolve', action);
				if (!action?.edit || action.command || action.disabled) return [];
				const changes: [string, TextEdit[]][] = [
					...Object.entries<TextEdit[]>(action.edit.changes ?? {}),
					...(action.edit.documentChanges ?? []).map((change: any) => [
						change.textDocument?.uri,
						change.edits,
					]),
				];
				if (changes.some(([changed]) => changed !== uri)) return [];
				return [{ title: action.title, edits: changes.flatMap(([, edits]) => edits) }];
			}),
		);
		return actions.flat();
	}

	private async quickFixes(
		doc: Document,
		start: number,
		end: number,
		add: (title: string, kind: string, edits: TextEdit[] | undefined) => void,
	) {
		const { file, code } = doc.module;
		await this.focus(doc);
		const report = await this.typescript.request('textDocument/diagnostic', file);
		for (const diagnostic of report?.items ?? []) {
			const spelling = SPELLING.exec(diagnostic.message)?.[1];
			const span = spanOf(code, diagnostic.range);
			const at = this.toSource(doc, span.start, span.length);
			if (at === undefined || at > end || at + span.length < start) continue;
			// TypeScript's language server has no fix for these.
			if (spelling && /^[\w$]+$/.test(code.slice(span.start, span.start + span.length)))
				add(`Change spelling to '${spelling}'`, 'quickfix', [
					sourceEdit(doc.source, at, at + span.length, spelling),
				]);
			for (const { title, edits } of await this.actions(file, code, 'quickfix', [diagnostic]))
				add(title, 'quickfix', this.blockEdits(doc, edits));
		}
	}

	/**
	 * Sort the block's imports and remove unused ones. This looks at the imports without those that
	 * the module has for the frontmatter's types, which TypeScript would merge and remove too.
	 */
	private async organizeImports(doc: Document): Promise<TextEdit[] | undefined> {
		const { block } = doc;
		const { mappings, file } = doc.module;
		const last = mappings.at(-2);
		if (!last) return;
		const head = block.code.slice(0, last.sourceEnd - block.contentStart);
		const body = mappings.at(-1)!;
		const code = `${head}\nexport async function server(props: any) {${doc.module.code.slice(body.generatedStart, body.generatedEnd)}\n}\n`;
		const alone = file.replace(/\.server\.ts$/, '.imports.ts');
		await this.focus(doc, new Map([[alone, code]]));
		const [action] = await this.actions(alone, code, 'source.organizeImports');
		this.typescript.forget(alone);
		const edits = (action?.edits ?? []).map(({ range, newText }) => ({
			span: spanOf(code, range),
			newText,
		}));
		if (edits.some(({ span }) => span.start > head.length)) return;
		const result = edits.map(({ span, newText }) => {
			const start = block.contentStart + span.start;
			const removed = head.slice(span.start, span.start + span.length).trimEnd();
			return newText.trim()
				? sourceEdit(doc.source, start, start + removed.length, newText.trimEnd())
				: deletion(doc.source, start, start + removed.length);
		});
		// TypeScript describes sorted imports as an edit too.
		return result.some(
			({ range, newText }) =>
				doc.source.slice(offsetAt(doc.source, range.start), offsetAt(doc.source, range.end)) !==
				newText,
		)
			? result
			: undefined;
	}

	/** A span of the module in the component, when it is the same text there. */
	private toSource({ module, source }: Document, from: number, length: number) {
		const span = module.mappings.find(
			(m) => from >= m.generatedStart && from + length <= m.generatedEnd,
		);
		if (!span) return undefined;
		const at = span.sourceStart + from - span.generatedStart;
		// An import is blank space in the function's body.
		return source.slice(at, at + length) === module.code.slice(from, from + length)
			? at
			: undefined;
	}

	/** A position of the block in the module. */
	private toGenerated({ module }: Document, offset: number) {
		// An import's span is also blank space in the function's body; the import comes first.
		const mapping = module.mappings.find((m) => offset >= m.sourceStart && offset <= m.sourceEnd);
		return mapping && mapping.generatedStart + offset - mapping.sourceStart;
	}

	/**
	 * Changes of the module as edits of the block; undefined when they reach outside it. An import
	 * added beside those of the module goes after the block's own.
	 */
	private blockEdits(doc: Document, changes: TextEdit[]): TextEdit[] | undefined {
		const edits: TextEdit[] = [];
		for (const { range, newText } of changes) {
			const { start, length } = spanOf(doc.module.code, range);
			if (newText.includes('__xph_')) return;
			const at = this.toSource(doc, start, length);
			if (!length && IMPORTS.test(newText)) {
				const { mappings } = doc.module;
				edits.push(
					insertImports(
						doc.source,
						doc.block,
						newText.trim().split(/\r?\n/),
						mappings.length > 1 ? mappings.at(-2)!.sourceEnd - doc.block.contentStart : undefined,
					),
				);
			} else if (at === undefined) return;
			else edits.push(sourceEdit(doc.source, at, at + length, newText));
		}
		return edits;
	}

	/** How to write code in a block: like the rest of it. */
	private settings({ block }: Document) {
		const indent = /\n([ \t]+)\S/.exec(block.code)?.[1] ?? '\t';
		const size = indent.includes('\t') ? 4 : Math.min(indent.length, 4);
		return {
			editor: { tabSize: size, insertSpaces: !indent.includes('\t') },
			typescript: {
				preferences: {
					// The module's own imports have double quotes, whatever the block's have.
					quoteStyle:
						/'[^'"\n]*'/.test(block.code) || !block.code.includes('"') ? 'single' : 'double',
				},
			},
		};
	}

	/** The files of the project's tsconfig.json, or those in its directory. */
	private projectFiles(): string[] {
		const config = ts.findConfig(this.root);
		if (config) {
			const { fileNames } = ts.api().parseConfigFile(config);
			return fileNames.length > PROJECT_FILES ? [] : [...fileNames];
		}
		const files: string[] = [];
		const directories = [this.root];
		for (let directory; (directory = directories.pop());) {
			let entries;
			try {
				entries = readdirSync(directory, { withFileTypes: true });
			} catch {
				continue;
			}
			for (const entry of entries) {
				if (EXCLUDED.test(entry.name)) continue;
				const path = resolve(directory, entry.name);
				if (entry.isDirectory()) directories.push(path);
				else if (/\.m?[jt]s$/.test(entry.name)) files.push(ts.typescriptName(path));
			}
			if (files.length > PROJECT_FILES) return [];
		}
		return files;
	}

	/** Have the server know a component's module as it is now. */
	private async focus(doc: Document, others = new Map<string, string>()) {
		const { file, code, types } = doc.module;
		const files = (this.files ??= this.projectFiles());
		this.typescript.configure(this.settings(doc));
		this.typescript.refresh(files);
		await this.typescript.use(
			new Map([[types.file, types.code], [file, code], ...others]),
			serverOptions(dirname(file)),
			files,
		);
	}

	async query(method: string, uri: string, point: Point, version: number): Promise<unknown> {
		const doc = this.documents.get(uri);
		if (!doc || doc.version !== version) return null;
		const { file, types, mappings, code } = doc.module;
		const at = this.toGenerated(doc, offsetAt(doc.source, point));
		if (at === undefined) return null;
		await this.focus(doc);
		const response = await this.typescript.request(method, file, { position: position(code, at) });
		if (!response || this.documents.get(uri) !== doc) return null;
		if (method === 'textDocument/completion') {
			const typed = /[\w$]*$/.exec(code.slice(0, at))![0].toLowerCase();
			const found: any[] = response.items ?? response;
			const completion = { id: ++this.completions, doc, items: found };
			this.completion = completion;
			let imports = false;
			const items = found.flatMap((item, index) => {
				if (item.label.startsWith('__xph_')) return [];
				if (item.data?.autoImport) {
					imports = true;
					// There are thousands, so they follow what is typed.
					if (!typed || !item.label.toLowerCase().startsWith(typed)) return [];
				}
				const mapped = this.mapCompletion(doc, item);
				return mapped ? [{ ...mapped, data: { uri, completion: completion.id, index } }] : [];
			});
			return { isIncomplete: imports || !!response.isIncomplete, items };
		}
		if (method === 'textDocument/hover') {
			const { contents, range } = response;
			const span = range && spanOf(code, range);
			const from = span && this.toSource(doc, span.start, span.length);
			return {
				contents: { ...contents, value: contents.value.replaceAll('__xph_', '') },
				range:
					from === undefined
						? undefined
						: sourceEdit(doc.source, from, from + span.length, '').range,
			};
		}
		if (method === 'textDocument/definition') {
			const locations = [response].flat().flatMap((definition: any) => {
				const own = definition.uri === pathToFileURL(file).href;
				if (!own && definition.uri !== pathToFileURL(types.file).href)
					return [{ uri: definition.uri, range: definition.range }];
				const { start, length } = spanOf(own ? code : types.code, definition.range);
				const span = (own ? mappings : doc.typeMappings).find(
					(m) => start >= m.generatedStart && start < m.generatedEnd,
				);
				if (!span) return [];
				const from = span.sourceStart + start - span.generatedStart;
				const range = {
					start: position(doc.source, from),
					end: position(doc.source, Math.min(span.sourceEnd, from + length)),
				};
				return [{ uri, range }];
			});
			return locations.length ? locations : null;
		}
		return null;
	}

	/** A completion of the module as one of the block; undefined when it has no place there. */
	private mapCompletion(doc: Document, item: any): any {
		const { textEdit, additionalTextEdits, data: _data, command: _command, ...rest } = item;
		if (textEdit) {
			const span = spanOf(doc.module.code, textEdit.range ?? textEdit.replace);
			const from = this.toSource(doc, span.start, span.length);
			if (from === undefined) return;
			rest.textEdit = sourceEdit(doc.source, from, from + span.length, textEdit.newText);
		}
		if (additionalTextEdits?.length)
			rest.additionalTextEdits = this.blockEdits(doc, additionalTextEdits);
		if (rest.detail) rest.detail = rest.detail.replaceAll('__xph_', '');
		return rest;
	}

	/** A completion's signature, documentation and the import it adds. */
	async resolve(item: any) {
		const { uri, completion, index } = item.data ?? {};
		const known = this.completion;
		const original = known?.id === completion ? known?.items[index] : undefined;
		if (!known || !original || this.documents.get(uri) !== known.doc) return item;
		const resolved = await this.typescript.resolve('completionItem/resolve', original);
		const mapped = resolved && this.mapCompletion(known.doc, resolved);
		return mapped ? { ...mapped, data: item.data } : item;
	}

	/** Format with TypeScript, which needs no project dependencies but only adjusts white space. */
	private async formatBlock(code: string, file: string, options: any) {
		// As a function's body, where `return` is valid.
		const text = `async function server() {\n${code.replace(/\r\n/g, '\n')}\n}`;
		// An import is an error there, but is still parsed as one.
		if (ts.syntaxErrors(text).some(({ code }) => code !== 1232)) return;
		const edits = await this.typescript.once(file, text, 'textDocument/formatting', { options });
		if (!edits) return;
		const formatted = applyEdits(text, edits);
		if (formatted === undefined) return;
		return formatted.slice(formatted.indexOf('\n') + 1, formatted.lastIndexOf('}'));
	}

	/** `xph check` reports TypeScript's diagnostics itself. */
	async diagnose() {
		return new Map<string, never>();
	}

	filesChanged(changes: { uri: string; type: number }[]) {
		this.typescript.changed(changes);
		if (changes.some(({ uri, type }) => type !== 2 || uri.endsWith('/tsconfig.json')))
			this.files = undefined;
	}

	close(uri: string) {
		const doc = this.documents.get(uri);
		if (!doc) return;
		this.documents.delete(uri);
		this.typescript.forget(doc.module.file, doc.module.types.file);
	}

	dispose() {
		this.documents.clear();
		this.typescript.dispose();
	}
}

/** Lines that start inside a template literal, or a string continued with a backslash. */
export function scriptLiteralLines(code: string) {
	const literal = new Set<number>();
	const file = ts.parse('/server.ts', code);
	const visit = (node: ts.Node) => {
		if (
			ts.isStringLiteral(node) ||
			ts.isNoSubstitutionTemplateLiteral(node) ||
			ts.isTemplateHead(node) ||
			ts.isTemplateMiddleOrTemplateTail(node)
		) {
			const first = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
			const last = file.getLineAndCharacterOfPosition(node.end).line;
			for (let line = first + 1; line <= last; line++) literal.add(line);
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return literal;
}
