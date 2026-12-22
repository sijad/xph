import { dirname } from 'node:path';
import { build } from 'rolldown';
import postcss, { type Root } from 'postcss';
import loadPostcssConfig from 'postcss-load-config';
import selectorParser from 'postcss-selector-parser';
import { checkBrowser } from './typescript.js';
import { addInputs, hash, type CompileContext } from './context.js';
import { bundleCSS, bundleInputs, cssPlugin, errorInputs, minifyCSS } from './bundle.js';
import { isTemplateElement, templateChildren, type TemplateNode } from './astro.js';
import type { Frontmatter } from './frontmatter.js';

/** Bundle a component `<script>` into one minified browser module. */
async function bundleScript(code: string, filename: string, inputs: Set<string>) {
	const entry = '\0xph-script';
	try {
		const output = await build({
			input: entry,
			platform: 'browser',
			logLevel: 'silent',
			plugins: [
				{
					name: 'xph-script',
					resolveId(source, importer) {
						if (source === entry) return entry;
						if (importer === entry) return this.resolve(source, filename, { skipSelf: true });
					},
					load: (id) => (id === entry ? { code, moduleType: 'ts' } : undefined),
				},
				cssPlugin(inputs),
			],
			write: false,
			output: { format: 'esm', minify: true, codeSplitting: false },
		});
		for (const file of bundleInputs(output)) inputs.add(file);
		return output.output[0].code;
	} catch (e) {
		for (const file of errorInputs(e)) inputs.add(file);
		throw e;
	}
}

/** Collects a component's `<style>`/`<script>` assets; inline ones stay in the template as text. */
export class Assets {
	/** `is:inline` elements and their source text, emitted verbatim by lowering. */
	readonly inline = new Map<TemplateNode, string>();
	private postcssConfig?: ReturnType<typeof loadPostcssConfig>;
	constructor(private ctx: CompileContext) {}

	get hasCSS() {
		return this.ctx.result.assets.some((a) => a.type === 'css');
	}

	/** Extract assets before lowering so JSX-created nodes receive the same scope as static nodes. */
	async extract(ast: TemplateNode, fm: Frontmatter) {
		if (fm.cssImports.length) await this.cssImports(fm);
		await this.visit(ast);
	}

	/** Run the project's PostCSS plugins; `prepare` runs on the parsed stylesheet before them. */
	private async process(
		text: string,
		offset: number,
		prepare?: (css: Root) => void,
	): Promise<Root> {
		const { filename, diagnostics } = this.ctx;
		this.postcssConfig ??= loadPostcssConfig(
			{ cwd: dirname(filename), env: process.env.NODE_ENV ?? 'production' },
			dirname(filename),
		);
		let config;
		try {
			config = await this.postcssConfig;
		} catch (error) {
			if (error instanceof Error && error.message.startsWith('No PostCSS Config found in:')) {
				const css = postcss.parse(text, { from: filename });
				prepare?.(css);
				return css;
			}
			throw error;
		}
		// Plugins see the scoped stylesheet, as in Astro, so a nesting plugin resolves `&` against
		// a parent that is already scoped or global. Once listeners run in plugin order, first.
		const plugins = prepare
			? [{ postcssPlugin: 'xph-scope', Once: prepare }, ...config.plugins]
			: config.plugins;
		const processed = await postcss(plugins).process(text, {
			...config.options,
			from: filename,
			map: false,
		});
		// Plugins report the files they read; directory dependencies such as Tailwind's
		// content scan would cover the whole project, so they are not tracked.
		addInputs(this.ctx, [
			config.file,
			...processed.messages.flatMap((m) =>
				m.type === 'dependency' && typeof m.file === 'string' ? [m.file] : [],
			),
		]);
		for (const warning of processed.warnings())
			diagnostics.push({
				source: 'xph',
				severity: 'warning',
				start: offset,
				end: offset,
				message: `PostCSS: ${warning.toString()}`,
			});
		// Component styles are single stylesheets; postcss only produces a Document for custom syntaxes.
		return processed.root as Root;
	}

	private async cssImports(fm: Frontmatter) {
		const { ctx } = this;
		const inputs = new Set<string>();
		try {
			const built = await bundleCSS(
				fm.cssImports.map((path) => `@import ${JSON.stringify(path)};`).join('\n'),
				dirname(ctx.filename),
				inputs,
			);
			// Minify after PostCSS so plugin output is minified too.
			const processed = await this.process(built.toString(), fm.start);
			const content = minifyCSS(processed, ctx.filename + '.css');
			ctx.result.assets.push({
				type: 'css',
				content,
				filename: `${hash(content)}.css`,
				leading: true,
			});
		} catch (e) {
			ctx.error(`Asset: ${(e as Error).message}`, fm.start, fm.start + fm.code.length);
		} finally {
			addInputs(ctx, inputs);
		}
	}

