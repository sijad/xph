import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { build } from '../packages/xph/src/index.js';

const NOT_SAFE = expect.stringContaining("Type 'string' is not assignable to type 'SafeHTML'.");

let root: string;
beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), 'xph-safe-html-'));
	// The package's types, from its source rather than its last build.
	const xph = join(root, 'node_modules/xph');
	await mkdir(xph, { recursive: true });
	await writeFile(join(xph, 'package.json'), '{"name":"xph","types":"./index.d.ts"}');
	const types = resolve('packages/xph/src/types.js');
	await writeFile(join(xph, 'index.d.ts'), `export type * from ${JSON.stringify(types)};\n`);
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** Build components for JavaScript in a directory of their own. */
async function project(name: string, files: Record<string, string>) {
	const directory = join(root, name);
	for (const [path, content] of Object.entries(files)) {
		await mkdir(dirname(join(directory, path)), { recursive: true });
		await writeFile(join(directory, path), content);
	}
	const { diagnostics } = await build({ target: 'js', root: directory, outDir: 'views' });
	return { directory, messages: diagnostics.map((d) => d.message) };
}
const render = async (directory: string, props: object, id = 'Page') =>
	(await import(join(directory, `views/components/${id}.js`))).default.render(props);

const box = '---\nexport interface Props { body: SafeHTML }\n---\n<div>{props.body}</div>';

it('needs the mark on strings passed to a SafeHTML prop', async () => {
	const { messages } = await project('unmarked', {
		'src/Box.xph': box,
		'src/Page.xph':
			"---\nimport Box from './Box.xph';\nexport interface Props { text: string }\n---\n<Box body={props.text} />",
	});
	expect(messages).toEqual([NOT_SAFE]);
});

it('renders what server blocks and shared server code mark', async () => {
	const { directory, messages } = await project('server', {
		'src/Md.server.xph': `---
export interface Server { bold(text: string): SafeHTML; plain(text: string): string }
---
<script is:server>
	return { bold: (text) => \`<b>\${text}</b>\` as SafeHTML, plain: (text) => \`<b>\${text}</b>\` };
</script>`,
		'src/Page.xph': `---
import Md from './Md.server.xph';
export interface Server { html: SafeHTML }
---
<script is:server>
	return { html: '<i>1</i>' as SafeHTML };
</script>
{server.html}{Md.bold('a')}{Md.plain('a')}`,
	});
	expect(messages).toEqual([]);
	expect(await render(directory, {})).toBe('<i>1</i><b>a</b>&lt;b&gt;a&lt;/b&gt;');
});

it('rejects an unmarked string from a server block', async () => {
	const { messages } = await project('server-unmarked', {
		'src/Page.xph':
			"---\nexport interface Server { html: SafeHTML }\n---\n<script is:server>\n\treturn { html: '<i>1</i>' };\n</script>\n{server.html}",
	});
	expect(messages).toEqual([NOT_SAFE]);
});

it('is the same type when imported from xph, also in TypeScript files', async () => {
	const { directory, messages } = await project('imported', {
		'src/html.ts': `import type { SafeHTML } from 'xph';
export interface Row { html: SafeHTML }
export const bold = (text: string) => \`<b>\${text}</b>\` as SafeHTML;`,
		'src/Box.xph': box,
		'src/Page.xph': `---
import type { SafeHTML } from 'xph';
import { bold, type Row } from './html';
import Box from './Box.xph';
export interface Props { row: Row; own: SafeHTML }
---
{props.row.html}{props.own}{bold('a')}<Box body={props.row.html} /><Box body={bold('b')} />`,
	});
	expect(messages).toEqual([]);
	expect(await render(directory, { row: { html: '<i></i>' }, own: '<u></u>' })).toBe(
		'<i></i><u></u><b>a</b><div><i></i></div><div><b>b</b></div>',
	);
});

it("leaves a component's own type of that name alone", async () => {
	const { messages } = await project('own', {
		'src/Box.xph': box,
		'src/Page.xph':
			"---\nimport Box from './Box.xph';\ntype SafeHTML = string;\nexport interface Props { text: SafeHTML }\n---\n{props.text}",
		'src/Bad.xph':
			"---\nimport Box from './Box.xph';\ntype SafeHTML = string;\nexport interface Props { text: SafeHTML }\n---\n<Box body={props.text} />",
	});
	expect(messages).toEqual([NOT_SAFE]);
});

it('works with generic contracts, which TypeScript resolves', async () => {
	const { directory, messages } = await project('generic', {
		'src/Page.xph':
			'---\ninterface Box<T> { value: T }\nexport interface Props { box: Box<SafeHTML>; map: Record<string, SafeHTML> }\n---\n{props.box.value}{props.map.a}',
	});
	expect(messages).toEqual([]);
	expect(await render(directory, { box: { value: '<b></b>' }, map: { a: '<i></i>' } })).toBe(
		'<b></b><i></i>',
	);
});

it('declares SafeHTML props to the application', async () => {
	const { directory } = await project('types', {
		'src/Page.xph': box,
		'main.ts': `import Page from './views/components/Page.js';
import type { SafeHTML } from './views/xph.js';
await Page.render({ body: '<b></b>' as SafeHTML });
// @ts-expect-error not marked
await Page.render({ body: '<b></b>' });
`,
		'package.json': '{"type":"module"}',
	});
	expect(await readFile(join(directory, 'views/components/Page.d.ts'), 'utf8')).toContain(
		'export type Props = { body: SafeHTML };',
	);
	const tsc = spawnSync(
		process.execPath,
		[
			resolve('packages/xph/node_modules/typescript/lib/tsc.js'),
			...'--noEmit --strict --module nodenext --target es2022 main.ts'.split(' '),
		],
		{ cwd: directory, encoding: 'utf8' },
	);
	expect(tsc.stdout).toBe('');
});
