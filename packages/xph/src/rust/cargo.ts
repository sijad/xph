import { resolve } from 'node:path';
import type { BuildResult } from '../build.js';
import { diagnosticLocation } from '../source.js';
import type { Config } from '../types.js';

/**
 * Tell Cargo which files the build read, so it reruns the build script when one changes, and
 * report warnings as `cargo:warning`. Errors go to stderr and fail the build script.
 */
export function reportCargo(
	config: Config,
	path: string,
	result: BuildResult,
	/** xph's own files: upgrading or rebuilding it can change the generated code. */
	xph: string[],
) {
	const root = resolve(config.root ?? '.');
	const watched = new Set([
		path,
		// A directory reruns the script when any file in it changes, including added components.
		resolve(root, config.srcDir ?? 'src'),
		...result.components.keys(),
		...result.inputs,
		...xph,
	]);
	const lines = [...watched].map((file) => `cargo::rerun-if-changed=${file}`);
	const sources = new Map<string, string | undefined>();
	const errors: string[] = [];
	for (const d of result.diagnostics) {
		const message = `${diagnosticLocation(d, sources)}: ${d.source}: ${d.message}`;
		if (d.severity === 'error') errors.push(message);
		// One warning per line: Cargo ends a directive at the newline.
		else lines.push(...message.split('\n').map((line) => `cargo::warning=${line}`));
	}
	process.stdout.write(lines.join('\n') + '\n');
	if (errors.length) {
		console.error(errors.join('\n'));
		process.exitCode = 1;
	}
}