	private async visit(n: TemplateNode): Promise<void> {
		if (!isTemplateElement(n) || (n.name !== 'script' && n.name !== 'style')) {
			for (const c of templateChildren(n)) await this.visit(c);
			return;
		}
		const { ctx } = this;
		const { source, filename, error } = ctx;
		if (n.attributes.some((a) => a.name === 'is:inline')) {
			for (const a of n.attributes) {
				if (a.kind !== 'empty' && a.kind !== 'quoted')
					error('Runtime interpolation in scripts and styles is unsupported.', a.start);
				if (a.name === 'is:inline' && a.kind !== 'empty')
					error('is:inline must be a boolean directive.', a.start);
			}
			let value = source.slice(n.start, n.end);
			for (const a of [...n.attributes].reverse())
				if (a.name === 'is:inline') {
					const offset = a.start - n.start;
					value = value.slice(0, offset).trimEnd() + value.slice(a.end - n.start);
				}
			this.inline.set(n, value);
			return;
		}
		const text = n.children.map((c) => ('value' in c ? c.value : '')).join('');
		if (n.name === 'script')
			ctx.diagnostics.push(
				...checkBrowser(text, filename + '.browser.ts', source.indexOf('>', n.start) + 1),
			);
		for (const a of n.attributes)
			if (a.name !== 'lang' && a.name !== 'is:global')
				error('Unsupported asset attribute ' + a.name, a.start);
		if (
			n.attributes.some((a) => a.kind === 'expression') ||
			n.children.some((c) => c.type !== 'text')
		) {
			error('Runtime interpolation in scripts and styles is unsupported.', n.start);
			return;
		}
		const inputs = new Set<string>();
		try {
			let content = text;
			const type = n.name === 'style' ? 'css' : 'js';
			if (type === 'css') {
				const global = n.attributes.some((a) => a.name === 'is:global');
				const css = await this.process(
					text,
					n.start,
					global ? undefined : (root) => scopeStyles(root, ctx),
				);
				content = css.toString();
			}
			if (type === 'js' && ctx.options.deferScripts) {
				ctx.result.assets.push({ type, content, filename: `${hash(content)}.js` });
				return;
			}
			content =
				type === 'css'
					? minifyCSS(await bundleCSS(content, dirname(filename), inputs), filename + '.css')
					: await bundleScript(content, filename, inputs);
			ctx.result.assets.push({ type, content, filename: `${hash(content)}.${type}` });
		} catch (e) {
			error(`Asset: ${(e as Error).message}`, n.start);
		} finally {
			addInputs(ctx, inputs);
		}
	}
}

/** Suffix keyframes with the component id and add the scope marker to every compound selector. */
function scopeStyles(css: Root, ctx: CompileContext) {
	const { id, strategy, scopeAttribute, scopeClass } = ctx;
	const animations = new Map<string, string>();
	css.walkAtRules(/keyframes$/, (rule) => {
		const name = rule.params.trim();
		animations.set(name, name + '-' + id);
		rule.params = name + '-' + id;
	});
	css.walkDecls(/^(animation|animation-name)$/, (decl) => {
		decl.value = decl.value.replace(/[-\w]+/g, (word) => animations.get(word) ?? word);
	});
	const markerSelector =
		strategy === 'attribute'
			? `[${scopeAttribute}]`
			: strategy === 'class'
				? `.${scopeClass}`
				: `:where(.${scopeClass})`;
	css.walkRules((rule) => {
		if (rule.parent?.type === 'atrule' && /keyframes$/i.test((rule.parent as any).name)) return;
		rule.selector = selectorParser((selectors: any) => {
			// `.a .b:hover` becomes `.a[m] .b[m]:hover`: the marker goes before the first
			// pseudo of each compound, and compounds that are only `:global(...)` are left alone.
			// So is a compound with `&`, like Astro: the parent rule is already scoped or global.
			selectors.each((sel: any) => {
				let compound: any[] = [];
				const finish = () => {
					if (
						!compound.some((node) => node.type === 'nesting') &&
						compound.some((node) => node.type !== 'pseudo' || node.value !== ':global')
					) {
						const marker = (selectorParser().astSync(markerSelector) as any).first.first.clone();
						const pseudo = compound.find((node) => node.type === 'pseudo');
						if (pseudo) sel.insertBefore(pseudo, marker);
						else sel.insertAfter(compound.at(-1), marker);
					}
					compound = [];
				};
				// Work on a snapshot because inserting nodes mutates the selector.
				// oxlint-disable-next-line unicorn/no-useless-spread -- finish() mutates sel.nodes.
				for (const node of [...sel.nodes]) {
					if (node.type === 'combinator') finish();
					else compound.push(node);
				}
				finish();
			});
			// Unwrap after scoping so global contents never receive a marker. A selector with
			// `:global(.x, .y)` expands into one selector per alternative, which preserves
			// specificity (unlike :is()). Repeat until no :global remains, innermost included.
			while (true) {
				let global: any;
				selectors.walkPseudos((node: any) => {
					if (!global && node.value === ':global') global = node;
				});
				if (!global) break;
				if (!global.nodes?.length || global.nodes.some((node: any) => !node.nodes?.length))
					throw new Error(':global() requires a selector.');
				const parent = global.parent;
				const index = parent.nodes.indexOf(global);
				for (const alternative of global.nodes) {
					const expanded = parent.clone();
					expanded.nodes[index].replaceWith(...alternative.nodes.map((node: any) => node.clone()));
					parent.parent.insertBefore(parent, expanded);
				}
				parent.remove();
			}
		}).processSync(rule.selector);
	});
}
