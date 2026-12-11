import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * Find the gopls the Go extension runs, to start over our own stdio transport: its
 * `go.alternateTools.gopls` setting, else gopls in `$GOBIN`, `$GOPATH/bin` (by default
 * `~/go/bin`), or on PATH.
 */
export function installedGopls(
	alternate?: string,
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
) {
	if (alternate?.trim())
		return { command: alternate.trim().replace(/^~(?=\/)/, homedir()), args: [] };
	const name = platform === 'win32' ? 'gopls.exe' : 'gopls';
	const directories = [
		env.GOBIN,
		...(env.GOPATH ?? join(homedir(), 'go')).split(delimiter).map((path) => join(path, 'bin')),
		...(env.PATH ?? '').split(delimiter),
	].filter((dir): dir is string => !!dir);
	for (const dir of directories) {
		const command = join(dir, name);
		if (existsSync(command)) return { command, args: [] };
	}
	return undefined;
}
