import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	extractServerScript,
	GO_SERVER_BLOCK_END,
	GO_SERVER_BLOCK_START,
	goFieldName,
	goModuleName,
	goPackageName,
	isGoRuntimeImport,
	linkGo,
	outDirOf,
	splitGoImports,
	targetOf,
	type CompileResult,
	type Config,
	type LanguageServerOptions,
	type Mapping,
	offsetAt as offset,
} from 'xph';
import {
	applyEdits,
	deletion,
	indentationUnit,
	insertImports,
	sourceEdit,
	type Range,
	type TextEdit,
} from './edits.js';
import { GeneratedProject, projectRoot } from './project.js';
import type { CheckedComponent } from './server-language.js';
import { ProxyClient, type Virtual, type VirtualDocument } from './proxy.js';

/**
 * gopls for Go server blocks. A component's server block runs inside its generated file in the
 * views package, so the client overlays that file, as a build would write it now, with the
 * current block spliced between the `// <xph:server>` markers. gopls then analyzes the block in
 * place, with the package's types and the module's dependencies, whenever it was last built.
 *
 * Go only allows imports at the top of a file, so the block's leading imports are blanked in the
 * overlay and listed in the file's import declaration instead, where each one maps to the
 * component. gopls reports positions in the file itself, not those of its `//line`
 * directives.
 */
export class GoClient extends ProxyClient {
	protected readonly label = 'Go';
	protected readonly languageId = 'go';
	// gopls speaks LSP over stdio without flags.
	protected override readonly defaultArgs: string[] = [];
	private readonly root: string;
	private readonly outDir: string;
	private readonly generated: GeneratedProject;
	/** Virtual documents that equal the file on disk up to the block's code. */
	private unchanged = new Map<string, string>();

	constructor(
		project: Config,
		options: LanguageServerOptions,
		rootUri: string | undefined,
		diagnostics: (uri: string, version: number, items: any[]) => void,
		log: (message: string) => void,
	) {
		super(options, rootUri, diagnostics, log);
		this.root = projectRoot(project, rootUri);
		this.outDir = resolve(this.root, outDirOf(project));
		const srcDir = resolve(this.root, project.srcDir ?? 'src');
		this.generated = new GeneratedProject(
			project,
			this.root,
			(result) => result.go?.code,
			(components) =>
				linkGo(components, {
					package: goPackageName(this.outDir),
					source: (id) =>
						relative(this.outDir, join(srcDir, id + '.xph'))
							.split(sep)
							.join('/'),
				}),
		);
	}

	protected watches(uri: string) {
		return uri.endsWith('.go') || uri.endsWith('/go.mod') || uri.endsWith('/go.sum');
	}
	override filesChanged(changes: { uri: string; type: number }[]) {
		this.generated.filesChanged(changes);
		super.filesChanged(changes);
	}
	override async diagnose(components: Map<string, CheckedComponent>) {
		this.generated.use(new Map([...components].map(([file, { result }]) => [file, result])));
		return super.diagnose(components);
	}
	override close(uri: string) {
		this.generated.close(uri);
		super.close(uri);
	}

	protected async virtualDocument(
		uri: string,
		source: string,
		result: CompileResult,
	): Promise<VirtualDocument | undefined> {
		const block = extractServerScript(source, targetOf('go').serverBlock).blocks[0];
		if (!block || !uri.startsWith('file:')) return;
		const name = goModuleName(this.generated.id(uri)) + '.xph.go';
		const file = join(this.outDir, name);
		const files = await this.generated.link(uri, result);
		const saved = await readFile(file, 'utf8').catch(() => undefined);
		const generated = files?.get(name) ?? saved;
		if (generated === undefined)
			return this.warn(name, `no generated ${name}; fix the component's errors or build it once.`);
		const overlay = goOverlay(editable(generated), block.code);
		if (!overlay)
			return this.warn(name, `${file} has no server block markers; rebuild it with this xph.`);
		this.warned.delete(name);
		const before = overlay.start + overlay.offset;
		if (overlay.code.slice(0, before) === editable(saved ?? '').slice(0, before))
			this.unchanged.set(file, overlay.code);
		else this.unchanged.delete(file);
		return {
			uri: pathToFileURL(file).href,
			code: overlay.code,
			mappings: [
				{
					sourceStart: block.contentStart + overlay.offset,
					sourceEnd: block.contentStart + block.code.length,
					generatedStart: before,
					generatedEnd: overlay.start + block.code.length,
				},
				...overlay.imports.map(({ start, end, generated }) => ({
					sourceStart: block.contentStart + start,
					sourceEnd: block.contentStart + end,
					generatedStart: generated,
					generatedEnd: generated + end - start,
				})),
			],
			companions: await this.packageFiles(files ?? new Map(), name),
		};
	}

