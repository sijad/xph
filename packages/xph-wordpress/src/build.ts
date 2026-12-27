import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	build as buildXph,
	createBuilder as createXphBuilder,
	type Config as XphConfig,
	type BuildOptions,
	type BuildResult,
	type Contract,
	type Manifest,
	analyzePHP,
	componentImports,
	phpManifest,
	hash,
	idFromPath,
	packManifest,
	projectPaths,
	resolveAssets,
	updateOf as updateOfXph,
} from 'xph';
import { definition } from './metadata.js';
import { editor } from './editor.js';
import { metadataErrors, matches } from './validation.js';
import { phpValue } from './php.js';
import { themeFiles } from './theme.js';
import { acfFile, acfFilename, acfInputs } from './acf-registration.js';
import type { Attribute, BlockDefinition } from './index.js';

/** WordPress runs PHP, so that is the only target. */
export type Config = Omit<XphConfig, 'target'> & { target?: XphConfig['target'] };
export interface Options extends BuildOptions {
	dev?: boolean;
}
export interface Result extends BuildResult {
	signatures: Record<string, string>;
	/** Names a development build, in `dev.json` and the URL of the live reload script. */
	revision?: string;
	/** Whether the output is a theme, and not a set of blocks. */
	theme?: boolean;
}

/** How open pages pick up a rebuild; see `updateOf` in xph. */
export function updateOf(before: Result | undefined, after: Result, changed: string[]) {
	// Block registrations are part of the page too.
	if (!before || JSON.stringify(before.signatures) !== JSON.stringify(after.signatures))
		return 'reload';
	const update = updateOfXph(before, after, changed);
	// A block's page loads its islands through `view.js`, whose URL stays the same.
	return update === 'islands' && !after.theme ? 'reload' : update;
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

function attributeType(type: Contract): Attribute['type'] | undefined {
	if (type.kind === 'literal') return typeof type.value as Attribute['type'];
	if (type.kind === 'union') {
		const types = new Set(type.types.map(attributeType));
		return types.size === 1 ? [...types][0] : undefined;
	}
	if (['string', 'number', 'boolean', 'object', 'array'].includes(type.kind))
		return type.kind as Attribute['type'];
}

/** Build only blocks and their imported XPH components. No WordPress-specific core hooks. */
export async function build(config: Config = {}, options: Options = {}): Promise<Result> {
	const project = phpProject(config);
	return buildProject(project, options, (options) => buildXph(project, options));
}

/** Reuse component compilation and PHP validation during development. */
export function createBuilder(config: Config) {
	const project = phpProject(config);
	const compile = createXphBuilder(project);
	return (options: Options = {}) => buildProject(project, options, compile);
}

/** The config as xph compiles it. */
function phpProject(config: Config): XphConfig {
	if (config.target !== undefined && config.target !== 'php')
		throw new Error(`WordPress needs target: 'php', not '${config.target}'.`);
	return { ...config, target: 'php' };
}

type Report = (message: string) => void;

/** Check a block's own metadata. False when it has no usable name. */
function checkMetadata({ metadata }: BlockDefinition, error: Report): boolean {
	if (
		typeof metadata.name !== 'string' ||
		!/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(metadata.name)
	) {
		error('Block name must be namespace/name using lowercase letters, numbers and hyphens.');
		return false;
	}
	if (!metadata.title || typeof metadata.title !== 'string') error('Block title is required.');
	for (const managed of [
		'render',
		'editorScript',
		'script',
		'viewScript',
		'viewScriptModule',
		'style',
		'editorStyle',
		'viewStyle',
	])
		if (managed in metadata) error(managed + ' is generated; define scripts and styles in XPH.');
	if (metadata.apiVersion !== undefined && metadata.apiVersion !== 3)
		error('Only block apiVersion 3 is supported.');
	return true;
}

/** The attributes of a block, from its component's props and its metadata, which have to agree. */
function blockAttributes(
	{ metadata, editor }: BlockDefinition,
	props: Contract,
	error: Report,
): Record<string, Attribute> {
	const attributes: Record<string, Attribute> = {};
	if (props.kind === 'object')
		for (const [name, field] of Object.entries(props.fields)) {
			const type = attributeType(field.type);
			if (!type) {
				error('Unsupported WordPress attribute type for ' + name);
				continue;
			}
			const settings = metadata.attributes?.[name] ?? {};
			if ('source' in settings)
				error(
					'Dynamic block attributes must be stored in block comments; remove source from ' + name,
				);
			if (
				settings.type &&
				settings.type !== type &&
				!(type === 'number' && settings.type === 'integer')
			)
				error('Incompatible attribute type for ' + name);
			attributes[name] = { type, ...settings };
			if (!field.optional && !('default' in settings))
				error('Required attribute ' + name + ' needs a default so new blocks can render.');
			if ('default' in settings && !matches(field.type, settings.default))
				error('Default for ' + name + ' does not match Props.');
			if (
				settings.type === 'integer' &&
				settings.default !== undefined &&
				!Number.isInteger(settings.default)
			)
				error('Default for ' + name + ' must be an integer.');
			if (settings.enum?.some((value) => !matches(field.type, value)))
				error('Enum for ' + name + ' does not match Props.');
			if (field.type.kind === 'union' && field.type.types.every((t) => t.kind === 'literal'))
				attributes[name].enum ??= field.type.types.map(
					(t) => (t as { value: string | number | boolean }).value,
				);
			if (
				attributes[name].enum &&
				'default' in settings &&
				!attributes[name].enum!.includes(settings.default as never)
			)
				error('Default for ' + name + ' must be one of its enum values.');
		}
	for (const name of Object.keys(metadata.attributes ?? {}))
		if (!(name in attributes)) error('Attribute ' + name + ' is missing from Props.');
	for (const name of Object.keys(editor.controls ?? {}))
		if (!(name in attributes)) error('Control ' + name + ' is missing from Props.');
		else if (typeof editor.controls?.[name] !== 'string' && editor.controls?.[name] !== false)
			error('Control ' + name + ' must be a label or false.');
	for (const key of Object.keys(editor))
		if (key !== 'controls') error('Unknown editor option: ' + key);
	return attributes;
}

/** The scripts and styles of a component and those it renders, by filename; dependencies first. */
function blockAssets(components: BuildResult['components'], filename: string) {
	const assets = new Map<string, { type: string; content: string }>();
	const seen = new Set<string>();
	function collect(file: string) {
		if (seen.has(file)) return;
		seen.add(file);
		const compiled = components.get(file)!;
		for (const child of componentImports(file, compiled)) collect(child.file);
		for (const asset of compiled.assets) if (!asset.imported) assets.set(asset.filename, asset);
	}
	collect(filename);
	return assets;
}

/** The files of a block in `directory`. */
function blockFiles(
	block: BlockDefinition,
	attributes: Record<string, Attribute>,
	assets: ReturnType<typeof blockAssets>,
	/** The component's id, and the PHP namespace of the runtime. */
	{ key, namespace }: { key: string; namespace: string },
	directory: string,
	dev: boolean,
	error: Report,
) {
	const files = new Map<string, string>();
	const signature = hash(
		JSON.stringify({ metadata: block.metadata, attributes, editor: block.editor }),
	);
	files.set(
		directory + '/style.css',
		[...assets.values()]
			.filter((a) => a.type === 'css')
			.map((a) => a.content)
			.join('\n'),
	);
	const scripts = [...assets].filter(([, a]) => a.type === 'js');
	if (scripts.length)
		files.set(
			directory + '/view.js',
			scripts.map(([name]) => `import ${JSON.stringify('../../../assets/' + name)};`).join('\n') +
				'\n',
		);
	const generated = {
		...block.metadata,
		apiVersion: 3,
		attributes,
		render: 'file:./render.php',
		editorScript: 'file:./editor.js',
		style: 'file:./style.css',
		...(scripts.length ? { viewScriptModule: 'file:./view.js' } : {}),
	};
	for (const message of metadataErrors(generated)) error(message);
	const script = editor(block, attributes, dev, signature);
	files.set(directory + '/block.json', json(generated));
	files.set(directory + '/editor.js', script);
	files.set(
		directory + '/editor.asset.php',
		`<?php return ${phpValue({ dependencies: ['wp-blocks', 'wp-element', 'wp-block-editor', 'wp-components', 'wp-server-side-render'], version: hash(script) })};\n`,
	);
	files.set(
		directory + '/render.php',
		`<?php\necho '<div ' . get_block_wrapper_attributes() . '>';\necho \\${namespace}\\render(${phpValue(key)}, $attributes);\necho '</div>';\n`,
	);
	return { files, signature };
}

/** The handle WordPress enqueues each asset under: the name of the first component that owns it. */
function assetHandles(manifest: Manifest, client?: string) {
	const handles = new Map<string, string>();
	for (const [key, entry] of Object.entries(manifest)) {
		const count: Record<string, number> = {};
		for (const asset of entry.assets) {
			if (handles.has(asset.url)) continue;
			count[asset.type] = (count[asset.type] ?? 0) + 1;
			handles.set(asset.url, 'xph/' + key + (count[asset.type] > 1 ? '-' + count[asset.type] : ''));
		}
	}
	if (client) handles.set(client, 'xph/live-reload');
	return handles;
}

/** Write the files to outDir and remove those only an earlier build wrote; others are kept. */
async function publish(outDir: string, files: Map<string, string | Uint8Array>) {
	// Only remove previously generated files; preserve the surrounding plugin or theme.
	let previous: string[] = [];
	try {
		previous = JSON.parse(await readFile(join(outDir, '.xph-wordpress-files.json'), 'utf8'));
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
	}
	const inside = (path: string) => {
		const target = resolve(outDir, path);
		if (!target.startsWith(outDir + sep)) throw new Error('Invalid generated path: ' + path);
		return target;
	};
	for (const [path, content] of files) {
		const target = inside(path);
		try {
			if ((await readFile(target)).equals(Buffer.from(content))) continue;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		}
		await mkdir(dirname(target), { recursive: true });
		const temporary = target + '.' + randomUUID() + '.tmp';
		await writeFile(temporary, content);
		await rename(temporary, target);
	}
	for (const path of previous) if (!files.has(path)) await rm(inside(path), { force: true });
	await writeFile(join(outDir, '.xph-wordpress-files.json'), json([...files.keys()]));
}

async function buildProject(
	config: XphConfig,
	options: Options,
	compile: (options: BuildOptions) => Promise<BuildResult>,
): Promise<Result> {
	const result: Result = {
		...(await compile({
			...options,
			write: false,
		})),
		signatures: {},
	};
	if (result.diagnostics.some((d) => d.severity === 'error')) return result;
	const { root, srcDir: src } = projectPaths(config);
	// srcDir/theme makes the output a WordPress theme; otherwise it is a set of blocks.
	const theme = await stat(join(src, 'theme')).then(
		(stats) => stats.isDirectory(),
		() => false,
	);
	result.theme = theme;
	const id = (file: string) => idFromPath(src, file);
	const namespace = 'XphWP_' + hash(result.outDir);
	// Not `result.build`, which leaves out native PHP, block metadata and ACF fields.
	const revision = options.dev ? randomUUID() : undefined;
	result.revision = revision;
	const client = revision && options.client && `${options.client}?build=${revision}`;
	const files = new Map<string, string | Uint8Array>();
	const manifest = phpManifest({ components: result.components, id }, 'assets/');
	// Block pages load assets through WordPress's own block registration.
	if (!theme) for (const entry of Object.values(manifest)) entry.assets = [];
	const error = (message: string, filename?: string) =>
		result.diagnostics.push({
			message,
			filename,
			severity: 'error',
			source: 'xph',
			start: 0,
			end: 1,
		});
	let acf: string | undefined;
	try {
		acf = await acfFile({ root, srcDir: src, components: result.components });
	} catch (e) {
		error((e as Error).message);
		return result;
	}
	if (acf !== undefined) {
		files.set(acfFilename, acf);
		result.inputs = [...new Set([...result.inputs, ...acfInputs(src)])];
	}
	for (const component of result.components.values())
		for (const asset of component.assets)
			if (theme || asset.type === 'js' || asset.imported)
				files.set('assets/' + asset.filename, asset.content);
	let blocks = '';
	for (const [filename, component] of result.components) {
		const key = id(filename);
		files.set(manifest[key].file, component.php!.replaceAll('\\Xph\\', '\\' + namespace + '\\'));
		let block: BlockDefinition | undefined;
		try {
			block = await definition(filename);
		} catch (e) {
			error((e as Error).message, filename);
			continue;
		}
		if (!block) continue;
		const report = (message: string) => error(message, filename);
		if (!checkMetadata(block, report)) continue;
		const { name } = block.metadata;
		if (name in result.signatures) report('Duplicate block name: ' + name);
		const attributes = blockAttributes(block, component.props, report);
		const directory = 'blocks/' + name;
		const built = blockFiles(
			block,
			attributes,
			blockAssets(result.components, filename),
			{ key, namespace },
			directory,
			options.dev === true,
			report,
		);
		result.signatures[name] = built.signature;
		for (const [path, content] of built.files) files.set(path, content);
		blocks += `  register_block_type(__DIR__ . ${phpValue('/' + directory)});\n`;
	}
	if (!theme && !Object.keys(result.signatures).length)
		error('No blocks found. Export const block = defineBlock(...) from an XPH component.');
	files.set(
		'register.php',
		'<?php\n' +
			(revision && theme ? `$GLOBALS['${namespace}_revision'] = ${phpValue(revision)};\n` : '') +
			`require_once __DIR__ . '/runtime.php';\n\\${namespace}\\configure(__DIR__);\n` +
			// WordPress registers blocks on init.
			(acf === undefined ? '' : `require_once __DIR__ . ${phpValue('/' + acfFilename)};\n`) +
			(blocks ? `add_action('init', static function () {\n${blocks}});\n` : '') +
			// Theme templates load it with their components' scripts; block pages need a hook.
			(client && !theme
				? `add_action('wp_head', static function () { echo ${phpValue(
						`<script type="module" src="${client.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></script>`,
					)}; });\n`
				: ''),
	);
	const assets = resolveAssets(manifest, theme ? client : undefined);
	const packed = packManifest(manifest, assets);
	// Theme templates enqueue each asset; blocks name theirs in block.json.
	const handles = assetHandles(manifest, client);
	const assetTable = theme
		? packed.assetTable.map((asset) => ({ ...asset, handle: handles.get(asset.url)! }))
		: packed.assetTable;
	let manifestPHP = phpValue({ ...packed, assetTable });
	if (theme) {
		for (const asset of new Set(
			Object.values(assets)
				.flat()
				.map((a) => a.url)
				.filter((url) => url !== client),
		))
			manifestPHP = manifestPHP.replaceAll(
				phpValue(asset),
				'get_theme_file_uri(' + phpValue('/' + asset) + ')',
			);
		// functions.php and register.php are loaded before register.php drops them from OPcache. If either
		// is of an earlier build, so is the page, and its tag must not be the one of this build.
		if (client)
			manifestPHP = manifestPHP.replaceAll(
				phpValue(client),
				() =>
					`${phpValue(options.client + '?build=')} . implode('.', array_unique([${namespace}_bootstrapped, $GLOBALS['${namespace}_revision'] ?? '', ${phpValue(revision)}]))`,
			);
		await themeFiles(src, files, namespace, result, error, revision);
	}
	files.set(
		'runtime.php',
		(
			await readFile(
				resolve(dirname(fileURLToPath(import.meta.resolve('xph'))), '../runtime/runtime.php'),
				'utf8',
			)
		)
			.replace('namespace Xph;', 'namespace ' + namespace + ';')
			.replaceAll("'xph_", "'" + namespace + '_'),
	);
	files.set('manifest.php', `<?php return ${manifestPHP};\n`);
	if (revision) {
		const php = [...files.keys()].filter((path) => path.endsWith('.php'));
		// WordPress loads most files itself, and OPcache may run those of an earlier build for a few
		// seconds. Forced, as it compares times in seconds. In a function, to leave the variables of
		// the including file alone. Hosts can restrict opcache_invalidate, which then warns.
		files.set(
			'register.php',
			String(files.get('register.php')).replace(
				'<?php\n',
				() =>
					`<?php\n(static function () {\n  if (function_exists('opcache_invalidate')) foreach (${phpValue(php)} as $file) @opcache_invalidate(__DIR__ . '/' . $file, true);\n})();\n`,
			),
		);
		// Published last: pages with the new revision must not run the files of an earlier one.
		const tagged = theme ? 'manifest.php' : 'register.php';
		const content = files.get(tagged)!;
		files.delete(tagged);
		files.set(tagged, content);
		files.set('dev.json', json({ revision, signatures: result.signatures, errors: [] }));
	}
	if (!result.diagnostics.some((d) => d.severity === 'error' || d.code === 'syntax-not-checked')) {
		for (const path of [acfFilename, 'theme-functions.php']) {
			if (!files.has(path)) continue;
			const diagnostics = await analyzePHP({ php: String(files.get(path)), mappings: [] }, config);
			result.diagnostics.push(...diagnostics.map((d) => ({ ...d, filename: path })));
		}
	}
	if (options.write === false || result.diagnostics.some((d) => d.severity === 'error'))
		return result;
	await publish(result.outDir, files);
	result.manifest = manifest;
	return result;
}
