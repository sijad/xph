import { it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { installedRustAnalyzer } from '../packages/vscode/src/rust.js';

it('finds the rust-analyzer the rust-analyzer extension uses', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-rust-analyzer-'));
	try {
		expect(installedRustAnalyzer(undefined)).toBeUndefined();
		expect(installedRustAnalyzer(root)).toBeUndefined();
		await mkdir(join(root, 'server'));
		await writeFile(join(root, 'server', 'rust-analyzer'), '');
		await writeFile(join(root, 'server', 'rust-analyzer.exe'), '');
		expect(installedRustAnalyzer(root, undefined, 'darwin')).toEqual({
			command: join(root, 'server', 'rust-analyzer'),
			args: [],
		});
		expect(installedRustAnalyzer(root, undefined, 'win32')?.command).toBe(
			join(root, 'server', 'rust-analyzer.exe'),
		);
		// rust-analyzer.server.path wins, as it does for the extension.
		expect(installedRustAnalyzer(root, '~/bin/rust-analyzer')?.command).toBe(
			homedir() + '/bin/rust-analyzer',
		);
		expect(installedRustAnalyzer(undefined, 'rust-analyzer')?.command).toBe('rust-analyzer');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
