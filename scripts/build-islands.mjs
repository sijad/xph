// Compile the private xph-islands package into xph's dist/islands, which its exports point to.
// Its types come from `xph`, whose own dist must be built first.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const islands = fileURLToPath(new URL('../packages/xph-islands/', import.meta.url));
const typescript = createRequire(import.meta.url).resolve('typescript/package.json');
execFileSync(process.execPath, [join(dirname(typescript), 'bin/tsc'), '-p', islands], {
	stdio: 'inherit',
});
