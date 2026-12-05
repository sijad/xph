import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Reuse the rust-analyzer the rust-analyzer extension runs, over our own stdio transport:
 * its `rust-analyzer.server.path` setting, else the server it ships.
 */
export function installedRustAnalyzer(
	extensionPath: string | undefined,
	serverPath?: string,
	platform: NodeJS.Platform = process.platform,
) {
	if (serverPath?.trim())
		return { command: serverPath.trim().replace(/^~(?=\/)/, homedir()), args: [] };
	if (!extensionPath) return undefined;
	const server = join(
		extensionPath,
		'server',
		platform === 'win32' ? 'rust-analyzer.exe' : 'rust-analyzer',
	);
	if (!existsSync(server)) return undefined;
	return { command: server, args: [] };
}
