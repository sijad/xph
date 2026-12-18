import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { componentImports } from '../components.js';
import type { Manifest, WriteInput } from '../target.js';
import { linkGo } from './link.js';
import { moduleName } from './types.js';

/** Write a file only when its content changed, so Go tools see no change otherwise. */
async function publish(path: string, content: string | Buffer) {
	try {
		if ((await readFile(path)).equals(Buffer.from(content))) return;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
	await writeFile(path, content);
}

/** The package name of outDir: its base name as a Go identifier, such as `views`. */
export function packageName(outDir: string): string {
	const name = basename(outDir)
		.toLowerCase()
		.replace(/[^a-z0-9_]/g, '');
	if (!name || name === '_') return 'views';
	if (/^[0-9]/.test(name)) return 'v' + name;
	// A keyword is no package name, and package main cannot be imported.
	return GO_KEYWORDS.has(name) || name === 'main' ? name + 'views' : name;
}

const GO_KEYWORDS = new Set(
	'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'.split(
		' ',
	),
);

/**
 * Write the Go package: one `<component>.xph.go` per component, `types.xph.go`,
 * `manifest.xph.go` and `assets/`. Stale `*.xph.go` files are removed; other Go files in
 * outDir, such as one holding a `//go:generate` directive, are kept.
 */
export async function writeGo({
	config,
	components,
	id,
	outDir,
	resolveAssets,
}: WriteInput): Promise<Manifest> {
	const base = (config.assetBase ?? '/assets/').replace(/\/?$/, '/');
	const manifest: Manifest = {};
	const assetFiles = new Map<string, string>();
	const sources = new Map<string, string>();
	for (const [file, result] of components) {
		const key = id(file);
		sources.set(key, file);
		manifest[key] = {
			file: moduleName(key) + '.xph.go',
			assets: result.assets
				.filter((a) => !a.imported)
				.map((a) => ({
					type: a.type,
					url: base + a.filename,
					...(a.leading ? { leading: true as const } : {}),
				})),
			dependencies: componentImports(file, result).map((target) => id(target.file)),
		};
		for (const asset of result.assets) assetFiles.set(asset.filename, asset.content);
	}
	const ordered = resolveAssets(manifest);
	const table: { type: 'css' | 'js'; url: string }[] = [];
	const indexes = new Map<string, number>();
	const intern = (asset: { type: string; url: string }) => {
		const key = asset.type + '\0' + asset.url;
		let index = indexes.get(key);
		if (index === undefined) {
			index = table.length;
			indexes.set(key, index);
			table.push({ type: asset.type === 'css' ? 'css' : 'js', url: asset.url });
		}
		return index;
	};
	const linked = linkGo(
		[...components].map(([file, result]) => ({
			id: id(file),
			result,
			assets: ordered[id(file)].map(intern),
		})),
		{
			package: packageName(outDir),
			assets: table,
			files: assetFiles.size > 0,
			// Relative to the generated file, so the output is the same on every machine.
			source: (key) => relative(outDir, sources.get(key)!).split(sep).join('/'),
		},
	);

	await mkdir(outDir, { recursive: true });
	for (const name of await readdir(outDir))
		if (name.endsWith('.xph.go') && !linked.has(name))
			await rm(join(outDir, name), { force: true });
	if (assetFiles.size) await mkdir(join(outDir, 'assets'), { recursive: true });
	for (const name of await readdir(join(outDir, 'assets')).catch(() => [] as string[]))
		if (!assetFiles.has(name))
			await rm(join(outDir, 'assets', name), { recursive: true, force: true });
	if (!assetFiles.size) await rm(join(outDir, 'assets'), { recursive: true, force: true });
	for (const [name, content] of linked) await publish(join(outDir, name), content);
	for (const [name, content] of assetFiles) await publish(join(outDir, 'assets', name), content);
	return manifest;
}
