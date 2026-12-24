import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const islands = fileURLToPath(new URL('packages/xph-islands/src/', import.meta.url));
export default defineConfig({
	test: { include: ['e2e/**/*.test.ts'], testTimeout: 30_000 },
	// An example's config then needs no build of xph.
	resolve: {
		alias: [{ find: /^xph\/(react|preact|vue|svelte)$/, replacement: `${islands}$1.ts` }],
	},
});
