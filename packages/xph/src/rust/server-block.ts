import type { ServerBlockLanguage } from '../target.js';

/** Rust strings, raw strings, character literals and nested comments may contain closing tags. */
function end(source: string, from: number): number {
	let i = from;
	while (i < source.length) {
		if (
			source.slice(i, i + 8).toLowerCase() === '</script' &&
			/^<\/script\s*>/i.test(source.slice(i))
		)
			return i;
		const rawString = /^b?r(#*)"/.exec(source.slice(i, i + 260));
		if (rawString && !/[\w]/.test(source[i - 1] ?? '')) {
			const close = '"' + rawString[1];
			const end = source.indexOf(close, i + rawString[0].length);
			i = end < 0 ? source.length : end + close.length;
			continue;
		}
		const c = source[i];
		if (c === '"') {
			i++;
			while (i < source.length) {
				if (source[i] === '\\') i += 2;
				else if (source[i++] === '"') break;
			}
			continue;
		}
		if (c === "'") {
			// A character literal; otherwise a lifetime or label.
			const char = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/u.exec(
				source.slice(i, i + 16),
			);
			i += char ? char[0].length : 1;
			continue;
		}
		if (source.startsWith('/*', i)) {
			let depth = 0;
			while (i < source.length) {
				if (source.startsWith('/*', i)) {
					depth++;
					i += 2;
				} else if (source.startsWith('*/', i)) {
					depth--;
					i += 2;
					if (!depth) break;
				} else i++;
			}
			continue;
		}
		if (source.startsWith('//', i)) {
			const end = source.indexOf('\n', i);
			i = end < 0 ? source.length : end + 1;
			continue;
		}
		i++;
	}
	return -1;
}

/** `<script is:server>` blocks hold Rust. */
export const rustServerBlock: ServerBlockLanguage = { name: 'Rust', languageId: 'rust', end };
