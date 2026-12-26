import { mkdir, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createAssetTable, createManifest, writeChanged } from '../output.js';
import { assetBaseOf, pathFrom } from '../paths.js';
import type { Manifest, WriteInput } from '../target.js';
import { linkGo } from './link.js';
import { moduleName } from './types.js';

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
	const manifest = createManifest({ components, id }, assetBaseOf(config), (key) => ({
		file: moduleName(key) + '.xph.go',
	}));
	const assetFiles = new Map(
		[...components.values()].flatMap(({ assets }) =>
			assets.map((asset) => [asset.filename, asset.content]),
		),
	);
	const sources = new Map([...components.keys()].map((file) => [id(file), file]));
	const ordered = resolveAssets(manifest);
	const { table, intern } = createAssetTable();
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
			source: (key) => pathFrom(outDir, sources.get(key)!),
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
	for (const [name, content] of linked) await writeChanged(join(outDir, name), content);
	for (const [name, content] of assetFiles)
		await writeChanged(join(outDir, 'assets', name), content);
	return manifest;
}
