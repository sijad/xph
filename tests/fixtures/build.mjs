// Rebuild the compiled fixtures: node tests/fixtures/build.mjs [path to xph's dist/index.js]
// Uses the sibling ../xph checkout by default.
import { copyFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const fixtures = import.meta.dirname;
const xph = resolve(process.argv[2] ?? join(fixtures, '../../../xph/packages/xph/dist/index.js'));
const { build } = await import(pathToFileURL(xph));

for (const debug of [false, true]) {
  const outDir = join(fixtures, debug ? 'debug' : 'production');
  const result = await build({
    root: join(fixtures, 'source'),
    target: 'php', srcDir: '.', outDir, assetBase: '/xph/', debug,
  });
  if (result.diagnostics.some(d => d.severity === 'error')) {
    throw new Error(JSON.stringify(result.diagnostics));
  }
  await copyFile(join(outDir, 'runtime.php'), join(fixtures, 'runtime.php'));
  await unlink(join(outDir, 'runtime.php'));
}
