import type { ServerBlockLanguage } from '../target.js';

/** Go strings, raw strings, runes and comments may contain closing tags. */
function end(source: string, from: number): number {
	let i = from;
	while (i < source.length) {
		if (
			source.slice(i, i + 8).toLowerCase() === '</script' &&
			/^<\/script\s*>/i.test(source.slice(i))
		)
			return i;
		const c = source[i];
		if (c === '"' || c === "'") {
			i++;
			while (i < source.length && source[i] !== '\n') {
				if (source[i] === '\\') i += 2;
				else if (source[i++] === c) break;
			}
			continue;
		}
		if (c === '`') {
			const close = source.indexOf('`', i + 1);
			i = close < 0 ? source.length : close + 1;
			continue;
		}
		if (source.startsWith('/*', i)) {
			const close = source.indexOf('*/', i + 2);
			i = close < 0 ? source.length : close + 2;
			continue;
		}
		if (source.startsWith('//', i)) {
			const close = source.indexOf('\n', i);
			i = close < 0 ? source.length : close + 1;
			continue;
		}
		i++;
	}
	return -1;
}

/** `<script is:server>` blocks hold Go. */
export const goServerBlock: ServerBlockLanguage = { name: 'Go', languageId: 'go', end };
