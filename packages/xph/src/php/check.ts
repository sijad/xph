import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { offsetAt } from '../source.js';
import { CleanChecks, executableKey, toolMissing } from '../syntax.js';
import { exec, type Output } from '../process.js';
import type { CompileResult, Config, Diagnostic } from '../types.js';
export function run(executable: string, args: string[], signal?: AbortSignal): Promise<Output> {
	return exec(executable, args, { signal });
}

/** The configured PHP; a relative path is resolved from the project root. */
export function phpExecutable(config: Pick<Config, 'php' | 'root'>): string {
	const exe = config.php?.executable ?? 'php';
	return !isAbsolute(exe) && exe.includes('/') ? resolve(config.root ?? '.', exe) : exe;
}
/** A component's generated PHP; empty when compiling it failed. */
const phpOf = (result: Pick<CompileResult, 'php'>) => result.php ?? '';

export async function analyzePHP(
	result: Pick<CompileResult, 'php' | 'mappings' | 'hasServerBlock'>,
	config: Pick<Config, 'php' | 'root'> = {},
	signal?: AbortSignal,
): Promise<Diagnostic[]> {
	const diagnostics: Diagnostic[] = [];
	const php = phpOf(result);
	const dir = await mkdtemp(join(tmpdir(), 'xph-check-'));
	const file = join(dir, 'component.php');
	const mapped = (line: number, message: string, source: 'php'): Diagnostic => {
		const offset = offsetAt(php, { line: line - 1, character: 0 });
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
		await writeFile(file, php);
		const exe = config.php?.executable ?? 'php';
		try {
			const output = await run(phpExecutable(config), ['-l', file], signal);
			if (output.code) {
				const text = output.stderr || output.stdout;
				diagnostics.push(mapped(Number(/on line (\d+)/.exec(text)?.[1] ?? 1), text.trim(), 'php'));
			}
		} catch (e) {
			if (signal?.aborted) throw e;
			if (!(await phpOnPath(config))) {
				const missing = toolMissing('php', 'php', [result]);
				return missing ? [missing] : [];
			}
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
 * The warning when there is no `php` on PATH, as on a machine that only builds. A configured
 * executable that is missing is a mistake, which the check itself reports as an error.
 */
export const phpMissing = async (
	config: Pick<Config, 'php' | 'root'>,
	results: Pick<CompileResult, 'hasServerBlock'>[],
) => ((await phpOnPath(config)) ? undefined : toolMissing('php', 'php', results));

const phpOnPath = async (config: Pick<Config, 'php' | 'root'>) =>
	!!config.php?.executable || !!(await executableKey('php', resolve(config.root ?? '.')));

/**
 * Validate every component of a build, except those whose PHP passed an earlier build.
 */
export async function analyzePHPBatch(
	results: CompileResult[],
	config: Pick<Config, 'php' | 'root'> = {},
): Promise<Diagnostic[][]> {
	const cache = await CleanChecks.open(
		'php',
		config.php?.executable ?? 'php',
		resolve(config.root ?? '.'),
	);
	const pending = results.filter((result) => !cache?.has(phpOf(result)));
	const checks = await checkBatch(pending, config);
	await cache?.save(pending.filter((_, index) => !checks[index].length).map(phpOf));
	const byResult = new Map(pending.map((result, index) => [result, checks[index]]));
	return results.map((result) => byResult.get(result) ?? []);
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
		await Promise.all(files.map((file, index) => writeFile(file, phpOf(results[index]))));
		const executable = phpExecutable(config);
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
