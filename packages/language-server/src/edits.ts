import { offsetAt, position } from 'xph';

export type Point = { line: number; character: number };
export type Range = { start: Point; end: Point };
export type TextEdit = { range: Range; newText: string };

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

/** Lines that start inside a multiline literal, whose indentation is part of its value. */
export type LiteralLines = (lines: string[]) => Set<number>;

/**
 * Replace the code's margin, its first line's indentation, and write each level inside it as
 * `unit`. `width` is how many spaces are a level now. Literal contents are never reindented.
 */
export function reindent(
	code: string,
	indentation: string,
	{ width, unit, margin = indentationOf(code) }: { width: number; unit: string; margin?: string },
	literalLines: LiteralLines,
) {
	const lines = code.split(/\r?\n/);
	const literal = literalLines(lines);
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

/** The edit that gives a server block its formatted code, at the margin it has in the component. */
export function formattedBlock(
	source: string,
	block: { code: string; contentStart: number },
	formatted: string | undefined,
	options: { tabSize: number; insertSpaces: boolean },
	literalLines: LiteralLines,
): TextEdit | undefined {
	const body = formatted?.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
	if (!body) return;
	const eol = source.includes('\r\n') ? '\r\n' : '\n';
	const leading = /^[ \t]*\r?\n/.exec(block.code)?.[0] ?? /^[ \t]*/.exec(block.code)?.[0] ?? '';
	const trailing = /\r?\n[ \t]*$/.exec(block.code)?.[0] ?? /[ \t]*$/.exec(block.code)?.[0] ?? '';
	// Restore the embedding margin after external formatting.
	const style = { width: options.tabSize, unit: indentationUnit(options) };
	const indentation = convertIndentation(indentationOf(block.code), style.width, style.unit);
	const embedded = reindent(body, indentation, style, literalLines);
	const content = leading.includes('\n') ? embedded : embedded.slice(indentation.length);
	const newText = leading + content.replace(/\r?\n/g, eol) + trailing;
	if (newText === block.code) return;
	return sourceEdit(source, block.contentStart, block.contentStart + block.code.length, newText);
}

export const sourceEdit = (
	source: string,
	start: number,
	end: number,
	newText: string,
): TextEdit => ({ range: { start: position(source, start), end: position(source, end) }, newText });

/** Delete code from `start` to `end`, with its line when nothing else is on it. */
export function deletion(source: string, start: number, end: number): TextEdit {
	const indent = /(?:^|\n)([ \t]*)$/.exec(source.slice(0, start));
	const rest = /^[ \t]*\r?\n/.exec(source.slice(end));
	if (indent && rest) return sourceEdit(source, start - indent[1].length, end + rest[0].length, '');
	return sourceEdit(source, start, end, '');
}

/** Apply edits that do not overlap; undefined when they do. */
export function applyEdits(code: string, edits: TextEdit[]): string | undefined {
	// Last edit first; edits at the same position apply in the order given.
	const changes = edits
		.map((edit, index) => ({
			start: offsetAt(code, edit.range.start),
			end: offsetAt(code, edit.range.end),
			text: edit.newText,
			index,
		}))
		.sort((a, b) => b.start - a.start || b.index - a.index);
	let result = code;
	let boundary = code.length;
	for (const change of changes) {
		if (change.start < 0 || change.end < change.start || change.end > boundary) return undefined;
		result = result.slice(0, change.start) + change.text + result.slice(change.end);
		boundary = change.start;
	}
	return result;
}

/**
 * Add import lines to a server block: after the statement that ends at `after` in the block,
 * its last import, or else before its first line of code.
 */
export function insertImports(
	source: string,
	block: { code: string; contentStart: number },
	lines: string[],
	after?: number,
): TextEdit {
	const { code, contentStart } = block;
	const eol = source.includes('\r\n') ? '\r\n' : '\n';
	const margin = indentationOf(code);
	if (after !== undefined) {
		// Behind a comment on the same line.
		const rest = /^[ \t;]*(?:\/\/[^\r\n]*)?(?=\r?\n|$)/.exec(code.slice(after));
		const at = contentStart + after + (rest?.[0].length ?? 0);
		return sourceEdit(source, at, at, lines.map((line) => eol + margin + line).join(''));
	}
	const first = /^(?:[ \t]*\r?\n)*/.exec(code)![0].length;
	const at = contentStart + first;
	const text = lines.map((line) => margin + line + eol).join('');
	// A block on the line of its tag needs a line break first.
	return sourceEdit(source, at, at, first ? text + eol : eol + text);
}

/** The code actions xph offers in server blocks, whatever their language. */
export const CODE_ACTION_KINDS = [
	'quickfix',
	'refactor',
	'refactor.extract',
	'refactor.inline',
	'refactor.rewrite',
	'source.fixAll',
	'source.organizeImports',
];

/** Whether an editor asks for actions on all of the code, such as on save, wherever the cursor is. */
export const wantsWholeBlock = (context: any): boolean =>
	!!context?.only?.some((kind: string) => /^source(?:\.|$)/.test(kind));
