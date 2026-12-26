import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, createBuilder, renderComponent } from '../packages/xph/src/index.js';
import type { Config, Target } from '../packages/xph/src/index.js';
import { LanguageServer } from './fixtures/php.js';

process.env.PATH = [
	process.env.PATH,
	join(homedir(), '.cargo', 'bin'),
	'/opt/homebrew/opt/rustup/bin',
].join(delimiter);
const runs = (command: string, ...args: string[]) => spawnSync(command, args).status === 0;

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function project(files: Record<string, string>) {
	const root = await mkdtemp(join(tmpdir(), 'xph-shared-'));
	roots.push(root);
	for (const [name, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, name)), { recursive: true });
		await writeFile(join(root, name), content);
	}
	return root;
}

const format = `---
export interface Props { currency?: string }
export interface Server {
  price(amount: number): string;
  label(item: { name: string; size?: 's' | 'm' }, tags: string[]): string;
  mark: string;
  sizes: { id: string; on: boolean }[];
  note?: string;
}
---
`;
const stamp = `---
export interface Server { stamp(text: string): string }
---
`;
const block = (code: string) => `<!-- Shared -->\n<script is:server>\n${code}\n</script>\n`;

/** The same shared code in each language. */
const languages: Record<
	Target,
	{
		available: boolean;
		format: string;
		stamp: string;
		failing: string;
		files?: Record<string, string>;
	}
> = {
	js: {
		available: true,
		format: `
  const sign = props.currency ?? '$';
  return {
    price: (amount) => sign + amount.toFixed(2),
    label: (item, tags) => [item.name, item.size ?? '-', ...tags].join(' '),
    mark: '<' + sign + '>',
    sizes: [{ id: 'a', on: true }, { id: 'b', on: false }],
  };`,
		stamp: `return { stamp: (text) => '[' + text + ']' };`,
		failing: `throw new Error('no stamps');`,
	},
	php: {
		available: runs('php', '--version'),
		format: `
  $sign = $props['currency'] ?? '$';
  return [
    'price' => static fn (int|float $amount): string => $sign . number_format($amount, 2, '.', ''),
    'label' => static fn (array $item, array $tags): string => implode(' ', [$item['name'], $item['size'] ?? '-', ...$tags]),
    'mark' => '<' . $sign . '>',
    'sizes' => [['id' => 'a', 'on' => true], ['id' => 'b', 'on' => false]],
  ];`,
		stamp: `return ['stamp' => static fn (string $text): string => '[' . $text . ']'];`,
		failing: `throw new \\Exception('no stamps');`,
	},
	go: {
		available: runs('go', 'version'),
		format: `
  import (
    "fmt"
    "strings"
  )

  sign := "$"
  if props.Currency != nil {
    sign = *props.Currency
  }
  server := Server{
    Price: func(amount float64) string { return fmt.Sprintf("%s%.2f", sign, amount) },
    Mark: "<" + sign + ">",
  }
  server.Label = func(item LabelItem, tags []string) string {
    size := "-"
    if item.Size != nil {
      size = string(*item.Size)
    }
    return strings.Join(append([]string{item.Name, size}, tags...), " ")
  }
  server.Sizes = append(server.Sizes, SizesItem{ID: "a", On: true}, SizesItem{ID: "b"})
  return server`,
		stamp: `return Server{Stamp: func(text string) string { return "[" + text + "]" }}`,
		failing: `panic("no stamps")`,
		files: {
			'go.mod': `module app\n\ngo 1.24\n\nrequire github.com/sijad/xph/packages/xph-go v0.0.0\n\nreplace github.com/sijad/xph/packages/xph-go => ${JSON.stringify(resolve('packages/xph-go'))}\n`,
		},
	},
	rust: {
		available: runs('cargo', '--version'),
		format: `
  let sign = props.currency.as_deref().unwrap_or("$");
  Server {
    price: move |amount: f64| format!("{sign}{amount:.2}"),
    label: |item: &types::LabelItem, tags: &[String]| {
      let size = item.size.as_ref().map_or("-", |size| size.as_str());
      [&[item.name.as_str(), size], tags.iter().map(String::as_str).collect::<Vec<_>>().as_slice()].concat().join(" ")
    },
    mark: format!("<{sign}>"),
    sizes: vec![
      types::SizesItem { id: "a".into(), on: true },
      types::SizesItem { id: "b".into(), on: false },
    ],
    note: None,
  }`,
		stamp: `Server { stamp: |text: &str| format!("[{text}]") }`,
		failing: `Err("no stamps")?;\n  Server { stamp: |text: &str| text.to_string() }`,
		files: {
			'Cargo.toml': `[package]\nname = "app"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(resolve('packages/xph-rust'))} }\n`,
			'src/lib.rs': '',
		},
	},
};
// Go and Rust server blocks name the types of nested data.
const typed = format
	.replace(
		'export interface Server {',
		`interface LabelItem { name: string; size?: 's' | 'm' }
interface SizesItem { id: string; on: boolean }
export interface Server {`,
	)
	.replace("item: { name: string; size?: 's' | 'm' }", 'item: LabelItem')
	.replace('{ id: string; on: boolean }[]', 'SizesItem[]');

