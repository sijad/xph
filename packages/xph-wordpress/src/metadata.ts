import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { build } from 'rolldown';
import type { BlockDefinition, TemplateMetadata } from './index.js';

interface Exports {
	block?: unknown;
	template?: TemplateMetadata | string;
}

const FRONTMATTER = /^---[^\S\r\n]*\r?\n([\s\S]*?)^---[^\S\r\n]*(?:\r?\n|$)/m;

/** Bundle and run a component's frontmatter in this package, without adding exports or hooks to XPH. */
async function exportsOf(filename: string, templateOnly = false): Promise<Exports> {
	return run(await readFile(filename, 'utf8'), filename, templateOnly);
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
					if (/\.(xph|svg|css|scss|sass)$/.test(specifier)) return stub + specifier;
					if (importer === entry) return this.resolve(specifier, filename, { skipSelf: true });
				},
				load(id) {
					if (id === entry) return { code, moduleType: 'ts' };
					// CommonJS, so that the classes of a CSS module are undefined however they are imported.
					if (id.startsWith(stub)) return { code: 'module.exports = {};', moduleType: 'js' };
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
	const block =
		value && typeof value === 'object' && 'metadata' in value && 'editor' in value
			? (value as BlockDefinition)
			: undefined;
	if (!block)
		throw new Error(
			'Export block with defineBlock: export const block = defineBlock<Props>({ … }).',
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
