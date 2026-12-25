import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { OutputOptions, Plugin } from 'rolldown';
import { ResolverFactory } from 'rolldown/experimental';
import {
	aliasTargets,
	isExistingFile,
	moduleAlias,
	moduleFile,
	relativePath,
	withoutAlias,
} from './aliases.js';
import { isCSSModule, isStylesheet } from './bundle.js';
import { compileSass } from './sass.js';
import type { Config, IslandCompiler, Renderer } from './types.js';

/*
 * Islands: components of other frameworks that run only in the browser. The template renders an
 * `<xph-island>` element with the island's public data, and each component with islands gets a
 * browser script that knows how to load theirs. `packages/xph-islands` holds the renderers and
 * the element's code.
 */

/** An island a component renders. */
export interface Island {
	/** The `name` of its element, unique in the project and the same on every machine. */
	name: string;
	/** What the component file imports it from. */
	path: string;
	/** The export, such as `default`, or a member of one, such as `Menu.Item`. */
	export: string;
	renderer: string;
	/** The type, in the component's file, of the props that a slot or the data has to give. */
	requiredSlots?: string;
}

/** The prop that receives a slot, as Astro names it: `my-title` is `myTitle`. */
export const slotProp = (slot: string) =>
	slot === 'default'
		? 'children'
		: slot.replace(/[-_]([a-z])/g, (_, letter) => letter.toUpperCase());

/** The files that only a renderer can handle, for a hint when none is configured. */
export const ISLAND_FILE = /\.(?:jsx|tsx|vue|svelte)$/;

/** A path glob as a regular expression: `**`, `*`, `?` and `{a,b}`. */
function globPattern(glob: string): RegExp {
	let pattern = '';
	let braces = 0;
	for (let i = 0; i < glob.length; i++) {
		const char = glob[i];
		if (glob.startsWith('**/', i)) {
			pattern += '(?:.*/)?';
			i += 2;
		} else if (glob.startsWith('**', i)) {
			pattern += '.*';
			i++;
		} else if (char === '*') pattern += '[^/]*';
		else if (char === '?') pattern += '[^/]';
		else if (char === '{') {
			pattern += '(?:';
			braces++;
		} else if (char === '}' && braces) {
			pattern += ')';
			braces--;
		} else if (char === ',' && braces) pattern += '|';
		else pattern += char.replace(/[\\^$.*+?()[\]{}|]/, '\\$&');
	}
	return new RegExp(`^${pattern}$`);
}

