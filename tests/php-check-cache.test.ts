import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { build } from './fixtures/php.js';

it('remembers clean PHP checks across separate builds, never failed ones', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-php-cache-'));
	try {
		await mkdir(join(root, 'src'));
		await mkdir(join(root, 'node_modules'));
		await writeFile(join(root, 'src/A.xph'), '<p>A</p>');
		await writeFile(join(root, 'src/B.xph'), '<p>B</p>');
		await writeFile(
			join(root, 'php-wrapper'),
			'#!/bin/sh\nprintf x >> "$(dirname "$0")/checks"\nexec php "$@"\n',
		);
		await chmod(join(root, 'php-wrapper'), 0o755);
		const checks = async () =>
			existsSync(join(root, 'checks')) ? await readFile(join(root, 'checks'), 'utf8') : '';
		const config = { root, php: { executable: './php-wrapper' } };

		expect((await build(config)).diagnostics).toEqual([]);
		expect(await checks()).toBe('x');
		expect(existsSync(join(root, 'node_modules/.cache/xph/php-checks.json'))).toBe(true);
		// A new build, as a new CLI process would run, starts no PHP for unchanged output.
		expect((await build(config)).diagnostics).toEqual([]);
		expect(await checks()).toBe('x');

		await writeFile(join(root, 'src/A.xph'), '<p>Edited</p>');
		expect((await build(config)).diagnostics).toEqual([]);
		expect(await checks()).toBe('xx');

		const invalid = join(root, 'src/C.xph');
		await writeFile(invalid, '<script is:server>return [;</script><p>Invalid</p>');
		for (const expected of ['xxx', 'xxxx']) {
			const result = await build(config, { write: false });
			expect(result.diagnostics.filter((d) => d.source === 'php').map((d) => d.filename)).toEqual([
				invalid,
			]);
			expect(await checks()).toBe(expected);
		}

		// A different PHP executable checks again.
		await rm(invalid);
		await writeFile(
			join(root, 'php-wrapper'),
			'#!/bin/sh\nprintf y >> "$(dirname "$0")/checks"\nexec php "$@"\n',
		);
		expect((await build(config)).diagnostics).toEqual([]);
		expect(await checks()).toBe('xxxxy');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
