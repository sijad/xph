// Build the fixtures that the tests render: node tests/fixtures/build.mjs [path to xph's dist/index.js]
// Uses the xph of this repository by default, which needs `pnpm build` first.
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const fixtures = import.meta.dirname;
const xph = resolve(process.argv[2] ?? join(fixtures, '../../../xph/dist/index.js'));
const { build, compile } = await import(pathToFileURL(xph));
const assertCompiled = ({ diagnostics }) => {
	if (diagnostics.some((d) => d.severity === 'error')) throw new Error(JSON.stringify(diagnostics));
};

for (const debug of [false, true]) {
	const outDir = join(fixtures, debug ? 'debug' : 'production');
	await rm(outDir, { recursive: true, force: true });
	assertCompiled(
		await build({
			root: join(fixtures, 'source'),
			target: 'php',
			srcDir: '.',
			outDir,
			assetBase: '/xph/',
			debug,
		}),
	);
	// Tests choose whether builds share a runtime or have their own copy.
	await copyFile(join(outDir, 'runtime.php'), join(fixtures, 'runtime.php'));
	await rm(join(outDir, 'runtime.php'));
}

// Its manifest.php is written by hand.
const serverError = join(fixtures, 'server-error');
const component = await compile(await readFile(join(serverError, 'component.xph'), 'utf8'), {
	target: 'php',
	debug: true,
	scopeId: 'component',
	filename: 'component.xph',
});
assertCompiled(component);
await writeFile(join(serverError, 'component.php'), component.php);
