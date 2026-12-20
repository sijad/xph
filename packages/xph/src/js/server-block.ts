import ts from 'typescript';
import type { ServerBlockLanguage } from '../target.js';

/** Keywords that an expression follows, so a `/` after them starts a regular expression. */
const BEFORE_EXPRESSION =
	/(?:^|[^\w$.])(?:return|typeof|case|do|else|in|of|instanceof|new|void|delete|throw|await|yield)$/;

/** JavaScript strings, template literals, regular expressions and comments may contain closing tags. */
function end(source: string, from: number): number {
	let i = from;
	// Open braces of each template literal substitution being scanned, innermost last.
	const substitutions: number[] = [];
	/** Skip template literal text: to its closing backtick, or into a substitution. */
	const template = () => {
		while (i < source.length) {
			if (source[i] === '\\') i += 2;
			else if (source[i] === '`') {
				i++;
				return;
			} else if (source.startsWith('${', i)) {
				i += 2;
				substitutions.push(0);
				return;
			} else i++;
		}
	};
	/** The end of the code before `i`, without trailing space; comments count as code. */
	const startsRegExp = () => {
		const before = source.slice(Math.max(from, i - 200), i).trimEnd();
		return !before || /[^\w$)\]}'"`.]$/.test(before) || BEFORE_EXPRESSION.test(before);
	};
	while (i < source.length) {
		const c = source[i];
		if (c === '<' && /^<\/script\s*>/i.test(source.slice(i, i + 200))) return i;
		if (c === '"' || c === "'") {
			i++;
			while (i < source.length && source[i] !== '\n') {
				if (source[i] === '\\') i += 2;
				else if (source[i++] === c) break;
			}
		} else if (c === '`') {
			i++;
			template();
		} else if (c === '{' && substitutions.length) {
			substitutions[substitutions.length - 1]++;
			i++;
		} else if (c === '}' && substitutions.length) {
			i++;
			if (substitutions[substitutions.length - 1]-- === 0) {
				substitutions.pop();
				template();
			}
		} else if (source.startsWith('/*', i)) {
			const close = source.indexOf('*/', i + 2);
			i = close < 0 ? source.length : close + 2;
		} else if (source.startsWith('//', i)) {
			const close = source.indexOf('\n', i);
			i = close < 0 ? source.length : close + 1;
		} else if (c === '/' && startsRegExp()) {
			const literal = /^\/(?:\\[^\n]|\[(?:\\[^\n]|[^\]\\\n])*\]|[^/\\[\n])+\//.exec(
				source.slice(i, i + 2000),
			);
			i += literal ? literal[0].length : 1;
		} else i++;
	}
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
