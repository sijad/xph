import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * The command that runs the xph CLI: the `xph.executable` setting, else the xph installed in the
 * project, else `xph` on PATH. Like the config lookup, the search stays inside the workspace.
 */
export function xphCommand(
	executable: string | undefined,
	directory?: string,
	workspaceRoot?: string,
): { command: string; args: string[] } {
	if (executable && executable !== 'xph')
		// A script may not be executable, and cannot be spawned on Windows.
		return /\.[cm]?js$/.test(executable)
			? { command: 'node', args: [executable] }
			: { command: executable, args: [] };
	const fallback = { command: 'xph', args: [] };
	if (!directory) return fallback;
	const root = resolve(workspaceRoot ?? directory);
	let current = resolve(directory);
	const path = relative(root, current);
	if (path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) return fallback;
	while (true) {
		// Run the script with node: the node_modules/.bin shim cannot be spawned on Windows.
		const cli = join(current, 'node_modules', 'xph', 'dist', 'cli.js');
		if (existsSync(cli)) return { command: 'node', args: [cli] };
		if (current === root) return fallback;
		current = dirname(current);
	}
}
