import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sectionTerms, splitSections, type Section } from './sections.js';

/** Documentation topics shipped with the package, so `xph docs` matches the installed version. */
export const docTopics = {
	reference: 'reference.md',
	start: 'README.md',
	php: 'php.md',
	rust: 'rust.md',
	go: 'go.md',
	js: 'js.md',
} as const;
export type DocTopic = keyof typeof docTopics | 'all';

/** The packaged docs (dist/docs), or the repository's when running from source. */
function docsDirectory(): string {
	const here = dirname(fileURLToPath(import.meta.url));
	const packaged = resolve(here, 'docs');
	return existsSync(packaged) ? packaged : resolve(here, '../../../docs');
}

interface DocSection extends Section {
	/** What `xph docs` takes to print just this section, such as `reference/named-slots`. */
	label: string;
}

/** How many sections a search prints; it lists the rest by label. */
const PRINTED = 3;

/** The sections that a search such as `named slots`, `set:html` or `reference/lists` is about. */
function findDocs(query: string): string {
	const sections = Object.keys(docTopics).flatMap((topic) =>
		splitSections(readDocs(topic)).map((section): DocSection => ({
			...section,
			label: section.slug === 'index' ? topic : `${topic}/${section.slug}`,
		})),
	);
	const wanted = query.trim().toLowerCase();
	const labelled = sections.find((section) => section.label === wanted);
	if (labelled) return labelled.markdown + '\n';
	const words = wanted.split(/\s+/).filter(Boolean);
	const score = (section: DocSection) => {
		const title = section.title.toLowerCase();
		const terms = [...sectionTerms(section)].map((term) => term.replaceAll('`', '').toLowerCase());
		const own = section.own.toLowerCase();
		if (title === wanted) return 5;
		if (terms.includes(wanted)) return title.includes(wanted) ? 4 : 3;
		if (words.every((word) => title.includes(word))) return 4;
		if (terms.some((term) => term.includes(wanted))) return 2;
		return words.every((word) => title.includes(word) || own.includes(word)) ? 1 : 0;
	};
	// A guide's introduction and group headings hold no text of their own worth printing.
	const matches = !words.length
		? []
		: sections
				.filter((section) => section.level > 1 && section.own.trim())
				.map((section) => ({ section, score: score(section) }))
				.filter((match) => match.score)
				.sort((a, b) => b.score - a.score);
	if (!matches.length)
		throw new Error(
			`No docs match "${query}". Topics: ${[...Object.keys(docTopics), 'all'].join(', ')}. Sections: ${sections
				.filter((section) => section.level > 1)
				.map((section) => section.label)
				.join(', ')}.`,
		);
	// Print only the best kind of match: a section about the words, not one that mentions them.
	const best = matches.filter((match) => match.score === matches[0].score).slice(0, PRINTED);
	const printed = best.map(({ section }) => `<!-- ${section.label} -->\n\n${section.markdown}`);
	const rest = matches.slice(best.length).map(({ section }) => `- npx xph docs ${section.label}`);
	return (
		[...printed, ...(rest.length ? [`More matches:\n\n${rest.join('\n')}`] : [])].join('\n\n') +
		'\n'
	);
}

/**
 * The Markdown of a topic; `all` joins getting started, the reference and the PHP, Rust, Go and JavaScript guides.
 * Anything else is searched for in their sections.
 */
export function readDocs(topic: string = 'reference'): string {
	if (topic === 'all')
		return (['start', 'reference', 'php', 'rust', 'go', 'js'] as const)
			.map((name) => readDocs(name))
			.join('\n\n');
	if (!Object.hasOwn(docTopics, topic)) return findDocs(topic);
	const directory = docsDirectory();
	const file = docTopics[topic as keyof typeof docTopics];
	// From source, the getting-started guide is the repository README.
	const path = existsSync(resolve(directory, file))
		? resolve(directory, file)
		: resolve(directory, '..', file);
	return readFileSync(path, 'utf8').trimEnd() + '\n';
}
