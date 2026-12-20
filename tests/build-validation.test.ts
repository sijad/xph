import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { build, createBuilder, check } from './fixtures/php.js';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { build as bundle } from 'rolldown';

it('detects errors beyond the first file when PHP only supports single-file linting', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-old-php-'));
	try {
		await mkdir(join(root, 'src'));
		await writeFile(join(root, 'src/A.xph'), '<p>Valid</p>');
		const invalid = join(root, 'src/B.xph');
		await writeFile(invalid, '<script is:server>return [;</script><p>Invalid</p>');
		await writeFile(join(root, 'php-wrapper'), '#!/bin/sh\nexec php -l "$2"\n');
		await chmod(join(root, 'php-wrapper'), 0o755);
		const result = await build({ root, php: { executable: './php-wrapper' } }, { write: false });
		expect(result.diagnostics.filter((d) => d.source === 'php').map((d) => d.filename)).toEqual([
			invalid,
		]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('keeps the end of a comment in a type from ending the PHPDoc', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-phpdoc-'));
	try {
		await mkdir(join(root, 'src'));
		await writeFile(
			join(root, 'src/A.xph'),
			"---\nexport interface Props { accept: 'image/*' | '*/*'; 'a*/b'?: string }\nexport interface Server { b: '*/' }\n---\n<script is:server>return ['b' => '*/'];</script><input type=\"file\" accept={props.accept} />{server.b}",
		);
		expect((await build({ root })).diagnostics).toEqual([]);
		expect(await readFile(join(root, 'dist/components/A.php'), 'utf8')).toContain(
			'"image/*"|"*\\x2F*"',
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('preserves output on PHP errors and recovers, replaces owned output, and respects executable paths', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-validation-'));
	try {
		await mkdir(join(root, 'src'));
		const file = join(root, 'src/Page.xph');
		await writeFile(file, '<p>Before</p>');
		const rebuild = createBuilder({ root });
		expect((await rebuild()).diagnostics).toEqual([]);
		const output = join(root, 'dist/components/Page.php');
		const before = await readFile(output, 'utf8');
		await writeFile(join(root, 'dist/keep.txt'), 'keep');
		await writeFile(join(root, 'dist/components/obsolete.php'), 'obsolete');
		await writeFile(file, '<script is:server>return [;</script><p>Broken</p>');
		const invalid = await rebuild();
		expect(
			invalid.diagnostics.some(
				(d) => d.source === 'php' && d.filename === file && d.severity === 'error',
			),
		).toBe(true);
		expect(await readFile(output, 'utf8')).toBe(before);
		await writeFile(file, '<p>After</p>');
		expect(
			(await build({ root, php: { executable: './missing-php' } })).diagnostics.some((d) =>
				d.message.includes('Cannot run php'),
			),
		).toBe(true);
		expect(await readFile(output, 'utf8')).toBe(before);
		await writeFile(join(root, 'php-wrapper'), '#!/bin/sh\nexec php "$@"\n');
		await chmod(join(root, 'php-wrapper'), 0o755);
		expect((await build({ root, php: { executable: './php-wrapper' } })).diagnostics).toEqual([]);
		expect((await rebuild()).diagnostics).toEqual([]);
		expect(await readFile(output, 'utf8')).not.toBe(before);
		expect(await readdir(join(root, 'dist/components'))).toEqual(['Page.php']);
		expect(await readFile(join(root, 'dist/keep.txt'), 'utf8')).toBe('keep');
		const path = process.env.PATH;
		process.env.PATH = '';
		await writeFile(file, '<script is:server>return [];</script>');
		try {
			const unchecked = await build({ root });
			expect(unchecked.diagnostics.map((d) => [d.severity, d.code])).toEqual([
				['warning', 'syntax-not-checked'],
			]);
		} finally {
			process.env.PATH = path;
		}
		expect(
			(await check({ root, php: { executable: './missing-php' } })).some(
				(d) => d.severity === 'error',
			),
		).toBe(true);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('builds from the CLI with default and explicit configs and rejects unknown flags', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-cli-'));
	try {
		await mkdir(join(root, 'src'));
		await writeFile(
			join(root, 'src/Page.xph'),
			'<script is:server>return [];</script><p>Hello</p>',
		);
		await writeFile(
			join(root, 'xph.config.ts'),
			`export default { target: 'php', root: ${JSON.stringify(root)}, };`,
		);
		const cli = join(root, 'cli.mjs');
		await bundle({
			input: 'packages/xph/src/cli.ts',
			platform: 'node',
			// Packages stay external, as do the CLI's bundled siblings.
			external: [/^[^./]/, './lsp.js', './dev.js'],
			logLevel: 'silent',
			output: { file: cli, format: 'esm', codeSplitting: false },
		});
		// Keep the bundled CLI next to dependencies and runtime resources.
		const bundled = await readFile(cli, 'utf8');
		const localCli = join(
			process.cwd(),
			'packages/xph/validation-cli-' + root.split('/').pop() + '.mjs',
		);
		await writeFile(
			localCli,
			bundled.replaceAll('../../runtime/runtime.php', './runtime/runtime.php'),
		);
		try {
			const invoke = async (args: string[], env: Record<string, string> = {}) => {
				try {
					const result = await promisify(execFile)(process.execPath, [localCli, ...args], {
						cwd: root,
						env: { ...process.env, ...env },
					});
					return { ...result, code: 0 };
				} catch (error) {
					return error as { code: number; stderr: string };
				}
			};
			const config = join(root, 'xph.config.ts');
			expect((await invoke(['build'])).code).toBe(0);
			expect((await invoke(['build', config])).code).toBe(0);
			expect((await invoke(['build', config, '--skip-php-check'])).stderr).toContain('Usage:');
			expect((await invoke(['build', config, '--unknown'])).code).toBe(1);
			const cargo = (await invoke(['build', config, '--cargo', '--out-dir=elsewhere'], {
				PATH: '',
			})) as {
				code: number;
				stdout: string;
			};
			expect(cargo.code).toBe(0);
			expect(cargo.stdout).toContain(`cargo::rerun-if-changed=${config}\n`);
			expect(cargo.stdout).toContain(`cargo::rerun-if-changed=${join(root, 'src')}\n`);
			expect(cargo.stdout).toContain(`cargo::rerun-if-changed=${join(root, 'src/Page.xph')}\n`);
			// The CLI's own code, so upgrading or rebuilding xph reruns the build script.
			expect(cargo.stdout).toContain(`cargo::rerun-if-changed=${dirname(localCli)}\n`);
			expect(cargo.stdout).toMatch(/^cargo::warning=.*php was not found/m);
			expect(await readdir(join(root, 'elsewhere/components'))).toEqual(['Page.php']);
			// The dev file is watched before `xph dev --cargo` first writes it, so its start reruns the script.
			const devFile = join(root, 'node_modules/.cache/xph/dev.json');
			expect(cargo.stdout).toContain(`cargo::rerun-if-changed=${devFile}\n`);
			expect(JSON.parse(await readFile(devFile, 'utf8'))).toEqual({});
			// A running `xph dev --cargo` publishes its live reload script to debug builds.
			const live = createServer().listen(0, '127.0.0.1');
			await once(live, 'listening');
			const port = (live.address() as AddressInfo).port;
			const client = `http://127.0.0.1:${port}/client.js`;
			const args = ['build', config, '--cargo', '--out-dir=elsewhere'];
			try {
				await writeFile(devFile, JSON.stringify({ port, client }));
				const debug = (await invoke(args, { PROFILE: 'debug' })) as { stdout: string };
				expect(debug.stdout).toContain(`cargo::rerun-if-changed=${devFile}\n`);
				expect(await readFile(join(root, 'elsewhere/manifest.php'), 'utf8')).toMatch(
					new RegExp(`http://127\\.0\\.0\\.1:${port}/client\\.js\\?build=[0-9a-f]{12}`),
				);
				await invoke(args, { PROFILE: 'release' });
				expect(await readFile(join(root, 'elsewhere/manifest.php'), 'utf8')).not.toContain(
					'client.js',
				);
			} finally {
				live.close();
				await once(live, 'close');
			}
			// A dev server that died without cleaning up: its client is dropped, from the file too.
			await invoke(args, { PROFILE: 'debug' });
			expect(await readFile(join(root, 'elsewhere/manifest.php'), 'utf8')).not.toContain(
				'client.js',
			);
			expect(JSON.parse(await readFile(devFile, 'utf8'))).toEqual({ port });
			expect((await invoke(['check', config, '--cargo'])).stderr).toContain('Usage:');
			expect((await invoke(['build', config, '--out-dir='])).stderr).toContain('Usage:');
		} finally {
			await rm(localCli, { force: true });
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('fingerprints the output the same whether or not the build writes it', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-fingerprint-'));
	try {
		await mkdir(join(root, 'src'));
		await writeFile(join(root, 'src/Page.xph'), '<p>One</p><style>p { color: red }</style>');
		const options = { client: 'http://127.0.0.1:1/client.js' };
		const checked = await build({ root }, { ...options, write: false });
		const written = await build({ root }, options);
		expect(checked.build).toMatch(/^[0-9a-f]{12}$/);
		expect(written.build).toBe(checked.build);
		expect(await readFile(join(root, 'dist/manifest.php'), 'utf8')).toContain(
			`client.js?build=${written.build}`,
		);
		await writeFile(join(root, 'src/Page.xph'), '<p>One</p><style>p { color: blue }</style>');
		expect((await build({ root }, { ...options, write: false })).build).not.toBe(written.build);
		await writeFile(join(root, 'src/Page.xph'), '<p>{</p>');
		expect((await build({ root }, { ...options, write: false })).build).toBeUndefined();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
