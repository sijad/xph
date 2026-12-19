import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { diagnosticLocation, position } from './source.js';
import type { Diagnostic } from './types.js';

/** One diagnostic as `file:line:column: source: message [code]`, with its hint on the next line. */
export function formatDiagnostic(
	d: Diagnostic,
	sources = new Map<string, string | undefined>(),
): string {
	return `${d.filename ? diagnosticLocation(d, sources) + ': ' : ''}${d.source}: ${d.message}${d.code && d.code !== 'xph' ? ` [${d.code}]` : ''}${d.hint ? `\n  hint: ${d.hint}` : ''}`;
}

/** Diagnostics as text, printing a hint that several of them share only the first time. */
export function formatDiagnostics(diagnostics: Diagnostic[]): string[] {
	const sources = new Map<string, string | undefined>();
	const hints = new Set<string>();
	return diagnostics.map((d) => {
		if (d.hint === undefined) return formatDiagnostic(d, sources);
		const { hint, ...rest } = d;
		const seen = hints.has(hint);
		hints.add(hint);
		return formatDiagnostic(seen ? rest : d, sources);
	});
}

/** A diagnostic for machine output: one-based positions and a path relative to `cwd`. */
export interface DiagnosticRecord {
	file?: string;
	line?: number;
	column?: number;
	endLine?: number;
	endColumn?: number;
	severity: Diagnostic['severity'];
	source: Diagnostic['source'];
	code?: string;
	message: string;
	hint?: string;
}

export function diagnosticRecords(
	diagnostics: Diagnostic[],
	cwd = process.cwd(),
): DiagnosticRecord[] {
	const sources = new Map<string, string | undefined>();
	const text = (file: string) => {
		if (!sources.has(file)) {
			try {
				sources.set(file, readFileSync(file, 'utf8'));
			} catch {
				sources.set(file, undefined);
			}
		}
		return sources.get(file);
	};
	return diagnostics.map((d) => {
		const record: DiagnosticRecord = {
			severity: d.severity,
			source: d.source,
			...(d.code ? { code: d.code } : {}),
			message: d.message,
			...(d.hint ? { hint: d.hint } : {}),
		};
		if (!d.filename) return record;
		const source = text(d.filename);
		const file = relative(cwd, d.filename).split(sep).join('/');
		if (source === undefined) return { file, ...record };
		const start = position(source, d.start),
			end = position(source, Math.max(d.start, d.end));
		return {
			file,
			line: start.line + 1,
			column: start.character + 1,
			endLine: end.line + 1,
			endColumn: end.character + 1,
			...record,
		};
	});
}

/** The `--format=json` report of `xph check` and `xph build`. */
export function jsonReport(diagnostics: Diagnostic[], extra: Record<string, unknown> = {}) {
	const records = diagnosticRecords(diagnostics);
	const errors = records.filter((d) => d.severity === 'error').length;
	return (
		JSON.stringify(
			{
				ok: errors === 0,
				errors,
				warnings: records.length - errors,
				...extra,
				diagnostics: records,
			},
			null,
			2,
		) + '\n'
	);
}
