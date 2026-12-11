import { it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { installedGopls } from '../packages/vscode/src/go.js';

it('finds the gopls the Go extension uses', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-gopls-'));
	try {
		const empty = { GOPATH: join(root, 'none'), PATH: '' };
		expect(installedGopls(undefined, empty)).toBeUndefined();
		await mkdir(join(root, 'gopath', 'bin'), { recursive: true });
		await writeFile(join(root, 'gopath', 'bin', 'gopls'), '');
		await mkdir(join(root, 'path'));
		await writeFile(join(root, 'path', 'gopls'), '');
		await writeFile(join(root, 'path', 'gopls.exe'), '');
		const gopath = join(root, 'gopath');
		// GOPATH/bin comes before PATH, as `go install` puts gopls there.
		expect(installedGopls(undefined, { GOPATH: gopath, PATH: join(root, 'path') })).toEqual({
			command: join(gopath, 'bin', 'gopls'),
			args: [],
		});
		expect(
			installedGopls(undefined, {
				GOPATH: join(root, 'none'),
				PATH: ['', join(root, 'path')].join(delimiter),
			})?.command,
		).toBe(join(root, 'path', 'gopls'));
		expect(
			installedGopls(undefined, { GOPATH: join(root, 'none'), PATH: join(root, 'path') }, 'win32')
				?.command,
		).toBe(join(root, 'path', 'gopls.exe'));
		// go.alternateTools.gopls wins, as it does for the extension.
		expect(installedGopls('~/bin/gopls', empty)?.command).toBe(homedir() + '/bin/gopls');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