const page = `---
import Format from './Format.server.xph';
import Stamp from './Stamp.server.xph';
import Card from './Card.xph';
export interface Props { title: string; items: { name: string; amount: number }[]; tags: string[] }
---
<Format>
  {({ price: cost, label, mark, sizes, note }) => {
    return (
      <>
        <h1 title={mark}>{props.title} {mark} {note ?? 'none'}</h1>
        {props.items.map((item, i) => <p data-price={cost(item.amount)}>{i}: {label({ name: item.name, size: 'm' }, props.tags)} {item.amount > 1 && cost(item.amount * 2)}</p>)}
        {sizes.map((size) => <i>{size.id}{size.on ? cost(1) : ''}</i>)}
        <slot />
        <Card head={<b>{cost(3)}</b>}>
          <Stamp>{(s) => <u>{s.stamp(cost(4))} {props.title}</u>}</Stamp>
          <Stamp slot="foot">{({ stamp }) => <s>{stamp(mark)}</s>}</Stamp>
        </Card>
      </>
    );
  }}
</Format>
{props.items.map((item) => <Format currency={item.name}>{(format) => <em>{format.price(item.amount)}{format.sizes.length}</em>}</Format>)}
<style>em { color: red }</style>
`;
const card = `---
export interface Props { head: string }
---
<div><Fragment set:html={props.head} /><slot /><slot name="foot" /></div>
`;
const props = {
	title: 'T',
	items: [
		{ name: 'x', amount: 1 },
		{ name: 'y', amount: 2.5 },
	],
	tags: ['q'],
};

const html = [
	'<h1 title="&lt;$&gt;">T &lt;$&gt; none</h1>',
	'<p data-price="$1.00">0: x m q </p>',
	'<p data-price="$2.50">1: y m q $5.00</p>',
	'<i>a$1.00</i><i>b</i>',
	'SLOT',
	'<div><b>$3.00</b><u>[$4.00] T</u><s>[&lt;$&gt;]</s></div>',
	'<em>x1.002</em><em>y2.502</em>',
].join('');
/** Without scope attributes and the whitespace between elements. */
const plain = (text = '') =>
	text
		.replace(/ data-xph-\w+(="")?/g, '')
		.replace(/>\s+(?=<|SLOT)/g, '>')
		.replace(/SLOT\s+/, 'SLOT')
		.trim();

describe.each(Object.keys(languages) as Target[])('shared server code in %s', (target) => {
	const language = languages[target];
	let root: string;
	const config = (): Config => ({ root, target, srcDir: 'components' });
	beforeAll(async () => {
		root = await project({
			...language.files,
			'components/Format.server.xph': typed + block(language.format),
			'components/Stamp.server.xph': stamp + block(language.stamp),
			'components/Broken.server.xph': stamp + block(language.failing),
			'components/Card.xph': card,
			'components/Page.xph': page,
			'components/Fails.xph': `---\nimport Broken from './Broken.server.xph';\n---\n<Broken>{({ stamp }) => <p>{stamp('a')}</p>}</Broken>`,
		});
	});

	it.runIf(language.available)('renders in place', { timeout: 180_000 }, async () => {
		const result = await renderComponent(config(), 'Page', { props, slots: { default: 'SLOT' } });
		expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		expect(plain(result.html)).toBe(html);
		const failure = await renderComponent(config(), 'Fails');
		expect(failure.html).toBeUndefined();
		const message = failure.diagnostics.map((d) => d.message).join('\n');
		expect(message).toContain('no stamps');
		expect(message).toContain('Broken.server');
	});
});

