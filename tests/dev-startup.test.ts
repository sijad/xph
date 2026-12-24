import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { dev, inside } from '../packages/xph-dev/src/index.js';

// A watcher that is ready before the system reports changes, as on macOS.
const watcher = vi.hoisted(() => ({ current: undefined as EventEmitter | undefined }));
vi.mock('../packages/xph-dev/node_modules/chokidar/index.js', () => ({
	watch() {
		const emitter = Object.assign(new EventEmitter(), { add() {}, unwatch() {}, async close() {} });
		watcher.current = emitter;
		setTimeout(() => emitter.emit('ready'), 10);
		return emitter;
	},
}));

it('builds files edited before the watcher reports changes', async () => {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-dev-startup-')));
	const silent = { info() {}, warn() {}, error() {}, dim: String, bold: String };
	const builds: string[][] = [];
	try {
		for (const directory of ['src/nested', 'dist', 'node_modules'])
			await mkdir(join(root, directory), { recursive: true });
		await writeFile(join(root, 'src/old.xph'), 'old');
		const server = await dev({
			root,
			logger: silent,
			ignore: (file) => inside(join(root, 'dist'), file),
			async build({ changed }) {
				builds.push(changed);
			},
		});
		try {
			const missed = join(root, 'src/nested/missed.xph');
			const seen = join(root, 'src/seen.xph');
			// The file system's clock may be a few milliseconds behind.
			await new Promise((resolve) => setTimeout(resolve, 20));
			for (const file of [
				missed,
				seen,
				join(root, 'dist/out.php'),
				join(root, 'node_modules/a.js'),
			])
				await writeFile(file, 'new');
			watcher.current!.emit('all', 'add', seen);
			await vi.waitFor(() => expect(builds.length).toBe(3), 5000);
			await new Promise((resolve) => setTimeout(resolve, 200));
			await server.settled();
			// Nothing twice, and nothing that did not change.
			expect(builds).toEqual([[], [seen], [missed]]);
		} finally {
			await server.close();
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
