import { createHash } from 'node:crypto';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { resolve, relative, sep, join } from 'node:path';
import { build as bundle } from 'rolldown';
import { svgPlugin } from './images.js';
import { aliasPlugin } from './aliases.js';
import { compile, finish, prepare, type Prepared } from './compiler.js';
import { SharedExpressionPrograms } from './typescript-host.js';
import { cssPlugin, errorInputs, isFile, loadPostCSS } from './bundle.js';
import { hash as contentHash, isDependency } from './context.js';
import { bindingOf, componentImports, type ComponentBinding } from './components.js';
import { devOutput, islandPlugins, type Revisions } from './islands.js';
import { explainAll } from './explain.js';
import { importedElsewhere } from './importers.js';
import { resolveAssets } from './output.js';
import { componentStubs, forgetPackages } from './packages.js';
import { idFromPath, isInside, isPackageFile, projectPaths } from './paths.js';
import type { Manifest, TargetBackend } from './target.js';
import { targetOf } from './targets.js';
import type { Asset, CompileResult, Config, Diagnostic, Target } from './types.js';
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
	/** Compile islands for development, so that they can update in place. Defaults to whether there is a `client`. */
	dev?: boolean;
	/** Internal: what earlier development builds of the page's scripts were; updated by the build. */
	revisions?: Revisions;
	/**
	 * Internal: the export conditions of the runtime that the server code is for, such as `workerd`,
	 * if not Node.
	 */
	conditions?: string[];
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
	/** The inputs that only browser scripts are made of; the server never reads them. */
	browserInputs: string[];
	manifest: Manifest;
	/** The language the components compiled to. */
	target: Target;
	/**
	 * A fingerprint of the compiled output, the same for the same output whichever process built
	 * it; undefined when the build failed.
	 */
	build?: string;
}
/** Whether two builds render the same HTML, and load the same scripts of those that `counts` picks. */
function samePage(before: BuildResult, after: BuildResult, counts: (script: Asset) => boolean) {
	const scripts = (component: CompileResult) =>
		component.assets
			.filter((asset) => asset.type !== 'css' && counts(asset))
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

/** Whether a rebuild changed only stylesheets: every component renders the same code and loads the same scripts. */
export function stylesOnly(before: BuildResult, after: BuildResult): boolean {
	return samePage(before, after, () => true);
}

/**
 * How open pages pick up a rebuild after `changed` files changed: with new stylesheets, also with
 * new code for their islands, or by reloading.
 */
export function updateOf(
	before: BuildResult | undefined,
	after: BuildResult,
	changed: string[],
): 'styles' | 'islands' | 'reload' {
	if (!before || !changed.length) return 'reload';
	const browserOnly = new Set(after.browserInputs);
	// The server may read any other file as it renders, which the compiled output does not show.
	if (!changed.every((file) => /\.(?:xph|css|scss|sass)$/.test(file) || browserOnly.has(file)))
		return 'reload';
	if (stylesOnly(before, after)) return 'styles';
	// A script's name covers all it imports. Other scripts than the islands' cannot run twice, and
	// chunks shared by several (`imported`) are covered by the scripts that load them.
	return samePage(before, after, (script) => !script.islands && !script.imported)
		? 'islands'
		: 'reload';
}

/** The output directory: the config's, or the target's default. */
export const outDirOf = (config: Config) => config.outDir ?? targetOf(config.target).defaultOutDir;

/** The files that a build read before it threw `error`, to watch for a change that fixes it. */
export const inputsOf = (error: unknown): string[] =>
	(error as { inputs?: string[] } | undefined)?.inputs ?? [];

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

/** Keep compilation results between builds of one fixed project configuration. */
export function createBuilder(config: Config) {
	const cache = new Map<string, CachedComponent>();
	const project = { ...config, root: resolve(config.root ?? '.') };
	const revisions: Revisions = {};
	return (options: BuildOptions = {}) => buildProject(project, { revisions, ...options }, cache);
}

/** The project's directories, checked so that building can neither read nor overwrite others. */
async function checkedPaths(config: Config) {
	const { root, srcDir } = projectPaths(config);
	const outDir = resolve(root, outDirOf(config));
	if (isInside(outDir, root)) throw new Error('outDir must not contain the project root.');
	if (!isInside(root, srcDir)) throw new Error('srcDir must be inside the project root.');
	// Sources there would be skipped as output, and could be overwritten.
	if (isInside(outDir, srcDir)) throw new Error('srcDir must not be inside outDir.');
	const realRoot = await realpath(root);
	let realSource: string;
	try {
		realSource = await realpath(srcDir);
	} catch {
		throw new Error('Unable to read source directory: ' + srcDir);
	}
	if (!isInside(realRoot, realSource) || realSource !== resolve(realRoot, relative(root, srcDir)))
		throw new Error('srcDir must be inside the project root.');
	return { root, srcDir, outDir, realRoot, realSource };
}
type Paths = Awaited<ReturnType<typeof checkedPaths>>;

/** The component files in srcDir, sorted. */
async function findSources({ root, srcDir, outDir }: Paths): Promise<string[]> {
	const excluded = (file: string) =>
		isInside(outDir, file) ||
		relative(root, file)
			.split(sep)
			.some((part) => part === 'node_modules' || part === '.git');
	const sources: string[] = [];
	async function discover(directory: string): Promise<void> {
		for (const entry of await readdir(directory, { withFileTypes: true })) {
			const file = join(directory, entry.name);
			if (excluded(file) || entry.isSymbolicLink()) continue;
			if (entry.isDirectory()) await discover(file);
			else if (entry.isFile() && file.endsWith('.xph')) sources.push(file);
		}
	}
	if (!excluded(srcDir)) await discover(srcDir);
	return sources.sort();
}

/** The components of a build, before their browser scripts are bundled. */
interface Compiled {
	compiled: number;
	/** What each component was compiled from and to, dependencies first. */
	entries: Map<string, CachedComponent>;
}

/** Compile every component after those it renders, reusing unchanged results of `cache`. */
async function compileComponents(
	config: Config,
	options: BuildOptions,
	target: TargetBackend,
	{ root, srcDir, realSource }: Paths,
	sources: string[],
	cache?: Map<string, CachedComponent>,
): Promise<Compiled> {
	const id = (file: string) => idFromPath(srcDir, file);
	const changed = new Set(options.changed);
	const discovered = new Set(sources);
	const sourceText = new Map<string, string>();
	/** The files of components by id: a package's could have that of another. */
	const ids = new Map<string, string>();
	const unchangedOf = (file: string) => {
		const previous = cache?.get(file);
		return (
			previous?.source === sourceText.get(file) &&
			// As in Vite, failures are not kept: what was missing may be there now.
			!hasErrors(previous!.result.diagnostics) &&
			!previous!.result.inputs?.some((input) => changed.has(input))
		);
	};
	// 1. Discover components in dependency order from their imports and contracts.
	const read = new Set<string>();
	const firsts = new Map<string, CompileResult>(),
		order: string[] = [],
		active = new Set<string>();
	async function visit(file: string): Promise<void> {
		if (active.has(file)) throw new Error('Circular component dependency: ' + file);
		if (firsts.has(file)) return;
		const own = discovered.has(file) && isInside(realSource, await realpath(file));
		if (!own) read.add(file);
		if (!own && !isPackageFile(root, srcDir, file))
			throw new Error(
				'Components must be .xph files inside srcDir and outside excluded directories: ' + file,
			);
		const other = ids.get(id(file));
		if (other)
			throw new Error(
				`Two components have the id ${id(file)}: ${other} and ${file}. Use one version of the package, or rename the component.`,
			);
		ids.set(id(file), file);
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
					renderers: config.renderers,
					root,
				});
		for (const input of first.inputs ?? []) read.add(input);
		for (const { file: child } of componentImports(file, first)) await visit(child);
		firsts.set(file, first);
		order.push(file);
		active.delete(file);
	}
	try {
		for (const file of sources) await visit(file);
	} catch (error) {
		// Changes to these, such as an install, may fix it.
		throw Object.assign(error as Error, { inputs: [...read] });
	}

	// Styles can depend on PostCSS configuration and plugin inputs outside the component. An import
	// through an alias may not say that it is one, but what it compiled to does.
	const hasStyles = ({ assets, inputs = [] }: CompileResult) =>
		assets.some((asset) => asset.type === 'css') ||
		inputs.some((input) => /\.(css|scss|sass|svg)$/.test(input));
	const reusable = (file: string) =>
		unchangedOf(file) &&
		(options.sourceOnly ||
			(!/<style\b/.test(sourceText.get(file)!) &&
				!/\.(css|scss|sass|svg)['"]/.test(sourceText.get(file)!) &&
				!hasStyles(cache!.get(file)!.result)));
	const compileOptions = (file: string, bindings: Record<string, ComponentBinding>) => ({
		filename: file,
		target: config.target,
		backend: options.backend,
		conditions: options.conditions,
		rust: config.rust,
		go: config.go,
		renderers: config.renderers,
		root,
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
	const shared = new SharedExpressionPrograms();
	// Components of packages have other options.
	const sharedByPackages = new SharedExpressionPrograms();
	const prepared = new Map<string, Prepared>();
	for (const file of order) {
		const bindings: Record<string, ComponentBinding> = {};
		for (const { name, file: child } of componentImports(file, firsts.get(file)!))
			bindings[name] = bindingOf(child, id(child), firsts.get(child)!);
		const previous = cache?.get(file);
		if (reusable(file) && previous?.typeBindings === signatureOf(bindings)) continue;
		prepared.set(
			file,
			await prepare(
				sourceText.get(file)!,
				compileOptions(file, bindings),
				isDependency(file) ? sharedByPackages : shared,
			),
		);
	}

	// 3. Finish each component after its dependencies.
	let compiled = 0;
	const entries = new Map<string, CachedComponent>();
	for (const file of order) {
		const source = sourceText.get(file)!;
		const previous = cache?.get(file);
		const bindings: Record<string, ComponentBinding> = {};
		for (const { name, file: child } of componentImports(file, firsts.get(file)!)) {
			const { result } = entries.get(child)!;
			bindings[name] = {
				...bindingOf(child, id(child), result),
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
		entries.set(file, {
			source,
			bindings: signature,
			typeBindings: signatureOf(
				Object.fromEntries(
					Object.entries(bindings).map(([name, binding]) => [
						name,
						{ ...binding, renderless: undefined },
					]),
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
	}
	shared.dispose();
	sharedByPackages.dispose();
	return { compiled, entries };
}

/**
 * Bundle the components' browser scripts, replacing them in `components`. All entry points go
 * together, so shared modules have one identity.
 */
async function bundleScripts(
	config: Config,
	options: BuildOptions,
	realRoot: string,
	components: Map<string, CompileResult>,
	diagnostics: Diagnostic[],
	inputs: string[],
	browserInputs: Set<string>,
	/** Filled with the code in development scripts. */
	digest: Map<string, string>,
) {
	const entries = new Map<string, { file: string; content: string; islands?: boolean }>();
	for (const [file, result] of components)
		for (const asset of result.assets)
			if (asset.type === 'js')
				entries.set(`entry-${entries.size}`, {
					file,
					content: asset.content,
					islands: asset.islands,
				});
	if (!entries.size) return;
	const dev = !!config.renderers?.length && (options.dev ?? !!options.client);
	try {
		const stylesheets = new Map<string, string[]>();
		const warn = (message: string) =>
			void diagnostics.push({ source: 'xph', severity: 'warning', start: 0, end: 0, message });
		const development = dev && devOutput(realRoot, options.revisions ?? {}, digest);
		const output = await bundle({
			input: Object.fromEntries([...entries.keys()].map((key) => [key, '\0' + key])),
			platform: 'browser',
			logLevel: 'silent',
			plugins: [
				componentStubs({ dev: options.dev ?? !!options.client }),
				aliasPlugin(browserInputs, (importer) =>
					importer.startsWith('\0') ? entries.get(importer.slice(1))?.file : undefined,
				),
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
					buildEnd() {
						// The output does not name files of which it only holds inlined constants.
						for (const id of this.getModuleIds()) if (isFile(id)) browserInputs.add(id);
					},
				},
				...(await islandPlugins(config, realRoot, browserInputs, warn, dev)),
				svgPlugin(),
				cssPlugin(browserInputs, realRoot, {
					plugins: async () => ({
						config: await loadPostCSS(realRoot),
						// Not `browserInputs`: Tailwind also reads files of the server, for their classes.
						read: (file) => void (isDependency(file) || inputs.push(file)),
						warn,
					}),
					known: new Set(
						[...components.values()].flatMap(({ assets }) =>
							assets.filter((asset) => asset.leading).map((asset) => asset.content),
						),
					),
					emit: (entry, sheets) => stylesheets.set(entry, sheets),
				}),
				...(development ? [development.plugin] : []),
			],
			write: false,
			...(development
				? {
						preserveEntrySignatures: 'allow-extension' as const,
						// A module with an edited constant must run again, not those that use it.
						optimization: { inlineConst: false },
					}
				: {}),
			output: {
				format: 'esm',
				minify: true,
				entryFileNames: '[name]-[hash].js',
				chunkFileNames: 'shared-[hash].js',
				assetFileNames: '[name]-[hash][extname]',
				...(development ? development.output : {}),
			},
		});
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
				type: 'js',
				filename,
				content: asset.type === 'chunk' ? asset.code : String(asset.source),
				...(key ? {} : { imported: true }),
				...(key && entries.get(key)!.islands ? { islands: true } : {}),
			});
		}
		for (const [entry, sheets] of stylesheets)
			for (const content of sheets) {
				const { assets } = components.get(entries.get(entry)!.file)!;
				const filename = `${contentHash(content)}.css`;
				if (!assets.some((asset) => asset.filename === filename))
					assets.push({ type: 'css', filename, content });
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

/** Run the target's own check of the generated code, except where an earlier one still holds. */
async function checkComponents(
	config: Config,
	target: TargetBackend,
	components: Map<string, CompileResult>,
	cached: Map<string, CachedComponent>,
	inputs: string[],
	browserInputs: Set<string>,
): Promise<Diagnostic[]> {
	const { check } = target;
	if (!check) return [];
	const unavailable = await check.unavailable?.(config, [...components.values()]);
	if (unavailable) return [unavailable];
	const unchecked = [...components].filter(([file]) => !cached.get(file)!.checked);
	const run = new Set<string>();
	const checks = await check.all(
		unchecked.map(([, component]) => component),
		config,
		inputs,
		run,
	);
	for (const file of run) browserInputs.delete(file);
	const checkedFiles = new Map(unchecked.map(([file], index) => [file, checks[index]]));
	return [...components.keys()].flatMap((file) => {
		const entry = cached.get(file)!;
		const checked = entry.checked ?? checkedFiles.get(file)!;
		// Retry failed checks: an executable or other external condition may recover.
		if (!checked.length) entry.checked = checked;
		return checked.map((d) => ({ ...d, filename: file }));
	});
}

async function buildProject(
	config: Config,
	options: BuildOptions,
	cache?: Map<string, CachedComponent>,
): Promise<BuildResult> {
	const target = options.backend ?? targetOf(config.target);
	const paths = await checkedPaths(config);
	const { root, srcDir, outDir, realRoot } = paths;
	const sources = await findSources(paths);
	forgetPackages();
	const { compiled, entries } = await compileComponents(
		config,
		options,
		target,
		paths,
		sources,
		cache,
	);
	if (cache) {
		cache.clear();
		for (const [file, entry] of entries) cache.set(file, entry);
	}
	const components = new Map([...entries].map(([file, { result }]) => [file, result]));
	const found: Diagnostic[] = [...components].flatMap(([file, result]) =>
		result.diagnostics.map((d) => ({ ...d, filename: file })),
	);
	const own = new Set(sources);
	const inputs = [...components].flatMap(([file, result]) => [
		...(own.has(file) ? [] : [file]),
		...(result.inputs ?? []),
	]);
	const browserInputs = new Set<string>();
	const digest = new Map<string, string>();
	if (options.bundle !== false && !hasErrors(found))
		await bundleScripts(
			config,
			options,
			realRoot,
			components,
			found,
			inputs,
			browserInputs,
			digest,
		);
	if (options.check !== false)
		found.push(
			...(await checkComponents(config, target, components, entries, inputs, browserInputs)),
		);
	if (target.sharesScripts)
		for (const file of await importedElsewhere(
			options.changed?.filter((file) => browserInputs.has(file)) ?? [],
			browserInputs,
			realRoot,
			(path) => isInside(resolve(realRoot, relative(root, outDir)), path),
		))
			browserInputs.delete(file);
	const diagnostics = explainAll(found, (d) =>
		d.filename ? entries.get(d.filename)?.source : undefined,
	);
	const failed = hasErrors(diagnostics);
	const fingerprint = failed ? undefined : outputFingerprint(srcDir, config, components, digest);
	const client = options.client && `${options.client}?build=${fingerprint}`;
	const manifest =
		options.write === false || failed
			? {}
			: await target.write({
					config,
					components,
					id: (file) => idFromPath(srcDir, file),
					outDir,
					resolveAssets: (manifest) => resolveAssets(manifest, client),
					dev: client !== undefined,
				});
	return {
		compiled,
		components,
		diagnostics,
		outDir,
		inputs: [...new Set(inputs)],
		browserInputs: [...browserInputs],
		manifest,
		target: target.name,
		build: fingerprint,
	};
}

const hasErrors = (diagnostics: Diagnostic[]) => diagnostics.some((d) => d.severity === 'error');

/**
 * What the build writes, but for the outDir and the live reload script: `xph dev` and a Cargo build
 * script that compile the same sources get the same fingerprint.
 */
function outputFingerprint(
	srcDir: string,
	config: Config,
	components: Map<string, CompileResult>,
	/** The code in development scripts, whose names and content depend on earlier builds. */
	digest: Map<string, string>,
) {
	const { output } = targetOf(config.target);
	const hash = createHash('sha256').update(
		JSON.stringify([config.assetBase ?? null, ...[...digest].sort()]),
	);
	// By id, as the order of paths depends on where packages are installed.
	const byId = [...components]
		.map(([file, component]) => ({ id: idFromPath(srcDir, file), component }))
		.sort((a, b) => (a.id < b.id ? -1 : 1));
	for (const { id, component } of byId) {
		hash.update(`\0${id}\0${output(component)}`);
		for (const asset of component.assets)
			if (!digest.size || asset.type === 'css')
				hash.update(`\0${asset.type}\0${asset.filename}\0`).update(asset.content);
	}
	return hash.digest('hex').slice(0, 12);
}