it('renders with given data', async () => {
	const root = await project({
		'src/Stamp.server.xph': stamp + block(languages.php.stamp),
		'src/Page.xph': `---\nimport Stamp from './Stamp.server.xph';\n---\n<Stamp>{({ stamp }) => <p>{stamp('a')}</p>}</Stamp>`,
	});
	const config: Config = { root, target: 'php' };
	const given = await renderComponent(config, 'Page', {
		server: { 'Stamp.server': { stamp: 'b' } },
	});
	expect(given.html).toBe('<p>b</p>');
	const missing = await renderComponent(config, 'Page', { server: {} });
	expect(missing.diagnostics[0].message).toContain(
		'"Stamp.server": { stamp(text: string): string }',
	);
	const direct = await renderComponent(config, 'Stamp.server');
	expect(direct.diagnostics[0].message).toBe(
		'Stamp.server is shared server code, which renders nothing. Components: Page.',
	);
});

/** The errors of a page that uses a shared file and a component, on every target. */
async function errors(template: string, files: Record<string, string> = {}) {
	const found = await Promise.all(
		(Object.keys(languages) as Target[]).map(async (target) => {
			const root = await project({
				'src/Stamp.server.xph': stamp + block(languages[target].stamp),
				'src/Card.xph': '<div><slot /></div>',
				'src/Page.xph': `---\nimport Stamp from './Stamp.server.xph';\nimport Card from './Card.xph';\nexport interface Props { a: string }\n---\n${template}`,
				...files,
			});
			const { diagnostics } = await build({ root, target }, { write: false, check: false });
			return diagnostics.map((d) => d.message);
		}),
	);
	for (const messages of found) expect(messages).toEqual(found[0]);
	return found[0];
}

const callback =
	'The callback of shared server code must only return markup, and have one parameter: a name, or names in braces without defaults.';
it.each([
	[
		'no callback',
		'<Stamp />',
		'Stamp is shared server code, without markup of its own: pass a callback that uses it.',
	],
	[
		'markup instead',
		'<Stamp><p /></Stamp>',
		'Stamp is shared server code, without markup of its own: pass a callback that uses it.',
	],
	[
		'more than a callback',
		'<Stamp>{(s) => <p>{s.stamp("a")}</p>}<p /></Stamp>',
		'Stamp is shared server code, without markup of its own: pass a callback that uses it.',
	],
	['a default', '<Stamp>{({ stamp = undefined }) => <p />}</Stamp>', callback],
	['the rest', '<Stamp>{({ ...rest }) => <p />}</Stamp>', callback],
	['statements', '<Stamp>{(s) => { const a = 1; return <p>{a}</p>; }}</Stamp>', callback],
	[
		'a component',
		'<Card>{({ stamp }: any) => <p />}</Card>',
		"Card is a component, so it doesn't share its server data.",
	],
	[
		'an unknown name',
		'<Stamp>{({ stmp }) => <p />}</Stamp>',
		"Property 'stmp' does not exist on type '{ stamp(text: string): string; }'.",
	],
	[
		'a wrong argument',
		'<Stamp>{(s) => <p>{s.stamp(1)}</p>}</Stamp>',
		"Argument of type 'number' is not assignable to parameter of type 'string'.",
	],
	[
		'a wrong argument in a loop',
		'{[1].map((n) => <Stamp>{({ stamp }) => <p>{stamp(n)}</p>}</Stamp>)}',
		"Argument of type 'number' is not assignable to parameter of type 'string'.",
	],
	[
		'an unknown prop',
		'<Stamp a="b">{({ stamp }) => <p>{stamp("a")}</p>}</Stamp>',
		expect.stringContaining("Property 'a' does not exist on type"),
	],
	[
		'a function as text',
		'<Stamp>{({ stamp }) => <p>{stamp}</p>}</Stamp>',
		'Only scalar values can be rendered as text or attributes.',
	],
])('rejects %s', async (_label, template, message) => {
	expect(await errors(template)).toContainEqual(message);
});

