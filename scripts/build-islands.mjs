// Compile the private xph-islands package into xph's dist/islands, which its exports point to.
// Its types come from `xph`, whose own dist must be built first.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

const islands = fileURLToPath(new URL('../packages/xph-islands/', import.meta.url));
const typescript = createRequire(import.meta.url).resolve('typescript/package.json');
execFileSync(process.execPath, [join(dirname(typescript), 'bin/tsc'), '-p', islands], {
	stdio: 'inherit',
});

// Bundle React Fast Refresh and Prefresh, which only development builds load, so that projects do
// not install them. Preact stays the project's own.
for (const framework of ['react', 'preact']) {
	const file = fileURLToPath(
		new URL(`../packages/xph/dist/islands/${framework}/refresh.js`, import.meta.url),
	);
	await build({
		input: file,
		external: /^preact(?:\/|$)/,
		platform: 'browser',
		transform: { define: { 'process.env.NODE_ENV': '"development"' } },
		plugins: [
			{
				name: 'xph-refresh',
				// They are dependencies of xph-islands, not of xph, where the compiled file is.
				resolveId(source, importer) {
					if (/^(?:react-refresh|@prefresh)\//.test(source) && importer === file)
						return this.resolve(source, join(islands, 'package.json'), { skipSelf: true });
				},
			},
		],
		output: { file, format: 'esm', codeSplitting: false },
	});
}
