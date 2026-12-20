import { readFile } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
	extractServerScript,
	GO_SERVER_BLOCK_END,
	GO_SERVER_BLOCK_START,
	goModuleName,
	isGoRuntimeImport,
	outDirOf,
	splitGoImports,
	targetOf,
	type CompileResult,
	type Config,
	type LanguageServerOptions,
	type Mapping,
	offsetAt as offset,
} from 'xph';
import { indentationUnit, ProxyClient, type Range, type VirtualDocument } from './proxy.js';

/**
 * gopls for Go server blocks. A component's server block runs inside its generated file in the
 * views package, so the client overlays that file, as the last build wrote it, with the current
 * block spliced between the `// <xph:server>` markers. gopls then analyzes the block in place,
 * with the package's types and the module's dependencies.
 *
 * Go only allows imports at the top of a file, so the block's leading imports are blanked in the
 * overlay and listed in the file's import declaration instead; only the code after them maps to
 * the component. gopls reports positions in the file itself, not those of its `//line`
 * directives.
 */
export class GoClient extends ProxyClient {
	protected readonly label = 'Go';
	protected readonly languageId = 'go';
	// gopls speaks LSP over stdio without flags.
	protected override readonly defaultArgs: string[] = [];
	private warned = new Set<string>();
	/** Each generated file's overlay, when it equals the file on disk up to the block's code. */
	private unchanged = new Map<string, string>();

	constructor(
		private project: Config,
		options: LanguageServerOptions,
		rootUri: string | undefined,
		diagnostics: (uri: string, version: number, items: any[]) => void,
		log: (message: string) => void,
	) {
		super(options, rootUri, diagnostics, log);
	}

	protected watches(uri: string) {
		return uri.endsWith('.go') || uri.endsWith('/go.mod') || uri.endsWith('/go.sum');
	}

	protected async virtualDocument(
		uri: string,
		source: string,
		_result: CompileResult,
	): Promise<VirtualDocument | undefined> {
		const block = extractServerScript(source, targetOf('go').serverBlock).blocks[0];
		if (!block || !uri.startsWith('file:')) return;
		const root = this.root();
		const id = relative(resolve(root, this.project.srcDir ?? 'src'), fileURLToPath(uri))
			.split(sep)
			.join('/')
			.replace(/\.xph$/, '');
		const name = goModuleName(id) + '.xph.go';
		const file = resolve(root, outDirOf(this.project), name);
		let generated: string;
		try {
			generated = await readFile(file, 'utf8');
		} catch {
			return this.warn(name, `no generated ${name}; build the components once.`);
		}
		this.warned.delete(name);
		const overlay = goOverlay(generated, block.code);
		if (!overlay)
			return this.warn(name, `${file} has no server block markers; rebuild it with this xph.`);
		const document = {
			uri: pathToFileURL(file).href,
			code: overlay.code,
			mappings: [
				{
					sourceStart: block.contentStart + overlay.offset,
					sourceEnd: block.contentStart + block.code.length,
					generatedStart: overlay.start + overlay.offset,
					generatedEnd: overlay.start + block.code.length,
				},
			],
		};
		const before = overlay.start + overlay.offset;
		if (overlay.code.slice(0, before) === generated.slice(0, before))
			this.unchanged.set(file, overlay.code);
		else this.unchanged.delete(file);
		return document;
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

	private root() {
		return this.project.root
			? resolve(this.project.root)
			: this.rootUri?.startsWith('file:')
				? fileURLToPath(this.rootUri)
				: process.cwd();
	}

	private warn(name: string, message: string) {
		if (!this.warned.has(name)) this.log(`Go language server: ${message}`);
		this.warned.add(name);
		return undefined;
	}
}

/**
 * A generated file with `block` spliced between its server block markers: `start` is where the
 * block begins, and `offset` where its code after the leading imports begins, relative to it.
 */
export function goOverlay(
	generated: string,
	block: string,
): { code: string; start: number; offset: number } | undefined {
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
	return {
		code: text.slice(0, from) + split.code + text.slice(to),
		start: from,
		offset: importsEnd(block, split.code),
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
