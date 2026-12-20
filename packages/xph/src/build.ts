import { createHash } from 'node:crypto';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { resolve, relative, sep, join } from 'node:path';
import { build as bundle } from 'rolldown';
import type ts from 'typescript';
import { compile, finish, prepare, type Prepared } from './compiler.js';
import { SharedExpressionPrograms } from './typescript-host.js';
import { bundleInputs, cssPlugin, errorInputs } from './bundle.js';
import { componentImports, type ComponentBinding } from './components.js';
import { explainAll } from './explain.js';
import type { Manifest, TargetBackend } from './target.js';
import { targetOf } from './targets.js';
import type { CompileResult, Config, Diagnostic, Target } from './types.js';
export interface BuildOptions {
	write?: boolean;
	/** Internal: false skips the target's own check of the generated code, such as `php -l`. */
	check?: false;
	/** Internal: false leaves browser scripts unbundled, for a build that is not written. */
	bundle?: false;
	/** Source-only watcher event; external CSS inputs are unchanged. */
	sourceOnly?: boolean;
	/** Files changed since the builder's previous build; cached components that read one are recompiled. */
	changed?: string[];
	/**
	 * Development live reload script, added to the scripts of every component. Its URL gets the
	 * build's fingerprint as `?build=`, so a page can tell which build rendered it.
	 */
	client?: string;
	/** Internal: compile with this backend instead of the target's own; nothing is written. */
	backend?: TargetBackend;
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
	/**
	 * A fingerprint of the compiled output, the same for the same output whichever process built
	 * it; undefined when the build failed.
	 */
	build?: string;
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
	/** `bindings` without `renderless`: what the component's virtual TypeScript file reads. */
	typeBindings: string;
	result: CompileResult;
	/** The target's clean check of this output, reused while the output is unchanged. */
	checked?: Diagnostic[];
}

