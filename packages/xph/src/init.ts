import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTemplate, type TemplateStep } from './templates.js';
import type { Target } from './types.js';

/**
 * The version in the nearest package.json above `moduleUrl`, for the package.json of a new
 * project. Read on use: bundled copies of the CLI live in other directories.
 */
export function packageVersion(moduleUrl: string): string {
	for (let directory = dirname(fileURLToPath(moduleUrl)); ; directory = dirname(directory)) {
		const manifest = join(directory, 'package.json');
		if (existsSync(manifest)) return JSON.parse(readFileSync(manifest, 'utf8')).version;
		if (dirname(directory) === directory) throw new Error('Cannot find package.json');
	}
}

/** The installed xph version. */
export const xphVersion = () => packageVersion(import.meta.url);

export interface ScaffoldOptions {
	/** Project files, by path relative to the directory. Existing files are kept. */
	files: Record<string, string>;
	/** Scripts and dependencies merged into package.json without replacing existing entries. */
	packageJson?: {
		scripts?: Record<string, string>;
		devDependencies?: Record<string, string>;
	};
	/** Lines added to .gitignore when missing. */
	gitignore?: string[];
	/** The xph section of AGENTS.md, replaced on each run. */
	agents?: string;
}

export interface ScaffoldResult {
	created: string[];
	updated: string[];
	/** Files that already existed and were left unchanged. */
	skipped: string[];
}

const AGENTS_START = '<!-- xph:start -->';
const AGENTS_END = '<!-- xph:end -->';