it.each([
	['markup', '<p>a</p>'],
	['a style', '<style>p { color: red }</style>'],
	['a script', '<script>console.log(1)</script>'],
])('rejects %s in shared server code', async (_label, extra) => {
	const root = await project({ 'src/Stamp.server.xph': stamp + block(languages.js.stamp) + extra });
	const { diagnostics } = await build({ root, target: 'js' }, { write: false });
	expect(diagnostics.map((d) => d.message)).toEqual([
		'Shared server code has only a Server contract and a server block: move markup, styles and browser scripts to a component.',
	]);
	expect(diagnostics[0].start).toBeGreaterThan(stamp.length);
});

it('needs a contract and a server block', async () => {
	const message =
		'Shared server code needs a Server contract and a <script is:server> block that returns it.';
	const root = await project({
		'src/A.server.xph': stamp,
		'src/B.server.xph': '<script is:server>return {};</script>',
	});
	const { diagnostics } = await build({ root, target: 'js' }, { write: false });
	expect(diagnostics.filter((d) => d.message === message)).toHaveLength(2);
});

it('keeps names of the frontmatter apart from those of the callback', async () => {
	const root = await project({
		'src/Stamp.server.xph': stamp + block(languages.js.stamp),
		'src/Page.xph': `---\nimport Stamp from './Stamp.server.xph';\nconst stamp = 'constant';\n---\n<Stamp>{({ stamp }) => <p>{stamp('a')}</p>}</Stamp><b>{stamp}</b>`,
	});
	const { html } = await renderComponent({ root, target: 'js' }, 'Page');
	expect(html).toBe('<p>[a]</p><b>constant</b>');
});

it('recompiles what uses a shared file when its contract changes', async () => {
	const root = await project({
		'src/Stamp.server.xph': stamp + block(languages.js.stamp),
		'src/Page.xph': `---\nimport Stamp from './Stamp.server.xph';\n---\n<Stamp>{({ stamp }) => <p>{stamp('a')}</p>}</Stamp>`,
	});
	const rebuild = createBuilder({ root, target: 'js' });
	expect((await rebuild()).diagnostics).toEqual([]);
	await writeFile(
		join(root, 'src/Stamp.server.xph'),
		(stamp + block(languages.js.stamp)).replace('text: string', 'text: number'),
	);
	const { diagnostics } = await rebuild({ sourceOnly: true });
	expect(diagnostics.map((d) => d.message)).toContain(
		"Argument of type 'string' is not assignable to parameter of type 'number'.",
	);
});

it('types the callback in the editor', async () => {
	const source = `---\nimport Stamp from './Stamp.server.xph';\n---\n<Stamp>{({ stamp }) => <p>{stamp(1)}</p>}</Stamp>`;
	const root = await project({
		'src/Stamp.server.xph': stamp + block(languages.php.stamp),
		'src/Page.xph': source,
	});
	const sent: any[] = [];
	const server = new LanguageServer((message) => sent.push(message), { root });
	const uri = pathToFileURL(join(root, 'src/Page.xph')).href;
	await server.handle({
		id: 1,
		method: 'initialize',
		params: { rootUri: pathToFileURL(root).href },
	});
	await server.handle({
		method: 'textDocument/didOpen',
		params: { textDocument: { uri, languageId: 'xph', version: 1, text: source } },
	});
	await expect
		.poll(
			() =>
				sent
					.filter((m) => m.method === 'textDocument/publishDiagnostics')
					.at(-1)
					?.params.diagnostics.map((d: any) => d.message),
			{ timeout: 10_000 },
		)
		.toEqual([
			expect.stringContaining(
				"Argument of type 'number' is not assignable to parameter of type 'string'.",
			),
		]);
	await server.handle({ id: 2, method: 'shutdown' });
});
