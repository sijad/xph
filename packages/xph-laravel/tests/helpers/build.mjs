// Build the pages that the tests of the helpers render, for a target: node build.mjs php|rust|go
// Uses the xph of this repository, which needs `pnpm build` first.
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { build } = await import('../../../xph/dist/index.js');
const helpers = import.meta.dirname;
const target = process.argv[2];
const outDir = { php: 'php/build', rust: 'rust/src/views', go: 'go/views' }[target];
if (!outDir) throw new Error('Pass a target: php, rust or go.');

// An app that has installed the package.
const root = await mkdtemp(join(tmpdir(), 'xph-helpers-'));
try {
	await mkdir(join(root, 'node_modules'));
	await symlink(join(helpers, '../..'), join(root, 'node_modules/xph-laravel'));
	await mkdir(join(root, 'src'));
	for (const name of ['Page.xph', 'Method.xph']) {
		const page = await readFile(join(helpers, name), 'utf8');
		await writeFile(join(root, 'src', name), page.replace('TARGET', target));
	}
	const { diagnostics } = await build({ root, target, srcDir: 'src', outDir: 'views' });
	if (diagnostics.length) throw new Error(JSON.stringify(diagnostics, null, 2));
	await rm(join(helpers, outDir), { recursive: true, force: true });
	await cp(join(root, 'views'), join(helpers, outDir), { recursive: true });
} finally {
	await rm(root, { recursive: true, force: true });
}
