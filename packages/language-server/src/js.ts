import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import {
	offsetAt,
	position,
	serverModuleOf,
	serverOptions,
	type CompileResult,
	type Mapping,
	type ServerModule,
} from 'xph';
import type { ServerLanguageClient } from './server-language.js';
import { VirtualTypeScript } from './typescript.js';

type Point = { line: number; character: number };
type Range = { start: Point; end: Point };
interface Document {
	source: string;
	version: number;
	module: ServerModule;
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

/**
 * TypeScript for the server blocks of the JavaScript target, in this process. It answers from the
 * modules that `xph check` type-checks, whose diagnostics come with the component's own.
 */
export class JsClient implements ServerLanguageClient {
	private documents = new Map<string, Document>();
	/** Compiler options by directory, read again when a document changes. */
	private options = new Map<string, ts.CompilerOptions>();
	private typescript = new VirtualTypeScript(
		() => undefined,
		(root) => {
			const directory = root ? dirname(root) : process.cwd();
			let options = this.options.get(directory);
			if (!options) this.options.set(directory, (options = serverOptions(directory)));
			return options;
		},
	);

	async start() {}

	async sync(uri: string, source: string, version: number, result: CompileResult) {
		this.options.clear();
		const module = uri.startsWith('file:')
			? serverModuleOf(fileURLToPath(uri), source, result)
			: undefined;
		if (module)
			this.documents.set(uri, {
				source,
				version,
				module,
				typeMappings: result.virtual.mappings,
			});
		else this.close(uri);
	}

	/** Blocks keep their formatting. */
	async format() {
		return [];
	}

	/** TypeScript's quick fixes that only edit the block, such as correcting a misspelled name. */
	async codeActions(uri: string, range: Range, context: any, version: number) {
		const doc = this.documents.get(uri);
		if (!doc || doc.version !== version) return [];
		const only: string[] | undefined = context?.only;
		if (only && !only.some((kind) => kind === '' || kind === 'quickfix')) return [];
		const { file, code, mappings } = doc.module;
		const start = offsetAt(doc.source, range.start),
			end = offsetAt(doc.source, range.end);
		/** A span of the module in the component, when it is the same text there. */
		const toSource = (from: number, length: number) => {
			const span = mappings.find(
				(m) => from >= m.generatedStart && from + length <= m.generatedEnd,
			);
			if (!span) return undefined;
			const at = span.sourceStart + from - span.generatedStart;
			// An import is blank space in the function's body.
			return doc.source.slice(at, at + length) === code.slice(from, from + length) ? at : undefined;
		};
		const service = this.focus(doc);
		const actions = new Map<string, unknown>();
		for (const diagnostic of [
			...service.getSyntacticDiagnostics(file),
			...service.getSemanticDiagnostics(file),
		]) {
			if (diagnostic.start === undefined || diagnostic.length === undefined) continue;
			const at = toSource(diagnostic.start, diagnostic.length);
			if (at === undefined || at > end || at + diagnostic.length < start) continue;
			for (const fix of service.getCodeFixesAtPosition(
				file,
				diagnostic.start,
				diagnostic.start + diagnostic.length,
				[diagnostic.code],
				{ ...ts.getDefaultFormatCodeSettings(), convertTabsToSpaces: false },
				{},
			)) {
				if (fix.commands?.length || fix.changes.some((change) => change.fileName !== file))
					continue;
				const edits = fix.changes.flatMap((change) =>
					change.textChanges.map(({ span, newText }) => {
						const from = toSource(span.start, span.length);
						return from === undefined || newText.includes('__xph_')
							? undefined
							: {
									range: {
										start: position(doc.source, from),
										end: position(doc.source, from + span.length),
									},
									newText,
								};
					}),
				);
				if (!edits.length || edits.includes(undefined)) continue;
				actions.set(JSON.stringify([fix.description, edits]), {
					title: fix.description,
					kind: 'quickfix',
					edit: { documentChanges: [{ textDocument: { uri, version }, edits }] },
				});
			}
		}
		return [...actions.values()];
	}

	private focus({ module: { file, code, types } }: Document): ts.LanguageService {
		this.typescript.provide(types.file, types.code);
		return this.typescript.use(file, code);
	}

	async query(method: string, uri: string, point: Point, version: number): Promise<unknown> {
		const doc = this.documents.get(uri);
		if (!doc || doc.version !== version) return null;
		const { file, types, mappings } = doc.module;
		const offset = offsetAt(doc.source, point);
		// An import's span is also blank space in the function's body; the import comes first.
		const mapping = mappings.find((m) => offset >= m.sourceStart && offset <= m.sourceEnd);
		if (!mapping) return null;
		const at = mapping.generatedStart + offset - mapping.sourceStart;
		const service = this.focus(doc);
		if (method === 'textDocument/completion') {
			const entries = service.getCompletionsAtPosition(file, at, {})?.entries ?? [];
			return {
				isIncomplete: false,
				items: entries
					.filter((entry) => !entry.name.startsWith('__xph_'))
					.map((entry) => ({
						label: entry.name,
						kind: COMPLETION_KINDS[entry.kind] ?? 6,
						sortText: entry.sortText,
					})),
			};
		}
		if (method === 'textDocument/hover') {
			const info = service.getQuickInfoAtPosition(file, at);
			if (!info) return null;
			const signature = ts.displayPartsToString(info.displayParts).replaceAll('__xph_', '');
			const documentation = ts.displayPartsToString(info.documentation);
			return {
				contents: {
					kind: 'markdown',
					value: '```typescript\n' + signature + '\n```\n' + documentation,
				},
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

	/** The language service checks files' modification times itself. */
	filesChanged() {}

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