/** The shared expression program of a builder's previous build, reused when it may be. */
const programs = new WeakMap<Map<string, CachedComponent>, ts.Program>();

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
	const target = options.backend ?? targetOf(config.target);
	const root = resolve(config.root ?? '.'),
		outDir = resolve(root, outDirOf(config));
	if (outDir === root || root.startsWith(outDir + sep))
		throw new Error('outDir must not contain the project root.');
	const srcDir = resolve(root, config.srcDir ?? 'src');
	const inside = (parent: string, file: string) => file === parent || file.startsWith(parent + sep);
	if (!inside(root, srcDir)) throw new Error('srcDir must be inside the project root.');
	// Sources there would be skipped as output, and could be overwritten.
	if (inside(outDir, srcDir)) throw new Error('srcDir must not be inside outDir.');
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
	const sourceText = new Map<string, string>();
	const unchangedOf = (file: string) => {
		const previous = cache?.get(file);
		return (
			previous?.source === sourceText.get(file) &&
			!previous!.result.inputs?.some((input) => changed.has(input))
		);
	};
	// 1. Discover components in dependency order from their imports and contracts.
	const firsts = new Map<string, CompileResult>(),
		order: string[] = [];
	async function visit(file: string): Promise<void> {
		if (active.has(file)) throw new Error('Circular component dependency: ' + file);
		if (firsts.has(file)) return;
		if (!discovered.has(file) || !inside(realSource, await realpath(file)))
			throw new Error(
				'Components must be .xph files inside srcDir and outside excluded directories: ' + file,
			);
		active.add(file);
		const source = await readFile(file, 'utf8');
		sourceText.set(file, source);
		// First pass discovers imports and contracts; component checking runs after dependencies resolve.
		const first = unchangedOf(file)
			? cache!.get(file)!.result
			: await compile(source, {
					filename: file,
					contractsOnly: true,
					target: config.target,
				});
		for (const { file: child } of componentImports(file, first)) await visit(child);
		firsts.set(file, first);
		order.push(file);
		active.delete(file);
	}
	for (const file of sources) await visit(file);

	// Styles can depend on PostCSS configuration and plugin inputs outside the component.
	const reusable = (file: string) =>
		unchangedOf(file) &&
		(options.sourceOnly ||
			(!/<style\b/.test(sourceText.get(file)!) && !/\.(css|svg)['"]/.test(sourceText.get(file)!)));
	const compileOptions = (file: string, bindings: Record<string, ComponentBinding>) => ({
		filename: file,
		target: config.target,
		backend: options.backend,
		rust: config.rust,
		go: config.go,
		deferScripts: true,
		components: bindings,
		scopeId: id(file),
		compressHTML: config.compressHTML,
		debug: config.debug,
		scopedStyleStrategy: config.scopedStyleStrategy,
	});
	const signatureOf = (bindings: Record<string, ComponentBinding>) =>
		JSON.stringify({
			target: config.target,
			bindings,
		});

	// 2. Prepare every component whose virtual TypeScript file may have changed, so one
	// program type-checks them all. Child props are known from discovery; whether a child
	// renders nothing is only known once it is compiled, and only lowering reads it.
	const shared = new SharedExpressionPrograms(cache && programs.get(cache));
	const prepared = new Map<string, Prepared>();
	for (const file of order) {
		const bindings: Record<string, ComponentBinding> = {};
		for (const { name, file: child } of componentImports(file, firsts.get(file)!))
			bindings[name] = { id: id(child), props: firsts.get(child)!.props };
		const previous = cache?.get(file);
		if (reusable(file) && previous?.typeBindings === signatureOf(bindings)) continue;
		prepared.set(
			file,
			await prepare(sourceText.get(file)!, compileOptions(file, bindings), shared),
		);
	}

	// 3. Finish each component after its dependencies.
	for (const file of order) {
		const source = sourceText.get(file)!;
		const previous = cache?.get(file);
		const bindings: Record<string, ComponentBinding> = {};
		for (const { name, file: child } of componentImports(file, firsts.get(file)!)) {
			const result = components.get(child)!;
			bindings[name] = {
				id: id(child),
				props: result.props,
				renderless: result.renderless,
			};
		}
		const signature = signatureOf(bindings);
		const ready = prepared.get(file);
		let result: CompileResult;
		if (ready) {
			// The prepared options hold the same bindings without `renderless`.
			if (!ready.done) ready.ctx.options.components = bindings;
			result = await finish(ready);
		} else if (reusable(file) && previous!.bindings === signature) result = previous!.result;
		else result = await compile(source, compileOptions(file, bindings));
		if (result !== previous?.result) compiled++;
		nextCache.set(file, {
			source,
			bindings: signature,
			typeBindings: signatureOf(
				Object.fromEntries(
					Object.entries(bindings).map(([name, b]) => [name, { id: b.id, props: b.props }]),
				),
			),
			result,
			// Only clean checks are cached, so they hold for any identical output,
			// such as a component recompiled for its styles.
			checked:
				previous &&
				!target.check?.readsProject &&
				target.output(result) === target.output(previous.result)
					? previous.checked
					: undefined,
		});
		components.set(file, result);
		diagnostics.push(...result.diagnostics.map((d) => ({ ...d, filename: file })));
	}
	if (cache) {
		const program = shared.reusable;
		if (program) programs.set(cache, program);
		else programs.delete(cache);
	}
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
	if (
		options.bundle !== false &&
		entries.size &&
		!diagnostics.some((d) => d.severity === 'error')
	) {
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
				components.set(file, {
					...result,
					assets: result.assets.filter((a) => a.type !== 'js'),
				});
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
	const targetCheck = options.check === false ? undefined : target.check;
	const unavailable = await targetCheck?.unavailable?.(config, [...components.values()]);
	if (unavailable) diagnostics.push(unavailable);
	else if (targetCheck) {
		const entries = [...components];
		const unchecked = entries.filter(([file]) => !nextCache.get(file)!.checked);
		const checks = await targetCheck.all(
			unchecked.map(([, component]) => component),
			config,
			inputs,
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
	diagnostics.splice(
		0,
		diagnostics.length,
		...explainAll(diagnostics, (d) => (d.filename ? sourceText.get(d.filename) : undefined)),
	);
	const failed = diagnostics.some((d) => d.severity === 'error');
	const fingerprint = failed ? undefined : outputFingerprint(root, config, components);
	if (options.write === false || failed)
		return {
			compiled,
			components,
			diagnostics,
			outDir,
			inputs: [...new Set(inputs)],
			manifest: {},
			target: target.name,
			build: fingerprint,
		};
	const client = options.client && `${options.client}?build=${fingerprint}`;
	const manifest = await target.write({
		config,
		components,
		id,
		outDir,
		resolveAssets: (entries) => resolveAssets(entries, client),
	});
	return {
		compiled,
		components,
		diagnostics,
		outDir,
		inputs: [...new Set(inputs)],
		manifest,
		target: target.name,
		build: fingerprint,
	};
}

/**
 * What the build writes, but for the outDir and the live reload script: `xph dev` and a Cargo build
 * script that compile the same sources get the same fingerprint.
 */
function outputFingerprint(root: string, config: Config, components: Map<string, CompileResult>) {
	const { output } = targetOf(config.target);
	const hash = createHash('sha256').update(JSON.stringify([config.assetBase ?? null]));
	for (const file of [...components.keys()].sort()) {
		const component = components.get(file)!;
		hash.update(`\0${relative(root, file)}\0${output(component)}`);
		for (const asset of component.assets)
			hash.update(`\0${asset.type}\0${asset.filename}\0`).update(asset.content);
	}
	return hash.digest('hex').slice(0, 12);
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
