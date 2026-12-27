import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { componentImports } from './components.js';
import type { Manifest, WriteInput } from './target.js';

type AssetURL = { type: string; url: string };

/** The manifest of a build whose assets are at `base`; `describe` gives each component's file. */
export function createManifest(
	{ components, id }: Pick<WriteInput, 'components' | 'id'>,
	base: string,
	describe: (id: string, file: string) => Pick<Manifest[string], 'file' | 'renderless' | 'shared'>,
): Manifest {
	const manifest: Manifest = {};
	for (const [file, result] of components) {
		const key = id(file);
		manifest[key] = {
			...describe(key, file),
			assets: result.assets
				.filter((asset) => !asset.imported)
				.map((asset) => ({
					type: asset.type,
					url: base + asset.filename,
					...(asset.leading ? { leading: true as const } : {}),
				})),
			dependencies: componentImports(file, result).map((child) => id(child.file)),
		};
	}
	return manifest;
}

/** The manifest of components written as PHP. */
export const phpManifest = (input: Pick<WriteInput, 'components' | 'id'>, base: string) =>
	createManifest(input, base, (key, file) => {
		const { renderless, shared } = input.components.get(file)!;
		return {
			file: `components/${key}.php`,
			...(renderless ? { renderless: true } : {}),
			...(shared ? { shared: true } : {}),
		};
	});

/**
 * Each component's assets in load order. Each root resolves independently: shared dependencies
 * must retain DFS order even when a parent's own assets overlap those of its dependencies.
 * Frontmatter CSS imports load before dependencies, so a layout's global stylesheet keeps its
 * import position, and `@layer` order statements in it apply first.
 */
export function resolveAssets(manifest: Manifest, client?: string): Record<string, AssetURL[]> {
	const assets: Record<string, AssetURL[]> = {};
	for (const component of Object.keys(manifest)) {
		const seen = new Set<string>();
		const urls = new Set<string>();
		const records: AssetURL[] = [];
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

/** A table that holds each asset once; `intern` gives an asset's index in it. */
export function createAssetTable() {
	const table: { type: 'css' | 'js'; url: string }[] = [];
	const indexes = new Map<string, number>();
	const intern = ({ type, url }: AssetURL) => {
		const key = type + '\0' + url;
		let index = indexes.get(key);
		if (index === undefined) {
			index = table.length;
			indexes.set(key, index);
			table.push({ type: type === 'css' ? 'css' : 'js', url });
		}
		return index;
	};
	return { table, intern };
}

/** The manifest and each component's assets as the PHP runtime reads them: assets by index. */
export function packManifest(manifest: Manifest, assets: Record<string, AssetURL[]>) {
	const { table, intern } = createAssetTable();
	return {
		components: Object.fromEntries(
			Object.entries(manifest).map(([key, entry]) => [
				key,
				{ ...entry, assets: entry.assets.map(intern) },
			]),
		),
		assets: Object.fromEntries(
			Object.entries(assets).map(([key, records]) => [key, records.map(intern)]),
		),
		assetTable: table,
	};
}

/** Write a file only when its content changed, so tools that watch it see no change otherwise. */
export async function writeChanged(path: string, content: string | Buffer) {
	try {
		if ((await readFile(path)).equals(Buffer.from(content))) return;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, content);
}
