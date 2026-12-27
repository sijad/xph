import { readFileSync } from 'node:fs';
import * as ts from './ts.js';
import type { Diagnostic } from './types.js';
import type { ServerBlockLanguage } from './target.js';
export function position(source: string, offset: number) {
	const lines = source.slice(0, offset).split('\n');
	return { line: lines.length - 1, character: lines.at(-1)!.length };
}
/** Inverse of position(): the UTF-16 offset of a zero-based line and character. */
export function offsetAt(source: string, point: { line: number; character: number }) {
	let offset = 0;
	for (let line = 0; line < point.line; line++) {
		const next = source.indexOf('\n', offset);
		if (next < 0) return source.length;
		offset = next + 1;
	}
	return offset + point.character;
}
/** Zero-based line of an offset, counting newlines without allocating line arrays. */
export function lineAt(source: string, offset: number) {
	let line = 0;
	for (let i = source.indexOf('\n'); i >= 0 && i < offset; i = source.indexOf('\n', i + 1)) line++;
	return line;
}
/** `file:line:column`, one-based, so terminals and editors can jump to the diagnostic. */
export function diagnosticLocation(
	d: Pick<Diagnostic, 'filename' | 'start'>,
	sources = new Map<string, string | undefined>(),
): string {
	if (!d.filename) return `:${d.start}`;
	if (!sources.has(d.filename)) {
		try {
			sources.set(d.filename, readFileSync(d.filename, 'utf8'));
		} catch {
			sources.set(d.filename, undefined);
		}
	}
	const source = sources.get(d.filename);
	if (source === undefined) return `${d.filename}:${d.start}`;
	const at = position(source, d.start);
	return `${d.filename}:${at.line + 1}:${at.character + 1}`;
}
export function byteOffset(source: string, bytes: number) {
	let size = 0,
		offset = 0;
	for (const char of source) {
		if (size >= bytes) break;
		size += Buffer.byteLength(char);
		offset += char.length;
	}
	return offset;
}
/**
 * An attribute name in the same length that TSX can parse, since `@click.prevent` and
 * `hx-status:4xx` are no JSX names.
 * Lowering reads the name from the source.
 */
export const jsxName = (name: string) =>
	/^[\w-]+(?::[A-Za-z_][\w-]*)?$/.test(name)
		? name
		: name.replace(/[^\w-]/g, (c) => (c === ':' || c === '%' ? '_' : '$'));
/**
 * Attributes that TSX cannot parse, where nothing has been parsed yet: those of Alpine, and names
 * of other libraries such as `wire:click.prevent` and `hx-on::load`.
 */
