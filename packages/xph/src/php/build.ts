import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { componentImports } from '../components.js';
import { phpLiteral } from '../contracts.js';
import type { Manifest, WriteInput } from '../target.js';

/**
 * Write the PHP project: one file per component, `assets/`, the runtime, `manifest.php` and
 * the `xph.php` entrypoint. The output is staged, then published file by file.
 */
export async function writePHP({
	config,
	components,
	id,
	outDir,
	resolveAssets,
}: WriteInput): Promise<Manifest> {
	const manifest: Manifest = {};
	const stage = outDir + '.xph-' + randomUUID();
	await mkdir(join(stage, 'components'), { recursive: true });
	await mkdir(join(stage, 'assets'), { recursive: true });
	try {
		for (const [file, result] of components) {
			const key = id(file),
				target = 'components/' + key + '.php';
			await mkdir(dirname(join(stage, target)), { recursive: true });
			await writeFile(join(stage, target), result.php ?? '');
			for (const asset of result.assets)
				await writeFile(join(stage, 'assets', asset.filename), asset.content);
			manifest[key] = {
				file: target,
				...(result.renderless ? { renderless: true } : {}),
				assets: result.assets
					.filter((a) => !a.imported)
					.map((a) => ({
						type: a.type,
						url: (config.assetBase ?? '/assets/').replace(/\/?$/, '/') + a.filename,
						...(a.leading ? { leading: true as const } : {}),
					})),
				dependencies: componentImports(file, result).map((target) => id(target.file)),
			};
		}
		await copyFile(
			fileURLToPath(new URL('../../runtime/runtime.php', import.meta.url)),
			join(stage, 'runtime.php'),
		);
		const assets = resolveAssets(manifest);
		const assetTable: { type: string; url: string }[] = [];
		const assetIds = new Map<string, number>();
		const intern = ({ type, url }: { type: string; url: string }) => {
			const asset = { type, url };
			const key = JSON.stringify(asset);
			let index = assetIds.get(key);
			if (index === undefined) {
				index = assetTable.length;
				assetIds.set(key, index);
				assetTable.push(asset);
			}
			return index;
		};
		const packedComponents = Object.fromEntries(
			Object.entries(manifest).map(([key, entry]) => [
				key,
				{ ...entry, assets: entry.assets.map(intern) },
			]),
		);
		const packedAssets = Object.fromEntries(
			Object.entries(assets).map(([key, records]) => [key, records.map(intern)]),
		);
		await writeFile(
			join(stage, 'manifest.php'),
			`<?php\nreturn ${phpLiteral({ components: packedComponents, assets: packedAssets, assetTable })};\n`,
		);
		await writeFile(
			join(stage, 'xph.php'),
			"<?php\nrequire_once __DIR__ . '/runtime.php';\n\\Xph\\configure(__DIR__);\n",
		);
		// Only replace files owned by xph; callers may keep a preview entrypoint in outDir.
		await mkdir(outDir, { recursive: true });
		async function publishFile(source: string, target: string) {
			try {
				if ((await readFile(source)).equals(await readFile(target))) return;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
			}
			await rename(source, target);
		}
		async function publishDirectory(source: string, target: string) {
			await mkdir(target, { recursive: true });
			const entries = await readdir(source, { withFileTypes: true });
			const names = new Set(entries.map((entry) => entry.name));
			for (const name of await readdir(target))
				if (!names.has(name)) await rm(join(target, name), { recursive: true, force: true });
			for (const entry of entries) {
				const from = join(source, entry.name),
					to = join(target, entry.name);
				if (entry.isDirectory()) await publishDirectory(from, to);
				else await publishFile(from, to);
			}
		}
		for (const name of ['components', 'assets'])
			await publishDirectory(join(stage, name), join(outDir, name));
		for (const name of ['runtime.php', 'manifest.php', 'xph.php'])
			await publishFile(join(stage, name), join(outDir, name));
		await rm(join(outDir, 'manifest.json'), { force: true });
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
	return manifest;
}