/** Whether a renderer's `include` matches a file. */
function includes(renderer: Renderer, file: string, root: string): boolean {
	if (renderer.include === undefined) return true;
	const path = relative(root, file).split(sep).join('/');
	return [renderer.include]
		.flat()
		.some((include) =>
			typeof include === 'string'
				? globPattern(include.replace(/^\.?\//, '')).test(path)
				: new RegExp(include.source, include.flags.replace(/[gy]/g, '')).test(
						file.split(sep).join('/'),
					),
		);
}

/**
 * The renderers that handle a file. `include` is about the project's own files, so a dependency's
 * file that none includes is handled by its extension.
 */
export function renderersOf(file: string, renderers: Renderer[], root: string): Renderer[] {
	const able = renderers.filter((renderer) =>
		renderer.extensions.some((extension) => file.endsWith(extension)),
	);
	const included = able.filter((renderer) => includes(renderer, file, root));
	if (included.length) return included;
	const path = relative(root, file);
	const parts = path.split(sep);
	const dependency = isAbsolute(path) || parts[0] === '..' || parts.includes('node_modules');
	return dependency ? able : [];
}

/**
 * The path of a component's file, which an import may name through an alias or without its
 * extension. Any other specifier is returned as it is.
 */
export function islandPath(specifier: string, directory: string, extensions: string[]): string {
	const path = withoutAlias(specifier, directory);
	const isIsland = (file: string) =>
		ISLAND_FILE.test(file) || extensions.some((extension) => file.endsWith(extension));
	if (isIsland(path)) return path;
	const local = /^\.\.?(?:\/|$)/.test(path) || isAbsolute(path);
	for (const target of local ? [resolve(directory, path)] : aliasTargets(path, directory)) {
		if (isExistingFile(target)) return path;
		const file = moduleFile(target);
		if (file) return isIsland(file) ? relativePath(directory, file) : path;
	}
	return path;
}

/** The renderer for an imported component. Throws when there is not exactly one. */
export function rendererFor(
	path: string,
	filename: string,
	renderers: Renderer[],
	root: string,
): Renderer {
	const file =
		path.startsWith('.') || isAbsolute(path)
			? resolve(dirname(filename), path)
			: join(root, 'node_modules', path);
	const found = renderersOf(file, renderers, root);
	if (found.length === 1) return found[0];
	if (found.length)
		throw new Error(
			`Several renderers handle ${path}: ${found.map((r) => r.name).join(', ')}. Give each an \`include\`.`,
		);
	throw new Error(`No renderer handles ${path}.`);
}

/**
 * The island's name: its path from srcDir, or `npm:` and what it is imported as from a package,
 * and its export unless that is the default one.
 */
export function islandName(path: string, exported: string, scopeId: string): string {
	const file = path.startsWith('.') ? posix.join(posix.dirname(scopeId), path) : `npm:${path}`;
	return exported === 'default' ? file : `${file}#${exported}`;
}

const RUNTIME = 'xph:islands';
const RENDERER = 'xph:renderer/';

/** The browser script of a component with islands, which loads each when its directive says so. */
export function islandScript(islands: Island[]): string {
	const modules = islands.map(
		(island) =>
			`${JSON.stringify(island.name)}: {
	component: () => import(${JSON.stringify(island.path)}).then((m) => m${island.export
		.split('.')
		.map((name) => `[${JSON.stringify(name)}]`)
		.join('')}),
	renderer: () => import(${JSON.stringify(RENDERER + island.renderer)}),
},`,
	);
	return `import { islands } from '${RUNTIME}';\nislands({\n${modules.join('\n')}\n});\n`;
}

// xph's tests run from source.
const fromSource = import.meta.url.endsWith('.ts');
const extension = fromSource ? '.ts' : '.js';
const ownDirectory = fileURLToPath(
	new URL(fromSource ? '../../xph-islands/src/' : './islands/', import.meta.url),
);

/**
 * Rolldown plugins that compile and load the islands of a project. `root` is a real path, as the
 * bundler's are. Files that compilers read besides the bundle's modules are added to `inputs`.
 */
export async function islandPlugins(
	config: Config,
	root: string,
	inputs: Set<string>,
	warn: (message: string) => void,
	dev = false,
): Promise<Plugin[]> {
	const renderers = config.renderers ?? [];
	if (!renderers.length) return [];
	const project = join(root, 'package.json');
	// As `import` in the project resolves; `require.resolve` would miss ES module packages.
	const resolver = new ResolverFactory({
		conditionNames: ['node', 'import', 'module-sync', 'default'],
		extensions: ['.js', '.json', '.node'],
		mainFields: ['main'],
	});
	const resolveInProject = (specifier: string) => {
		const { path, error } = resolver.sync(root, specifier);
		if (path) return path;
		throw new Error(
			error?.startsWith('Cannot find module')
				? `Cannot find "${specifier}". Install it in your project.`
				: `Cannot resolve "${specifier}": ${error}`,
		);
	};
	/** A module a renderer names: one of xph's own, or one the project can import. */
	const rendererModule = (specifier: string) =>
		specifier.startsWith('xph/')
			? join(ownDirectory, specifier.slice('xph/'.length) + extension)
			: resolveInProject(specifier);
	const importFromProject = async (specifier: string) =>
		import(pathToFileURL(resolveInProject(specifier)).href);
	const compilers: Plugin[] = [];
	for (const renderer of renderers) {
		if (!renderer.compiler) continue;
		const compiler: { default: IslandCompiler } = await import(
			pathToFileURL(rendererModule(renderer.compiler)).href
		);
		compilers.push(
			...(await compiler.default({
				root,
				dev,
				options: renderer.options ?? {},
				// Of several, the first: each file is compiled once.
				handles: (file) => renderersOf(file, renderers, root)[0] === renderer,
				importFromProject,
				resolveAlias: (specifier, file, types) => moduleAlias(specifier, dirname(file), types),
				watch: (file) => void inputs.add(resolve(file)),
				async compileStyle(code, file, language) {
					if (!language || /^(?:css|postcss|pcss)$/.test(language)) return code;
					if (language !== 'scss' && language !== 'sass')
						throw new Error(`Styles take CSS, "scss" or "sass", not "${language}".`);
					try {
						return await compileSass(code, { file, language, root, inputs, warn });
					} catch (error) {
						throw new Error(`Sass: ${(error as Error).message}`, { cause: error });
					}
				},
			})),
		);
	}
	return [
		{
			name: 'xph-islands',
			options: (input) => ({
				...input,
				transform: {
					...input.transform,
					define: {
						'process.env.NODE_ENV': dev ? '"development"' : '"production"',
						...input.transform?.define,
					},
				},
				...(dev
					? {
							resolve: {
								...input.resolve,
								conditionNames: ['browser', 'development', 'import', 'default'],
							},
						}
					: {}),
			}),
			resolveId(source, importer) {
				if (source === RUNTIME) return join(ownDirectory, 'runtime' + extension);
				if (source.startsWith(RENDERER)) {
					const name = source.slice(RENDERER.length);
					const renderer = renderers.find((renderer) => renderer.name === name)!;
					const client = (dev && renderer.devClient) || renderer.client;
					return client.startsWith('xph/')
						? rendererModule(client)
						: this.resolve(client, project, { skipSelf: true });
				}
				// Built into xph, but in its source a dependency.
				if (fromSource && /^(?:react-refresh|@prefresh)\//.test(source)) return;
				// Prefresh has to change the Preact that the project's components use.
				if (fromSource && /^preact(?:\/|$)/.test(source) && importer?.includes('@prefresh'))
					return this.resolve(source, project, { skipSelf: true });
				// xph's own renderers use the project's copy of a framework, as its components do.
				if (
					importer?.startsWith(ownDirectory) &&
					/^[^./\0]/.test(source) &&
					!source.startsWith('xph:')
				)
					return this.resolve(source, project, { skipSelf: true });
			},
		},
		...compilers,
	];
}

/** What `xph dev` remembers of a browser script between builds: its code, and how often it changed. */
export type Revisions = Record<string, { code: string; revision: number }>;

/**
 * Development output: each of the project's modules in a file of its own, and each package in
 * another, so that an edit leaves the rest of the page's modules as they are. A browser runs a URL
 * only once, so `revisions` keeps undoing an edit from bringing back a file that already ran.
 * `digest` receives the code of every module: unlike the files, it is the same for whichever
 * process builds it.
 */
export function devOutput(root: string, revisions: Revisions, digest: Map<string, string>) {
	const short = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 8);
	const name = (id: string) => relative(root, id).split(sep).join('/');
	const plugin: Plugin = {
		name: 'xph-dev',
		renderChunk(code, chunk) {
			let stamp = '';
			for (const id of chunk.moduleIds) {
				const content = short(this.getModuleInfo(id)?.code ?? '');
				const key = id.startsWith('\0') ? id : name(id);
				digest.set(key, content);
				const last = revisions[key];
				if (!last) revisions[key] = { code: content, revision: 0 };
				else if (last.code !== content)
					revisions[key] = { code: content, revision: last.revision + 1 };
				if (revisions[key].revision) stamp += ` ${revisions[key].revision}`;
			}
			if (stamp) return `${code}\n//${stamp}\n`;
		},
	};
	const chunkOf = (id: string) => {
		if (id.startsWith('\0') || id.includes('?') || (isStylesheet(id) && !isCSSModule(id)))
			return null;
		const dependency = /^.*[/\\]node_modules[/\\]((?:@[^/\\]+[/\\])?[^/\\]+)/.exec(id);
		// xph's own modules load at different times.
		const own = id.startsWith(ownDirectory);
		const [path, label] =
			dependency && !own ? [dependency[0], dependency[1]] : [id, id.slice(id.lastIndexOf(sep) + 1)];
		return `dev-${label.replace(/[^\w.-]+/g, '-')}-${short(name(path))}`;
	};
	const output: OutputOptions = {
		minify: false,
		chunkFileNames: '[name]-[hash].js',
		codeSplitting: {
			includeDependenciesRecursively: false,
			groups: [{ name: chunkOf, debugName: 'xph-dev' }],
		},
	};
	return { plugin, output };
}
