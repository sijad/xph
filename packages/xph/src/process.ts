import { spawn } from 'node:child_process';

export interface Output {
	code: number;
	stdout: string;
	stderr: string;
}

/** Run a program without a shell, writing `input` to its stdin. */
export function exec(
	executable: string,
	args: string[],
	options: { cwd?: string; input?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {},
): Promise<Output> {
	return new Promise((resolve, reject) => {
		const { cwd, env, signal } = options;
		const child = spawn(executable, args, { shell: false, cwd, env, signal });
		let stdout = '',
			stderr = '';
		child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
		child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
		child.on('error', reject);
		child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
		// A program that exits without reading its input closes the pipe early.
		child.stdin.on('error', () => {});
		child.stdin.end(options.input ?? '');
	});
}
