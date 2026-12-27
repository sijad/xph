// The preview of `xph render`, compared with PHP. It builds the project for every case.
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { build } from './fixtures/php.js';
import { cases, islandFiles, renderers, servers, shared, svg } from './fixtures/parity.js';
import { renderComponent } from '../packages/xph/src/index.js';

it('renders every parity case like PHP', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-preview-'));
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	const files = {
		...Object.fromEntries(
			Object.entries(shared).map(([name, source]) => [
				`src/${name}`,
				source.replace('{{SERVER}}', servers.php),
			]),
		),
		...Object.fromEntries(Object.entries(islandFiles).map(([k, v]) => [`src/${k}`, v])),
		'src/logo.svg': svg,
	};
	for (const [name, source] of Object.entries(files)) {
		await mkdir(join(root, name, '..'), { recursive: true });
		await writeFile(join(root, name), source);
	}
	const config = {
		target: 'php' as const,
		root,
		srcDir: 'src',
		outDir: 'dist',
		renderers,
	};
	await build(config);
	const script = `require 'dist/xph.php'; $out = []; foreach (json_decode(stream_get_contents(STDIN), true) as [$id, $props]) { try { $out[] = \\Xph\\render($id, $props); } catch (\\Throwable $e) { $out[] = null; } } echo json_encode($out);`;
	const php: (string | null)[] = JSON.parse(
		execFileSync('php', ['-r', script], {
			cwd: root,
			input: JSON.stringify(cases),
			encoding: 'utf8',
		}),
	);
	// Unlike the targets, the preview reports undeclared fields.
	const declared = (props: unknown) =>
		JSON.parse(JSON.stringify(props, (key, value) => (key === 'hash' ? undefined : value)));
	for (const [i, [id, props]] of cases.entries()) {
		const { html, diagnostics } = await renderComponent(config, id, {
			props: declared(props),
			server: id === 'Server' ? { Server: { upper: 'BOB', double: 42, label: 'bob#2' } } : {},
		});
		expect(html ?? null, `${id} ${i}: ${diagnostics.map((d) => d.message).join()}`).toBe(php[i]);
	}
}, 60_000);
