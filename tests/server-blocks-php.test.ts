import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
	env,
	exists,
	project,
	remove,
	testServerBlocks,
	testServerBlockSettings,
	type ServerBlockCase,
} from './fixtures/server-blocks.js';

const testCase: ServerBlockCase = {
	target: 'php',
	available: exists('intelephense'),
	config: { php: { languageServer: { command: 'intelephense', args: ['--stdio'] } } },
	files: {
		'lib/Shouter.php':
			'<?php\nnamespace App\\Lib;\n/** Shouts. */\nclass Shouter { public static function go(string $s): string { return $s; } }\n',
	},
	valid: "  return ['length' => 1];",
	completion: {
		block: "  $x = new Shoute|;\n  return ['length' => $x];",
		label: /^Shouter$/,
		expected: "  $x = new \\App\\Lib\\Shouter;\n  return ['length' => $x];",
	},
	missing: {
		block: "  $x = new Shouter();\n  return ['length' => $x];",
		at: 'Shouter',
		title: /Shouter/,
		expected: "  $x = new \\App\\Lib\\Shouter();\n  return ['length' => $x];",
	},
	error: {
		block: "  return ['length' => $missing];",
		message: /Undefined variable/,
		at: '$missing',
	},
	settings: {
		// Intelephense skips node_modules unless it is an include path.
		block: "  return ['length' => \\Shared\\size()];",
		settings: { intelephense: { environment: { includePaths: ['node_modules/shared'] } } },
		files: {
			'node_modules/shared/size.php':
				'<?php\nnamespace Shared;\nfunction size(): int { return 1; }\n',
		},
	},
};

testServerBlocks(testCase);
testServerBlockSettings(testCase);

it('warns when the language server is missing or broken, or fails with --lsp', async () => {
	const { root } = await project(testCase, testCase.valid, false);
	try {
		const check = async (config: object, path = env.PATH) => {
			await writeFile(join(root, 'xph.config.ts'), `export default ${JSON.stringify(config)};\n`);
			const run = (...args: string[]) => {
				const { stdout, status } = spawnSync(
					process.execPath,
					[resolve('packages/xph/dist/cli.js'), 'check', '--format=json', ...args],
					{ cwd: root, env: { ...env, PATH: path }, encoding: 'utf8' },
				);
				return { status, last: JSON.parse(stdout).diagnostics.at(-1) };
			};
			expect(run('--lsp')).toMatchObject({ status: 1, last: { severity: 'error' } });
			const { status, last } = run();
			expect({ status, severity: last.severity }).toEqual({ status: 0, severity: 'warning' });
			return last.message;
		};
		const base = { target: 'php', srcDir: 'components' };
		expect(await check(base, root)).toMatch(/none for PHP was found/);
		const languageServer = { command: '/missing/server' };
		expect(await check({ ...base, php: { languageServer } })).toMatch(/PHP language server: .*/);
	} finally {
		await remove(root);
	}
}, 30_000);