const LIBRARY_ATTRIBUTE =
	/(?<=\s)(?:@[\w:.@%-]+(?=[\s=/>])|(?::|[a-z]+[-:])[\w:.@%-]+(?==["'`{])|(?:data|hx|up|wire|x)[-:][\w:.@%-]+(?=[\s/>]))/g;
/** The source in the same length, with the names of library attributes as TSX can parse them. */
export const maskAttributes = (source: string) => source.replace(LIBRARY_ATTRIBUTE, jsxName);
const EXPRESSION_PREFIX = 'const __ = (';
const scanner = ts.createScanner(true, ts.LanguageVariant.JSX);
/** Lengths by text. A component is parsed more than once, and again after each edit elsewhere in it. */
const lengths = new Map<string, number | undefined>();
/** A plain path such as `props.title`, up to its closing brace: the most common expression. */
const PATH = /^(?:props|server)(?:\.[A-Za-z_$][\w$]*)*(?=\})/;
function parsedLength(text: string): number | undefined {
	const path = PATH.exec(text);
	if (path) return path[0].length;
	if (lengths.has(text)) return lengths.get(text);
	const length = parseLength(text);
	lengths.set(text, length);
	if (lengths.size > 5000) lengths.delete(lengths.keys().next().value!);
	return length;
}
function parseLength(text: string): number | undefined {
	const parsed = ts.parse('/expression.tsx', EXPRESSION_PREFIX + text);
	const statement = parsed.statements[0];
	if (!statement || !ts.isVariableStatement(statement)) return;
	const init = statement.declarationList.declarations[0]?.initializer;
	const expression = init && ts.isParenthesizedExpression(init) ? init.expression : init;
	return expression && expression.end - EXPRESSION_PREFIX.length;
}
/**
 * Length of the TSX expression that starts `text` (the source after a `{`), if one parses.
 * Parsing the whole remaining source for every expression is quadratic in template size, so
 * parse a growing window instead. A window's result is final once the expression is followed by
 * its closing `}`: no expression continues past an unmatched brace, so the full source parses
 * the same way. Cut-off strings, comments and markup leave no `}` and grow the window.
 */
export function expressionLength(text: string): number | undefined {
	return measure(text, parsedLength);
}
/** The same, when the expression was measured before; undefined when it was not. */
export function knownExpressionLength(text: string): number | undefined {
	return measure(text, (window) => lengths.get(window));
}
function measure(text: string, lengthOf: (window: string) => number | undefined) {
	for (let size = 256; ; size *= 4) {
		if (size >= text.length) return lengthOf(text);
		const window = text.slice(0, size);
		const length = lengthOf(window);
		if (length === undefined) continue;
		scanner.setText(window, length);
		if (scanner.scan() === ts.SyntaxKind.CloseBraceToken) return length;
	}
}
export interface FrontmatterSpan {
	/** The text between the fences, from `start` to `codeEnd`. */
	code: string;
	start: number;
	codeEnd: number;
	/** Where the template starts. */
	end: number;
}
/** A component's frontmatter, which only a byte order mark and whitespace can precede. */
export function findFrontmatter(source: string): FrontmatterSpan | undefined {
	const match = /^(\s*---[^\S\r\n]*\r?\n)([\s\S]*?)^---(?:[^\S\r\n]*(?:\r?\n|$))?/m.exec(source);
	if (match?.index !== 0) return;
	const start = match[1].length;
	return { code: match[2], start, codeEnd: start + match[2].length, end: match[0].length };
}
export interface ServerBlock {
	code: string;
	start: number;
	end: number;
	contentStart: number;
}
/** Extract the `<script is:server>` block, scanning its code as the target's server language. */
export function extractServerScript(
	source: string,
	language: ServerBlockLanguage,
): {
	masked: string;
	blocks: ServerBlock[];
	diagnostics: Diagnostic[];
} {
	const blocks: ServerBlock[] = [],
		diagnostics: Diagnostic[] = [];
	let masked = source;
	const measured = maskAttributes(source);
	// Scan HTML tags, skipping frontmatter, comments, quoted attributes and raw text bodies.
	let i = findFrontmatter(source)?.end ?? 0;
	while (i < source.length) {
		if (source.startsWith('<!--', i)) {
			const end = source.indexOf('-->', i + 4);
			i = end < 0 ? source.length : end + 3;
			continue;
		}
		if (source[i] === '{') {
			const length = expressionLength(measured.slice(i + 1));
			if (length !== undefined) {
				i += 1 + Math.max(1, length);
				if (source[i] === '}') i++;
				continue;
			}
		}
		if (source[i] !== '<' || !/[a-zA-Z]/.test(source[i + 1] ?? '')) {
			i++;
			continue;
		}
		const start = i++;
		let quote = '';
		while (i < source.length) {
			const c = source[i++];
			if (quote) {
				if (c === quote) quote = '';
			} else if (c === '"' || c === "'") quote = c;
			else if (c === '>') break;
		}
		const tag = source.slice(start, i);
		if (!/^<(script|style)\b/i.test(tag)) continue;
		const attrs = new Map<string, string | true>();
		const attrText = tag.replace(/^<\w+/, '');
		for (const attr of attrText.matchAll(
			/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
		))
			attrs.set(attr[1], attr[2] ?? attr[3] ?? attr[4] ?? true);
		const server = /^<script\b/i.test(tag) && attrs.has('is:server');
		if (!server) {
			const closing = new RegExp(/^<style/i.test(tag) ? '</style\\s*>' : '</script\\s*>', 'i').exec(
				source.slice(i),
			);
			i = closing ? i + closing.index + closing[0].length : source.length;
			continue;
		}
		if (blocks.length)
			diagnostics.push({
				message: 'Only one server script is allowed per component.',
				severity: 'error',
				start,
				end: i,
				source: 'xph',
			});
		const end = language.end(source, i);
		if (end < 0) {
			diagnostics.push({
				message: `Unterminated ${language.name} server block.`,
				severity: 'error',
				start,
				end: source.length,
				source: 'xph',
			});
			break;
		}
		const close = source.indexOf('>', end) + 1;
		blocks.push({ code: source.slice(i, end), start, end: close, contentStart: i });
		// Keep UTF-8 byte length AND UTF-16 length: replace each code point with an equal-width blank.
		const blank = source
			.slice(start, close)
			.replace(/[^\r\n]/gu, (c) =>
				c.length === 2
					? '𐀀'
					: Buffer.byteLength(c) === 3
						? '\u3000'
						: Buffer.byteLength(c) === 2
							? '\u00a0'
							: ' ',
			);
		// A comment keeps Astro from trimming Unicode-width placeholders into visible text.
		masked = masked.slice(0, start) + '<!--' + blank.slice(4, -3) + '-->' + masked.slice(close);
		i = close;
	}
	return { masked, blocks, diagnostics };
}
