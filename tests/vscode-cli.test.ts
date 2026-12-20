import { it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { xphCommand } from '../packages/vscode/src/cli.js';

it('prefers the configured CLI, then the one installed in the project, then PATH', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-cli-'));
	const install = async (directory: string) => {
		const dist = join(directory, 'node_modules', 'xph', 'dist');
		await mkdir(dist, { recursive: true });
		await writeFile(join(dist, 'cli.js'), '');
		return { command: 'node', args: [join(dist, 'cli.js')] };
	};
	try {
		const workspace = join(root, 'workspace');
		const project = join(workspace, 'packages', 'site');
		await mkdir(project, { recursive: true });
		const path = { command: 'xph', args: [] };
		await install(root);
		expect(xphCommand('xph', project, workspace)).toEqual(path);
		expect(xphCommand('xph', root, workspace)).toEqual(path);
		expect(xphCommand('xph')).toEqual(path);
		const hoisted = await install(workspace);
		expect(xphCommand('xph', project, workspace)).toEqual(hoisted);
		const local = await install(project);
		expect(xphCommand('xph', project, workspace)).toEqual(local);
		expect(xphCommand('/custom/xph', project, workspace)).toEqual({
			command: '/custom/xph',
			args: [],
		});
		expect(xphCommand('/custom/cli.js', project, workspace)).toEqual({
			command: 'node',
			args: ['/custom/cli.js'],
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
