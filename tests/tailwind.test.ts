import { expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createBuilder } from './fixtures/php.js';
import react from '../packages/xph-islands/src/react.js';

it('resolves the paths of an imported stylesheet from its own folder', async () => {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-tailwind-paths-')));
	try {
		await symlink(resolve('examples/islands/node_modules'), join(root, 'node_modules'), 'junction');
		const files = {
			'postcss.config.mjs': "export default { plugins: { '@tailwindcss/postcss': {} } };",
			'src/styles/site.css':
				'@import "tailwindcss" source("./only");\n@import "./nested/more.css";',
			'src/styles/nested/more.css': '@source "./deep";',
			'src/styles/card.css': '@reference "./site.css";\n.card { @apply pt-5; }',
			'src/styles/only/a.html': '<p class="p-3">',
			'src/styles/nested/deep/b.html': '<p class="m-7">',
			// Where the paths would lead from the component.
			'src/pages/only/c.html': '<p class="p-9">',
			'src/pages/Page.xph':
				'---\nimport "../styles/site.css";\nimport "../styles/card.css";\n---\n<p>Page</p>',
		};
		for (const [name, text] of Object.entries(files)) {
			await mkdir(dirname(join(root, name)), { recursive: true });
			await writeFile(join(root, name), text);
		}
		const result = await createBuilder({ root })({ write: false });
		expect(result.diagnostics).toEqual([]);
		const css = result.components
			.get(join(root, 'src/pages/Page.xph'))!
			.assets.map((asset) => asset.content)
			.join('');
		expect(css).toContain('.p-3{');
		expect(css).toContain('.m-7{');
		expect(css).toMatch(/\.card\{padding-top:/);
		expect(css).not.toContain('.p-9{');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('generates Tailwind classes, also for one added to a component without styles', async () => {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-tailwind-')));
	try {
		await mkdir(join(root, 'src'));
		await symlink(resolve('examples/islands/node_modules'), join(root, 'node_modules'), 'junction');
		await writeFile(
			join(root, 'postcss.config.mjs'),
			"export default { plugins: { '@tailwindcss/postcss': {} } };",
		);
		// Tailwind scans the working directory, unless told otherwise.
		await writeFile(join(root, 'src/site.css'), '@import "tailwindcss" source(".");\n');
		const page = join(root, 'src/Page.xph');
		const card = join(root, 'src/Card.xph');
		await writeFile(
			page,
			'---\nimport "./site.css";\nimport Card from "./Card.xph";\n---\n<Card />',
		);
		await writeFile(card, '<p class="p-3">Card</p>');
		const build = createBuilder({ root });
		const css = async (changed?: string[]) => {
			const result = await build({ write: false, sourceOnly: !!changed, changed });
			expect(result.diagnostics).toEqual([]);
			return result.components.get(page)!.assets[0].content;
		};
		const first = await css();
		expect(first).toContain('.p-3{');
		expect(first).not.toContain('.m-7{');
		await writeFile(card, '<p class="p-3 m-7">Card</p>');
		expect(await css([card])).toContain('.m-7{');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

const page = (imports: string[], body: string) =>
	`---\n${imports
		.map((path) => {
			const [, name] = /(\w+)\.(?:tsx|xph)$/.exec(path) ?? [];
			return name ? `import ${name} from '${path}';` : `import '${path}';`;
		})
		.join('\n')}\n---\n${body}`;
const island = (...imports: string[]) =>
	`${imports.map((path) => `import '${path}';\n`).join('')}export default () => <b>text</b>;`;
const layout = { 'src/Layout.xph': page(['./site.css'], '<slot />') };

it.each<[string, Record<string, string>, string[]]>([
	[
		'a layout and a page',
		{ ...layout, 'src/Page.xph': page(['./site.css', './Layout.xph'], '<Layout>x</Layout>') },
		['site'],
	],
	[
		'a layout, and a page with another stylesheet',
		{
			...layout,
			'src/Page.xph': page(['./site.css', './other.css', './Layout.xph'], '<Layout>x</Layout>'),
		},
		['site', 'other'],
	],
	[
		'frontmatter and an island',
		{
			'src/A.tsx': island('./site.css', './other.css'),
			'src/Page.xph': page(['./site.css', './A.tsx'], '<A />'),
		},
		['site', 'other'],
	],
	[
		'frontmatter and a script',
		{ 'src/Page.xph': page(['./site.css'], "<p>x</p>\n<script>import './site.css';</script>") },
		['site'],
	],
	[
		'islands of two components',
		{
			'src/A.tsx': island('./site.css'),
			'src/B.tsx': island('./site.css', './other.css'),
			'src/Side.xph': page(['./B.tsx'], '<B />'),
			'src/Page.xph': page(['./A.tsx', './Side.xph'], '<A /><Side />'),
		},
		['site', 'other'],
	],
	[
		'one island in two components',
		{
			'src/A.tsx': island('./site.css', './other.css'),
			'src/Side.xph': page(['./A.tsx'], '<A />'),
			'src/Page.xph': page(['./A.tsx', './Side.xph'], '<A /><Side />'),
		},
		// Always together, so in one file.
		['site other'],
	],
	[
		'islands that import in another order',
		{
			'src/A.tsx': island('./site.css', './other.css'),
			'src/B.tsx': island('./other.css', './site.css'),
			'src/Side.xph': page(['./B.tsx'], '<B />'),
			'src/Page.xph': page(['./A.tsx', './Side.xph'], '<A /><Side />'),
		},
		// A dependency's styles come first.
		['other', 'site'],
	],
])('loads a stylesheet once that is imported by %s', async (_, components, expected) => {
	for (const tailwind of [false, true]) {
		const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-tailwind-once-')));
		try {
			const files = {
				'package.json': '{"type":"module"}',
				'postcss.config.mjs': `export default { plugins: ${tailwind ? "{ '@tailwindcss/postcss': {} }" : '[]'} };`,
				'src/site.css': `${tailwind ? '@import "tailwindcss" source(".");\n' : ''}.site { color: red }`,
				'src/other.css': '.other { color: blue }',
				...components,
			};
			for (const [name, text] of Object.entries(files)) {
				await mkdir(dirname(join(root, name)), { recursive: true });
				await writeFile(join(root, name), text);
			}
			await symlink(
				resolve('examples/islands/node_modules'),
				join(root, 'node_modules'),
				'junction',
			);
			const result = await createBuilder({ root, renderers: [react()] })();
			expect(result.diagnostics).toEqual([]);
			// As a page loads them: a component's imports, its dependencies, then its other styles.
			const urls = new Set<string>();
			const visit = (id: string) => {
				const { assets, dependencies } = result.manifest[id];
				const add = (leading: boolean) => {
					for (const asset of assets)
						if (asset.type === 'css' && !!asset.leading === leading) urls.add(asset.url);
				};
				add(true);
				dependencies.forEach(visit);
				add(false);
			};
			visit('Page');
			const sheets = await Promise.all(
				[...urls].map((url) => readFile(join(result.outDir, url), 'utf8')),
			);
			expect(
				sheets.map((css) =>
					[...css.matchAll(/\.(site|other)\{/g)].map(([, name]) => name).join(' '),
				),
			).toEqual(expected);
			expect(sheets.join('').split('box-sizing:border-box')).toHaveLength(tailwind ? 2 : 1);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}
});
