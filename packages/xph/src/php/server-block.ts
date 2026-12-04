import type { ServerBlockLanguage } from '../target.js';

// PHP strings, comments and heredocs may contain apparent closing HTML tags.
function end(source: string, from: number): number {
	let i = from;
	while (i < source.length) {
		if (
			source.slice(i, i + 8).toLowerCase() === '</script' &&
			/^<\/script\s*>/i.test(source.slice(i))
		)
			return i;
		const c = source[i];
		if (c === '"' || c === "'" || c === '`') {
			const quote = c;
			i++;
			while (i < source.length) {
				if (source[i] === '\\') i += 2;
				else if (source[i++] === quote) break;
			}
			continue;
		}
		if (source.startsWith('/*', i)) {
			const end = source.indexOf('*/', i + 2);
			i = end < 0 ? source.length : end + 2;
			continue;
		}
		if (source.startsWith('//', i) || (c === '#' && source[i + 1] !== '[')) {
			const end = source.indexOf('\n', i);
			i = end < 0 ? source.length : end + 1;
			continue;
		}
		if (source.startsWith('<<<', i)) {
			const match = /^<<<[ \t]*['"]?([a-zA-Z_]\w*)['"]?[^\r\n]*\r?\n/.exec(source.slice(i));
			if (match) {
				i += match[0].length;
				const end = new RegExp('^[ \\t]*' + match[1] + '(?=[; ,)\\r\\n]|$)', 'm').exec(
					source.slice(i),
				);
				i = end ? i + end.index + end[0].length : source.length;
				continue;
			}
		}
		i++;
	}
	return -1;
}

/** `<script is:server>` blocks hold PHP. */
export const phpServerBlock: ServerBlockLanguage = { name: 'PHP', languageId: 'php', end };
