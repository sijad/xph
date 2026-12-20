/**
 * Language ids by target. They differ only in the grammar of server blocks, as a grammar cannot
 * read the project's config. `xph` is the one VS Code gives `.xph` files before their project is
 * known; its grammar is the PHP one.
 */
const languages = { php: 'xph', rust: 'xph-rust', go: 'xph-go', js: 'xph-js' };

export const languageIds = Object.values(languages);

export const isComponent = (document: { languageId: string }) =>
	languageIds.includes(document.languageId);

/**
 * The language id for a project's components, from the text of its xph.config.ts. The config is
 * not run, so a target that is not written as a literal keeps `xph`.
 */
export function projectLanguage(config: string): string {
	const code = config.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, '');
	const target = /\btarget['"]?\s*:\s*(['"`])(php|rust|go|js)\1/.exec(code)?.[2];
	return target ? languages[target as keyof typeof languages] : 'xph';
}
