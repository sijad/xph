import { readFile, readdir, realpath } from 'node:fs/promises';
import { resolve, relative, sep, join } from 'node:path';
import { build as bundle } from 'rolldown';
import { compile } from './compiler.js';
import { bundleInputs, cssPlugin, errorInputs } from './bundle.js';
import { componentImports, type ComponentBinding } from './components.js';
import type { Manifest } from './target.js';
import { targetOf } from './targets.js';
import type { CompileResult, Config, Diagnostic, Target } from './types.js';
export interface BuildOptions {
	compactPHP?: boolean;
	write?: boolean;
	skipPhpCheck?: boolean;
	/** Source-only watcher event; external CSS inputs are unchanged. */
	sourceOnly?: boolean;
	/** Files changed since the builder's previous build; cached components that read one are recompiled. */
	changed?: string[];
	/** Development live reload script, added to the scripts of every component. */
	client?: string;
}

export interface BuildResult {
	compiled: number;
	components: Map<string, CompileResult>;
	diagnostics: Diagnostic[];
	outDir: string;
	/** Files besides the components that the build read, such as imported modules; dependencies are omitted. */
	inputs: string[];
	manifest: Manifest;
	/** The language the components compiled to. */
	target: Target;
}
/** Whether a rebuild changed only stylesheets: every component renders the same code and loads the same scripts. */
export function stylesOnly(before: BuildResult, after: BuildResult): boolean {
	const scripts = (component: CompileResult) =>
		component.assets
			.filter((asset) => asset.type !== 'css')
			.map((asset) => asset.filename)
			.join();
	if (before.target !== after.target || before.components.size !== after.components.size)
		return false;
	const { output } = targetOf(after.target);
	for (const [file, component] of after.components) {
		const previous = before.components.get(file);
		if (
			!previous ||
			output(previous) !== output(component) ||
			scripts(previous) !== scripts(component)
		)
			return false;
	}
	return true;
}

/** The output directory: the config's, or the target's default. */
export const outDirOf = (config: Config) => config.outDir ?? targetOf(config.target).defaultOutDir;

export async function build(config: Config, options: BuildOptions = {}): Promise<BuildResult> {
	return buildProject(config, options);
}

interface CachedComponent {
	source: string;
	bindings: string;
	result: CompileResult;
	/** The target's clean check of this output, reused while the output is unchanged. */
	checked?: Diagnostic[];
}

/** Keep compilation results between builds of one fixed project configuration. */
export function createBuilder(config: Config) {
	const cache = new Map<string, CachedComponent>();
	const project = { ...config, root: resolve(config.root ?? '.') };
	return (options: BuildOptions = {}) => buildProject(project, options, cache);
}

