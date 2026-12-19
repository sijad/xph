import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTemplate, type TemplateEdit, type TemplateStep } from './templates.js';
import { targetOf } from './targets.js';
import { outDirOf } from './build.js';
import type { Config, Target } from './types.js';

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

/** The xph section of an AGENTS.md, with its markers. */
function agentsBlock(text: string): { start: number; end: number; content: string } | undefined {
	const start = text.indexOf(AGENTS_START);
	const end = text.indexOf(AGENTS_END, start);
	if (start < 0 || end < 0) return undefined;
	return {
		start,
		end: end + AGENTS_END.length,
		content: text.slice(start + AGENTS_START.length, end).trim(),
	};
}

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
			const current = agentsBlock(existing);
			const next = current
				? existing.slice(0, current.start) + block + existing.slice(current.end)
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
	const { language, serverBlock: server, docs } = targetOf(options.target).guide;
	return `## xph components

This project writes UI as \`.xph\` components in \`${options.srcDir}/\`, compiled by xph to ${language}, scoped CSS, and bundled browser JavaScript. Generated code in ${options.output} is build output: never edit it.

### Workflow

- After editing components, run \`npx ${cli} check\`. Add \`--format=json\` for diagnostics with codes and fix hints, or pass files, such as \`npx ${cli} check ${options.srcDir}/Card.xph\`, to see only theirs.
- \`npx xph components\` lists every component's props, server data, and slots.
- \`npx xph render Card --props='{"title":"Hi"}'\` prints a component's HTML without starting the application. Server blocks run with the project's toolchain, outside the application. If they need the application, such as its framework or database, pass what they would return instead: \`--server='{"Card":{"total":3}}'\`. \`--slots='{"default":"<p>Hi</p>"}'\` fills slots.
- Format with \`npm run format\` (Prettier with prettier-plugin-xph, which leaves server blocks as written).
- \`npx xph docs\` prints the syntax reference for the installed version${docs ? `; \`npx xph docs ${docs}\` covers the ${language} target` : ''}. Read it before using syntax you have not seen in this project. \`npx xph docs named slots\` or \`npx xph docs set:html\` prints only the matching sections.
- \`npx xph agents\` updates these rules after an xph upgrade. Write your own notes outside the xph markers.

### xph looks like Astro but is not Astro

- Frontmatter (between \`---\` fences) runs once at build time, never per request. It holds imports, types, constants, and helpers. It cannot read props or the request.
- There is no \`Astro\` global. Declare inputs with \`export interface Props { … }\` and read them as \`props.name\` in the template.
- Request-time work goes in ${server}. Declare its shape with \`export interface Server { … }\` and read it as \`server.name\`.
- Template expressions are a small language: property access, \`?.\`, \`??\`, arithmetic, comparisons, \`!\`/\`&&\`/\`||\`, ternaries, \`+\` and template literals for strings, and \`.map((item, index) => …)\` for lists. Other calls (\`.toUpperCase()\`, \`.filter()\`, \`.join()\`) are unsupported: compute those values in the server block, or declare a \`Server\` method.
- Attributes use HTML names: \`class\` and \`for\`, not \`className\` and \`htmlFor\`.
- Components render on the server only. There are no \`client:*\` directives and no React/Vue/Svelte components. Put browser behavior in a plain \`<script>\` (TypeScript, bundled) and pass it data through \`data-*\` attributes.
- Only \`.xph\` files can be imported as components: \`import Card from './Card.xph';\`.
${options.extra ? '\n' + options.extra.trim() + '\n' : ''}`;
}

/**
 * Create or refresh the xph section of `directory`'s AGENTS.md for the installed version. What
 * `init` took from the template is kept: the CLI, the output description and extra sections.
 */
