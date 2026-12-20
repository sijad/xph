import { position, offsetAt as offset, type CompileResult } from 'xph';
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
	async format(
		uri: string,
		source: string,
		blocks: { code: string; contentStart: number }[],
		options: any,
	) {
		await this.start();
		const edits = [];
		for (const block of blocks) {
			// Format each block independently so compiler wrapper indentation cannot leak into source.
			const target = uri + `.format-${++this.sequence}.php`;
			const code = '<?php\n' + block.code;
			this.send('textDocument/didOpen', {
				textDocument: { uri: target, languageId: 'php', version: 1, text: code },
			});
			try {
				const response = await this.request('textDocument/formatting', {
					textDocument: { uri: target },
					options,
				});
				if (!response?.length) continue;
				const changes = response
					.map((edit: any) => ({
						start: offset(code, edit.range.start),
						end: offset(code, edit.range.end),
						text: edit.newText,
					}))
					.sort((a: any, b: any) => b.start - a.start);
				let formatted = code,
					boundary = code.length,
					valid = true;
				for (const change of changes) {
					if (change.start < 0 || change.end < change.start || change.end > boundary) {
						valid = false;
						break;
					}
					formatted = formatted.slice(0, change.start) + change.text + formatted.slice(change.end);
					boundary = change.start;
				}
				if (!valid || !formatted.startsWith('<?php')) continue;
				const eol = source.includes('\r\n') ? '\r\n' : '\n';
				const leading =
					/^[ \t]*\r?\n/.exec(block.code)?.[0] ?? /^[ \t]*/.exec(block.code)?.[0] ?? '';
				const trailing =
					/\r?\n[ \t]*$/.exec(block.code)?.[0] ?? /[ \t]*$/.exec(block.code)?.[0] ?? '';
				const indentation = /^(?:[ \t]*\r?\n)*([ \t]*)/.exec(block.code)![1];
				const body = formatted
					.slice(5)
					.replace(/^(?:[ \t]*\r?\n)+/, '')
					.trimEnd();
				const embedded = embedPHP(body, indentation);
				const content = leading.includes('\n') ? embedded : embedded.slice(indentation.length);
				const newText = leading + content.replace(/\r?\n/g, eol) + trailing;
				if (newText !== block.code)
					edits.push({
						range: {
							start: position(source, block.contentStart),
							end: position(source, block.contentStart + block.code.length),
						},
						newText,
					});
			} finally {
				this.send('textDocument/didClose', { textDocument: { uri: target } });
			}
		}
		return edits;
	}
}

// Restore the embedding margin after external formatting; never reindent literal contents.
function embedPHP(code: string, indentation: string) {
	const lines = code.split(/\r?\n/);
	const protectedLines = new Set<number>();
	let quote = '';
	let comment = false;
	let heredoc = '';
	for (let line = 0; line < lines.length; line++) {
		const text = lines[line];
		if (quote || heredoc) protectedLines.add(line);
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
	const margin = /^[ \t]*/.exec(lines[0])![0].length;
	return lines
		.map((line, i) =>
			protectedLines.has(i) || !line.trim()
				? line
				: indentation + line.slice(Math.min(margin, /^[ \t]*/.exec(line)![0].length)),
		)
		.join('\n');
}
