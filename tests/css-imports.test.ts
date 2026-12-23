import { it, expect } from 'vitest';
import { compile, createBuilder } from './fixtures/php.js';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('bundles global frontmatter CSS imports and refreshes nested styles on rebuild', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-css-import-'));
	try {
		await mkdir(join(root, 'src'));
		await writeFile(
			join(root, 'src/Page.xph'),
			`---\nimport './styles.css';\nconst title = 'Hello';\n---\n<h1>{title}</h1>`,
		);
		await writeFile(
			join(root, 'src/styles.css'),
			'@import "./nested.css"; body { margin: 0 } @font-face { font-family: Omnes; src: url("./fonts/omnes-regular.woff2") format("woff2"); }',
		);
		const build = createBuilder({ root });
		for (const color of ['purple', 'green']) {
			await writeFile(join(root, 'src/nested.css'), `h1 { color: ${color} }`);
			const result = await build();
			expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			const component = result.components.get(join(root, 'src/Page.xph'))!;
			expect(component.imports).toEqual({});
			expect(component.php).toContain('Hello');
			expect(component.assets).toHaveLength(1);
			expect(component.assets[0].content).toContain(`h1{color:${color}}`);
			expect(component.assets[0].content).toContain('body{margin:0}');
			expect(component.assets[0].content).toContain('./fonts/omnes-regular.woff2');
			expect(component.assets[0].content).not.toContain('data-xph-');
			expect(result.manifest.Page.assets[0].type).toBe('css');
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('preserves runtime asset URLs in style blocks', async () => {
	const result = await compile('<style>p { background: url("./images/background.png") }</style>');
	expect(result.diagnostics).toEqual([]);
	expect(result.assets[0].content).toContain('./images/background.png');
});

it('reports missing stylesheets and rejects CSS bindings', async () => {
	for (const statement of [`import './missing.css';`, `import styles from './styles.css';`]) {
		const result = await compile(`---\n${statement}\n---\n<p>Hello</p>`);
		expect(
			result.diagnostics.some(
				(d) => d.severity === 'error' && /CSS imports|Could not resolve/.test(d.message),
			),
		).toBe(true);
	}
});

it('bundles CSS that component scripts reach only through dynamic imports', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-css-dynamic-'));
	try {
		await mkdir(join(root, 'src'));
		await writeFile(
			join(root, 'src/Page.xph'),
			`<p>Hello</p>\n<script>\nimport('./modal.ts').then((m) => m.open());\n</script>`,
		);
		await writeFile(
			join(root, 'src/modal.ts'),
			`import './modal.css';\nexport function open() { document.body.dataset.modal = '1'; }`,
		);
		await writeFile(join(root, 'src/modal.css'), '.modal { color: red }');
		const result = await createBuilder({ root })();
		expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		const css = [...result.components.values()]
			.flatMap((c) => c.assets)
			.filter((a) => a.type === 'css');
		expect(css.map((a) => a.content).join('')).toContain('.modal{color:red}');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('bundles stylesheets that scripts import dynamically', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-css-dynamic-direct-'));
	try {
		await mkdir(join(root, 'src'));
		// Component scripts type-check `import('./x.css')`; script modules can use it too.
		// Each stylesheet is imported lazily, so Rolldown gives it a chunk of its own.
		await writeFile(
			join(root, 'src/Page.xph'),
			`<p>Hello</p>\n<script>\nimport { openModal } from './modal.ts';\nif (document.body.dataset.page) import('./page.css');\nopenModal();\n</script>`,
		);
		await writeFile(
			join(root, 'src/modal.ts'),
			`export function openModal() { if (document.body.dataset.modal) import('./modal.css'); }`,
		);
		await writeFile(join(root, 'src/modal.css'), '.modal { color: red }');
		await writeFile(join(root, 'src/page.css'), '.page { color: blue }');
		const result = await createBuilder({ root })();
		expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		const css = [...result.components.values()]
			.flatMap((c) => c.assets)
			.filter((a) => a.type === 'css')
			.map((a) => a.content)
			.join('');
		expect(css).toContain('.modal{color:red}');
		expect(css).toContain('.page{color:#00f}');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('still reports dynamic imports of missing scripts', async () => {
	const result = await compile(`<p>Hello</p>\n<script>\nimport('./missing.ts');\n</script>`);
	expect(result.diagnostics.some((d) => /Cannot find module/.test(d.message))).toBe(true);
});

it('keeps the last copy of a repeated import, and remote imports first', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-css-repeat-'));
	try {
		const files = {
			'a.css': '@import "./reset.css"; .a { color: red }',
			'b.css': '@import "https://example.com/font.css"; @import "./reset.css"; .b { color: blue }',
			'reset.css': '@import "./a.css"; .a, .b { color: black }',
			'print.css': '.a { color: white }',
			'media.css': '@import "./print.css" layer(p) print;',
		};
		for (const [name, css] of Object.entries(files)) await writeFile(join(root, name), css);
		const compiled = await compile(
			"---\nimport './a.css';\nimport './media.css';\nimport './b.css';\n---\n<p>Hello</p>",
			{ filename: join(root, 'Page.xph') },
		);
		expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		expect(compiled.assets[0].content.trim()).toBe(
			'@import "https://example.com/font.css";@media print{@layer p{.a{color:#fff}}}.a{color:red}.a,.b{color:#000}.b{color:#00f}',
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('keeps remote stylesheets that frontmatter imports, and the order of layers', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-css-remote-'));
	try {
		await writeFile(
			join(root, 'layers.css'),
			'@layer reset, base; @import url("https://x.test/y.css") layer(base); @layer reset { a { color: red } }',
		);
		await writeFile(join(root, 'first.css'), '@layer first { a { color: blue } }');
		const css = async (...imports: string[]) => {
			const compiled = await compile(
				`---\n${imports.map((path) => `import '${path}';`).join('\n')}\n---\n<p>Hello</p>`,
				{ filename: join(root, 'Page.xph') },
			);
			expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			return compiled.assets[0].content.trim();
		};
		expect(await css('https://x.test/z.css', '//x.test/w.css')).toBe(
			'@import "https://x.test/z.css";@import "//x.test/w.css";',
		);
		expect(await css('./layers.css')).toBe(
			'@layer reset,base;@import "https://x.test/y.css" layer(base);@layer reset{a{color:red}}',
		);
		// Layers of an earlier stylesheet stay before those of a later one, and no layer comes
		// between imports, where it would end them.
		const all = await css('./first.css', './layers.css', 'https://x.test/z.css');
		expect(all).toMatch(
			/^@layer first,reset,base;@import "https:\/\/x\.test\/y\.css" layer\(base\);@import "https:\/\/x\.test\/z\.css";/,
		);
		expect(all).toContain('@layer first{a{color:#00f}}');
		expect(all).toContain('@layer reset{a{color:red}}');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
