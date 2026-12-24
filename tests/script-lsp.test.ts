import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LanguageServer } from '../packages/language-server/src/index.js';
import { position } from '../packages/xph/src/index.js';

const status = `/** Show the status. */
export function trackCases(limit: number): void {}
`;
const source = `---
export interface Props { title: string }
const local = 'frontmatter';
---
<p>é😀 {props.title}</p>
<script>
  import { trackCases } from "./status.ts";
  const local = 1;
  trackCases(local);
  document.querySelector("p")?.remove();
</script>
<script type="application/ld+json">{ "name": "data" }</script>
<div />
<script>
  const local = "second";
  console.log(local);
</script>`;

let root: string;
let uri: string;
let server: LanguageServer;
beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), 'xph-script-lsp-')));
	await writeFile(join(root, 'status.ts'), status);
	uri = pathToFileURL(join(root, 'Case.xph')).href;
	server = new LanguageServer(() => {}, { target: 'php', root });
	server.documents.set(uri, { text: source, version: 1 });
});
afterEach(async () => {
	await server.handle({ id: 1, method: 'shutdown', params: {} });
	await rm(root, { recursive: true, force: true });
});

/** Ask about the place of `|` in a piece of the component. */
const query = (method: string, marker: string, text = source): Promise<any> => {
	const at = text.indexOf(marker.replace('|', ''));
	expect(at, marker).toBeGreaterThan(-1);
	return server.query(`textDocument/${method}`, {
		textDocument: { uri },
		position: position(text, at + marker.indexOf('|')),
	});
};
const range = (text: string, name: string, from: string) => {
	const at = text.indexOf(name, text.indexOf(from));
	return { start: position(text, at), end: position(text, at + name.length) };
};

it('goes to definitions in and from browser scripts', async () => {
	const statusUri = pathToFileURL(join(root, 'status.ts')).href;
	const found = [{ uri: statusUri, range: range(status, 'trackCases', 'export') }];
	expect(await query('definition', 'track|Cases(local)')).toEqual(found);
	expect(await query('definition', 'import { track|Cases')).toEqual(found);
	expect(await query('definition', '"./sta|tus.ts"')).toEqual([
		expect.objectContaining({ uri: statusUri }),
	]);
	// Each script has names of its own, apart from the frontmatter's.
	expect(await query('definition', 'trackCases(lo|cal)')).toEqual([
		{ uri, range: range(source, 'local', 'const local = 1') },
	]);
	expect(await query('definition', 'console.log(lo|cal)')).toEqual([
		{ uri, range: range(source, 'local', 'const local = "second"') },
	]);
	expect(await query('definition', '"na|me": "data"')).toBeNull();
	// The template still has its own.
	expect(await query('definition', '{props.ti|tle}')).toEqual([
		{ uri, range: range(source, 'title', 'interface') },
	]);
});

it('follows imports to unsaved text', async () => {
	const statusUri = pathToFileURL(join(root, 'status.ts')).href;
	await query('definition', 'track|Cases(local)');
	const text = `\n\n${status}`;
	server.documents.set(statusUri, { text, version: 1 });
	expect(await query('definition', 'track|Cases(local)')).toEqual([
		{ uri: statusUri, range: range(text, 'trackCases', 'export') },
	]);
});

it('describes and completes browser scripts', async () => {
	const hover = await query('hover', 'track|Cases(local)');
	expect(hover.contents.value).toContain('trackCases(limit: number): void');
	expect(hover.contents.value).toContain('Show the status.');
	expect(hover.range).toEqual(range(source, 'trackCases', 'trackCases(local)'));

	const text = source.replace('?.remove();', '?.');
	server.documents.set(uri, { text, version: 2 });
	const { items } = await query('completion', 'querySelector("p")?.|', text);
	expect(items.map((item: any) => item.label.replace(/\?$/, ''))).toContain('textContent');
	expect(items.some((item: any) => item.data)).toBe(false);
});

it('works in the script of the islands example', async () => {
	const path = resolve('examples/islands/components/Case.xph');
	const text = await readFile(path, 'utf8');
	uri = pathToFileURL(path).href;
	server.documents.set(uri, { text, version: 1 });
	expect(await query('definition', '  track|Cases();', text)).toEqual([
		expect.objectContaining({
			uri: pathToFileURL(resolve('examples/islands/components/status.ts')).href,
		}),
	]);
});