export async function updateAgents(directory: string, config: Config): Promise<ScaffoldResult> {
	const file = join(directory, 'AGENTS.md');
	const current = existsSync(file) ? agentsBlock(readFileSync(file, 'utf8'))?.content : undefined;
	const { guide } = targetOf(config.target);
	const options: AgentsGuideOptions = {
		target: config.target ?? 'php',
		cli: current && /`npx (\S+) check`/.exec(current)?.[1],
		srcDir: config.srcDir ?? 'src',
		output:
			(current && /^This project .* Generated code in (.+) is build output:/m.exec(current)?.[1]) ||
			(config.outDir === undefined && guide.output) ||
			`\`${outDirOf(config).replace(/\/$/, '')}/\``,
	};
	const sections = (text: string) => text.split(/^(?=### )/m).slice(1);
	const heading = (section: string) => section.split('\n', 1)[0];
	const generated = new Set(sections(agentsGuide(options)).map(heading));
	options.extra = sections(current ?? '')
		.filter((section) => !generated.has(heading(section)))
		.join('');
	return scaffold(directory, { files: {}, agents: agentsGuide(options) });
}

export interface InitOptions {
	/** A template name, a local directory, or `github:owner/repo/path#ref`. Defaults to php. */
	template?: string;
	/**
	 * Asked before init changes files that already exist, such as adding routes; resolve true to
	 * make the changes. Without it, or when it resolves false, init prints them as next steps.
	 */
	confirm?: (edits: FileEdit[]) => boolean | Promise<boolean>;
}

/** A change init can make to a project file. */
export interface FileEdit {
	/** Relative to the project directory. */
	path: string;
	/** The current content, or undefined for a new file. */
	before: string | undefined;
	after: string;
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
	const steps = manifest.next ?? [];
	let plan = planSteps(directory, steps, true);
	if (plan.edits.length) {
		if (options.confirm && (await options.confirm(plan.edits))) {
			for (const edit of plan.edits) {
				const file = join(directory, edit.path);
				await mkdir(dirname(file), { recursive: true });
				await writeFile(file, edit.after);
				if (edit.before === undefined) result.created.push(edit.path);
				else if (!result.updated.includes(edit.path)) result.updated.push(edit.path);
			}
		} else plan = planSteps(directory, steps, false);
	}
	return { ...result, source, next: plan.next };
}

/**
 * The template's next steps, leaving out those the directory has already done. With `edit`, the
 * steps init can do itself become edits instead of lines to print.
 */
function planSteps(
	directory: string,
	steps: TemplateStep[],
	edit: boolean,
): { next: string[]; edits: FileEdit[] } {
	const contents = new Map<string, string | undefined>();
	const read = (file: string) => {
		if (contents.has(file)) return contents.get(file);
		try {
			return readFileSync(join(directory, file), 'utf8');
		} catch {
			return undefined;
		}
	};
	const next: string[] = [];
	for (const step of steps) {
		if (typeof step === 'string') {
			next.push(step);
			continue;
		}
		const done = new RegExp(step.unless.matches, 'm');
		if (step.unless.files.some((file) => done.test(read(file) ?? ''))) continue;
		const file = step.unless.files.find((file) => read(file) !== undefined) ?? step.unless.files[0];
		const changed = edit && step.edit ? applyEdit(read(file), step.edit) : undefined;
		if (changed === undefined) next.push(...step.say);
		else contents.set(file, changed);
	}
	const edits: FileEdit[] = [];
	for (const [path, after] of contents) {
		let before: string | undefined;
		try {
			before = readFileSync(join(directory, path), 'utf8');
		} catch {}
		if (after !== undefined && after !== before) edits.push({ path, before, after });
	}
	return { next, edits };
}

/** The file with the edit made, or undefined when the edit has nowhere to go. */
export function applyEdit(content: string | undefined, edit: TemplateEdit): string | undefined {
	if (content === undefined) return edit.create;
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = content.split(/\r?\n/);
	const block = (text: string, indent = '') =>
		text.split('\n').map((line) => (line ? indent + line : line));
	for (const insert of edit.insert ?? []) {
		if ('replace' in insert) {
			const pattern = new RegExp(insert.replace, 'm');
			if (pattern.test(content)) return content.replace(pattern, insert.text);
			continue;
		}
		if ('at' in insert) {
			if (insert.at === 'start') return block(insert.text).join(eol) + eol + content;
			const ending = content === '' || content.endsWith('\n') ? '' : eol;
			return content + ending + block(insert.text).join(eol) + eol;
		}
		const pattern = new RegExp('after' in insert ? insert.after : insert.before);
		const matches = lines.flatMap((line, index) => (pattern.test(line) ? [index] : []));
		if (!matches.length) continue;
		const index = 'after' in insert ? matches.at(-1)! : matches[0];
		const indent = /^[ \t]*/.exec(lines[index])![0];
		lines.splice('after' in insert ? index + 1 : index, 0, ...block(insert.text, indent));
		return lines.join(eol);
	}
	return undefined;
}
