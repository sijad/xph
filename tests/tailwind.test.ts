import { expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBuilder } from './fixtures/php.js';

it('generates Tailwind classes, also for one added to a component without styles', async () => {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-tailwind-')));
	try {
		await mkdir(join(root, 'src'));
		await symlink(resolve('examples/islands/node_modules'), join(root, 'node_modules'), 'junction');
		await writeFile(
			join(root, 'postcss.config.mjs'),
			"export default { plugins: { '@tailwindcss/postcss': {} } };",
		);
		// Tailwind scans the working directory, unless told otherwise.
		await writeFile(join(root, 'src/site.css'), '@import "tailwindcss" source(".");\n');
		const page = join(root, 'src/Page.xph');
		const card = join(root, 'src/Card.xph');
		await writeFile(
			page,
			'---\nimport "./site.css";\nimport Card from "./Card.xph";\n---\n<Card />',
		);
		await writeFile(card, '<p class="p-3">Card</p>');
		const build = createBuilder({ root });
		const css = async (changed?: string[]) => {
			const result = await build({ write: false, sourceOnly: !!changed, changed });
			expect(result.diagnostics).toEqual([]);
			return result.components.get(page)!.assets[0].content;
		};
		const first = await css();
		expect(first).toContain('.p-3{');
		expect(first).not.toContain('.m-7{');
		await writeFile(card, '<p class="p-3 m-7">Card</p>');
		expect(await css([card])).toContain('.m-7{');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
