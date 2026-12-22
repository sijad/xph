import { dirname, join, relative } from 'node:path';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { build as bundle } from 'rolldown';
import { targetOf } from './targets.js';
import type { Config } from './types.js';

/** Config files in lookup order. */
export const configFiles = ['xph.config.ts'];

/** The first config file in a directory, if any. */
export function findConfig(directory: string): string | undefined {
	return configFiles.map((name) => join(directory, name)).find((path) => existsSync(path));
}

/** Bundle and evaluate an xph.config.ts; `root` defaults to its directory. */
export async function loadConfig(path: string): Promise<Config> {
	let code;
	try {
		code = await readFile(path, 'utf8');
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
		// Keeps the code so callers can fall back to defaults.
		throw Object.assign(
			new Error(
				`No config found at ${relative(process.cwd(), path) || path}. Create xph.config.ts in your project, for example:\n\n` +
					`  export default { target: 'js', srcDir: 'src' }; // or 'php', 'rust', 'go'\n\n` +
					'or pass the path to your config as an argument.',
			),
			{ code: 'ENOENT' },
		);
	}
	const entry = '\0xph-config';
	const output = await bundle({
		input: entry,
		platform: 'node',
		logLevel: 'silent',
		plugins: [
			{
				name: 'xph-config',
				resolveId(source, importer) {
					if (source === entry) return entry;
					if (importer === entry) return this.resolve(source, path, { skipSelf: true });
				},
				load: (id) => (id === entry ? { code, moduleType: 'ts' } : undefined),
			},
		],
		write: false,
		output: { format: 'esm', codeSplitting: false },
	});
	const mod = await import(
		'data:text/javascript;base64,' + Buffer.from(output.output[0].code).toString('base64')
	);
	const config = { root: dirname(path), ...mod.default };
	validateConfig(config, relative(process.cwd(), path) || path);
	return config;
}

/** Reject a config without a target, or with options from before PHP had its own group. */
function validateConfig(config: Record<string, unknown>, path: string) {
	if ('phpLanguageServer' in config)
		throw new Error(`${path}: \`phpLanguageServer\` is now \`php: { languageServer: … }\`.`);
	if ('compactPHP' in config)
		throw new Error(`${path}: \`compactPHP\` was removed. Delete it: it only left out comments.`);
	if (typeof config.php === 'string')
		throw new Error(
			`${path}: \`php\` now holds the PHP target's options. Write \`php: { executable: ${JSON.stringify(config.php)} }\`.`,
		);
	if (config.target === undefined)
		throw new Error(
			`${path} has no \`target\`. Set it to the language components compile to: 'js', 'php', 'rust' or 'go'. Projects that relied on the old default need \`target: 'php'\`.`,
		);
	const { renderers = [] } = config as { renderers?: unknown };
	if (!Array.isArray(renderers) || !renderers.every((r) => r?.name && r.extensions && r.client))
		throw new Error(
			`${path}: \`renderers\` takes a list of renderers, such as \`[react()]\` with \`import react from 'xph/react'\`.`,
		);
	try {
		targetOf(config.target as Config['target']);
	} catch (e) {
		throw new Error(`${path}: ${(e as Error).message}`);
	}
}
