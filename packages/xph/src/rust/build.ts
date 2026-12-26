import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createAssetTable, createManifest, writeChanged } from '../output.js';
import { assetBaseOf } from '../paths.js';
import type { Manifest, WriteInput } from '../target.js';
import { linkRust } from './link.js';
import { moduleName } from './types.js';

/**
 * Write the Rust module: `mod.rs`, `types.rs`, one file per component and `assets/`.
 * Files xph no longer generates are removed; outDir belongs to the build.
 */
export async function writeRust({
	config,
	components,
	id,
	outDir,
	resolveAssets,
}: WriteInput): Promise<Manifest> {
	const manifest = createManifest({ components, id }, assetBaseOf(config), (key) => ({
		file: moduleName(key) + '.rs',
	}));
	const assetFiles = new Map(
		[...components.values()].flatMap(({ assets }) =>
			assets.map((asset) => [asset.filename, asset.content]),
		),
	);
	const ordered = resolveAssets(manifest);
	const { table, intern } = createAssetTable();
	const linked = linkRust(
		[...components].map(([file, result]) => ({
			id: id(file),
			result,
			assets: ordered[id(file)].map(intern),
		})),
		{ assets: table, files: [...assetFiles.keys()].sort(), serde: config.rust?.serde },
	);

	await mkdir(join(outDir, 'assets'), { recursive: true });
	for (const name of await readdir(outDir))
		if (name.endsWith('.rs') && !linked.has(name)) await rm(join(outDir, name), { force: true });
	for (const name of await readdir(join(outDir, 'assets')))
		if (!assetFiles.has(name))
			await rm(join(outDir, 'assets', name), { recursive: true, force: true });
	for (const [name, content] of linked) await writeChanged(join(outDir, name), content);
	for (const [name, content] of assetFiles)
		await writeChanged(join(outDir, 'assets', name), content);
	return manifest;
}
