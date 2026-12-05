import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve, isAbsolute } from 'node:path';
import { offsetAt } from '../source.js';
import type { CompileResult, Config, Diagnostic } from '../types.js';
export function run(
	executable: string,
	args: string[],
	signal?: AbortSignal,
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(executable, args, { shell: false, signal });
		let stdout = '',
			stderr = '';
		child.stdout.on('data', (d) => (stdout += d));
		child.stderr.on('data', (d) => (stderr += d));
		child.on('error', reject);
		child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
	});
}
export async function analyzePHP(
	result: Pick<CompileResult, 'php' | 'mappings'>,
	config: Pick<Config, 'php' | 'root'> = {},
	signal?: AbortSignal,
): Promise<Diagnostic[]> {
	const diagnostics: Diagnostic[] = [];
	const dir = await mkdtemp(join(tmpdir(), 'xph-check-'));
	const file = join(dir, 'component.php');
	const mapped = (line: number, message: string, source: 'php'): Diagnostic => {
		const offset = offsetAt(result.php, { line: line - 1, character: 0 });
		const mapping = result.mappings.find(
			(m) => offset >= m.generatedStart && offset < m.generatedEnd,
		);
		return {
			message,
			source,
			severity: 'error',
			start: mapping
				? mapping.sourceStart +
					(mapping.generatedEnd - mapping.generatedStart === mapping.sourceEnd - mapping.sourceStart
						? Math.max(0, offset - mapping.generatedStart)
						: 0)
				: 0,
			end: mapping?.sourceEnd ?? 1,
		};
	};
	try {
		await writeFile(file, result.php);
		const exe = config.php ?? 'php';
		try {
			const executable =
				!isAbsolute(exe) && exe.includes('/') ? resolve(config.root ?? '.', exe) : exe;
			const output = await run(executable, ['-l', file], signal);
			if (output.code) {
				const text = output.stderr || output.stdout;
				diagnostics.push(mapped(Number(/on line (\d+)/.exec(text)?.[1] ?? 1), text.trim(), 'php'));
			}
		} catch (e) {
			if (signal?.aborted) throw e;
			diagnostics.push(
				mapped(
					1,
					`Cannot run php (${exe}). Install PHP 8.0+ or configure its executable. ${(e as Error).message}`,
					'php',
				),
			);
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
	return diagnostics;
}

/**
 * Validate every component of a build. Clean results are remembered on disk, so a build whose
 * PHP is unchanged does not start PHP at all: each CLI run or cargo build is a new process, and
 * starting PHP costs more than the rest of a small build.
 */
export async function analyzePHPBatch(
	results: CompileResult[],
	config: Pick<Config, 'php' | 'root'> = {},
): Promise<Diagnostic[][]> {
	const cache = await CleanChecks.open(config);
	const pending = results.filter((result) => !cache?.has(result.php));
	const checks = await checkBatch(pending, config);
	await cache?.save(pending.filter((_, index) => !checks[index].length).map((r) => r.php));
	const byResult = new Map(pending.map((result, index) => [result, checks[index]]));
	return results.map((result) => byResult.get(result) ?? []);
}

/**
 * Hashes of generated PHP that passed `php -l`, kept in `node_modules/.cache/xph` (or the
 * system's temporary directory). A hash covers
 * the PHP executable's resolved path, size and modification time, so a different or upgraded
 * PHP checks again. Failures are never stored. Concurrent builds may drop each other's entries,
 * which only costs a recheck.
 */
class CleanChecks {
	private static readonly limit = 4096;
	private constructor(
		private readonly file: string,
		private readonly executable: string,
		private readonly hashes: string[],
	) {}

	static async open(config: Pick<Config, 'php' | 'root'>): Promise<CleanChecks | undefined> {
		const root = resolve(config.root ?? '.');
		const modules = join(root, 'node_modules');
		const executable = await executableKey(config.php ?? 'php', root);
		if (!executable) return undefined;
		// Entries are content hashes, so projects without node_modules can share one cache.
		const file = existsSync(modules)
			? join(modules, '.cache', 'xph', 'php-checks.json')
			: join(tmpdir(), 'xph-cache', 'php-checks.json');
		let hashes: string[] = [];
		try {
			const stored: unknown = JSON.parse(await readFile(file, 'utf8'));
			if (Array.isArray(stored)) hashes = stored.filter((h) => typeof h === 'string');
		} catch {
			// No cache yet, or an unreadable one that the next save replaces.
		}
		return new CleanChecks(file, executable, hashes);
	}

	private hash(php: string) {
		return createHash('sha256').update(this.executable).update('\0').update(php).digest('hex');
	}

	has(php: string) {
		return this.hashes.includes(this.hash(php));
	}

	async save(clean: string[]) {
		if (!clean.length) return;
		const added = new Set(clean.map((php) => this.hash(php)));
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

/** The PHP executable's identity, or undefined when it cannot be found. */
async function executableKey(exe: string, root: string): Promise<string | undefined> {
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

/** PHP 8.3+ can validate multiple files without repeated process startup. */
async function checkBatch(
	results: CompileResult[],
	config: Pick<Config, 'php' | 'root'> = {},
): Promise<Diagnostic[][]> {
	if (!results.length) return [];
	if (results.length === 1) return [await analyzePHP(results[0], config)];
	const dir = await mkdtemp(join(tmpdir(), 'xph-check-batch-'));
	try {
		const files = results.map((_, index) => join(dir, `${index}.php`));
		await Promise.all(files.map((file, index) => writeFile(file, results[index].php)));
		const exe = config.php ?? 'php';
		const executable =
			!isAbsolute(exe) && exe.includes('/') ? resolve(config.root ?? '.', exe) : exe;
		try {
			const output = await run(executable, ['-l', ...files]);
			// Older PHP silently checks only the first file. Require confirmation for every file.
			if (
				!output.code &&
				files.every((file) => output.stdout.includes(`No syntax errors detected in ${file}\n`))
			)
				return results.map(() => []);
		} catch {
			// Individual checks below produce the existing executable diagnostics.
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
	const diagnostics: Diagnostic[][] = [];
	for (const result of results) diagnostics.push(await analyzePHP(result, config));
	return diagnostics;
}
