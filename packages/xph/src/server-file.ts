import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { CompileContext } from './context.js';
import { extractServerScript, position, type ServerBlock } from './source.js';
import type { ServerBlockLanguage, ServerFileLanguage } from './target.js';
import type { CompileResult, Diagnostic } from './types.js';

/*
 * Server code in a file beside the component, such as `Button.xph.php`. It holds what a
 * `<script is:server>` block holds. Offsets in it follow those of the component, as if its text
 * came after the component's and a newline, until `located` makes them the file's own.
 */
export interface ServerFile {
	path: string;
	code: string;
	/** Where `code` starts, after the component's text. */
	offset: number;
	block: ServerBlock;
}

/** The files that can hold a component's server code. */
export const serverFilesOf = (component: string, { extensions }: ServerFileLanguage) =>
	extensions.map((extension) => component + extension);

/** Read a component's server code from the file beside it, if there is one. */
export function readServerFile(
	component: string,
	source: string,
	language: ServerFileLanguage,
	error: (message: string, start?: number, end?: number) => void,
): ServerFile | undefined {
	const [path, other] = serverFilesOf(component, language).filter((file) => existsSync(file));
	if (!path) return;
	const code = readFileSync(path, 'utf8');
	const offset = source.length + 1;
	if (other)
		error(`${basename(path)} and ${basename(other)} both hold server code. Keep one.`, offset);
	const { start, problem } = language.read?.(code) ?? { start: 0 };
	if (problem) error(`${basename(path)} ${problem}`, offset);
	const contentStart = offset + start;
	const end = offset + code.length;
	return {
		path,
		code,
		offset,
		block: { code: code.slice(start), start: contentStart, end, contentStart },
	};
}

/** Where a server block starts, in the component or in its own file. */
export function blockPosition({ source, result }: CompileContext, block: ServerBlock) {
	const { serverFile } = result;
	return serverFile
		? position(serverFile.code, block.contentStart - serverFile.offset)
		: position(source, block.contentStart);
}

/** A component's text with that of its server file, as offsets count them. */
export const fullSource = (source: string, { serverFile }: Pick<CompileResult, 'serverFile'>) =>
	serverFile ? `${source}\n${serverFile.code}` : source;

/** A diagnostic of `component` with its file, which is the server file for one in its code. */
export function located(
	d: Diagnostic,
	{ serverFile }: Pick<CompileResult, 'serverFile'>,
	component?: string,
): Diagnostic {
	if (serverFile && d.start >= serverFile.offset && (d.filename ?? component) === component)
		return {
			...d,
			filename: serverFile.path,
			start: d.start - serverFile.offset,
			end: Math.max(d.start, d.end) - serverFile.offset,
		};
	return component === undefined ? d : { ...d, filename: component };
}

/** Report a `Server` contract that no server code returns. */
export function requireServer(ctx: CompileContext, block: ServerBlock | undefined) {
	const { server } = ctx.result;
	if (!block && server.kind === 'object' && (Object.keys(server.fields).length || server.index))
		ctx.error(
			`A Server contract requires a <script is:server> block or ${ctx.serverFileName} that returns it.`,
		);
}

/** A component's server block, in it or in its own file. `source` is its full source. */
export const serverBlockOf = (
	source: string,
	{ serverFile }: Pick<CompileResult, 'serverFile'>,
	language: ServerBlockLanguage,
): ServerBlock | undefined => serverFile?.block ?? extractServerScript(source, language).blocks[0];
