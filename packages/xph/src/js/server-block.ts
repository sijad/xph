import ts from 'typescript';
import type { ServerBlockLanguage } from '../target.js';

/** Errors of a string, template literal, regular expression or comment without an end. */
const UNTERMINATED = new Set([1002, 1010, 1160, 1161]);

/** Server blocks are the body of an async function, where `await` and `return` are valid. */
const FUNCTION = 'async function server() {';

/** Whether `code` stops inside a string, template literal, regular expression or comment. */
function endsInside(code: string): boolean {
	const text = FUNCTION + code;
	const file = ts.createSourceFile('server.ts', text, ts.ScriptTarget.Latest);
	// Not in TypeScript's public types.
	const { parseDiagnostics = [] } = file as { parseDiagnostics?: ts.Diagnostic[] };
	// A string or regular expression that its line cuts off is a mistake, and does not go on.
	if (
		parseDiagnostics.some(
			(d) => UNTERMINATED.has(d.code) && !/[\r\n]/.test(text.slice(d.start ?? text.length)),
		)
	)
		return true;
	const { pos } = file.endOfFileToken;
	const comment = [
		...(ts.getTrailingCommentRanges(text, pos) ?? []),
		...(ts.getLeadingCommentRanges(text, pos) ?? []),
	].at(-1);
	return comment?.kind === ts.SyntaxKind.SingleLineCommentTrivia && comment.end === text.length;
}

/**
 * The first closing tag that is code. Only a parser can tell: strings, template literals, regular
 * expressions and comments may contain closing tags, and `/` starts a regular expression or
 * divides depending on what comes before it.
 */
function end(source: string, from: number): number {
	const closing = /<\/script\s*>/gi;
	closing.lastIndex = from;
	for (let match = closing.exec(source); match; match = closing.exec(source))
		if (!endsInside(source.slice(from, match.index))) return match.index;
	return -1;
}

/** `<script is:server>` blocks hold TypeScript, which includes JavaScript. */
export const jsServerBlock: ServerBlockLanguage = {
	name: 'JavaScript',
	languageId: 'typescript',
	end,
};

/**
 * Split a server block into its import declarations and the rest, which becomes a function's
 * body. In the body, blank space replaces the imports, so positions stay the same. `relative`
 * rewrites the relative module specifiers of static and dynamic imports.
 */
export function splitImports(
	code: string,
	relative: (specifier: string) => string = (specifier) => specifier,
): { imports: string[]; spans: { start: number; end: number }[]; body: string } {
	const file = ts.createSourceFile('server.ts', code, ts.ScriptTarget.Latest, true);
	const specifiers: ts.StringLiteralLike[] = [];
	const visit = (node: ts.Node) => {
		const specifier = ts.isImportDeclaration(node)
			? node.moduleSpecifier
			: ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
				? node.arguments[0]
				: undefined;
		if (specifier && ts.isStringLiteralLike(specifier) && /^\.\.?(?:\/|$)/.test(specifier.text))
			specifiers.push(specifier);
		ts.forEachChild(node, visit);
	};
	visit(file);
	/** The code from `start` to `end`, with its specifiers rewritten. */
	const rewrite = (start: number, end: number) => {
		let text = '';
		let from = start;
		for (const specifier of specifiers) {
			if (specifier.getStart(file) < from || specifier.end > end) continue;
			text += code.slice(from, specifier.getStart(file));
			text += JSON.stringify(relative(specifier.text));
			from = specifier.end;
		}
		return text + code.slice(from, end);
	};
	const spans = file.statements
		.filter((statement) => ts.isImportDeclaration(statement))
		.map((statement) => ({ start: statement.getStart(file), end: statement.end }));
	let body = '';
	let from = 0;
	for (const { start, end } of spans) {
		body += rewrite(from, start) + code.slice(start, end).replace(/[^\r\n]/g, ' ');
		from = end;
	}
	return {
		// On one line each: a declaration without a semicolon may be followed by another.
		imports: spans.map(({ start, end }) => {
			const text = rewrite(start, end);
			return text.endsWith(';') ? text : text + ';';
		}),
		spans,
		body: body + rewrite(from, code.length),
	};
}
