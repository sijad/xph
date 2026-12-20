// Bundle the private language-server package into xph's dist/lsp.js (declared by src/lsp.d.ts).
// The server imports `xph` itself, which stays external and resolves to the installed package.
import { chmodSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

const server = fileURLToPath(new URL('../packages/language-server/src/', import.meta.url));
const dist = fileURLToPath(new URL('../packages/xph/dist/', import.meta.url));
await build({
	input: server + 'index.ts',
	resolve: { mainFields: ['module', 'main'] },
	external: [/^xph(\/|$)/, /^typescript(\/|$)/, /^prettier(\/|$)/, 'prettier-plugin-astro'],
	platform: 'node',
	// Rolldown gives bundled CommonJS a `require` through createRequire itself.
	output: { file: dist + 'lsp.js', format: 'esm', codeSplitting: false },
});
copyFileSync(server + 'xph.d.ts', dist + 'xph.d.ts');
// The build recreates the CLI, which a linked `xph` or an editor may run directly.
chmodSync(dist + 'cli.js', 0o755);
