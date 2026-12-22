// The compilers that run in Node.js: xph for each target, the JSX transform (for React and Kita)
// and Astro's.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { directory as astroRoot } from './cloudflare-shared.mjs';

const checked = (result) => {
	if (result.diagnostics.some((d) => d.severity === 'error'))
		throw new Error(JSON.stringify(result.diagnostics));
	return result;
};

/** A function that compiles a fixture, loading only the compiler it needs. */
export async function compiler(engine) {
	if (engine === 'jsx') {
		const { transform } = await import('oxc-transform');
		return (fixture) =>
			transform(fixture.name + '.jsx', fixture.react, { jsx: { runtime: 'automatic' } });
	}
	if (engine === 'kita') {
		const { transform } = await import('oxc-transform');
		return (fixture) =>
			transform(fixture.name + '.jsx', fixture.kita, {
				jsx: { runtime: 'automatic', importSource: '@kitajs/html' },
			});
	}
	if (engine === 'astro') {
		const { resolve } = createRequire(join(astroRoot, 'package.json'));
		const { transform } = await import(pathToFileURL(resolve('@astrojs/compiler-rs')).href);
		return (fixture) =>
			checked(
				transform(fixture.astro, {
					filename: `/${fixture.name}.astro`,
					compact: 'jsx',
					internalURL: '@astrojs/runtime/compiler-runtime',
					resultScopedSlot: true,
					resolvePath: (specifier) => specifier,
				}),
			);
	}
	const { compile } = await import('../packages/xph/dist/index.js');
	return async (fixture) =>
		checked(
			await compile(fixture.xph, {
				target: engine,
				debug: false,
				filename: join(process.cwd(), `${fixture.name}.xph`),
			}),
		);
}