/** Write a project skeleton into `directory` without overwriting existing files. */
export async function scaffold(
	directory: string,
	options: ScaffoldOptions,
): Promise<ScaffoldResult> {
	const result: ScaffoldResult = { created: [], updated: [], skipped: [] };
	const write = async (path: string, content: string, kind: 'created' | 'updated') => {
		const file = join(directory, path);
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, content);
		result[kind].push(path);
	};
	const read = async (path: string) => {
		try {
			return await readFile(join(directory, path), 'utf8');
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
			throw e;
		}
	};
	for (const [path, content] of Object.entries(options.files)) {
		if ((await read(path)) === undefined) await write(path, content, 'created');
		else result.skipped.push(path);
	}
	if (options.packageJson) {
		const existing = await read('package.json');
		const json = existing === undefined ? {} : JSON.parse(existing);
		let changed = existing === undefined;
		if (existing === undefined) {
			json.name = packageName(directory);
			json.private = true;
			json.type = 'module';
		}
		for (const field of ['scripts', 'devDependencies'] as const) {
			for (const [name, value] of Object.entries(options.packageJson[field] ?? {})) {
				const taken =
					field === 'devDependencies'
						? (json.dependencies?.[name] ?? json.devDependencies?.[name])
						: json.scripts?.[name];
				if (taken !== undefined) continue;
				json[field] = { ...json[field], [name]: value };
				changed = true;
			}
		}
		const indent = existing?.match(/^[ \t]+(?=")/m)?.[0] ?? '  ';
		if (changed)
			await write(
				'package.json',
				JSON.stringify(json, null, indent) + '\n',
				existing === undefined ? 'created' : 'updated',
			);
		else result.skipped.push('package.json');
	}
	if (options.gitignore) {
		const existing = (await read('.gitignore')) ?? '';
		const lines = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
		const missing = options.gitignore.filter((line) => !lines.has(line));
		if (missing.length)
			await write(
				'.gitignore',
				existing + (existing && !existing.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n',
				existing ? 'updated' : 'created',
			);
		else result.skipped.push('.gitignore');
	}
	if (options.agents) {
		// Blank lines around the content keep it as Prettier formats Markdown.
		const block = `${AGENTS_START}\n\n${options.agents.trim()}\n\n${AGENTS_END}`;
		const existing = await read('AGENTS.md');
		if (existing === undefined) await write('AGENTS.md', block + '\n', 'created');
		else {
			const start = existing.indexOf(AGENTS_START);
			const end = existing.indexOf(AGENTS_END, start);
			const next =
				start >= 0 && end >= 0
					? existing.slice(0, start) + block + existing.slice(end + AGENTS_END.length)
					: existing.trimEnd() + '\n\n' + block + '\n';
			if (next !== existing) await write('AGENTS.md', next, 'updated');
			else result.skipped.push('AGENTS.md');
		}
		// Claude Code reads CLAUDE.md, which can import AGENTS.md.
		if ((await read('CLAUDE.md')) === undefined)
			await write('CLAUDE.md', '@AGENTS.md\n', 'created');
	}
	return result;
}

function packageName(directory: string) {
	return (
		basename(resolve(directory))
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, '-')
			.replace(/^[._-]+|-+$/g, '') || 'xph-project'
	);
}

export interface AgentsGuideOptions {
	target: Target;
	/** The CLI that builds and checks the project. */
	cli?: string;
	srcDir: string;
	/** Where generated code goes, described for the "don't edit" rule. */
	output: string;
	/** Further sections, such as an integration's own rules. */
	extra?: string;
}

/** The AGENTS.md section that teaches coding agents how xph differs from what they expect. */
export function agentsGuide(options: AgentsGuideOptions): string {
	const cli = options.cli ?? 'xph';
	const rust = options.target === 'rust';
	const server = rust
		? 'a `<script is:server>` block: the body of a Rust function that receives `props: &Props` and returns `Server { … }` (snake_case fields)'
		: 'a `<script is:server>` block: PHP (no `<?php` tag) that reads `$props` and returns an array matching `Server`';
	return `## xph components

This project writes UI as \`.xph\` components in \`${options.srcDir}/\`, compiled by xph to ${rust ? 'Rust' : 'PHP'}, scoped CSS, and bundled browser JavaScript. Generated code in ${options.output} is build output: never edit it.

### Workflow

- After editing components, run \`npx ${cli} check\`. Add \`--format=json\` for diagnostics with codes and fix hints, or pass files, such as \`npx ${cli} check ${options.srcDir}/Card.xph\`, to see only theirs.
- \`npx xph components\` lists every component's props, server data, and slots.
- Format with \`npm run format\` (Prettier with prettier-plugin-xph, which leaves server blocks as written).
- \`npx xph docs\` prints the syntax reference for the installed version${rust ? '; `npx xph docs rust` covers the Rust target' : ''}. Read it before using syntax you have not seen in this project.

### xph looks like Astro but is not Astro

- Frontmatter (between \`---\` fences) runs once at build time, never per request. It holds imports, types, constants, and helpers. It cannot read props or the request.
- There is no \`Astro\` global. Declare inputs with \`export interface Props { … }\` and read them as \`props.name\` in the template.
- Request-time work goes in ${server}. Declare its shape with \`export interface Server { … }\` and read it as \`server.name\`.
- Template expressions are a small language: property access, \`?.\`, \`??\`, arithmetic, comparisons, \`!\`/\`&&\`/\`||\`, ternaries, \`+\` for strings, and \`.map((item, index) => …)\` for lists. Other calls (\`.toUpperCase()\`, \`.filter()\`, \`.join()\`, template literals) are unsupported: compute those values in the server block, or declare a \`Server\` method.
- Components render on the server only. There are no \`client:*\` directives and no React/Vue/Svelte components. Put browser behavior in a plain \`<script>\` (TypeScript, bundled) and pass it data through \`data-*\` attributes.
- Only \`.xph\` files can be imported as components: \`import Card from './Card.xph';\`.
${options.extra ? '\n' + options.extra.trim() + '\n' : ''}`;
}

export interface InitOptions {
	/** A template name, a local directory, or `github:owner/repo/path#ref`. Defaults to php. */
	template?: string;
}

export interface InitResult extends ScaffoldResult {
	/** Where the template came from. */
	source: string;
	/** What to do next, given what the directory already has. */
	next: string[];
}

/** Create a project from a template, or add xph to an existing one, in `directory`. */
export async function init(directory: string, options: InitOptions = {}): Promise<InitResult> {
	const { manifest, files, source } = await loadTemplate(options.template ?? 'php', xphVersion());
	const name = packageName(directory);
	const title = name.replace(/[-_.]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
	const project: Record<string, string> = {};
	for (const [path, content] of files) {
		if (manifest.skip?.[path]?.some((other) => existsSync(join(directory, other)))) continue;
		project[path] = content.replaceAll('{{name}}', name).replaceAll('{{title}}', title);
	}
	const result = await scaffold(directory, {
		files: project,
		packageJson: {
			scripts: manifest.scripts,
			devDependencies: { xph: `^${xphVersion()}`, ...manifest.devDependencies },
		},
		gitignore: manifest.gitignore,
		agents: agentsGuide({
			target: manifest.target,
			cli: manifest.cli,
			srcDir: manifest.srcDir,
			output: manifest.output,
			extra: manifest.agents,
		}),
	});
	return { ...result, source, next: nextSteps(directory, manifest.next ?? []) };
}

/** The template's next steps, leaving out those the directory has already done. */
function nextSteps(directory: string, steps: TemplateStep[]): string[] {
	const read = (file: string) => {
		try {
			return readFileSync(join(directory, file), 'utf8');
		} catch {
			return '';
		}
	};
	return steps.flatMap((step) => {
		if (typeof step === 'string') return [step];
		const done = new RegExp(step.unless.matches, 'm');
		return step.unless.files.some((file) => done.test(read(file))) ? [] : step.say;
	});
}
