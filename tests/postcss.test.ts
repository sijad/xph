import { it, expect } from 'vitest';
import { compile, createBuilder } from './fixtures/php.js';
import { mkdtemp, mkdir, realpath, symlink, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import svelte from '../packages/xph-islands/src/svelte.js';
import vue from '../packages/xph-islands/src/vue.js';

it.each(['cjs', 'mjs'])(
	'loads project postcss.config.%s after scoping and skips inline styles',
	async (extension) => {
		const root = await mkdtemp(join(tmpdir(), 'xph-postcss-'));
		try {
			await mkdir(join(root, 'src/nested'), { recursive: true });
			await writeFile(
				join(root, `postcss.config.${extension}`),
				`${extension === 'cjs' ? 'module.exports =' : 'export default'} {
          plugins: [{
            postcssPlugin: 'test-colors',
            async Once(root) {
              await Promise.resolve();
              root.walkDecls((decl) => { if (decl.value === 'brand') decl.value = 'purple'; });
              root.append({ selector: '.generated', nodes: [{ prop: 'color', value: 'purple' }] });
            }
          }]
        };`,
			);
			const source =
				'<p>Hello</p><style>p { color: brand }</style><style is:global>body { color: brand }</style><style is:inline>p { color: brand }</style>';
			const result = await compile(source, { filename: join(root, 'src/nested/Page.xph') });
			expect(result.diagnostics).toEqual([]);
			expect(result.assets).toHaveLength(2);
			// Plugins run on the scoped stylesheet, as in Astro, so rules they add are global.
			expect(result.assets[0].content).toContain('.generated{color:purple}');
			expect(result.assets[0].content).toContain('purple');
			expect(result.assets[1].content).toContain('body,.generated{color:purple}');
			expect(result.assets[1].content).not.toContain('data-xph-');
			expect(result.php).toContain('p { color: brand }');
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);

it('lets nesting plugins resolve & against a scoped or global parent', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-postcss-nesting-'));
	try {
		// A minimal nesting plugin: replaces & with the parent selector and flattens one level.
		await writeFile(
			join(root, 'postcss.config.cjs'),
			`module.exports = { plugins: [{
        postcssPlugin: 'test-nesting',
        Once(root) {
          root.walkRules((rule) => {
            if (rule.parent.type !== 'rule') return;
            const parent = rule.parent;
            rule.selector = rule.selector.replaceAll('&', parent.selector);
            parent.after(rule);
          });
        }
      }] };`,
		);
		const result = await compile(
			`<p class="card"></p><style>
:global(.wrap) { &::before { content: 'a' } &.on { color: red } }
.card { &:hover { color: blue } }
</style>`,
			{ filename: join(root, 'Page.xph') },
		);
		expect(result.diagnostics).toEqual([]);
		const css = result.assets[0].content;
		expect(css).toContain('.wrap:before{content:"a"}');
		expect(css).toContain('.wrap.on{color:red}');
		expect(css).toMatch(/\.card\[data-xph-\w+\]:hover\{color:#00f\}/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('reports configuration failures as asset diagnostics', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-postcss-error-'));
	try {
		await writeFile(join(root, 'postcss.config.cjs'), 'throw new Error("broken PostCSS config")');
		const result = await compile('<style>p { color: red }</style>', {
			filename: join(root, 'Page.xph'),
		});
		expect(
			result.diagnostics.some(
				(d) => d.severity === 'error' && d.message.includes('broken PostCSS config'),
			),
		).toBe(true);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('runs PostCSS again for unchanged components on rebuild', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-postcss-rebuild-'));
	try {
		await mkdir(join(root, 'src'));
		await writeFile(join(root, 'src/Page.xph'), '<style>p { color: brand }</style>');
		await writeFile(
			join(root, 'postcss.config.cjs'),
			`const fs = require('node:fs'); module.exports = { plugins: [{ postcssPlugin: 'external-color', Declaration(decl) { decl.value = fs.readFileSync(__dirname + '/color.txt', 'utf8'); } }] };`,
		);
		const build = createBuilder({ root });
		for (const color of ['red', 'purple']) {
			await writeFile(join(root, 'color.txt'), color);
			const result = await build({ write: false });
			expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			expect(result.components.get(join(root, 'src/Page.xph'))!.assets[0].content).toContain(color);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('resolves named plugins from the project and reports plugin warnings', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-postcss-plugins-'));
	try {
		await mkdir(join(root, 'node_modules/test-postcss-plugin'), { recursive: true });
		await writeFile(
			join(root, 'node_modules/test-postcss-plugin/package.json'),
			'{"name":"test-postcss-plugin","main":"index.cjs"}',
		);
		await writeFile(
			join(root, 'node_modules/test-postcss-plugin/index.cjs'),
			`module.exports = (options) => ({ postcssPlugin: 'test-postcss-plugin', Once(root, { result }) { root.walkDecls((decl) => { decl.value = options.color; }); result.warn('plugin warning'); } }); module.exports.postcss = true;`,
		);
		await writeFile(
			join(root, 'package.json'),
			JSON.stringify({ postcss: { plugins: { 'test-postcss-plugin': { color: 'purple' } } } }),
		);
		const result = await compile('<style>p { color: brand }</style>', {
			filename: join(root, 'Page.xph'),
		});
		expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		expect(
			result.diagnostics.some(
				(d) => d.severity === 'warning' && d.message.includes('plugin warning'),
			),
		).toBe(true);
		expect(result.assets[0].content).toContain('purple');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('minifies imported CSS after PostCSS output', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-postcss-imports-'));
	try {
		await writeFile(join(root, 'theme.css'), 'p {\n  color: red;\n}\n');
		await writeFile(
			join(root, 'postcss.config.cjs'),
			`module.exports = { plugins: [{ postcssPlugin: 'append', Once(root) { root.append({ selector: '.generated', nodes: [{ prop: 'color', value: 'purple' }] }); } }] };`,
		);
		const result = await compile("---\nimport './theme.css';\n---\n<p>Hello</p>", {
			filename: join(root, 'Page.xph'),
		});
		expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		expect(result.assets[0].content.trim()).toBe('p{color:red}.generated{color:purple}');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('gives plugins imported CSS as written, without merging its layers', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-postcss-layers-'));
	try {
		await writeFile(join(root, 'theme.css'), '@import "./utils.css";');
		await writeFile(
			join(root, 'utils.css'),
			'@layer utils { .a { margin: 0 0 } } @layer utils { .b { margin: 0 0 } }',
		);
		// Like postcss-extend-rule, which only handles the first rule of each top-level block.
		await writeFile(
			join(root, 'postcss.config.cjs'),
			`module.exports = { plugins: [{ postcssPlugin: 'first', OnceExit(root) { root.each((n) => { n.first.first.value += ' 1px'; }); } }] };`,
		);
		const result = await compile("---\nimport './theme.css';\n---\n<p>Hello</p>", {
			filename: join(root, 'Page.xph'),
		});
		expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		expect(result.assets[0].content.trim()).toBe('@layer utils{.a,.b{margin:0 0 1px}}');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('runs the plugins on each stylesheet of islands and scripts, after scoping', async () => {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-postcss-islands-')));
	try {
		await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
		const files = {
			'package.json': '{"type":"module"}',
			// Each stylesheet says which it is, and what its first selector was.
			'postcss.config.mjs': `import { basename } from 'node:path';
export default { plugins: [{ postcssPlugin: 'test-origin', Once(root, { result }) {
	const rules = [];
	root.walkRules((rule) => { rules.push(rule.selector); });
	root.append({ selector: '.seen', nodes: [{ prop: '--' + basename(result.opts.from).replace(/\\W+/g, '-'), value: JSON.stringify(rules.join()) }] });
	result.messages.push({ type: 'dependency', file: ${JSON.stringify(join(root, 'src/server.txt'))} });
	if (rules.includes('.warn')) result.warn('odd rule');
} }] };`,
			'src/Card.vue':
				'<template><b class="card">card</b></template>\n<style scoped>.card { color: red }</style>\n<style>.plain { color: red }</style>',
			'src/Meter.svelte': '<i class="meter">meter</i>\n<style>.meter { color: red }</style>',
			'src/base.css': '.base { color: red }',
			'src/script.css': '@import "./base.css";\n.warn { color: red }',
			'src/Page.xph':
				"---\nimport Card from './Card.vue';\nimport Meter from './Meter.svelte';\n---\n<Card /><Meter />\n<script>import './script.css';</script>",
		};
		await mkdir(join(root, 'src'));
		for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
		const result = await createBuilder({ root, renderers: [vue(), svelte()] })({ write: false });
		expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		expect(result.diagnostics.map((d) => d.message).join()).toContain('odd rule');
		const css = result.components
			.get(join(root, 'src/Page.xph'))!
			.assets.filter((a) => a.type === 'css')
			.map((a) => a.content)
			.join('');
		expect(css).toMatch(/--Card-vue-xph-style-0-css:"\.card\[data-v-\w+\]"/);
		expect(css).toContain('--Card-vue-xph-style-1-css:".plain"');
		expect(css).toMatch(/--Meter-svelte-xph-style-css:"\.meter\.svelte-\w+"/);
		expect(css).toContain('--script-css:".base,.warn"');
		// What plugins read is watched, but the server may read it too.
		for (const file of ['postcss.config.mjs', 'src/server.txt']) {
			expect(result.inputs).toContain(join(root, file));
			expect(result.browserInputs).not.toContain(join(root, file));
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
