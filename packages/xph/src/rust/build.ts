import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { componentImports } from '../components.js';
import type { CompileResult, RustOptions } from '../types.js';
import { linkRust } from './link.js';
import { moduleName } from './types.js';

type Manifest = Record<
	string,
	{ file: string; assets: { type: string; url: string; leading?: true }[]; dependencies: string[] }
>;

/** Write a file only when its content changed, so cargo does not rebuild unchanged modules. */
async function publish(path: string, content: string | Buffer) {
	try {
		if ((await readFile(path)).equals(Buffer.from(content))) return;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
	await writeFile(path, content);
}

/**
 * Write the Rust module: `mod.rs`, `types.rs`, one file per component and `assets/`.
 * Files xph no longer generates are removed; outDir belongs to the build.
 */
export async function writeRust(
	config: { assetBase?: string; rust?: RustOptions },
	components: Map<string, CompileResult>,
	id: (file: string) => string,
	outDir: string,
	resolveAssets: (manifest: Manifest) => Record<string, { type: string; url: string }[]>,
): Promise<Manifest> {
	const base = (config.assetBase ?? '/assets/').replace(/\/?$/, '/');
	const manifest: Manifest = {};
	const assetFiles = new Map<string, string>();
	for (const [file, result] of components) {
		const key = id(file);
		manifest[key] = {
			file: moduleName(key) + '.rs',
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
	for (const [name, content] of linked) await publish(join(outDir, name), content);
	for (const [name, content] of assetFiles) await publish(join(outDir, 'assets', name), content);
	return manifest;
}
