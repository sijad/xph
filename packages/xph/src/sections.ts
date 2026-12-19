/** One heading of a Markdown guide with the text below it. */
export interface Section {
	slug: string;
	level: number;
	title: string;
	/** The heading and everything up to the next heading at its level or above. */
	markdown: string;
	/** The text up to the next heading of any level. */
	own: string;
}

const slugify = (title: string) =>
	title
		.toLowerCase()
		.replaceAll('`', '')
		.replaceAll('&', ' and ')
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-|-$/g, '');

const plain = (title: string) => title.replaceAll('`', '').trim();

/** Split a Markdown guide into nested sections; code fences never start one. */
export function splitSections(markdown: string): Section[] {
	const lines = markdown.trim().split('\n');
	const headings: { index: number; level: number; title: string }[] = [];
	let fenced = false;
	lines.forEach((line, index) => {
		if (line.startsWith('```')) fenced = !fenced;
		const match = !fenced && /^(#{1,3}) (.+)$/.exec(line);
		if (match) headings.push({ index, level: match[1].length, title: match[2].trim() });
	});
	const slugs = new Set<string>();
	return headings.map((heading, i) => {
		// A section runs to the next heading at its level or above; its own text, used
		// for keywords, stops at the first heading of any level so terms land on the
		// deepest section that mentions them.
		const next = headings.slice(i + 1).find((h) => h.level <= heading.level);
		const end = next ? next.index : lines.length;
		const ownEnd = headings[i + 1] ? Math.min(headings[i + 1].index, end) : end;
		let slug = heading.level === 1 ? 'index' : slugify(heading.title) || 'section';
		for (let n = 2; slugs.has(slug); n++) slug = `${slugify(heading.title)}-${n}`;
		slugs.add(slug);
		return {
			slug,
			level: heading.level,
			title: heading.title,
			markdown: lines.slice(heading.index, end).join('\n').trim(),
			own: lines.slice(heading.index + 1, ownEnd).join('\n'),
		};
	});
}

/** Terms a section is about: its heading, and the code and bold phrases in its prose. */
export function sectionTerms(section: Section): Set<string> {
	const terms = new Set<string>();
	const title = plain(section.title).toLowerCase();
	if (section.level > 1) {
		terms.add(title);
		for (const part of title.split(/\s+&\s+|,\s+/)) if (part !== title) terms.add(part);
	}
	const prose = section.own.replace(/^```[\s\S]*?^```/gm, '');
	for (const [, code] of prose.matchAll(/`([^`\n]+)`/g)) {
		const term = code.trim().replaceAll('\\|', '|');
		// Identifiers, directives, commands and short snippets; skip long code and bare punctuation.
		if (term.length >= 2 && term.length <= 40 && /\p{L}/u.test(term)) terms.add(`\`${term}\``);
	}
	for (const [, bold] of prose.matchAll(/\*\*([^*\n]+)\*\*/g)) {
		const term = plain(bold).toLowerCase();
		if (term.length >= 2 && term.length <= 40) terms.add(term);
	}
	return terms;
}
