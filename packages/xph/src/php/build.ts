import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { phpLiteral } from '../contracts.js';
import { createManifest, packManifest } from '../output.js';
import { assetBaseOf } from '../paths.js';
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
	const manifest = createManifest({ components, id }, assetBaseOf(config), (key, file) => ({
		file: `components/${key}.php`,
		...(components.get(file)!.renderless ? { renderless: true } : {}),
		...(components.get(file)!.shared ? { shared: true } : {}),
	}));
	const stage = outDir + '.xph-' + randomUUID();
	await mkdir(join(stage, 'components'), { recursive: true });
	await mkdir(join(stage, 'assets'), { recursive: true });
	try {
		for (const [file, result] of components) {
			const target = manifest[id(file)].file;
			await mkdir(dirname(join(stage, target)), { recursive: true });
			await writeFile(join(stage, target), result.php ?? '');
			for (const asset of result.assets)
				await writeFile(join(stage, 'assets', asset.filename), asset.content);
		}
		await copyFile(
			fileURLToPath(new URL('../../runtime/runtime.php', import.meta.url)),
			join(stage, 'runtime.php'),
		);
		await writeFile(
			join(stage, 'manifest.php'),
			`<?php\nreturn ${phpLiteral(packManifest(manifest, resolveAssets(manifest)))};\n`,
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
