/**
 * Prettier plugin for `.xph` components: `{ "plugins": ["prettier-plugin-xph"] }` lets one Prettier run
 * format components alongside a project's other files. `<script is:server>` blocks are
 * in the project's server language, so they are kept exactly as written.
 *
 * The rest is formatted by prettier-plugin-astro for now. That is an implementation detail: its
 * options are set here from xph's config rather than exposed, so it can be replaced.
 */
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import * as astroModule from 'prettier-plugin-astro';
import type { AstPath, Doc, Parser, Plugin, Printer } from 'prettier';
import { doc } from 'prettier';
import {
	configFiles,
	extractServerScript,
	loadConfig,
	targetOf,
	type ServerBlockLanguage,
	type Target,
} from 'xph';

const astro: Plugin = (astroModule as { default?: Plugin }).default ?? (astroModule as Plugin);
const astroParser = astro.parsers!.astro as Parser;
const astroPrinter = astro.printers!.astro as Printer;

/** The server blocks of a parsed component, by start offset. */
const SERVER_BLOCKS = Symbol('xph server blocks');
interface Root {
	[SERVER_BLOCKS]?: Map<number, string>;
}

/** What formatting needs from the nearest xph.config.ts. */
interface ProjectOptions {
	/** Unset without a valid config. */
	target?: Target;
	/** Why there is no target. */
	problem?: string;
	compressHTML: boolean;
}
const defaults: ProjectOptions = { compressHTML: true, problem: 'No xph.config.ts found.' };
const projects = new Map<string, Promise<ProjectOptions>>();
function projectOptions(filepath: string | undefined): Promise<ProjectOptions> {
	for (
		let directory = filepath ? dirname(filepath) : process.cwd();
		;
		directory = dirname(directory)
	) {
		const config = configFiles.map((name) => join(directory, name)).find(existsSync);
		if (config) {
			let options = projects.get(config);
			if (!options) {
				options = loadConfig(config).then(
					(c) => ({ target: c.target, compressHTML: c.compressHTML !== false }),
					(e: Error) => ({ ...defaults, problem: e.message }),
				);
				projects.set(config, options);
			}
			return options;
		}
		if (dirname(directory) === directory) return Promise.resolve(defaults);
	}
}

/** Components without a server block format the same for any target, so only a block needs one. */
const unknownLanguage = (problem?: string): ServerBlockLanguage => ({
	name: 'server',
	languageId: 'plaintext',
	end() {
		throw new Error(
			`Cannot tell the language of <script is:server>: ${problem ?? ''} Set \`target\` in xph.config.ts, or Prettier's \`xphTarget\` option.`,
		);
	},
});

const parser: Parser = {
	...astroParser,
	astFormat: 'xph',
	async parse(text, options) {
		const project = await projectOptions(options.filepath);
		const chosen = (options as { xphTarget?: Target | 'auto' }).xphTarget ?? 'auto';
		const target = chosen === 'auto' ? project.target : chosen;
		// The Astro plugin keeps rendered whitespace by the compiler's rules: with compressHTML,
		// xph collapses whitespace like a browser does (a line break between tags is a space).
		Object.assign(options, {
			astroCompressHTML: project.compressHTML ? 'html' : 'none',
			astroSkipFrontmatter: false,
		});
		// Server blocks become HTML comments of the same length, so every offset still points
		// into the original text, which Prettier gives the printer.
		const { masked, blocks, diagnostics } = extractServerScript(
			text,
			target ? targetOf(target).serverBlock : unknownLanguage(project.problem),
		);
		if (diagnostics.length) throw new SyntaxError(diagnostics[0].message);
		const ast = (await astroParser.parse(masked, options)) as Root;
		ast[SERVER_BLOCKS] = new Map(blocks.map((b) => [b.start, text.slice(b.start, b.end)]));
		return ast;
	},
};

/** The original server block a masked comment stands for, if `path` is one. */
function serverBlock(path: AstPath): string | undefined {
	const node = path.node as { type?: string; start?: number };
	if (node?.type !== 'AstroComment' || node.start === undefined) return undefined;
	return (path.stack[0] as Root)[SERVER_BLOCKS]?.get(node.start);
}

const printer: Printer = {
	...astroPrinter,
	print(path, options, print, args) {
		const block = serverBlock(path);
		// Literal lines keep the block's own indentation and line breaks.
		if (block !== undefined) return doc.utils.replaceEndOfLine(block) as Doc;
		return astroPrinter.print(path, options, print, args);
	},
	embed(path, options) {
		if (serverBlock(path) !== undefined) return null;
		return astroPrinter.embed?.(path, options) ?? null;
	},
};

const plugin: Plugin = {
	languages: [
		{
			name: 'xph',
			parsers: ['xph'],
			extensions: ['.xph'],
			vscodeLanguageIds: ['xph', 'xph-rust', 'xph-go', 'xph-js'],
		},
	],
	parsers: { xph: parser },
	printers: { xph: printer },
	options: {
		xphTarget: {
			category: 'xph',
			type: 'choice',
			default: 'auto',
			description: 'The language of <script is:server> blocks; auto reads xph.config.ts.',
			choices: [
				{ value: 'auto', description: 'The target in the nearest xph.config.ts.' },
				{ value: 'php', description: 'PHP server blocks.' },
				{ value: 'rust', description: 'Rust server blocks.' },
				{ value: 'go', description: 'Go server blocks.' },
				{ value: 'js', description: 'JavaScript or TypeScript server blocks.' },
			],
		},
	},
};

export default plugin;
export const { languages, parsers, printers, options } = plugin;
