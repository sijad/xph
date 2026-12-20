import type { CompileResult } from 'xph';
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
