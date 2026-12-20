import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { beforeAll, expect, it } from 'vitest';
import textmate from 'vscode-textmate';
import oniguruma from 'vscode-oniguruma';
import { targetGrammars } from '../scripts/grammars.mjs';
import { projectLanguage } from '../packages/vscode/src/languages.js';
import vscodePackage from '../packages/vscode/package.json' with { type: 'json' };

const require = createRequire(import.meta.url);
let grammar: textmate.IGrammar;
const derived = new Map<string, textmate.IGrammar>();
beforeAll(async () => {
	await oniguruma.loadWASM(await readFile(require.resolve('vscode-oniguruma/release/onig.wasm')));
	const source = JSON.parse(
		await readFile(
			new URL('../packages/vscode/syntaxes/xph.tmLanguage.json', import.meta.url),
			'utf8',
		),
	);
	const registry = new textmate.Registry({
		onigLib: Promise.resolve(oniguruma),
		loadGrammar: async (scopeName) => {
			const own = [source, ...targetGrammars(source)].find((g) => g.scopeName === scopeName);
			if (own) return own;
			// Stand-ins isolate the embedding boundaries from VS Code's bundled grammars.
			return { scopeName, patterns: [{ match: '.', name: `test.embedded.${scopeName}` }] };
		},
	});
	grammar = (await registry.loadGrammar('source.xph'))!;
	for (const target of ['rust', 'go', 'js'])
		derived.set(target, (await registry.loadGrammar(`source.xph-${target}`))!);
});
function tokenize(source: string, using = grammar) {
	let state = textmate.INITIAL;
	return source.split('\n').map((line) => {
		const result = using.tokenizeLine(line, state);
		state = result.ruleStack;
		return result.tokens.map((token) => ({
			text: line.slice(token.startIndex, token.endIndex),
			scopes: token.scopes,
		}));
	});
}

it.each([
	'<script is:server>',
	'<script id="setup" is:server>',
	'<script is:server id="setup">',
	'<script\n is:server\n>',
])('embeds tagless PHP after %s and returns to markup', (opening) => {
	const lines = tokenize(`${opening}\n$title = "Hello";\n</script>\n<h1>{server.title}</h1>`);
	const php = lines.at(-3)!;
	expect(php.some((token) => token.scopes.includes('test.embedded.source.php'))).toBe(true);
	expect(lines.at(-1)!.every((token) => !token.scopes.includes('source.php'))).toBe(true);
	expect(lines.at(-1)!.some((token) => token.scopes.includes('entity.name.tag.astro'))).toBe(true);
});
it('embeds PHP in a single-line block and closes before following markup', () => {
	const [tokens] = tokenize('<script is:server>return [];</script><p>Hi</p>');
	expect(tokens.some((token) => token.scopes.includes('source.php'))).toBe(true);
	expect(
		tokens.some(
			(token) =>
				token.text === 'p' &&
				token.scopes.includes('entity.name.tag.astro') &&
				!token.scopes.includes('source.php'),
		),
	).toBe(true);
});
it('retains Astro frontmatter, expressions, scripts, and style embeddings', () => {
	const lines = tokenize(
		'---\nconst title: string = "hi";\n---\n<h1>{title}</h1>\n<script>\nconsole.log(title);\n</script>\n<style>\nh1 { color: red }\n</style>',
	);
	for (const [line, scope] of [
		[1, 'source.ts'],
		[3, 'source.tsx'],
		[5, 'source.js'],
		[8, 'source.css'],
	] as const)
		expect(lines[line].some((token) => token.scopes.includes(scope))).toBe(true);
});

it.each([
	['rust', 'source.rust'],
	['go', 'source.go'],
	['js', 'source.ts'],
])('embeds the %s server language', (target, scope) => {
	const using = derived.get(target)!;
	for (const opening of ['<script is:server>', '<script\n is:server id="a"\n>']) {
		const lines = tokenize(
			`---\nconst a = 1;\n---\n${opening}\ncode\n</script>\n<h1>{a}</h1>\n<script>\nb\n</script>`,
			using,
		);
		const has = (line: number, name: string) =>
			lines.at(line)!.some((token) => token.scopes.includes(name));
		expect(has(1, 'source.ts')).toBe(true);
		expect(has(-6, scope)).toBe(true);
		expect(has(-6, 'source.php')).toBe(false);
		expect(has(-4, 'entity.name.tag.astro')).toBe(true);
		expect(has(-4, scope)).toBe(false);
		expect(has(-2, 'source.js')).toBe(true);
	}
	const [tokens] = tokenize('<script is:server>code</script><p>Hi</p>', using);
	expect(tokens.find((token) => token.text === 'p')!.scopes).not.toContain(scope);
	expect(tokens.some((token) => token.scopes.includes(scope))).toBe(true);
});
it('contributes a VS Code grammar for every target', () => {
	for (const target of ['rust', 'go', 'js']) {
		const language = projectLanguage(`export default { target: '${target}' };`);
		expect(vscodePackage.contributes.languages.map(({ id }) => id)).toContain(language);
		expect(vscodePackage.contributes.grammars).toContainEqual(
			expect.objectContaining({
				language,
				scopeName: `source.${language}`,
				path: `./dist/${language}.tmLanguage.json`,
			}),
		);
	}
});
it.each([
	["export default { srcDir: 'src' };", 'xph'],
	["export default { target: 'php' };", 'xph'],
	['export default { "target": "js" } satisfies Config;', 'xph-js'],
	[
		"// target: 'rust'\nexport default {\n\tassetBase: 'https://a.b/', target: 'go' as const };",
		'xph-go',
	],
	["/* target: 'rust' */ export default { target: 'nope' };", 'xph'],
])('reads the language of %s', (config, language) => {
	expect(projectLanguage(config)).toBe(language);
});
