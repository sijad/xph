import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { exec, type Output } from './process.js';
import { offsetAt } from './source.js';
import type { TargetBackend } from './target.js';
import type { CompileResult, Diagnostic } from './types.js';

/**
 * Syntax checks of generated code with the server language's own tools. They parse one component
 * at a time, so they need no application, and do not check types.
 */

/** The warning when a build has server blocks but not the tool that checks them. */
export const toolMissing = (
	source: Diagnostic['source'],
	tool: string,
	results: Pick<CompileResult, 'hasServerBlock'>[],
): Diagnostic | undefined =>
	results.some((result) => result.hasServerBlock)
		? {
				source,
				severity: 'warning',
				start: 0,
				end: 0,
				message: `${tool} was not found, so the syntax of server blocks was not checked.`,
			}
		: undefined;

/**
 * Hashes of generated code that passed a check, kept in `node_modules/.cache/xph` (or the
 * system's temporary directory), so a build whose code is unchanged starts no tool: each CLI run
 * or cargo build is a new process. A hash covers the tool's resolved path, size and modification
 * time, so a different or upgraded one checks again. Failures are never stored. Concurrent builds
 * may drop each other's entries, which only costs a recheck.
 */
export class CleanChecks {
	private static readonly limit = 4096;
	private constructor(
		private readonly file: string,
		private readonly executable: string,
		private readonly hashes: string[],
	) {}

	static async open(name: string, tool: string, root: string): Promise<CleanChecks | undefined> {
		const modules = join(root, 'node_modules');
		const executable = await executableKey(tool, root);
		if (!executable) return undefined;
		// Entries are content hashes, so projects without node_modules can share one cache.
		const file = existsSync(modules)
			? join(modules, '.cache', 'xph', `${name}-checks.json`)
			: join(tmpdir(), 'xph-cache', `${name}-checks.json`);
		let hashes: string[] = [];
		try {
			const stored: unknown = JSON.parse(await readFile(file, 'utf8'));
			if (Array.isArray(stored)) hashes = stored.filter((h) => typeof h === 'string');
		} catch {
			// No cache yet, or an unreadable one that the next save replaces.
		}
		return new CleanChecks(file, executable, hashes);
	}

	private hash(code: string) {
		return createHash('sha256').update(this.executable).update('\0').update(code).digest('hex');
	}

	has(code: string) {
		return this.hashes.includes(this.hash(code));
	}

	async save(clean: string[]) {
		if (!clean.length) return;
		const added = new Set(clean.map((code) => this.hash(code)));
		const hashes = [...this.hashes.filter((h) => !added.has(h)), ...added].slice(
			-CleanChecks.limit,
		);
		try {
			await mkdir(dirname(this.file), { recursive: true });
			const temporary = `${this.file}.${process.pid}.tmp`;
			await writeFile(temporary, JSON.stringify(hashes));
			await rename(temporary, this.file);
		} catch {
			// The cache is an optimization; a read-only node_modules only means checking again.
		}
	}
}

/** An executable's identity, or undefined when it cannot be found. */
export async function executableKey(exe: string, root: string): Promise<string | undefined> {
	const candidates =
		isAbsolute(exe) || exe.includes('/') || exe.includes('\\')
			? [resolve(root, exe)]
			: (process.env.PATH ?? '')
					.split(delimiter)
					.filter(Boolean)
					.flatMap((dir) =>
						process.platform === 'win32'
							? [join(dir, exe), join(dir, exe + '.exe')]
							: [join(dir, exe)],
					);
	for (const candidate of candidates) {
		try {
			const path = await realpath(candidate);
			const info = await stat(path);
			if (info.isFile()) return `${path}:${info.size}:${info.mtimeMs}`;
		} catch {
			// Not in this directory.
		}
	}
	return undefined;
}

/** A syntax error in generated code; `line` and `column` are zero-based. */
export interface SyntaxFailure {
	message: string;
	line: number;
	/** In UTF-16 units of the given text of the line. */
	column: (line: string) => number;
}