	/** What the block's file needs of the package that is not on disk yet: types and components. */
	private async packageFiles(files: Map<string, string>, own: string) {
		const existing = new Set(await readdir(this.outDir).catch(() => [] as string[]));
		const companions = new Map<string, string>();
		for (const [name, code] of files) {
			if (name === own || (existing.has(name) && name !== 'types.xph.go')) continue;
			const file = join(this.outDir, name);
			if (existing.has(name) && (await readFile(file, 'utf8').catch(() => '')) === code) continue;
			companions.set(pathToFileURL(file).href, code);
		}
		return companions;
	}

	/** Imports that gopls adds to the file, or removes from it, are the block's. */
	protected override relocate(doc: Virtual, edits: TextEdit[]): TextEdit[] | undefined {
		const block = extractServerScript(doc.source, targetOf('go').serverBlock).blocks[0];
		const edited = applyEdits(doc.code, edits);
		if (!block || edited === undefined) return;
		const before = importDeclarations(doc.code);
		const after = importDeclarations(edited);
		if (before.rest !== after.rest) return;
		const { imports, spans } = splitGoImports(block.code);
		const added = after.specs.filter((spec) => !before.specs.includes(spec));
		const removed = imports.flatMap((spec, i) =>
			before.specs.includes(spec) && !after.specs.includes(spec) ? [spans[i]] : [],
		);
		const result = removed.map(({ start, end }) => {
			const keyword = /import[ \t]+$/.exec(block.code.slice(0, start))?.[0].length ?? 0;
			const separator = /^[ \t]*;?/.exec(block.code.slice(end))![0].length;
			const at = block.contentStart;
			return deletion(doc.source, at + start - keyword, at + end + separator);
		});
		if (added.length) {
			const last = spans.at(-1);
			const grouped = !!last && !/import[ \t]+$/.test(block.code.slice(0, last.start));
			if (last && grouped) {
				const indent = /(?:^|\n)([ \t]*)$/.exec(block.code.slice(0, last.start))?.[1] ?? '';
				const at = block.contentStart + last.end;
				const eol = doc.source.includes('\r\n') ? '\r\n' : '\n';
				result.push(
					sourceEdit(doc.source, at, at, added.map((spec) => eol + indent + spec).join('')),
				);
			} else
				result.push(
					insertImports(
						doc.source,
						block,
						added.map((spec) => 'import ' + spec),
						last?.end,
					),
				);
		}
		return result;
	}

	/** A field of the generated props or server struct, or the struct, is the frontmatter's. */
	protected override contractMember(doc: Virtual, range: Range) {
		const start = offset(doc.code, range.start);
		const name = doc.code.slice(start, offset(doc.code, range.end));
		const before = doc.code.slice(0, start);
		if (start >= doc.code.indexOf(GO_SERVER_BLOCK_START)) return;
		const alias = before.endsWith('\n\ttype ') && /^(?:Props|Server)$/.test(name);
		if (alias) return { type: name };
		const type = /\ntype \w*?(Props|Server) struct \{\n(?:(?!\}).*\n)*\t$/.exec(before)?.[1];
		return type ? { type, matches: (member: string) => goFieldName(member) === name } : undefined;
	}

	/** The generated file is a real file; before the block, an unchanged overlay matches it. */
	protected override generatedLocation(doc: { code: string; mappings: Mapping[] }, range: Range) {
		const block = doc.mappings[0];
		return (
			!!block &&
			[...this.unchanged.values()].includes(doc.code) &&
			offset(doc.code, range.end) <= block.generatedStart
		);
	}

	/** The block's imports go at the top of the file and the rest in a function. */
	protected async formatBlock(code: string, file: string, options: any) {
		code = code.replace(/\r\n/g, '\n');
		let split = importsEnd(code, splitGoImports(code).code);
		// A comment after the last import belongs to it.
		if (split) split += /^[ \t]*(?:\/\/[^\n]*)?/.exec(code.slice(split))![0].length;
		const body = this.reindent(code.slice(split), '\t', { width: options.tabSize, unit: '\t' });
		const formatted = await this.formatFile(
			file + '.go',
			`package xph\n${code.slice(0, split)}\n\nfunc  __xph_block() {\n${body}\n}\n`,
			options,
		);
		const parts = /^package xph\n([\s\S]*?)\nfunc __xph_block\(\) \{\n([\s\S]*)\}\s*$/.exec(
			formatted ?? '',
		);
		if (!parts) return undefined;
		// gofmt indents with tabs; the component may not.
		const style = { width: options.tabSize, unit: indentationUnit(options) };
		return [
			this.reindent(parts[1].trim(), '', style),
			this.reindent(parts[2].replace(/^\n+/, ''), '', { ...style, margin: '\t' }),
		]
			.filter(Boolean)
			.join('\n\n');
	}
	protected literalLines(lines: string[]) {
		return goLiteralLines(lines.join('\n'));
	}
}

