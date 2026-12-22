import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LanguageServer } from './fixtures/php.js';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { position } from '../packages/xph/src/source.js';

const source = `---
export interface Props { title: string }
export interface Server { loud: string }
---
<script is:server>
  import { shout } from '../lib/shout.ts';
  const text = shout(props.title);
  return { loud: text };
</script>
<p>{server.loud}</p>
`;

describe('JavaScript server blocks in the editor', () => {
	let root: string;
	let uri: string;
	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'xph-js-lsp-'));
		await mkdir(join(root, 'src'));
		await mkdir(join(root, 'lib'));
		await writeFile(
			join(root, 'lib/shout.ts'),
			'/** Upper case. */\nexport function shout(text: string): string { return text.toUpperCase(); }\n',
		);
		uri = pathToFileURL(join(root, 'src', 'Card.xph')).href;
	});
	afterAll(() => rm(root, { recursive: true, force: true }));

	const open = (text: string) => {
		const messages: any[] = [];
		const server = new LanguageServer((m) => messages.push(m), {
			target: 'js',
			root,
			srcDir: 'src',
		});
		server.documents.set(uri, { text, version: 1 });
		const query = (method: string, at: string, offset = 0): Promise<any> =>
			server.query('textDocument/' + method, {
				textDocument: { uri },
				position: position(text, text.indexOf(at) + offset),
			});
		return { server, messages, query };
	};

	it('completes, describes and navigates', async () => {
		const { query } = open(source);
		const labels = (await query('completion', 'props.title)', 6)).items.map((i: any) => i.label);
		expect(labels).toEqual(['title']);
		const names = (await query('completion', 'text };')).items.map((i: any) => i.label);
		expect(names).toContain('shout');
		expect(names.filter((name: string) => name.startsWith('__xph'))).toEqual([]);
		const hover = await query('hover', 'shout(props', 2);
		expect(hover.contents.value).toContain('shout(text: string): string');
		expect(hover.contents.value).toContain('Upper case.');
		expect(await query('definition', 'shout(props', 2)).toEqual([
			expect.objectContaining({ uri: pathToFileURL(join(root, 'lib/shout.ts')).href }),
		]);
		// A prop leads to the frontmatter; a local, to the block.
		const at = (text: string) => position(source, source.indexOf(text));
		expect(await query('definition', 'title);', 1)).toEqual([
			{ uri, range: { start: at('title: string'), end: at(': string }') } },
		]);
		expect(await query('definition', 'text };', 1)).toEqual([
			{ uri, range: { start: at('text = shout'), end: at(' = shout') } },
		]);
	});

	it('completes while the block is incomplete', async () => {
		const { query } = open(source.replace('shout(props.title);', 'props.'));
		const items = (await query('completion', 'props.\n', 6)).items;
		expect(items.map((i: any) => i.label)).toEqual(['title']);
	});

	it('completes import paths', async () => {
		const { query } = open(source);
		const items = (await query('completion', 'shout.ts', 0)).items;
		expect(items.map((i: any) => i.label)).toContain('shout.ts');
	});

	it('offers quick fixes that stay in the block', async () => {
		const text = source.replace('props.title', 'props.titel');
		const { server } = open(text);
		const at = position(text, text.indexOf('titel'));
		const actions = (await server.query('textDocument/codeAction', {
			textDocument: { uri },
			range: { start: at, end: at },
			context: { diagnostics: [] },
		})) as any[];
		expect(actions).toEqual([
			{
				title: "Change spelling to 'title'",
				kind: 'quickfix',
				edit: {
					documentChanges: [
						{
							textDocument: { uri, version: 1 },
							edits: [
								{
									range: { start: at, end: position(text, text.indexOf('titel') + 5) },
									newText: 'title',
								},
							],
						},
					],
				},
			},
		]);
	});

	it('completes optional props', async () => {
		const text = source.replace('title: string }', 'title: string; size?: number }');
		const { query } = open(text.replace('shout(props.title);', 'props.;'));
		const items = (await query('completion', 'props.;', 6)).items;
		expect(items.map((i: any) => i.insertText ?? i.label)).toEqual(['title', 'size']);
	});

	it('organizes imports again after the block changes', async () => {
		const organize = async (server: LanguageServer, text: string, version: number) => {
			server.documents.set(uri, { text, version });
			const at = position(text, text.indexOf('return'));
			const actions = (await server.query('textDocument/codeAction', {
				textDocument: { uri },
				range: { start: at, end: at },
				context: { diagnostics: [], only: ['source.organizeImports'] },
			})) as any[];
			return actions.map((action) => action.edit.documentChanges[0].edits);
		};
		const block = (code: string) =>
			source.replace(/(<script is:server>\n)[\s\S]*(<\/script>)/, `$1${code}$2`);
		const first = block(
			"import { o } from '../lib/o.ts';\nimport { a1 } from '../lib/a.ts';\nreturn { loud: o + a1 };\n",
		);
		const second = block(
			"import { o } from '../lib/o.ts';\nimport { a1, z1 } from '../lib/a.ts';\nreturn { loud: a1 + z1 };\n",
		);
		const { server } = open(first);
		expect(await organize(server, first, 2)).toHaveLength(1);
		const again = await organize(server, second, 3);
		expect(again).toHaveLength(1);
		expect(again).toEqual(await organize(open(second).server, second, 3));
	});

	it('formats the block', async () => {
		const format = async (block: string) => {
			const { server } = open(
				source.replace(/(<script is:server>)[\s\S]*(<\/script>)/, `$1${block}$2`),
			);
			const edits = (await server.query('textDocument/formatting', {
				textDocument: { uri },
				options: { tabSize: 2, insertSpaces: true },
			})) as any[];
			return /<script is:server>([\s\S]*)<\/script>/.exec(edits[0]?.newText ?? '')?.[1];
		};
		const block =
			"\n  import { shout } from '../lib/shout.ts';\n  const a=`x\n y`;\n    if (a) { return { loud: shout(a) } }\n  return {loud:a};\n";
		// Without Prettier, TypeScript's formatter adjusts white space.
		expect(await format(block)).toBe(
			"\n  import { shout } from '../lib/shout.ts';\n  const a = `x\n y`;\n  if (a) { return { loud: shout(a) } }\n  return { loud: a };\n",
		);
		expect(await format('\n  return { loud: ;\n')).toBeUndefined();
	});

	it('formats the component and the block with Prettier', async () => {
		const modules = join(root, 'node_modules');
		await mkdir(modules, { recursive: true });
		for (const [name, path] of [
			['prettier', 'node_modules/prettier'],
			['prettier-plugin-xph', 'packages/prettier-plugin-xph'],
		])
			await symlink(resolve(path), join(modules, name), 'dir');
		await writeFile(join(root, '.prettierrc'), '{ "singleQuote": true }');
		const { server } = open(
			source.replace('<p>', '<p   class="a">').replace('{ loud: text }', '{loud:text}'),
		);
		const edits = (await server.query('textDocument/formatting', {
			textDocument: { uri },
			options: { tabSize: 2, insertSpaces: true },
		})) as any[];
		expect(edits[0].newText).toContain('<p class="a">{server.loud}</p>');
		expect(edits[0].newText).toContain(
			source.slice(source.indexOf('<script'), source.indexOf('</script>')),
		);
	});

	it('publishes type errors', async () => {
		const { server, messages } = open(source);
		const text = source.replace('loud: text', 'loud: 1');
		await server.handle({
			method: 'textDocument/didOpen',
			params: { textDocument: { uri, version: 2, text } },
		});
		await expect
			.poll(() => messages.filter((m) => m.method === 'textDocument/publishDiagnostics').at(-1), {
				timeout: 10_000,
			})
			.toMatchObject({
				params: {
					diagnostics: [
						{
							code: 'TS2322',
							message: "Type 'number' is not assignable to type 'string'.",
							range: { start: position(text, text.indexOf('loud: 1')) },
						},
					],
				},
			});
		await server.handle({ id: 1, method: 'shutdown' });
	});
});
