import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import {
	extractServerScript,
	offsetAt,
	position,
	serverModuleOf,
	serverOptions,
	targetOf,
	type CompileResult,
	type Mapping,
	type ServerModule,
} from 'xph';
import {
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
import { VirtualTypeScript } from './typescript.js';

interface Document {
	uri: string;
	source: string;
	version: number;
	module: ServerModule;
	block: { code: string; contentStart: number };
	/** Where the frontmatter's types are in the component. */
	typeMappings: Mapping[];
}

const COMPLETION_KINDS: Record<string, number> = {
	method: 2,
	function: 3,
	'local function': 3,
	constructor: 4,
	property: 10,
	getter: 10,
	setter: 10,
	class: 7,
	interface: 8,
	type: 8,
	module: 9,
	'external module name': 9,
	enum: 13,
	'enum member': 20,
	keyword: 14,
	script: 17,
	directory: 19,
	string: 12,
	const: 21,
};

/** The fixes TypeScript's own editor integration applies to a whole file. */
const FIX_ALL = [
	'fixClassIncorrectlyImplementsInterface',
	'fixAwaitInSyncFunction',
	'fixUnreachableCode',
];

/** How many of the project's files auto-imports can come from, besides those already in use. */
const PROJECT_FILES = 2000;

/** Only import declarations, each on lines of its own. */
const IMPORTS =
	/^(?:\s*import\s[^;]*?(?:from\s*)?(?:"[^"\n]*"|'[^'\n]*')[^\S\n]*;?[^\S\n]*(?:\n|$))+\s*$/;

/**
 * TypeScript for the server blocks of the JavaScript target, in this process. It answers from the
 * modules that `xph check` type-checks, whose diagnostics come with the component's own.
 */
export class JsClient implements ServerLanguageClient {
	private documents = new Map<string, Document>();
	/** Compiler options by directory, read again when a document changes. */
	private options = new Map<string, ts.CompilerOptions>();
	/** The project's own TypeScript and JavaScript files, which auto-imports can come from. */
	private files?: string[];
	private typescript = new VirtualTypeScript(
		() => undefined,
		(root) => {
			const directory = root ? dirname(root) : process.cwd();
			let options = this.options.get(directory);
			if (!options) this.options.set(directory, (options = serverOptions(directory)));
			return options;
		},
		() => (this.files ??= this.projectFiles()),
	);

	constructor(private root: string) {}

	async start() {}

	async sync(uri: string, source: string, version: number, result: CompileResult) {
		this.options.clear();
		const module = uri.startsWith('file:')
			? serverModuleOf(fileURLToPath(uri), source, result)
			: undefined;
		const block = extractServerScript(source, targetOf('js').serverBlock).blocks[0];
		if (module && block)
			this.documents.set(uri, {
				uri,
				source,
				version,
				module,
				block,
				typeMappings: result.virtual.mappings,
			});
		else this.close(uri);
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
				formatWithTypeScript(block.code, options);
			const edit = formattedBlock(source, block, formatted, options, (lines) =>
				scriptLiteralLines(lines.join('\n')),
			);
			if (edit) edits.push(edit);
		}
		return edits;
	}

	/** TypeScript's quick fixes, refactorings and import cleanup, when they only edit the block. */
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
		if (wants('quickfix')) this.quickFixes(doc, start, end, add);
		if (wants('refactor') || context?.only?.some((only: string) => only.startsWith('refactor.')))
			this.refactorings(doc, start, end, wants, add);
		if (wants('source.fixAll')) {
			const service = this.focus(doc);
			for (const fixId of FIX_ALL) {
				const { changes } = service.getCombinedCodeFix(
					{ type: 'file', fileName: doc.module.file },
					fixId,
					this.formatting(doc),
					this.preferences(doc),
				);
				add('Fix all fixable problems', 'source.fixAll', this.blockEdits(doc, changes));
			}
		}
		if (wants('source.organizeImports'))
			add('Organize imports', 'source.organizeImports', this.organizeImports(doc));
		return wantsWholeBlock(context) || this.inBlock(doc, start, end) ? [...actions.values()] : [];
	}

	private inBlock({ block }: Document, start: number, end: number) {
		return start >= block.contentStart && end <= block.contentStart + block.code.length;
	}

	private quickFixes(
		doc: Document,
		start: number,
		end: number,
		add: (title: string, kind: string, edits: TextEdit[] | undefined) => void,
	) {
		const { file } = doc.module;
		const service = this.focus(doc);
		for (const diagnostic of [
			...service.getSyntacticDiagnostics(file),
			...service.getSemanticDiagnostics(file),
			...service.getSuggestionDiagnostics(file),
		]) {
			if (diagnostic.start === undefined || diagnostic.length === undefined) continue;
			const at = this.toSource(doc, diagnostic.start, diagnostic.length);
			if (at === undefined || at > end || at + diagnostic.length < start) continue;
			for (const fix of service.getCodeFixesAtPosition(
				file,
				diagnostic.start,
				diagnostic.start + diagnostic.length,
				[diagnostic.code],
				this.formatting(doc),
				this.preferences(doc),
			))
				if (!fix.commands?.length)
					add(fix.description, 'quickfix', this.blockEdits(doc, fix.changes));
		}
	}

	private refactorings(
		doc: Document,
		start: number,
		end: number,
		wants: (kind: string) => boolean,
		add: (title: string, kind: string, edits: TextEdit[] | undefined) => void,
	) {
		const { file } = doc.module;
		const pos = this.toGenerated(doc, start),
			to = this.toGenerated(doc, end);
		if (pos === undefined || to === undefined || to < pos) return;
		const service = this.focus(doc);
		const range = { pos, end: to };
		for (const refactor of service.getApplicableRefactors(file, range, this.preferences(doc)))
			for (const action of refactor.actions) {
				const kind = action.kind ?? 'refactor';
				if (action.notApplicableReason || !wants(kind)) continue;
				const result = service.getEditsForRefactor(
					file,
					this.formatting(doc),
					range,
					refactor.name,
					action.name,
					this.preferences(doc),
				);
				if (result && !result.commands?.length && !result.notApplicableReason)
					add(action.description, kind, this.blockEdits(doc, result.edits));
			}
	}

	/**
	 * Sort the block's imports and remove unused ones. This looks at the imports without those that
	 * the module has for the frontmatter's types, which TypeScript would merge and remove too.
	 */
	private organizeImports(doc: Document): TextEdit[] | undefined {
		const { block } = doc;
		const { mappings, file } = doc.module;
		const last = mappings.at(-2);
		if (!last) return;
		const head = block.code.slice(0, last.sourceEnd - block.contentStart);
		const body = mappings.at(-1)!;
		const code = `${head}\nexport async function server(props: any) {${doc.module.code.slice(body.generatedStart, body.generatedEnd)}\n}\n`;
		const alone = file.replace(/\.server\.ts$/, '.imports.ts');
		const changes = this.typescript
			.use(alone, code)
			.organizeImports(
				{ type: 'file', fileName: alone },
				this.formatting(doc),
				this.preferences(doc),
			);
		this.typescript.forget(alone);
		const edits = changes.flatMap(({ textChanges }) => textChanges);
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
	private blockEdits(
		doc: Document,
		changes: readonly ts.FileTextChanges[],
	): TextEdit[] | undefined {
		const edits: TextEdit[] = [];
		for (const { fileName, textChanges } of changes) {
			if (fileName !== doc.module.file) return;
			for (const { span, newText } of textChanges) {
				if (newText.includes('__xph_')) return;
				const at = this.toSource(doc, span.start, span.length);
				const imports = !span.length && IMPORTS.test(newText);
				if (imports) {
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
				else edits.push(sourceEdit(doc.source, at, at + span.length, newText));
			}
		}
		return edits;
	}

	private formatting({ source, block }: Document): ts.FormatCodeSettings {
		const indent = /\n([ \t]+)\S/.exec(block.code)?.[1] ?? '\t';
		return {
			...ts.getDefaultFormatCodeSettings(source.includes('\r\n') ? '\r\n' : '\n'),
			convertTabsToSpaces: !indent.includes('\t'),
			indentSize: indent.includes('\t') ? 4 : Math.min(indent.length, 4),
		};
	}

	private preferences({ block }: Document): ts.UserPreferences {
		return {
			// The module's own imports have double quotes, whatever the block's have.
			quotePreference:
				/'[^'"\n]*'/.test(block.code) || !block.code.includes('"') ? 'single' : 'double',
			includeCompletionsForModuleExports: true,
			includeCompletionsWithInsertText: true,
			allowIncompleteCompletions: true,
			allowTextChangesInNewFiles: false,
			provideRefactorNotApplicableReason: false,
		};
	}

	/** The files of the project's tsconfig.json, or those in its directory. */
	private projectFiles(): string[] {
		const config = ts.findConfigFile(this.root, ts.sys.fileExists);
		const files = config
			? ts.parseJsonConfigFileContent(
					ts.readConfigFile(config, ts.sys.readFile).config ?? {},
					ts.sys,
					dirname(config),
				).fileNames
			: ts.sys.readDirectory(
					this.root,
					['.ts', '.mts', '.js', '.mjs'],
					['**/node_modules', '**/.*', '**/dist', '**/vendor'],
				);
		return files.length > PROJECT_FILES ? [] : files;
	}

	private focus({ module: { file, code, types } }: Document): ts.LanguageService {
		this.typescript.provide(types.file, types.code);
		return this.typescript.use(file, code);
	}

	async query(method: string, uri: string, point: Point, version: number): Promise<unknown> {
		const doc = this.documents.get(uri);
		if (!doc || doc.version !== version) return null;
		const { file, types, mappings } = doc.module;
		const at = this.toGenerated(doc, offsetAt(doc.source, point));
		if (at === undefined) return null;
		const service = this.focus(doc);
		if (method === 'textDocument/completion') {
			const typed = /[\w$]*$/.exec(doc.module.code.slice(0, at))![0].toLowerCase();
			const completions = service.getCompletionsAtPosition(file, at, this.preferences(doc));
			let imports = false;
			const items = (completions?.entries ?? []).flatMap((entry) => {
				if (entry.name.startsWith('__xph_')) return [];
				if (entry.source && entry.hasAction) {
					imports = true;
					// There are thousands, so they follow what is typed.
					if (!typed || !entry.name.toLowerCase().startsWith(typed)) return [];
				}
				const span = entry.replacementSpan ?? completions!.optionalReplacementSpan;
				const from = span && this.toSource(doc, span.start, span.length);
				if (entry.replacementSpan && from === undefined) return [];
				const newText = entry.insertText ?? entry.name;
				return [
					{
						label: entry.name,
						kind: COMPLETION_KINDS[entry.kind] ?? 6,
						sortText: entry.sortText,
						...(entry.insertText ? { insertText: entry.insertText } : {}),
						...(entry.replacementSpan
							? { textEdit: sourceEdit(doc.source, from!, from! + span!.length, newText) }
							: {}),
						...(entry.sourceDisplay
							? { labelDetails: { description: ts.displayPartsToString(entry.sourceDisplay) } }
							: {}),
						data: { uri, version, at, name: entry.name, source: entry.source, entry: entry.data },
					},
				];
			});
			return { isIncomplete: imports || !!completions?.isIncomplete, items };
		}
		if (method === 'textDocument/hover') {
			const info = service.getQuickInfoAtPosition(file, at);
			if (!info) return null;
			const signature = ts.displayPartsToString(info.displayParts).replaceAll('__xph_', '');
			const documentation = ts.displayPartsToString(info.documentation);
			const from = this.toSource(doc, info.textSpan.start, info.textSpan.length);
			return {
				contents: {
					kind: 'markdown',
					value: '```typescript\n' + signature + '\n```\n' + documentation,
				},
				range:
					from === undefined
						? undefined
						: sourceEdit(doc.source, from, from + info.textSpan.length, '').range,
			};
		}
		if (method === 'textDocument/definition') {
			const program = service.getProgram()!;
			const locations = (service.getDefinitionAtPosition(file, at) ?? []).flatMap((definition) => {
				const { start, length } = definition.textSpan;
				const spans =
					definition.fileName === file
						? mappings
						: definition.fileName === types.file
							? doc.typeMappings
							: undefined;
				if (spans) {
					const span = spans.find((m) => start >= m.generatedStart && start < m.generatedEnd);
					if (!span) return [];
					const from = span.sourceStart + start - span.generatedStart;
					return [
						{
							uri,
							range: {
								start: position(doc.source, from),
								end: position(doc.source, Math.min(span.sourceEnd, from + length)),
							},
						},
					];
				}
				const text = program.getSourceFile(definition.fileName)?.text;
				if (text === undefined) return [];
				return [
					{
						uri: pathToFileURL(definition.fileName).href,
						range: { start: position(text, start), end: position(text, start + length) },
					},
				];
			});
			return locations.length ? locations : null;
		}
		return null;
	}

	/** A completion's signature, documentation and the import it adds. */
	async resolve(item: any) {
		const { uri, version, at, name, source, entry } = item.data ?? {};
		const doc = this.documents.get(uri);
		if (!doc || doc.version !== version) return item;
		const details = this.focus(doc).getCompletionEntryDetails(
			doc.module.file,
			at,
			name,
			this.formatting(doc),
			source,
			this.preferences(doc),
			entry,
		);
		if (!details) return item;
		const changes = details.codeActions?.flatMap((action) => action.changes) ?? [];
		return {
			...item,
			detail: ts.displayPartsToString(details.displayParts).replaceAll('__xph_', ''),
			documentation: {
				kind: 'markdown',
				value: ts.displayPartsToString(details.documentation),
			},
			...(changes.length ? { additionalTextEdits: this.blockEdits(doc, changes) } : {}),
		};
	}

	/** `xph check` reports TypeScript's diagnostics itself. */
	async diagnose() {
		return new Map<string, never>();
	}

	/** The language service checks files' modification times itself, but not which files there are. */
	filesChanged(changes: { uri: string; type: number }[]) {
		if (changes.some(({ uri, type }) => type !== 2 || uri.endsWith('/tsconfig.json')))
			this.files = undefined;
	}

	close(uri: string) {
		const doc = this.documents.get(uri);
		if (!doc) return;
		this.documents.delete(uri);
		this.typescript.forget(doc.module.file);
		this.typescript.forget(doc.module.types.file);
	}

	dispose() {
		this.documents.clear();
	}
}

/** Format with TypeScript, which needs no project dependencies but only adjusts white space. */
function formatWithTypeScript(code: string, options: { tabSize: number; insertSpaces: boolean }) {
	const file = '/server.ts';
	// As a function's body, where `return` is valid.
	const before = 'async function server() {\n';
	const text = `${before}${code.replace(/\r\n/g, '\n')}\n}`;
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	const { parseDiagnostics = [] } = source as { parseDiagnostics?: ts.Diagnostic[] };
	// An import is an error there, but is still parsed as one.
	if (parseDiagnostics.some(({ code }) => code !== 1232)) return;
	const service = ts.createLanguageService({
		getScriptFileNames: () => [file],
		getScriptVersion: () => '1',
		getScriptSnapshot: (name) => (name === file ? ts.ScriptSnapshot.fromString(text) : undefined),
		getCurrentDirectory: () => '/',
		getCompilationSettings: () => ({ noLib: true }),
		getDefaultLibFileName: () => '',
		fileExists: (name) => name === file,
		readFile: (name) => (name === file ? text : undefined),
	});
	const edits = service.getFormattingEditsForDocument(file, {
		...ts.getDefaultFormatCodeSettings('\n'),
		indentSize: options.tabSize,
		tabSize: options.tabSize,
		convertTabsToSpaces: options.insertSpaces,
	});
	let formatted = text;
	for (const { span, newText } of [...edits].sort((a, b) => b.span.start - a.span.start))
		formatted =
			formatted.slice(0, span.start) + newText + formatted.slice(span.start + span.length);
	return formatted.slice(formatted.indexOf('\n') + 1, formatted.lastIndexOf('}'));
}

/** Lines that start inside a template literal, or a string continued with a backslash. */
export function scriptLiteralLines(code: string) {
	const literal = new Set<number>();
	const file = ts.createSourceFile('server.ts', code, ts.ScriptTarget.Latest, true);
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