async function buildProject(
	config: Config,
	options: BuildOptions,
	cache?: Map<string, CachedComponent>,
): Promise<BuildResult> {
	const target = targetOf(config.target);
	const root = resolve(config.root ?? '.'),
		outDir = resolve(root, outDirOf(config));
	if (outDir === root || root.startsWith(outDir + sep))
		throw new Error('outDir must not contain the project root.');
	const srcDir = resolve(root, config.srcDir ?? 'src');
	const inside = (parent: string, file: string) => file === parent || file.startsWith(parent + sep);
	if (!inside(root, srcDir)) throw new Error('srcDir must be inside the project root.');
	const realRoot = await realpath(root);
	let realSource: string;
	try {
		realSource = await realpath(srcDir);
	} catch {
		throw new Error('Unable to read source directory: ' + srcDir);
	}
	if (!inside(realRoot, realSource) || realSource !== resolve(realRoot, relative(root, srcDir)))
		throw new Error('srcDir must be inside the project root.');
	const excluded = (file: string) =>
		inside(outDir, file) ||
		relative(root, file)
			.split(sep)
			.some((part) => part === 'node_modules' || part === '.git');
	const sources: string[] = [];
	async function discover(directory: string): Promise<void> {
		for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
			a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
		)) {
			const file = join(directory, entry.name);
			if (excluded(file) || entry.isSymbolicLink()) continue;
			if (entry.isDirectory()) await discover(file);
			else if (entry.isFile() && file.endsWith('.xph')) sources.push(file);
		}
	}
	if (!excluded(srcDir)) await discover(srcDir);
	sources.sort();
	let compiled = 0;
	const changed = new Set(options.changed);
	const discovered = new Set(sources);
	const nextCache = new Map<string, CachedComponent>();
	const components = new Map<string, CompileResult>(),
		diagnostics: Diagnostic[] = [],
		active = new Set<string>();
	const id = (file: string) =>
		relative(srcDir, file)
			.split(sep)
			.join('/')
			.replace(/\.xph$/, '');
	async function visit(file: string): Promise<CompileResult> {
		if (active.has(file)) throw new Error('Circular component dependency: ' + file);
		const cached = components.get(file);
		if (cached) return cached;
		if (!discovered.has(file) || !inside(realSource, await realpath(file)))
			throw new Error(
				'Components must be .xph files inside srcDir and outside excluded directories: ' + file,
			);
		active.add(file);
		const source = await readFile(file, 'utf8');
		const previous = cache?.get(file);
		const unchanged =
			previous?.source === source && !previous.result.inputs?.some((input) => changed.has(input));
		// First pass discovers imports and contracts; component checking runs after dependencies resolve.
		const first = unchanged
			? previous.result
			: await compile(source, { filename: file, contractsOnly: true, target: config.target });
		const bindings: Record<string, ComponentBinding> = {};
		for (const { name, file: target } of componentImports(file, first)) {
			const child = await visit(target);
			bindings[name] = { id: id(target), props: child.props, renderless: child.renderless };
		}
		const signature = JSON.stringify({
			target: config.target,
			bindings,
			compactPHP: options.compactPHP ?? config.compactPHP ?? false,
		});
		const result =
			// Styles can depend on PostCSS configuration and plugin inputs outside the component.
			unchanged &&
			previous.bindings === signature &&
			(options.sourceOnly || (!/<style\b/.test(source) && !/\.(css|svg)['"]/.test(source)))
				? previous.result
				: await compile(source, {
						filename: file,
						target: config.target,
						rust: config.rust,
						deferScripts: true,
						components: bindings,
						scopeId: id(file),
						compressHTML: config.compressHTML,
						compactPHP: options.compactPHP ?? config.compactPHP,
						debug: config.debug,
						scopedStyleStrategy: config.scopedStyleStrategy,
					});
		if (result !== previous?.result) compiled++;
		nextCache.set(file, {
			source,
			bindings: signature,
			result,
			// Only clean checks are cached, so they hold for any identical output,
			// such as a component recompiled for its styles.
			checked:
				previous && target.output(result) === target.output(previous.result)
					? previous.checked
					: undefined,
		});
		components.set(file, result);
		active.delete(file);
		diagnostics.push(...result.diagnostics.map((d) => ({ ...d, filename: file })));
		return result;
	}
	for (const file of sources) await visit(file);
	if (cache) {
		cache.clear();
		for (const [file, entry] of nextCache) cache.set(file, entry);
	}
	const inputs = [...components.values()].flatMap((result) => result.inputs ?? []);
	// Bundle all browser entry points together so shared modules have one identity.
	const entries = new Map<string, { file: string; content: string }>();
	for (const [file, result] of components)
		for (const asset of result.assets)
			if (asset.type === 'js')
				entries.set(`entry-${entries.size}`, { file, content: asset.content });
	if (entries.size && !diagnostics.some((d) => d.severity === 'error')) {
		const browserInputs = new Set<string>();
		try {
			const output = await bundle({
				input: Object.fromEntries([...entries.keys()].map((key) => [key, '\0' + key])),
				platform: 'browser',
				logLevel: 'silent',
				plugins: [
					{
						name: 'xph-browser',
						resolveId(source, importer) {
							if (/^\0entry-\d+$/.test(source)) return source;
							// Entries resolve their imports from their component's directory.
							const entry = importer?.startsWith('\0') && entries.get(importer.slice(1));
							if (entry) return this.resolve(source, entry.file, { skipSelf: true });
						},
						load(id) {
							const entry = id.startsWith('\0') && entries.get(id.slice(1));
							if (entry) return { code: entry.content, moduleType: 'ts' };
						},
					},
					cssPlugin(browserInputs),
				],
				write: false,
				output: {
					format: 'esm',
					minify: true,
					entryFileNames: '[name]-[hash].js',
					chunkFileNames: 'shared-[hash].js',
					assetFileNames: '[name]-[hash][extname]',
				},
			});
			inputs.push(...bundleInputs(output));
			for (const [file, result] of components)
				components.set(file, { ...result, assets: result.assets.filter((a) => a.type !== 'js') });
			for (const asset of output.output) {
				const filename = asset.fileName;
				const key = filename.match(/^(entry-\d+)-/)?.[1];
				const file = key ? entries.get(key)!.file : entries.values().next().value!.file;
				components.get(file)!.assets.push({
					type: filename.endsWith('.css') ? 'css' : 'js',
					filename,
					content: asset.type === 'chunk' ? asset.code : String(asset.source),
					...(key ? {} : { imported: true }),
				});
			}
		} catch (error) {
			inputs.push(...errorInputs(error));
			diagnostics.push({
				source: 'xph',
				severity: 'error',
				start: 0,
				end: 0,
				message: `Asset: ${(error as Error).message}`,
			});
		}
		inputs.push(...browserInputs);
	}
	const skipped = target.check?.skipped(options);
	if (skipped) diagnostics.push(skipped);
	else if (target.check) {
		const entries = [...components];
		const unchecked = entries.filter(([file]) => !nextCache.get(file)!.checked);
		const checks = await target.check.all(
			unchecked.map(([, component]) => component),
			config,
		);
		const checkedFiles = new Map(unchecked.map(([file], index) => [file, checks[index]]));
		for (const [file] of entries) {
			const entry = nextCache.get(file)!;
			const checked = entry.checked ?? checkedFiles.get(file)!;
			// Retry failed checks: an executable or other external condition may recover.
			if (!checked.length) entry.checked = checked;
			diagnostics.push(...checked.map((d) => ({ ...d, filename: file })));
		}
	}
	if (options.write === false || diagnostics.some((d) => d.severity === 'error'))
		return {
			compiled,
			components,
			diagnostics,
			outDir,
			inputs: [...new Set(inputs)],
			manifest: {},
			target: target.name,
		};
	const manifest = await target.write({
		config,
		components,
		id,
		outDir,
		resolveAssets: (entries) => resolveAssets(entries, options.client),
	});
	return {
		compiled,
		components,
		diagnostics,
		outDir,
		inputs: [...new Set(inputs)],
		manifest,
		target: target.name,
	};
}

/**
 * Each component's assets in load order. Each root resolves independently: shared dependencies
 * must retain DFS order even when a parent's own assets overlap those of its dependencies.
 * Frontmatter CSS imports load before dependencies, so a layout's global stylesheet keeps its
 * import position, and `@layer` order statements in it apply first.
 */
function resolveAssets(manifest: Manifest, client?: string) {
	const assets: Record<string, { type: string; url: string }[]> = {};
	for (const component of Object.keys(manifest)) {
		const seen = new Set<string>();
		const urls = new Set<string>();
		const records: { type: string; url: string }[] = [];
		const visit = (id: string): void => {
			if (seen.has(id)) return;
			seen.add(id);
			const entry = manifest[id];
			const add = (leading: boolean) => {
				for (const asset of entry.assets) {
					if (!asset.leading !== !leading || urls.has(asset.url)) continue;
					urls.add(asset.url);
					records.push({ type: asset.type, url: asset.url });
				}
			};
			add(true);
			for (const dependency of entry.dependencies) visit(dependency);
			add(false);
		};
		visit(component);
		if (client) records.push({ type: 'js', url: client });
		assets[component] = records;
	}
	return assets;
}
