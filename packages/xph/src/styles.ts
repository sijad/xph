import { dirname, resolve } from 'node:path';
import { build } from 'rolldown';
import type { Root } from 'postcss';
import selectorParser from 'postcss-selector-parser';
import { aliasPlugin, isExistingFile, withoutAlias } from './aliases.js';
import { svgPlugin } from './images.js';
import { checkBrowser } from './typescript.js';
import { addInputs, hash, type CompileContext } from './context.js';
import {
	bundleCSS,
	bundleCSSFile,
	bundleCSSFiles,
	bundleInputs,
	cssPlugin,
	dropRepeated,
	errorInputs,
	isRemote,
	joinCSS,
	loadPostCSS,
	minifyCSS,
	remoteCSS,
	resolveCSS,
	runPostCSS,
	type PostCSS,
} from './bundle.js';
import { compileSass, SassError } from './sass.js';
import { isTemplateElement, tagName, templateChildren, type TemplateNode } from './astro.js';
import type { Frontmatter } from './frontmatter.js';

/** Bundle a component `<script>` into one minified browser module. */
async function bundleScript(code: string, filename: string, inputs: Set<string>, root: string) {
	const entry = '\0xph-script';
	try {
		const output = await build({
			input: entry,
			platform: 'browser',
			logLevel: 'silent',
			plugins: [
				aliasPlugin(inputs, (importer) => (importer === entry ? filename : undefined)),
				{
					name: 'xph-script',
					resolveId(source, importer) {
						if (source === entry) return entry;
						if (importer === entry) return this.resolve(source, filename, { skipSelf: true });
					},
					load: (id) => (id === entry ? { code, moduleType: 'ts' } : undefined),
				},
				svgPlugin(true),
				cssPlugin(inputs, root),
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

/** The project's PostCSS plugins, whose warnings are about the code at `offset`. */
async function projectPlugins(ctx: CompileContext, offset: number): Promise<PostCSS> {
	ctx.postcss ??= loadPostCSS(dirname(ctx.filename));
	return {
		config: await ctx.postcss,
		read: (file) => addInputs(ctx, [file]),
		warn: (message) =>
			ctx.diagnostics.push({
				source: 'xph',
				severity: 'warning',
				start: offset,
				end: offset,
				message,
			}),
	};
}

/** The CSS module that a component's frontmatter imports at `offset`. */
export async function readCSSModule(ctx: CompileContext, path: string, offset: number) {
	const inputs = new Set<string>();
	try {
		return await bundleCSSFiles(
			resolveCSS(path, dirname(ctx.filename)),
			inputs,
			await projectPlugins(ctx, offset),
			ctx.options.root ?? process.cwd(),
		);
	} finally {
		addInputs(ctx, inputs);
	}
}

/** The `type`s of scripts that run. Others, such as `application/ld+json`, hold data. */
const PROGRAM = /^(?:module|(?:text|application)\/(?:x-)?(?:java|ecma|type)script)?$/i;

const isData = (n: TemplateNode) =>
	isTemplateElement(n) &&
	n.name === 'script' &&
	n.attributes.some((a) => a.name === 'type' && a.kind === 'quoted' && !PROGRAM.test(a.value));

/** Collects a component's `<style>`/`<script>` assets; inline ones stay in the template as text. */
export class Assets {
	/** `is:inline` elements, scripts of data, and their source text, emitted verbatim by lowering. */
	readonly inline = new Map<TemplateNode, string>();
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
		// Plugins see the scoped stylesheet, as in Astro, so a nesting plugin resolves `&` against
		// a parent that is already scoped or global. Once listeners run in plugin order, first.
		const scope = prepare ? [{ postcssPlugin: 'xph-scope', Once: prepare }] : [];
		return runPostCSS(text, this.ctx.filename, scope, await projectPlugins(this.ctx, offset));
	}

	private async cssImports(fm: Frontmatter) {
		const { ctx } = this;
		const inputs = new Set<string>();
		try {
			const directory = dirname(ctx.filename);
			const plugins = await projectPlugins(ctx, fm.start);
			const joined: Root[] = [];
			/** CSS modules, by file: one that several compose from loads before the first. */
			const modules = new Map<string, Root>();
			// Each by itself, as in Astro.
			for (const { path, sheets } of fm.cssImports) {
				if (isRemote(path)) joined.push(joinCSS([remoteCSS(path)]));
				else if (!sheets) {
					const file = resolveCSS(path, directory);
					const root = ctx.options.root ?? process.cwd();
					joined.push(joinCSS([(await bundleCSSFile(file, inputs, plugins, root)).css]));
				}
				for (const [file, css] of sheets ?? [])
					if (!modules.has(file)) {
						modules.set(file, joinCSS([css]));
						joined.push(modules.get(file)!);
					}
			}
			// CSS modules stay whole, to be the same file wherever they are imported.
			dropRepeated(joined, new Set(modules.values()));
			// Each is an asset of its own, so that a page loads one that several components import once.
			for (const sheet of joined) {
				if (!sheet.nodes.length) continue;
				// Minify after PostCSS so plugin output is minified too.
				const content = minifyCSS(sheet, ctx.filename + '.css');
				ctx.result.assets.push({
					type: 'css',
					content,
					filename: `${hash(content)}.css`,
					leading: true,
				});
			}
		} catch (e) {
			ctx.error(`Asset: ${(e as Error).message}`, fm.start, fm.start + fm.code.length);
		} finally {
			addInputs(ctx, inputs);
		}
	}

	private async visit(n: TemplateNode, inPlace = false): Promise<void> {
		if (!isTemplateElement(n) || (n.name !== 'script' && n.name !== 'style')) {
			for (const c of templateChildren(n))
				await this.visit(c, inPlace || /^(?:noscript|template)$/i.test(tagName(n) ?? ''));
			return;
		}
		const { ctx } = this;
		const { source, filename, error } = ctx;
		// As in Astro, styles stay in a <noscript>, which only applies without scripts, and in a
		// <template>, whose shadow root the page's stylesheets do not reach.
		if (
			(inPlace && n.name === 'style') ||
			isData(n) ||
			n.attributes.some((a) => a.name === 'is:inline')
		) {
			for (const a of n.attributes) {
				if (inPlace && a.name === 'lang' && a.value.toLowerCase() !== 'css')
					error('Styles in <noscript> and <template> stay as written: use CSS.', a.start);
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
		let text = n.children.map((c) => ('value' in c ? c.value : '')).join('');
		const src =
			n.name === 'script'
				? n.attributes.find((a) => a.name === 'src' && a.kind === 'quoted')
				: undefined;
		if (src) {
			const path = withoutAlias(src.value, dirname(filename));
			const problem =
				/^(?:\/|[a-z][a-z\d+.-]*:)/i.test(path) || !path
					? 'A script\'s src is a file of the project, such as "./menu.ts". Add is:inline to keep the URL as written.'
					: path.startsWith('.') && !isExistingFile(resolve(dirname(filename), path))
						? `Cannot find ${src.value}.`
						: undefined;
			if (problem) {
				error(problem, src.start, src.end);
				return;
			}
			if (text.trim()) error('A script with src cannot have code of its own.', n.start);
			text = `import ${JSON.stringify(path)};`;
		}
		if (n.name === 'script' && !src)
			ctx.diagnostics.push(
				...checkBrowser(text, filename + '.browser.ts', source.indexOf('>', n.start) + 1),
			);
		for (const a of n.attributes)
			if (a.name !== 'lang' && a.name !== 'is:global' && a !== src)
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
				const language = n.attributes.find((a) => a.name === 'lang')?.value.toLowerCase();
				if (language === 'scss' || language === 'sass')
					content = await compileSass(text, {
						file: filename,
						language,
						root: ctx.options.root ?? process.cwd(),
						inputs,
						warn: (await projectPlugins(ctx, n.start)).warn,
					});
				else if (language && !/^(?:css|postcss|pcss)$/.test(language))
					throw new Error(`Styles take CSS, "scss" or "sass", not "${language}".`);
				const css = await this.process(
					content,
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
					? minifyCSS(
							await bundleCSS(content, dirname(filename), inputs, {
								root: ctx.options.root ?? process.cwd(),
								warn: (await projectPlugins(ctx, n.start)).warn,
							}),
							filename + '.css',
						)
					: await bundleScript(content, filename, inputs, ctx.options.root ?? process.cwd());
			ctx.result.assets.push({ type, content, filename: `${hash(content)}.${type}` });
		} catch (e) {
			error(
				`Asset: ${(e as Error).message}`,
				e instanceof SassError ? n.openingEnd + e.offset : n.start,
			);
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
					// Those of the whole page are rarely the component's own elements, as in Astro.
					const isPage = compound.some((node) =>
						node.type === 'tag' ? /^(?:html|body)$/i.test(node.value) : node.value === ':root',
					);
					if (
						!isPage &&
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
