// llms-full.txt: every guide in one file, so an agent reads the docs with one fetch.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const raw = 'https://raw.githubusercontent.com/sijad/xph/main/';

/** Guides in reading order, by repository path. */
export const llmsFullSources = [
	'packages/xph/README.md',
	'docs/reference.md',
	'docs/js.md',
	'docs/php.md',
	'docs/rust.md',
	'docs/go.md',
	'packages/xph-wordpress/README.md',
	'packages/xph-cloudflare/README.md',
	'packages/prettier-plugin-xph/README.md',
];

export async function llmsFull({ referenceFile = resolve(root, 'docs/reference.md') } = {}) {
	const parts = await Promise.all(
		llmsFullSources.map(async (path) => {
			const file = path === 'docs/reference.md' ? referenceFile : resolve(root, path);
			return `<!-- Source: ${raw}${path} -->\n\n${(await readFile(file, 'utf8')).trim()}`;
		}),
	);
	return `# xph documentation

> xph is a fast, typesafe template engine built for both humans and LLMs. It compiles typed Astro-like components to JavaScript, PHP, Rust or Go, scoped CSS, and bundled JavaScript. It is not Astro: frontmatter runs at build time, props are read as \`props.name\`, request-time data comes from a \`<script is:server>\` block in TypeScript, PHP, Rust or Go, templates support a fixed set of expressions, and React, Preact, Vue and Svelte components are islands that render only in the browser. In a project, \`npx xph docs\` prints these docs for the installed version, and \`npx xph check --format=json\` reports diagnostics with fix hints.

${parts.join('\n\n---\n\n')}
`;
}
