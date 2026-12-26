import { existsSync, readFileSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathFrom } from './paths.js';
import { fileURLToPath } from 'node:url';
import type { Target } from './types.js';

/**
 * Starter templates live in the xph repository's `templates/` directory, one directory each,
 * and are downloaded from GitHub when a project is created, like create-astro's. They are not
 * published to npm. Only the files a template's `template.json` lists are fetched, one request
 * each, so the download does not grow with the repository.
 */
export const templateNames = [
	'js',
	'php',
	'rust',
	'go',
	'laravel',
	'laravel-rust',
	'laravel-go',
	'wordpress-theme',
	'wordpress-blocks',
	'cloudflare-js',
	'cloudflare-rust',
] as const;

const REPOSITORY = 'sijad/xph';

/**
 * A next step: a line to print, or lines printed unless a file already matches. A step with an
 * `edit` is one init can do itself: it changes the first of `unless.files` that exists, after the
 * user confirms the diff, and prints `say` only when it cannot.
 */
export type TemplateStep =
	| string
	| { unless: { files: string[]; matches: string }; say: string[]; edit?: TemplateEdit };

/** How init makes a step's change to an existing file. */
export interface TemplateEdit {
	/** Where to insert, tried in order; the first that applies wins. */
	insert?: TemplateInsert[];
	/** The content of the first of `unless.files` when none of them exists. */
	create?: string;
}

/**
 * `text` goes after the last line matching `after`, before the first line matching `before`, or
 * at the start or end of the file. Lines inserted next to a matching line get its indentation.
 * With `replace`, `text` replaces the first match of that pattern, and can refer to its groups
 * as `$1`.
 */
export type TemplateInsert = { text: string } & (
	| { after: string }
	| { before: string }
	| { at: 'start' | 'end' }
	| { replace: string }
);

/** A template's `template.json`; the other files in its directory are the project's. */
export interface TemplateManifest {
	description?: string;
	/** Every other file in the template directory, as downloads need the list. */
	files: string[];
	target: Target;
	/** The CLI that builds and checks the project, for AGENTS.md. Defaults to xph. */
	cli?: string;
	srcDir: string;
	/** Where generated code goes, for AGENTS.md's "never edit" rule. */
	output: string;
	/** Files left out when any of the listed files already exists, such as src/main.rs in a library. */
	skip?: Record<string, string[]>;
	scripts?: Record<string, string>;
	devDependencies?: Record<string, string>;
	gitignore?: string[];
	/** Markdown appended to the xph section of AGENTS.md. */
	agents?: string;
	next?: TemplateStep[];
}

export interface Template {
	manifest: TemplateManifest;
	/** File contents by path relative to the template directory, without template.json. */
	files: Map<string, string>;
	/** Where it came from, for messages. */
	source: string;
}

/**
 * Load a template: a name from xph's repository, `github:owner/repo/path#ref` (or
 * `owner/repo/path#ref`) for any GitHub repository, or a local directory.
 */
export async function loadTemplate(template: string, version: string): Promise<Template> {
	if (/^[./~]/.test(template) || isAbsolute(template)) return localTemplate(resolve(template));
	if ((templateNames as readonly string[]).includes(template)) {
		const checkout = repositoryTemplate(template);
		if (checkout) return localTemplate(checkout);
		return githubTemplate(REPOSITORY, `templates/${template}`, [`xph@${version}`, 'main']);
	}
	const github = /^(?:github:)?([\w.-]+)\/([\w.-]+)((?:\/[^#]+)?)(?:#(.+))?$/.exec(template);
	if (!github)
		throw new Error(
			`Unknown template "${template}". Templates: ${templateNames.join(', ')}, a local directory, or github:owner/repo/path.`,
		);
	const [, owner, repo, path, ref] = github;
	return githubTemplate(`${owner}/${repo}`, path.replace(/^\/|\/$/g, ''), ref ? [ref] : ['HEAD']);
}

/**
 * The template in the xph repository this package runs from, when it runs from a checkout (a
 * linked development build) rather than from npm, so unreleased template changes apply.
 */
function repositoryTemplate(name: string): string | undefined {
	// packages/xph/{src,dist}/templates.* → the repository root.
	const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
	const directory = join(root, 'templates', name);
	try {
		const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
		if (manifest.name === 'xph-workspace' && existsSync(join(directory, 'template.json')))
			return directory;
	} catch {}
	return undefined;
}

async function localTemplate(directory: string): Promise<Template> {
	if (!existsSync(directory) || !statSync(directory).isDirectory())
		throw new Error(`Template directory not found: ${directory}`);
	const files = new Map<string, string>();
	for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		files.set(pathFrom(directory, path), await readFile(path, 'utf8'));
	}
	return fromFiles(files, directory);
}

/** Fetch template.json and the files it lists from the first ref that has them. */
async function githubTemplate(repository: string, path: string, refs: string[]): Promise<Template> {
	const base = (ref: string) =>
		`https://raw.githubusercontent.com/${repository}/${encodeURIComponent(ref)}/${path ? path + '/' : ''}`;
	for (const ref of refs) {
		const manifest = await download(base(ref) + 'template.json');
		if (manifest === undefined) continue;
		const source = `github:${repository}${path ? '/' + path : ''}#${ref}`;
		const { files: list } = JSON.parse(manifest) as TemplateManifest;
		if (!Array.isArray(list)) throw new Error(`${source}: template.json has no "files" list`);
		const files = new Map([['template.json', manifest]]);
		const contents = await Promise.all(
			list.map(async (file) => {
				// Never write outside the project.
				if (file.split('/').some((part) => part === '..' || part === '' || part === '.'))
					throw new Error(`${source}: invalid file "${file}"`);
				const content = await download(
					base(ref) + file.split('/').map(encodeURIComponent).join('/'),
				);
				if (content === undefined) throw new Error(`${source}: ${file} is missing`);
				return [file, content] as const;
			}),
		);
		for (const [file, content] of contents) files.set(file, content);
		return fromFiles(files, source);
	}
	throw new Error(`Cannot find the template github:${repository}/${path} at ${refs.join(' or ')}`);
}

/** A file's text, or undefined when it does not exist. */
async function download(url: string): Promise<string | undefined> {
	let response: Response;
	try {
		response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
	} catch (e) {
		throw new Error(`Cannot download ${url}: ${(e as Error).message}`);
	}
	if (response.status === 404) return undefined;
	if (!response.ok) throw new Error(`Cannot download ${url}: HTTP ${response.status}`);
	return response.text();
}

function fromFiles(files: Map<string, string>, source: string): Template {
	const manifest = files.get('template.json');
	if (manifest === undefined) throw new Error(`${source} has no template.json`);
	files.delete('template.json');
	return { manifest: JSON.parse(manifest), files, source };
}

/** The files of a template directory, other than template.json, as its `files` lists them. */
export function listTemplateFiles(files: Iterable<string>): string[] {
	return [...files].filter((file) => file !== 'template.json').sort();
}