/**
 * A generated file with `block` spliced between its server block markers: `start` is where the
 * block begins, and `offset` where its code after the leading imports begins, relative to it.
 */
export function goOverlay(
	generated: string,
	block: string,
):
	| {
			code: string;
			start: number;
			offset: number;
			/** Each import of the block: where it is in the block, and in the code. */
			imports: { start: number; end: number; generated: number }[];
	  }
	| undefined {
	let text = generated;
	const startMarker = text.indexOf(GO_SERVER_BLOCK_START);
	const endMarker = text.lastIndexOf(GO_SERVER_BLOCK_END);
	if (startMarker < 0 || endMarker < startMarker) return;
	const split = splitGoImports(block);
	// The block's imports join the file's, so the code that uses them type-checks.
	const declaration = /^import \(\n([\s\S]*?)\n\)\n/m.exec(text);
	if (declaration) {
		const specs = declaration[1].split('\n').map((line) => line.trim());
		const listed = specs.length;
		for (const spec of split.imports) {
			// The runtime is already imported as xph.
			if (isGoRuntimeImport(spec)) continue;
			if (!specs.includes(spec)) specs.push(spec);
		}
		if (specs.length > listed)
			text =
				text.slice(0, declaration.index) +
				`import (\n${specs.map((spec) => '\t' + spec).join('\n')}\n)\n` +
				text.slice(declaration.index + declaration[0].length);
	}
	// The block sits between the markers' lines, inside the `//line` directives next to them.
	let from = text.indexOf('\n', text.indexOf(GO_SERVER_BLOCK_START)) + 1;
	if (text.startsWith('//line ', from)) from = text.indexOf('\n', from) + 1;
	let to = text.lastIndexOf('\n', text.lastIndexOf(GO_SERVER_BLOCK_END));
	const restore = text.lastIndexOf('\n', to - 1);
	if (text.startsWith('//line ', restore + 1)) to = restore;
	const code = text.slice(0, from) + split.code + text.slice(to);
	const listed = /^import \(\n([\s\S]*?)\n\)\n/m.exec(code);
	const imports = split.imports.flatMap((spec, i) => {
		const line = listed ? listed[0].indexOf(`\n\t${spec}\n`) : -1;
		// Of two equal imports, gopls reports on the one that is listed.
		return line < 0 || split.imports.indexOf(spec) !== i
			? []
			: [{ ...split.spans[i], generated: listed!.index + line + 2 }];
	});
	return { code, start: from, offset: importsEnd(block, split.code), imports };
}

/** gopls offers no refactorings in generated files, which it knows by this line. Offsets stay the same. */
const editable = (code: string) =>
	code.replace(/^(\/\/ Code generated .* )DO NOT EDIT\.$/m, '$1do not edit.');

/** The import specs of a Go file, and its code without the import declarations. */
function importDeclarations(code: string): { specs: string[]; rest: string } {
	const start = /^import\b/m.exec(code)?.index;
	if (start === undefined) return { specs: [], rest: code.replace(/\s+/g, ' ') };
	const split = splitGoImports(code.slice(start));
	return {
		specs: split.imports,
		rest: (code.slice(0, start) + split.code).replace(/\s+/g, ' '),
	};
}

/** Where a block's leading imports end: blanking them is the only change to its code. */
function importsEnd(block: string, code: string) {
	let end = 0;
	for (let i = 0; i < block.length; i++) if (block[i] !== code[i]) end = i + 1;
	return end;
}

/** Lines that start inside a raw string, the only literal that spans lines. */
export function goLiteralLines(code: string) {
	const literal = new Set<number>();
	const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`|\n/g;
	let line = 0;
	for (const [text] of code.matchAll(token)) {
		const first = line;
		line += text.split('\n').length - 1;
		if (text[0] === '`') for (let i = first + 1; i <= line; i++) literal.add(i);
	}
	return literal;
}
