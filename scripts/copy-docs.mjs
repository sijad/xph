// Ship the docs in the xph package, so `xph docs` prints the installed version's.
import { copyFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = resolve(root, 'packages/xph/dist/docs');
await mkdir(out, { recursive: true });
await Promise.all(
	[
		['docs/reference.md', 'reference.md'],
		['docs/php.md', 'php.md'],
		['docs/rust.md', 'rust.md'],
		['docs/go.md', 'go.md'],
		['docs/js.md', 'js.md'],
		['packages/xph/README.md', 'README.md'],
	].map(([from, to]) => copyFile(resolve(root, from), resolve(out, to))),
);
