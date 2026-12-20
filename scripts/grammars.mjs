// Derives the grammar of each target from packages/vscode/syntaxes/xph.tmLanguage.json, whose
// server blocks are PHP. A TextMate grammar cannot read xph.config.ts, so each server language
// needs its own; the VS Code extension and the website choose between them.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = resolve(import.meta.dirname, '../packages/vscode');

/** Server language scopes by target, other than the base grammar's. */
const scopes = { rust: 'source.rust', go: 'source.go', js: 'source.ts' };

const phpSelector = 'L:meta.script.astro meta.lang.php - (meta.embedded.block source)';
const scriptSelector =
	'L:(meta.script.astro) (meta.lang.ts | meta.lang.typescript) - (meta.embedded.block source)';

export const readGrammar = async () =>
	JSON.parse(await readFile(resolve(directory, 'syntaxes/xph.tmLanguage.json'), 'utf8'));

/** Grammars named `xph-<target>`, with the scope `source.xph-<target>`. */
export function targetGrammars(grammar) {
	for (const selector of [phpSelector, scriptSelector])
		if (!grammar.injections[selector]) throw new Error(`The xph grammar has no ${selector}`);
	return Object.entries(scopes).map(([target, scope]) => {
		const derived = JSON.parse(
			JSON.stringify(grammar).replaceAll('"source.xph"', `"source.xph-${target}"`),
		);
		derived.name = `xph-${target}`;
		derived.fileTypes = [];
		// Embedded as browser scripts are: the line with `</script>` ends the block even when the
		// server language's grammar is in the middle of something.
		derived.injections[phpSelector] = JSON.parse(
			JSON.stringify(grammar.injections[scriptSelector]).replaceAll('"source.ts"', `"${scope}"`),
		);
		return derived;
	});
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	await mkdir(resolve(directory, 'dist'), { recursive: true });
	for (const grammar of targetGrammars(await readGrammar()))
		await writeFile(
			resolve(directory, `dist/${grammar.name}.tmLanguage.json`),
			JSON.stringify(grammar),
		);
}
