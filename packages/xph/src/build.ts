import {
	readFile,
	writeFile,
	mkdir,
	copyFile,
	rename,
	rm,
	readdir,
	realpath,
} from 'node:fs/promises';
import { dirname, resolve, relative, sep, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { build as bundle } from 'rolldown';
import { compile } from './compiler.js';
import { bundleInputs, cssPlugin, errorInputs } from './bundle.js';
import { componentImports, type ComponentBinding } from './components.js';
import { analyzePHPBatch } from './php.js';
import { phpLiteral } from './contracts.js';
import { writeRust } from './rust/build.js';
import type { CompileResult, Config, Diagnostic } from './types.js';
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
	manifest: Record<
		string,
		{
			file: string;
			assets: { type: string; url: string; leading?: true }[];
			dependencies: string[];
		}
	>;
}
/** Whether a rebuild changed only stylesheets: every component renders the same PHP and loads the same scripts. */
export function stylesOnly(before: BuildResult, after: BuildResult): boolean {
	const scripts = (component: CompileResult) =>
		component.assets
			.filter((asset) => asset.type !== 'css')
			.map((asset) => asset.filename)
			.join();
	if (before.components.size !== after.components.size) return false;
	for (const [file, component] of after.components) {
		const previous = before.components.get(file);
		if (
			!previous ||
			previous.php !== component.php ||
			previous.rust?.code !== component.rust?.code ||
			scripts(previous) !== scripts(component)
		)
			return false;
	}
	return true;
}

/** The output directory: dist for PHP, or src/views, a Rust module, for the Rust target. */
export const outDirOf = (config: Config) =>
	config.outDir ?? (config.target === 'rust' ? 'src/views' : 'dist');

export async function build(config: Config, options: BuildOptions = {}): Promise<BuildResult> {
	return buildProject(config, options);
}

