import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { build } from 'rolldown';
import { frontmatterConstants } from 'xph';
import { defineBlock } from './define.js';
import type { BlockDefinition, BlockMetadata, TemplateMetadata } from './index.js';

interface Exports {
	block?: unknown;
	template?: TemplateMetadata | string;
}

const FRONTMATTER = /^---[^\S\r\n]*\r?\n([\s\S]*?)^---[^\S\r\n]*(?:\r?\n|$)/m;

/**
 * A component's frontmatter constants. Literal-tier frontmatter is read without running
 * anything; otherwise it is bundled and run, in this package, without adding exports or hooks
 * to XPH.
 */
async function exportsOf(filename: string, templateOnly = false): Promise<Exports> {
	const source = await readFile(filename, 'utf8');
	try {
		return frontmatterConstants(source, filename);
	} catch {
		return run(source, filename, templateOnly);
	}
}

async function run(source: string, filename: string, templateOnly: boolean): Promise<Exports> {
	const front = FRONTMATTER.exec(source);
	if (!front || front.index !== 0) return {};
	const entry = '\0xph-metadata';
	const stub = '\0xph-metadata-stub';
	const code =
		front[1] +
		(templateOnly
			? '\n;if (!Object.prototype.hasOwnProperty.call(module.exports, "template")) module.exports.template = typeof template === "undefined" ? undefined : template;'
			: '');
	const { output } = await build({
		input: entry,
		platform: 'node',
		logLevel: 'silent',
		plugins: [
			{
				name: 'xph-metadata',
				resolveId(specifier, importer) {
					if (specifier === entry) return entry;
					// Components, SVGs and stylesheets mean nothing to metadata.
					if (/\.(xph|svg|css)$/.test(specifier)) return stub + specifier;
					if (importer === entry) return this.resolve(specifier, filename, { skipSelf: true });
				},
				load(id) {
					if (id === entry) return { code, moduleType: 'ts' };
					if (id.startsWith(stub)) return { code: 'export default undefined;', moduleType: 'js' };
				},
			},
		],
		write: false,
		output: { format: 'cjs', codeSplitting: false },
	});
	const module = { exports: {} as Exports };
	vm.runInNewContext(
		output[0].code,
		{
			module,
			exports: module.exports,
			require: createRequire(filename),
			console,
			process,
			Buffer,
			TextEncoder,
			TextDecoder,
		},
		{ timeout: 2000 },
	);
	return module.exports;
}

export async function templateDefinition(filename: string): Promise<TemplateMetadata | undefined> {
	const template = (await exportsOf(filename, true)).template;
	return typeof template === 'string' ? { name: template } : template;
}

export async function definition(filename: string): Promise<BlockDefinition | undefined> {
	const value = (await exportsOf(filename)).block;
	if (value === undefined) return;
	const object = value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
	// `defineBlock(…)` already returns a definition; a literal is the metadata itself.
	const block =
		object && 'metadata' in object && 'editor' in object
			? (object as BlockDefinition)
			: object && 'name' in object
				? defineBlock(object as BlockMetadata)
				: undefined;
	if (!block)
		throw new Error(
			'Export block as a literal (export const block = { name: … } satisfies Block<Props>) or with defineBlock(metadata).',
		);
	return JSON.parse(
		JSON.stringify(block, (_key, value) => {
			if (
				['function', 'symbol', 'bigint'].includes(typeof value) ||
				(typeof value === 'number' && !Number.isFinite(value))
			)
				throw new Error('Block definitions must contain only JSON values.');
			return value;
		}),
	);
}
