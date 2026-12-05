// Bundle the private xph-dev package into a runtime package's dist/dev.js (declared by its src/dev.d.ts).
// Run from the runtime package; xph-dev's own dependencies stay external and must be its dependencies.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

await build({
	input: fileURLToPath(new URL('../packages/xph-dev/src/index.ts', import.meta.url)),
	// Every package import stays external; only relative and absolute paths are bundled.
	external: /^[^./]/,
	platform: 'node',
	output: { file: resolve('dist/dev.js'), format: 'esm', codeSplitting: false },
});
