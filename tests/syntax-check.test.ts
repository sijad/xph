import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { build, type Target } from '../packages/xph/src/index.js';

const roots: string[] = [];
const path = process.env.PATH;
afterEach(async () => {
	process.env.PATH = path;
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const component = (block: string) =>
	`---\nexport interface Server { n: string }\n---\n<p>é</p>\n<script is:server>${block}</script>\n<p>{server.n}</p>`;

async function check(target: Target, source: string) {
	const root = await mkdtemp(join(tmpdir(), 'xph-syntax-'));
	roots.push(root);
	await mkdir(join(root, 'src'));
	await writeFile(join(root, 'src/A.xph'), source);
	const { diagnostics } = await build({ target, root, srcDir: 'src' }, { write: false });
	return diagnostics;
}

const languages = [
	{
		target: 'php',
		tool: 'php',
		valid: "\n\treturn ['n' => 'é'];\n",
		invalid: "\n\t$x = 'é';\n\t$y = ;\n\treturn ['n' => $x];\n",
		unclosed: "\n\tif (true) {\n\treturn ['n' => 'x'];\n",
		line: '\t$y = ;',
	},
	{
		target: 'rust',
		tool: 'rustfmt',
		valid: '\n\tlet   x = "é".to_owned();\n\tServer { n: x }\n',
		invalid: '\n\tlet x = "é";\n\tlet y = "é" + ;\n\tServer { n: x }\n',
		unclosed: '\n\tif true {\n\tServer { n: String::new() }\n',
		line: '\tlet y = "é" + ;',
	},
	{
		target: 'go',
		tool: 'gofmt',
		valid: '\n\timport "strings"\n\n\treturn Server{N:   strings.ToUpper("é")}\n',
		invalid: '\n\timport "strings"\n\n\ty := "é" + ;\n\treturn Server{N: strings.ToUpper(y)}\n',
		unclosed: '\n\tif true {\n\treturn Server{N: "x"}\n',
		line: '\ty := "é" + ;',
	},
] as const;

describe.each(languages)('$target syntax check', ({ target, tool, line, ...blocks }) => {
	const installed = spawnSync(tool, [target === 'go' ? '-h' : '--version']).error === undefined;

	it.skipIf(!installed)('accepts valid blocks and locates errors', async () => {
		expect(await check(target, component(blocks.valid))).toEqual([]);
		const source = component(blocks.invalid);
		const [error, ...rest] = await check(target, source);
		expect(rest).toEqual([]);
		expect(error).toMatchObject({ source: target, severity: 'error' });
		const start = source.indexOf(line);
		expect(error.start).toBeGreaterThanOrEqual(start);
		expect(error.start).toBeLessThan(start + line.length);
		// The formatters also know the column.
		if (target !== 'php') expect(source[error.start]).toBe(';');
	});

	it.skipIf(!installed)('reports an unclosed bracket', async () => {
		const diagnostics = await check(target, component(blocks.unclosed));
		expect(diagnostics.map((d) => [d.source, d.severity])).toEqual([[target, 'error']]);
	});

	it('warns once when the tool is missing, only if there are server blocks', async () => {
		process.env.PATH = '';
		expect(await check(target, component(blocks.invalid))).toEqual([
			expect.objectContaining({
				severity: 'warning',
				code: 'syntax-not-checked',
				message: `${tool} was not found, so the syntax of server blocks was not checked.`,
			}),
		]);
		expect(await check(target, '<p>static</p>')).toEqual([]);
	});
});

it.skipIf(spawnSync('rustfmt', ['--version']).status !== 0)(
	'accepts Rust of any edition',
	async () => {
		// `gen` is a keyword from 2024, let chains need 2024.
		expect(
			await check('rust', component('\nlet gen = "";\nServer { n: gen.to_owned() }\n')),
		).toEqual([]);
		expect(
			await check(
				'rust',
				component(
					'\nif let Some(x) = Some("a") && x == "a" { return Server { n: x.to_owned() }; }\nServer { n: String::new() }\n',
				),
			),
		).toEqual([]);
	},
);