interface CachedComponent {
	source: string;
	bindings: string;
	result: CompileResult;
	phpDiagnostics?: Diagnostic[];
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
	const root = resolve(config.root ?? '.'),
		outDir = resolve(root, outDirOf(config));
	const rust = config.target === 'rust';
	if (config.target !== undefined && config.target !== 'php' && !rust)
		throw new Error("target must be 'php' or 'rust'.");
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
			// Only clean lint results are cached, so they hold for any identical PHP output,
			// such as a component recompiled for its styles.
			phpDiagnostics: result.php === previous?.result.php ? previous.phpDiagnostics : undefined,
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
	if (rust) {
		// Rust output is checked by rustc when the application builds.
	} else if (options.skipPhpCheck) {
		diagnostics.push({
			source: 'php',
			severity: 'warning',
			start: 0,
			end: 0,
			message: 'PHP syntax validation skipped (--skip-php-check).',
		});
	} else {
		const entries = [...components];
		const unchecked = entries.filter(([file]) => !nextCache.get(file)!.phpDiagnostics);
		const checks = await analyzePHPBatch(
			unchecked.map(([, component]) => component),
			config,
		);
		const checkedFiles = new Map(unchecked.map(([file], index) => [file, checks[index]]));
		for (const [file] of entries) {
			const entry = nextCache.get(file)!;
			const checked = entry.phpDiagnostics ?? checkedFiles.get(file)!;
			// Retry failed checks: an executable or other external condition may recover.
			if (!checked.length) entry.phpDiagnostics = checked;
			diagnostics.push(...checked.map((d) => ({ ...d, filename: file })));
		}
	}
	const manifest: BuildResult['manifest'] = {};
	if (options.write === false || diagnostics.some((d) => d.severity === 'error'))
		return { compiled, components, diagnostics, outDir, inputs: [...new Set(inputs)], manifest };
	if (rust) {
		const manifest = await writeRust(config, components, id, outDir, (entries) =>
			resolveAssets(entries, options.client),
		);
		return { compiled, components, diagnostics, outDir, inputs: [...new Set(inputs)], manifest };
	}
	const stage = outDir + '.xph-' + randomUUID();
	await mkdir(join(stage, 'components'), { recursive: true });
	await mkdir(join(stage, 'assets'), { recursive: true });
	try {
		for (const [file, result] of components) {
			const key = id(file),
				target = 'components/' + key + '.php';
			await mkdir(dirname(join(stage, target)), { recursive: true });
			await writeFile(join(stage, target), result.php);
			for (const asset of result.assets)
				await writeFile(join(stage, 'assets', asset.filename), asset.content);
			manifest[key] = {
				file: target,
				...(result.renderless ? { renderless: true } : {}),
				assets: result.assets
					.filter((a) => !a.imported)
					.map((a) => ({
						type: a.type,
						url: (config.assetBase ?? '/assets/').replace(/\/?$/, '/') + a.filename,
						...(a.leading ? { leading: true as const } : {}),
					})),
				dependencies: componentImports(file, result).map((target) => id(target.file)),
			};
		}
		await copyFile(
			fileURLToPath(new URL('../runtime/runtime.php', import.meta.url)),
			join(stage, 'runtime.php'),
		);
		const assets = resolveAssets(manifest, options.client);
		const assetTable: { type: string; url: string }[] = [];
		const assetIds = new Map<string, number>();
		const intern = ({ type, url }: { type: string; url: string }) => {
			const asset = { type, url };
			const key = JSON.stringify(asset);
			let index = assetIds.get(key);
			if (index === undefined) {
				index = assetTable.length;
				assetIds.set(key, index);
				assetTable.push(asset);
			}
			return index;
		};
		const packedComponents = Object.fromEntries(
			Object.entries(manifest).map(([key, entry]) => [
				key,
				{ ...entry, assets: entry.assets.map(intern) },
			]),
		);
		const packedAssets = Object.fromEntries(
			Object.entries(assets).map(([key, records]) => [key, records.map(intern)]),
		);
		await writeFile(
			join(stage, 'manifest.php'),
			`<?php\nreturn ${phpLiteral({ components: packedComponents, assets: packedAssets, assetTable })};\n`,
		);
		await writeFile(
			join(stage, 'xph.php'),
			"<?php\nrequire_once __DIR__ . '/runtime.php';\n\\Xph\\configure(__DIR__);\n",
		);
		// Only replace files owned by xph; callers may keep a preview entrypoint in outDir.
		await mkdir(outDir, { recursive: true });
		async function publishFile(source: string, target: string) {
			try {
				if ((await readFile(source)).equals(await readFile(target))) return;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
			}
			await rename(source, target);
		}
		async function publishDirectory(source: string, target: string) {
			await mkdir(target, { recursive: true });
			const entries = await readdir(source, { withFileTypes: true });
			const names = new Set(entries.map((entry) => entry.name));
			for (const name of await readdir(target))
				if (!names.has(name)) await rm(join(target, name), { recursive: true, force: true });
			for (const entry of entries) {
				const from = join(source, entry.name),
					to = join(target, entry.name);
				if (entry.isDirectory()) await publishDirectory(from, to);
				else await publishFile(from, to);
			}
		}
		for (const name of ['components', 'assets'])
			await publishDirectory(join(stage, name), join(outDir, name));
		for (const name of ['runtime.php', 'manifest.php', 'xph.php'])
			await publishFile(join(stage, name), join(outDir, name));
		await rm(join(outDir, 'manifest.json'), { force: true });
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
	return { compiled, components, diagnostics, outDir, inputs: [...new Set(inputs)], manifest };
}

/**
 * Each component's assets in load order. Each root resolves independently: shared dependencies
 * must retain DFS order even when a parent's own assets overlap those of its dependencies.
 * Frontmatter CSS imports load before dependencies, so a layout's global stylesheet keeps its
 * import position, and `@layer` order statements in it apply first.
 */
function resolveAssets(manifest: BuildResult['manifest'], client?: string) {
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
