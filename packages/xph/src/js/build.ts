import { mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'rolldown';
import { componentImports } from '../components.js';
import { typeScriptType } from '../contracts.js';
import type { Manifest, WriteInput } from '../target.js';
import type { CompileResult } from '../types.js';
import { RELATIVE, SERVER_FUNCTION } from './emit.js';

const RELATIVE_SPECIFIER = new RegExp(`(["'])${RELATIVE}([^"']*)\\1`, 'g');

/** The specifier that imports `to` from the module `from`. */
function specifier(from: string, to: string): string {
	const path = relative(dirname(from), to).split(sep).join('/');
	return path.startsWith('../') ? path : './' + path;
}

let runtime: Promise<string> | undefined;
/** The runtime as one module without dependencies. */
function runtimeModule(): Promise<string> {
	return (runtime ??= bundle({
		// `.ts` when xph runs from source, as in its tests.
		input: fileURLToPath(
			new URL(`./runtime.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`, import.meta.url),
		),
		// Module names in comments are relative to it, so the output is the same on every machine.
		cwd: fileURLToPath(new URL('..', import.meta.url)),
		logLevel: 'silent',
		write: false,
		output: { format: 'esm', codeSplitting: false },
	}).then(({ output }) => output[0].code));
}

/** A component's module: its server block first, whose lines the source map describes. */
function link(
	id: string,
	result: CompileResult,
	assets: { type: string; url: string }[],
	outDir: string,
	modulePath: (id: string) => string,
): { code: string; map?: string } {
	const { filename, render, server, uses } = result.js!;
	const path = modulePath(id);
	const code = server?.code.replace(RELATIVE_SPECIFIER, (_, _quote, target: string) =>
		JSON.stringify(specifier(path, resolve(dirname(filename), target))),
	);
	const name = path.slice(path.lastIndexOf(sep) + 1);
	const module = [
		...(code ? [code.trimEnd()] : []),
		`import { component as __xph_component } from ${JSON.stringify(specifier(path, join(outDir, 'xph.js')))};`,
		...uses.map(
			(use, i) => `import __xph_use_${i} from ${JSON.stringify(specifier(path, modulePath(use)))};`,
		),
		'export default __xph_component({',
		`id: ${JSON.stringify(id)},`,
		`assets: ${JSON.stringify(assets)},`,
		`uses: [${uses.map((_, i) => `__xph_use_${i}`).join(', ')}],`,
		...(server ? [`server: ${SERVER_FUNCTION},`] : []),
		`render: ${render},`,
		'});',
		...(server ? [`//# sourceMappingURL=${encodeURIComponent(name)}.map`] : []),
		'',
	].join('\n');
	if (!server) return { code: module };
	const map = { ...JSON.parse(server.map), file: name, sources: [specifier(path, filename)] };
	return { code: module, map: JSON.stringify(map) };
}

/** Lists the files the last build wrote to `components/` and `assets/`, relative to outDir. */
const FILE_LIST = '.xph-files.json';

/** The files in outDir that the last build wrote. Without its list, none are known to be xph's. */
async function previousFiles(outDir: string): Promise<string[]> {
	let names: unknown;
	try {
		names = JSON.parse(await readFile(join(outDir, FILE_LIST), 'utf8'));
	} catch {
		return [];
	}
	if (!Array.isArray(names)) return [];
	const owned = ['components', 'assets'].map((name) => join(outDir, name) + sep);
	return names
		.filter((name) => typeof name === 'string')
		.map((name) => join(outDir, name))
		.filter((path) => owned.some((directory) => path.startsWith(directory)));
}

/**
 * Write `files`, by path, where they changed, and remove those that only the previous build wrote.
 * Files xph did not write are kept.
 */
async function publish(outDir: string, files: Map<string, string>) {
	for (const path of await previousFiles(outDir)) {
		if (files.has(path)) continue;
		await rm(path, { force: true });
		// Directories that still hold files stay.
		for (let directory = dirname(path); directory !== outDir; directory = dirname(directory))
			try {
				await rmdir(directory);
			} catch {
				break;
			}
	}
	for (const [path, content] of files) await write(path, content);
	const names = [...files.keys()].map((path) => relative(outDir, path).split(sep).join('/'));
	await write(join(outDir, FILE_LIST), JSON.stringify(names.sort(), null, '\t') + '\n');
}

async function write(path: string, content: string) {
	if ((await readFile(path, 'utf8').catch(() => undefined)) === content) return;
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, content);
}

/**
 * Write the modules: `components/<id>.js` with its declarations (and a source map, with a server
 * block), `assets/`, the runtime, `xph.js`, and the list of files a later build may remove. Other
 * files in outDir are kept.
 */
export async function writeJS({
	config,
	components,
	id,
	outDir,
	resolveAssets,
}: WriteInput): Promise<Manifest> {
	const base = (config.assetBase ?? '/assets/').replace(/\/?$/, '/');
	const manifest: Manifest = {};
	const assetFiles = new Map<string, string>();
	for (const [file, result] of components) {
		const key = id(file);
		manifest[key] = {
			file: `components/${key}.js`,
			assets: result.assets
				.filter((a) => !a.imported)
				.map((a) => ({
					type: a.type,
					url: base + a.filename,
					...(a.leading ? { leading: true as const } : {}),
				})),
			dependencies: componentImports(file, result).map((target) => id(target.file)),
		};
		for (const asset of result.assets)
			assetFiles.set(join(outDir, 'assets', asset.filename), asset.content);
	}
	const assets = resolveAssets(manifest);
	const modulePath = (key: string) => join(outDir, ...`components/${key}.js`.split('/'));
	const modules = new Map<string, string>();
	for (const [file, result] of components) {
		const key = id(file);
		const path = modulePath(key);
		const { code, map } = link(key, result, assets[key], outDir, modulePath);
		modules.set(path, code);
		if (map) modules.set(path + '.map', map);
		const props = typeScriptType(result.props);
		modules.set(
			path.replace(/js$/, 'd.ts'),
			`import type { Component } from ${JSON.stringify(specifier(path, join(outDir, 'xph.js')))};\n` +
				`export type Props = ${props === '{}' ? 'Record<string, never>' : props};\n` +
				'declare const component: Component<Props>;\nexport default component;\n',
		);
	}
	await write(join(outDir, 'xph.js'), await runtimeModule());
	await write(
		join(outDir, 'xph.d.ts'),
		await readFile(new URL('../../runtime/xph.d.ts', import.meta.url), 'utf8'),
	);
	await publish(outDir, new Map([...assetFiles, ...modules]));
	return manifest;
}
