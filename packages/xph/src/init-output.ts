import { styleText } from 'node:util';
import { unifiedDiff } from './diff.js';
import type { FileEdit, InitResult } from './init.js';

type Format = Parameters<typeof styleText>[0];

/** Colors follow NO_COLOR and TTY detection. */
const color = (format: Format, text: string) => styleText(format, text, { stream: process.stdout });

/** Longer diffs, such as the AGENTS.md section, are cut. */
const DIFF_LINES = 24;

/** Every file init would write or keep, then what changes in the existing ones. */
export function formatPlan(where: string, edits: FileEdit[], kept: string[]): string {
	const created = edits.filter((edit) => edit.before === undefined).map((edit) => edit.path);
	const changed = edits.filter((edit) => edit.before !== undefined);
	const lines = [
		color('bold', `xph will make these changes in ${where}:`),
		...formatFiles({ created, updated: changed.map((edit) => edit.path), skipped: kept }, [
			'create',
			'update',
			'keep',
		]),
	];
	for (const edit of changed) {
		lines.push('', color('bold', edit.path));
		const diff = unifiedDiff(edit.before!, edit.after);
		// Never cut a single line: the note would take its place.
		const shown = diff.length > DIFF_LINES + 1 ? diff.slice(0, DIFF_LINES) : diff;
		for (const line of shown)
			lines.push('  ' + color(line[0] === '+' ? 'green' : line[0] === '-' ? 'red' : 'dim', line));
		if (shown.length < diff.length)
			lines.push('  ' + color('dim', `… ${diff.length - shown.length} more lines`));
	}
	return lines.join('\n');
}

/** What init did. After a confirmed plan, which listed the files, only their number. */
export function formatResult(result: InitResult, planShown: boolean): string {
	const { created, updated } = result;
	const files = (count: number) => (count === 1 ? '1 file' : `${count} files`);
	const counts = [
		...(created.length ? [`created ${files(created.length)}`] : []),
		...(updated.length ? [`updated ${files(updated.length)}`] : []),
	].join(', ');
	const summary = counts
		? `${color('green', '✔')} ${counts[0].toUpperCase()}${counts.slice(1)}`
		: 'Nothing to change';
	if (planShown) return summary;
	return [
		`${summary} ${color('dim', `from ${result.source}`)}`,
		...formatFiles(result, ['created', 'updated', 'kept']),
	].join('\n');
}

function formatFiles(
	files: { created: string[]; updated: string[]; skipped: string[] },
	[create, update, keep]: [string, string, string],
): string[] {
	const list = (format: Format, label: string, paths: string[], note = '') =>
		paths.map((path) => `  ${color(format, label.padEnd(7))}  ${path}${note}`);
	return [
		...list('green', create, files.created),
		...list('yellow', update, files.updated),
		...list('dim', keep, files.skipped, color('dim', ' (already exists)')),
	];
}

/**
 * The next steps, numbered. A template writes them as shell lines: a command, which can end in a
 * `# comment`, or something to do by hand as a comment, with its code in `#   ` lines below.
 */
export function formatNext(next: string[]): string {
	const lines = [color('bold', 'Next steps:')];
	const indent = ' '.repeat(String(next.length).length + 4);
	let count = 0;
	const step = (text: string) => {
		const number = `${++count}.`.padStart(indent.length - 1);
		lines.push(`${color('dim', number)} ${text}`);
	};
	for (const line of next) {
		const code = /^# {2,}(.*)$/.exec(line);
		if (code) {
			lines.push(`${indent}  ${color('cyan', code[1])}`);
			continue;
		}
		const note = /^#\s*(.*?);?$/.exec(line);
		if (note) {
			step(note[1][0].toUpperCase() + note[1].slice(1));
			continue;
		}
		const [, command, comment] = /^(.*?)(?:\s+# (.*))?$/.exec(line)!;
		step(color(['bold', 'cyan'], command) + (comment ? color('dim', `  # ${comment}`) : ''));
	}
	return lines.join('\n');
}