export interface Formatter {
	source: Diagnostic['source'];
	/** The formatter's command, on PATH. */
	tool: string;
	/** The generated code, with every offset unchanged. */
	code: (result: CompileResult) => string;
	/** The first syntax error of the code; undefined when it parses. */
	parse: (
		code: string,
		run: (args: string[]) => Promise<Output>,
	) => Promise<SyntaxFailure | undefined>;
	/** Arguments that succeed when the tool works, for one that may be only a launcher. */
	probe?: string[];
}

/** How many formatters run at once. */
const CONCURRENCY = 8;

/**
 * Check server blocks with the language's formatter, which parses a file without the project
 * around it. The rest of the generated code is valid, so only components with a block are checked.
 */
export function formatterCheck(formatter: Formatter): NonNullable<TargetBackend['check']> {
	const { source, tool, parse, probe } = formatter;
	const working = new Map<string, Promise<boolean>>();
	// The system's temporary directory has no project settings that could fail the formatter.
	const run = (args: string[], input = '', signal?: AbortSignal) =>
		exec(tool, args, { cwd: tmpdir(), input, signal });
	async function available(root: string) {
		const key = await executableKey(tool, root);
		if (!key || !probe) return !!key;
		if (!working.has(key))
			working.set(
				key,
				run(probe).then(
					({ code }) => code === 0,
					() => false,
				),
			);
		return working.get(key)!;
	}
	async function check(result: CompileResult, signal?: AbortSignal): Promise<Diagnostic[]> {
		const code = formatter.code(result);
		const failure = await parse(code, (args) => run(args, code, signal));
		if (!failure) return [];
		const block = result.mappings[0];
		const { message, line } = failure;
		const start = offsetAt(code, { line, character: 0 });
		const text = code.slice(start).split('\n', 1)[0];
		const offset = start + Math.min(failure.column(text), text.length);
		const error = { source, severity: 'error' as const, message };
		// An unclosed bracket is only noticed in the code after the block.
		if (offset < block.generatedStart || offset > block.generatedEnd)
			return [{ ...error, start: block.sourceStart, end: block.sourceEnd }];
		const at = block.sourceStart + offset - block.generatedStart;
		return [{ ...error, start: at, end: Math.min(at + 1, block.sourceEnd) }];
	}
	const checkable = (result: CompileResult) =>
		!!result.hasServerBlock && !!formatter.code(result) && result.mappings.length > 0;
	return {
		async one(result, config, signal) {
			if (!checkable(result)) return [];
			if (await available(resolve(config.root ?? '.'))) return check(result, signal);
			const missing = toolMissing(source, tool, [result]);
			return missing ? [missing] : [];
		},
		async all(results, config) {
			const cache = await CleanChecks.open(source, tool, resolve(config.root ?? '.'));
			const pending = results.filter((r) => checkable(r) && !cache?.has(formatter.code(r)));
			const checks = new Map<CompileResult, Diagnostic[]>();
			for (let i = 0; i < pending.length; i += CONCURRENCY)
				await Promise.all(
					pending
						.slice(i, i + CONCURRENCY)
						.map(async (result) => checks.set(result, await check(result))),
				);
			await cache?.save(pending.filter((r) => !checks.get(r)!.length).map(formatter.code));
			return results.map((result) => checks.get(result) ?? []);
		},
		unavailable: async (config, results) =>
			(await available(resolve(config.root ?? '.')))
				? undefined
				: toolMissing(source, tool, results),
	};
}

/** Where the server block is in generated code that holds it between marker lines. */
export function mapServerBlock(
	result: CompileResult,
	code: string,
	block: { code: string; contentStart: number } | undefined,
	marker: string,
) {
	const at = code.indexOf(marker);
	if (!block || at < 0) return;
	const generatedStart = code.indexOf('\n', at) + 1;
	result.mappings.push({
		generatedStart,
		generatedEnd: generatedStart + block.code.length,
		sourceStart: block.contentStart,
		sourceEnd: block.contentStart + block.code.length,
	});
}
