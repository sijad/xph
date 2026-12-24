import { it, expect } from 'vitest';
import { bundleCSS, joinCSS, minifyCSS } from '../packages/xph/src/bundle.js';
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
		// `a.css` only has rules that `b.css` repeats.
		expect(compiled.assets.map((asset) => asset.content.trim())).toEqual([
			'@media print{@layer p{.a{color:#fff}}}',
			'@import "https://example.com/font.css";.a{color:red}.a,.b{color:#000}.b{color:#00f}',
		]);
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
			return compiled.assets.map((asset) => asset.content.trim());
		};
		expect(await css('https://x.test/z.css', '//x.test/w.css')).toEqual([
			'@import "https://x.test/z.css";',
			'@import "//x.test/w.css";',
		]);
		expect(await css('./layers.css')).toEqual([
			'@layer reset,base;@import "https://x.test/y.css" layer(base);@layer reset{a{color:red}}',
		]);
		// The same in the stylesheets of a script, which are joined. No layer comes between imports,
		// where it would end them.
		await writeFile(
			join(root, 'last.css'),
			'@layer last; @import url("https://x.test/z.css"); a { color: green }',
		);
		await mkdir(join(root, 'src'));
		await writeFile(
			join(root, 'src/Page.xph'),
			"<p>Hello</p>\n<script>\nimport '../first.css';\nimport '../layers.css';\nimport '../last.css';\n</script>",
		);
		const result = await createBuilder({ root })();
		expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		const [joined] = result.components
			.get(join(root, 'src/Page.xph'))!
			.assets.filter((asset) => asset.type === 'css');
		expect(joined.content).toMatch(
			/^@layer first,reset,base,last;@import "https:\/\/x\.test\/y\.css" layer\(base\);@import "https:\/\/x\.test\/z\.css";/,
		);
		expect(joined.content).toContain('@layer first{a{color:#00f}}');
		expect(joined.content).toContain('@layer reset{a{color:red}}');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('joins stylesheets without repeating their rules, also those in layers', async () => {
	const parse = (css: string) => bundleCSS(css, tmpdir(), new Set());
	const joined = joinCSS([
		await parse('@layer a { p { color: red } } @layer b { p { color: blue } } i { top: 0 }'),
		await parse('@layer a { p { color: red } } b { top: 0 } i { top: 0 }'),
	]);
	// `a` is still declared before `b`, which wins.
	expect(minifyCSS(joined, 'joined.css').trim()).toBe(
		'@layer a{p{color:red}}@layer b{p{color:#00f}}b,i{top:0}',
	);
});
