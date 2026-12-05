import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { build, compile, linkRust } from '../packages/xph/src/index.js';
import { componentStruct, moduleName } from '../packages/xph/src/rust/types.js';

const runtime = resolve('packages/xph-rust');
const cargoPath = [
	process.env.PATH,
	join(homedir(), '.cargo', 'bin'),
	'/opt/homebrew/opt/rustup/bin',
]
	.filter(Boolean)
	.join(delimiter);
const hasCargo =
	spawnSync('cargo', ['--version'], { env: { ...process.env, PATH: cargoPath } }).status === 0;
const cargo = (cwd: string, args: string[]) =>
	spawnSync('cargo', args, {
		cwd,
		encoding: 'utf8',
		env: {
			...process.env,
			PATH: cargoPath,
			CARGO_TARGET_DIR: join(runtime, 'target'),
			CARGO_TERM_COLOR: 'never',
		},
	});

/** Components shared by the PHP and Rust builds; `{{SERVER}}` takes each target's server block. */
const shared: Record<string, string> = {
	'Parity.xph': `---
import Numbers from './Numbers.xph';
export interface Props {
  value?: string | null;
  extra: { b: string; a: string };
  zero: number;
  big: number;
}
---
<p>{props.value === null ? 'null' : 'set'} {props.value === undefined ? 'undef' : 'def'} {props.value ?? 'fallback'}</p>
<div {...props.extra} data-nan={props.zero / props.zero} data-inf={-1 / props.zero} data-big={props.big}>spread</div>
<div style={{ width: props.big, height: props.zero, opacity: props.zero / props.zero, order: -1 / props.zero }}>style</div>
<span set:html={props.big} />
<p>{1 ** (props.zero / props.zero)} {1 ** (1 / props.zero)} {(-1) ** (-1 / props.zero)} {2 ** props.zero} {(props.zero / props.zero) ** props.zero}</p>
<Numbers n={props.zero / props.zero}>{(a: number, b: number) => <b>{a} {b}</b>}</Numbers>
`,
	'Numbers.xph': `---
export interface Props { n: number }
---
<i set:html={xph.slots.render('default', [props.n, 1 / 0])} />
`,
	'Attrs.xph': `---
export interface Props {
  href: string;
  disabled: boolean;
  label?: string;
  size: number;
  tag: string;
  extra: { title: string; 'data-x'?: string };
  active: boolean;
}
---
<a href={props.href} aria-label={props.label} data-size={props.size} title={props.label ?? 'none'}>link</a>
<button disabled={props.disabled} hidden={!props.active} aria-pressed={props.active}>b</button>
<div style={{ fontSize: props.size, color: 'red' }} class:list={['base', { active: props.active, off: !props.active }]}>styled</div>
<div {...props.extra} id="spread">spread</div>
<props.tag class="dyn" data-n={props.size}>dynamic</props.tag>
<img src="data:image/png;base64,AAAA" alt="" />
<style>div { color: blue; }</style>
`,
	'Exprs.xph': `---
export interface Props {
  a: number;
  b: number;
  name: string;
  nick?: string;
  items: string[];
  scores: Record<string, number>;
  variant: 'primary' | 'secondary';
  user?: { name: string; tags?: string[] };
  flag: boolean;
}
const greeting = 'Hi';
const links = [{ href: '/a', label: 'A' }, { href: '/b', label: 'B' }];
// Names that differ only in case get separate Rust statics.
const nav = { label: 'lower' };
const NAV = ['upper'];
function shout(text: string) { return text.toUpperCase() + '!'; }
---
<p>{props.a + props.b} {props.a - props.b} {props.a * props.b} {props.a / props.b} {props.a ** 2} {-props.a} {0.1 + 0.2} {1e21} {props.a < props.b}</p>
<p>{greeting + ', ' + props.name}! {props.nick ?? 'anon'} {props.nick || 'empty'} {props.flag && 'yes'} {props.flag || 'no'}</p>
<p>{props.items.length} {props.items[0]} {props.items[5] ?? 'none'} {props.scores['math']} {props.scores.art ?? 0}</p>
<p>{props.variant === 'primary' ? 'P' : 'S'} {props.variant} {props.variant !== 'secondary'} {props.a > props.b ? 'gt' : 'le'} {props.a === 3}</p>
<p>{props.user?.name ?? 'nobody'} {props.user?.tags?.length ?? 0} {props.user && props.user.name}</p>
<ul>{links.map((link, i) => <li><a href={link.href}>{i}: {link.label}</a></li>)}</ul>
<ol>{props.items.map((item, i) => props.items.map((other) => <li>{item}-{other}-{i}</li>))}</ol>
<p>{nav.label} {NAV[0]}</p>
<p>{shout('hey')} {props.flag ? <b>bold</b> : <i>italic</i>}</p>
<p>{props.user && props.user.tags && props.user.tags.map((t) => <span>{t}</span>)}</p>
`,
	'Panel.xph': `---
export interface Props { title: string; kind?: 'info' | 'warn'; class?: string }
---
<section class={props.class} data-kind={props.kind}>
<h1>{props.title}</h1>
<header><slot name="header">Default header</slot></header>
<slot />
<footer><slot name="footer" /></footer>
<div set:html={xph.slots.render('row', [props.title, 2])} />
</section>
`,
	'Slotted.xph': `---
import Panel from './Panel.xph';
export interface Props { title: string }
const extra = { kind: 'info' } as const;
---
<Panel title={props.title} kind="warn" class:list={['x', { y: true }]}>
  <h2 slot="header">Custom {props.title}</h2>
  <p>Body</p>
  <Fragment slot="row">{(label: string, n: number) => <em>{label} x{n}</em>}</Fragment>
</Panel>
<Panel title="Second" {...extra}>only body</Panel>
`,
	'Server.xph': `---
export interface Props { name: string; n: number }
export interface Server { upper: string; double(x: number): number; label(name: string, n: number): string }
---
{{SERVER}}
<p>{server.upper} {server.double(props.n)} {server.label(props.name, 2)}</p>
`,
	'Html.xph': `---
import Panel from './Panel.xph';
import Empty from './Empty.xph';
export interface Props { html: string; text: string }
---
<!-- a comment -->
<div set:html={props.html} />
<div set:text={props.text} />
<Fragment set:html={props.html} />
<Panel title={<b>{props.text}</b>} />
<Empty />
`,
	'Empty.xph': `---
export interface Props {}
---
`,
	'Icon.xph': `---
import Logo from './logo.svg';
export interface Props { n: number }
---
<Logo width={props.n} class="logo" aria-label="Logo" />
<style>.logo { color: red; }</style>
`,
	'Unions.xph': `---
import Block from './Block.xph';
import Tagged from './Tagged.xph';
interface Text { kind: 'text'; body: string }
interface Image { kind: 'image'; src: string; alt?: string }
export interface Props {
  blocks: (Text | Image)[];
  meta: { title: string; [key: string]: string };
  value: string | string[];
  pick: string;
  shapes: ({ w: number } | { r: number })[];
}
---
<div {...props.meta}>{props.meta.title} {props.meta.author ?? 'anon'} {props.meta[props.pick] ?? '-'}</div>
<ul>{props.blocks.map((block) => block.kind === 'text' ? <li>{block.body}</li> : <li><img src={block.src} alt={block.alt ?? ''} /></li>)}</ul>
<p class:list={props.value}>{props.blocks.length} {props.blocks[0]?.kind ?? 'none'}</p>
{props.blocks.map((block) => <Block block={block} />)}
<Block block={{ kind: 'text', body: 'inline' }} />
<Tagged title={props.meta.title} data-extra="yes" aria-label={props.pick} />
`,
	'Tagged.xph': `---
export interface Props { title: string; [key: string]: string }
---
<span {...props}>{props.title} {props['data-extra'] ?? 'none'}</span>
`,
	'Block.xph': `---
interface Text { kind: 'text'; body: string }
interface Image { kind: 'image'; src: string; alt?: string }
export interface Props { block: Text | Image }
---
<section data-kind={props.block.kind}>{props.block.kind === 'image' ? props.block.src : props.block.body}</section>
`,
	'Countdown.xph': `---
export interface Props { count: number }
---
<li>{props.count}</li>
{props.count > 1 && <xph.self count={props.count - 1} />}
`,
};
const servers = {
	php: `<script is:server>
return ['upper' => strtoupper($props['name']), 'double' => fn(float $x): float => $x * 2, 'label' => fn(string $name, float $n): string => $name . '#' . $n];
</script>`,
	rust: `<script is:server>
  // "</script>" in a Rust string does not end the block.
  let _closing = "</script>";
  Server {
    upper: props.name.to_uppercase(),
    double: Box::new(|x: f64| x * 2.0),
    label: Box::new(|name: String, n: f64| format!("{name}#{n}")),
  }
</script>`,
};
const svg = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="100" viewBox="0 0 24 24"><path d="M0 0h24v24z" /></svg>`;

const cases: [string, Record<string, unknown>][] = [
	[
		'Attrs',
		{
			href: '/x?a=1&b=2',
			disabled: true,
			label: 'Lab"el',
			size: 12.5,
			tag: 'section',
			extra: { title: 'T', 'data-x': 'y' },
			active: false,
		},
	],
	[
		'Attrs',
		{ href: '/', disabled: false, size: 0, tag: 'span', extra: { title: 'U' }, active: true },
	],
	[
		'Attrs',
		{
			href: 'javascript:alert(1)',
			disabled: false,
			size: 1,
			tag: 'p',
			extra: { title: '' },
			active: true,
		},
	],
	[
		'Attrs',
		{ href: '/', disabled: false, size: 1, tag: 'script', extra: { title: '' }, active: true },
	],
	[
		'Exprs',
		{
			a: 3,
			b: 4,
			name: 'Ann',
			items: ['x', 'y'],
			scores: { math: 90 },
			variant: 'primary',
			user: { name: 'U', tags: ['t1', 't2'] },
			flag: true,
		},
	],
	[
		'Exprs',
		{
			a: 0.5,
			b: 0,
			name: '',
			nick: 'N',
			items: [],
			scores: {},
			variant: 'secondary',
			flag: false,
		},
	],
	[
		'Exprs',
		{
			a: -2,
			b: 1e-7,
			name: 'B',
			nick: '',
			items: ['only'],
			scores: { art: 1.5 },
			variant: 'primary',
			user: { name: 'V' },
			flag: false,
		},
	],
	['Slotted', { title: 'S<1>' }],
	['Server', { name: 'bob', n: 21 }],
	['Html', { html: '<i>raw</i>', text: '<i>txt</i>' }],
	['Icon', { n: 24 }],
	['Countdown', { count: 3 }],
	[
		'Unions',
		{
			blocks: [
				{ kind: 'text', body: 'Hello <b>' },
				{ kind: 'image', src: '/a.png', alt: 'A' },
				{ kind: 'image', src: '/b.png' },
			],
			meta: { title: 'Title', author: 'Ann', 'data-x': '1' },
			value: ['a', 'b'],
			pick: 'title',
			shapes: [{ w: 1 }, { r: 2 }],
		},
	],
	['Unions', { blocks: [], meta: { title: 'T' }, value: 'single', pick: 'missing', shapes: [] }],

	['Empty', {}],
	['Parity', { extra: { a: 'A', b: 'B' }, zero: 0, big: 1e21 }],
	['Parity', { value: null, extra: { a: 'A', b: 'B' }, zero: 0, big: 1.5 }],
	['Parity', { value: 'v', extra: { a: '', b: 'B' }, zero: 0, big: -0 }],
];

/**
 * The test app: renders each case by id. xph has no JSON entry point, so the app turns JSON
 * into each component's typed `Props` itself, as an integration would: through `xph::Data`
 * (the `serde` feature of xph), or with `rust: { serde: true }`, through the serde derives,
 * also checking that both paths serialize props the same way.
 */
const MAIN = (ids: string[], serde: boolean) => `use std::io::Read;

mod views;

use serde_json::{Value, json};

fn render(id: &str, props: Value) -> Value {
    let result = match id {
${ids
	.map((id) => {
		const path = `views::${moduleName(id)}`;
		const props = serde
			? `serde_json::from_value::<${path}::Props>(props).map_err(|e| e.to_string())`
			: `serde_json::from_value::<xph::Data>(props).map_err(|e| e.to_string()).and_then(|data| <${path}::Props as xph::FromData>::from_data(data).map_err(|e| e.to_string()))`;
		const same = serde
			? `if serde_json::to_value(&props).unwrap() != serde_json::to_value(xph::ToData::to_data(&props)).unwrap() { return json!({ "mismatch": serde_json::to_value(&props).unwrap() }); }\n                `
			: '';
		return `        ${JSON.stringify(id)} => match ${props} {
            Ok(props) => {
                ${same}<${path}::${componentStruct(id)} as xph::Component>::render(&props)
            }
            Err(error) => return json!({ "invalid": error }),
        },`;
	})
	.join('\n')}
        _ => panic!("unknown component {id}"),
    };
    match result {
        Ok(html) => json!({ "ok": html.into_string() }),
        Err(error) => json!({ "error": error.to_string() }),
    }
}

fn main() {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).unwrap();
    let cases: Vec<(String, Value)> = serde_json::from_str(&input).unwrap();
    let results: Vec<_> = cases.into_iter().map(|(id, props)| render(&id, props)).collect();
    print!("{}", serde_json::to_string(&results).unwrap());
}
`;

type Rendered = { ok?: string; error?: string; invalid?: string; mismatch?: unknown };

/** Build a Rust app for the shared components and return its binary. */
async function rustApp(root: string, name: string, serde: boolean) {
	const built = await project('rust', root, serde);
	expect(built.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
	const app = join(root, 'app');
	await writeFile(
		join(app, 'Cargo.toml'),
		`[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(runtime)}, features = ["serde"] }\nserde_json = { version = "1", features = ["preserve_order"] }\n`,
	);
	await writeFile(
		join(app, 'src', 'main.rs'),
		MAIN(
			Object.keys(shared).map((file) => file.replace(/\.xph$/, '')),
			serde,
		),
	);
	const compiled = cargo(app, ['build', '--quiet']);
	expect(compiled.stderr).toBe('');
	expect(compiled.status).toBe(0);
	return join(runtime, 'target', 'debug', name);
}

const run = (binary: string, input: unknown): Rendered[] =>
	JSON.parse(execFileSync(binary, { input: JSON.stringify(input), encoding: 'utf8' }));

async function project(target: 'php' | 'rust', root: string, serde = false) {
	await mkdir(join(root, 'src'), { recursive: true });
	for (const [name, source] of Object.entries(shared))
		await writeFile(join(root, 'src', name), source.replace('{{SERVER}}', servers[target]));
	await writeFile(join(root, 'src', 'logo.svg'), svg);
	return build(
		target === 'rust'
			? {
					target,
					root,
					srcDir: 'src',
					outDir: 'app/src/views',
					assetBase: '/assets/',
					rust: { serde },
				}
			: { root, srcDir: 'src', outDir: 'dist', assetBase: '/assets/' },
	);
}

describe.skipIf(!hasCargo)('Rust target parity with PHP', () => {
	let root: string;
	let php: { ok?: string; error?: string }[];
	let rust: Rendered[];
	let rustSerde: Rendered[];
	let binary: string;
	let serdeBinary: string;
	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'xph-rust-'));
		const phpBuild = await project('php', join(root, 'php'));
		expect(phpBuild.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		binary = await rustApp(join(root, 'rust'), 'xph-parity', false);
		serdeBinary = await rustApp(join(root, 'rust-serde'), 'xph-parity-serde', true);
		rust = run(binary, cases);
		rustSerde = run(serdeBinary, cases);
		const script = `require 'dist/xph.php'; $out = []; foreach (json_decode(stream_get_contents(STDIN), true) as [$id, $props]) { try { $out[] = ['ok' => \\Xph\\render($id, $props)]; } catch (\\Throwable $e) { $out[] = ['error' => $e->getMessage()]; } } echo json_encode($out);`;
		php = JSON.parse(
			execFileSync('php', ['-r', script], {
				cwd: join(root, 'php'),
				input: JSON.stringify(cases),
				encoding: 'utf8',
			}),
		);
	}, 600_000);
	afterAll(async () => {
		if (root) await rm(root, { recursive: true, force: true });
	});

	it('renders the same with rust: { serde: true }, and serializes props like ToData', () => {
		expect(rustSerde).toEqual(rust);
	});

	it('renders the cases on both targets', () => {
		if (process.env.XPH_DUMP) console.log(JSON.stringify({ php, rust }, null, 1));
		expect(rust).toHaveLength(cases.length);
		// The two unsafe Attrs cases fail on both targets.
		expect(php.filter((result) => result.ok !== undefined)).toHaveLength(cases.length - 2);
	});

	it.each(cases.map((c, i) => [i, c[0]] as const))('renders case %i (%s) like PHP', (i) => {
		// Outside debug mode both targets hide the original message.
		if (php[i].error !== undefined) expect(rust[i].error).toBe(php[i].error);
		else {
			expect(rust[i].error).toBeUndefined();
			expect(rust[i].ok).toBe(php[i].ok);
		}
	});

	it('lets the app reject JSON outside the generated Props types', () => {
		for (const app of [binary, serdeBinary]) {
			const [result] = run(app, [['Server', { name: 1 }]]);
			expect(result.invalid).toMatch(/^invalid type: integer `1`, expected a string/);
		}
	});

	it('generates Props that reject an unknown union tag, which PHP renders leniently', () => {
		const props = {
			blocks: [{ kind: 'video' }],
			meta: { title: 'T' },
			value: '',
			pick: 'x',
			shapes: [],
		};
		for (const app of [binary, serdeBinary]) {
			const [result] = run(app, [['Unions', props]]);
			expect(result.invalid).toBe('unknown variant `video`, expected `image` or `text`');
		}
	});

	it('generates typed props, enums and server structs', async () => {
		const views = join(root, 'rust', 'app', 'src', 'views');
		const exprs = await readFile(join(views, 'exprs.rs'), 'utf8');
		expect(exprs).toContain('pub variant: super::types::ExprsVariant,');
		expect(exprs).toContain('pub scores: ::xph::IndexMap<String, f64>,');
		expect(exprs).toContain('pub user: Option<super::types::ExprsUser>,');
		const server = await readFile(join(views, 'server.rs'), 'utf8');
		expect(server).toContain("pub double: Box<dyn Fn(f64) -> f64 + 'a>,");
		const types = await readFile(join(views, 'types.rs'), 'utf8');
		expect(types).toContain('pub enum ExprsVariant {');
		// Without rust: { serde: true }, types convert through xph::Data only.
		expect(types).not.toContain('serde');
		expect(types).toContain('impl ::xph::FromData for ImageOrText {');
		expect(types).toContain('impl ::xph::ToData for ExprsVariant {');
		const serdeTypes = await readFile(
			join(root, 'rust-serde', 'app', 'src', 'views', 'types.rs'),
			'utf8',
		);
		expect(serdeTypes).toContain('impl ::xph::FromData for ImageOrText {');
		expect(serdeTypes).toContain(
			'#[serde(rename = "data-x", default, skip_serializing_if = "Option::is_none")]',
		);
		expect(serdeTypes).toContain(
			'#[serde(crate = "::xph::serde", tag = "kind")]\npub enum ImageOrText {',
		);
		expect(serdeTypes).toContain('\t#[serde(rename = "image")]\n\tImage(Image),');
		expect(serdeTypes).toContain('#[serde(crate = "::xph::serde", untagged)]');
		expect(serdeTypes).toContain(
			'\t#[serde(flatten)]\n\tpub extra: ::xph::IndexMap<String, String>,',
		);
		const tagged = await readFile(
			join(root, 'rust-serde', 'app', 'src', 'views', 'tagged.rs'),
			'utf8',
		);
		expect(tagged).toContain('\t#[serde(flatten)]\n\tpub extra: ::xph::IndexMap<String, String>,');
		const mod = await readFile(join(views, 'mod.rs'), 'utf8');
		expect(mod).toContain('pub static MANIFEST: ::xph::Manifest');
		expect(mod).toMatch(/include_bytes!\("assets\/[\w-]+\.css"\)/);
	});

	it('rejects a server block that does not return the Server contract', async () => {
		const app = join(root, 'rust', 'app');
		const file = join(app, 'src', 'views', 'server.rs');
		const original = await readFile(file, 'utf8');
		try {
			await writeFile(file, original.replace('upper: props.name.to_uppercase(),', 'upper: 1,'));
			const checked = cargo(app, ['check', '--quiet', '--message-format=short']);
			expect(checked.status).not.toBe(0);
			expect(checked.stderr).toMatch(/server\.rs:\d+:\d+: error\[E0308\]: mismatched types/);
		} finally {
			await writeFile(file, original);
		}
	}, 300_000);
});

describe('Rust target compilation', () => {
	const rust = (source: string, options = {}) =>
		compile(source, { filename: 'Card.xph', target: 'rust', ...options });

	it('emits no PHP and a module per component', async () => {
		const result = await rust(
			'---\nexport interface Props { title: string; size?: number }\n---\n<h1 class="t">{props.title}</h1>',
		);
		expect(result.diagnostics).toEqual([]);
		expect(result.php).toBe('');
		expect(result.rust!.code).toContain('pub struct Props {');
		expect(result.rust!.code).toContain('pub size: Option<f64>,');
		expect(result.rust!.code).toContain('out.raw("<h1 class=\\"t\\">");');
		expect(result.rust!.code).toContain('out.text(&((*props).title));');
		expect(result.rust!.code).toContain('impl ::xph::Component for Card {');
	});

	it('names fields in snake case and keeps JSON names', async () => {
		const result = await rust(
			'---\nexport interface Props { pageTitle: string; type: string; "aria-label"?: string }\n---\n<p title={props.type} aria-label={props["aria-label"]}>{props.pageTitle}</p>',
			{ rust: { serde: true } },
		);
		expect(result.rust!.code).toContain('::xph::de::field(&mut __xph_map, "pageTitle")');
		expect(result.diagnostics).toEqual([]);
		expect(result.rust!.code).toContain(
			'#[serde(rename = "pageTitle")]\n\tpub page_title: String,',
		);
		expect(result.rust!.code).toContain('pub r#type: String,');
		expect(result.rust!.code).toContain('pub aria_label: Option<String>,');
	});

	it('checks child props against the generated struct', async () => {
		const child = await rust(
			'---\nexport interface Props { count: number; label?: string }\n---\n<b>{props.count}</b>',
		);
		const parent = await rust(
			'---\nimport Child from "./Child.xph";\n---\n<Child count={2} label="x" />',
			{
				filename: 'Parent.xph',
				scopeId: 'Parent',
				components: { Child: { id: 'Child', props: child.props } },
			},
		);
		expect(parent.diagnostics).toEqual([]);
		expect(parent.rust!.code).toContain(
			'super::child::render_into(&super::child::Props { count: 2.0_f64, label: Some(String::from("x")) }',
		);
		const wrong = await rust('---\nimport Child from "./Child.xph";\n---\n<Child count="2" />', {
			filename: 'Parent.xph',
			components: { Child: { id: 'Child', props: child.props } },
		});
		expect(wrong.diagnostics.map((d) => d.source)).toContain('typescript');
	});

	it('tags unions by a literal property that differs in every member', async () => {
		const tagged = await rust(
			'---\nexport interface Props { v: { type: "a"; kind: "x"; a: string } | { type: "b"; kind: "x"; b: number } }\n---\n<p>{props.v.type}</p>',
		);
		expect(tagged.diagnostics).toEqual([]);
		const union = tagged.rust!.types.find((def) => def.kind === 'union')!;
		expect(union.tag).toBe('type');
		expect(union.variants!.map((v) => [v.rust, v.json])).toEqual([
			['A', 'a'],
			['B', 'b'],
		]);
		const untagged = await rust(
			'---\nexport interface Props { v: { a: string } | string[] | null }\n---\n<p class:list={props.v} />',
		);
		expect(untagged.diagnostics).toEqual([]);
		expect(untagged.rust!.code).toContain('pub v: Option<__xph_type_');
		const def = untagged.rust!.types.find((d) => d.kind === 'union')!;
		expect(def.tag).toBeUndefined();
		expect(def.variants!.map((v) => v.rust)).toEqual(['Object', 'List']);
	});

	it('requires a server block for a Server contract', async () => {
		const result = await rust('---\nexport interface Server { x: string }\n---\n<p>{server.x}</p>');
		expect(result.diagnostics.map((d) => d.message)).toContain(
			'A Server contract requires a <script is:server> block that returns it.',
		);
	});

	it('scans Rust strings, raw strings and comments in server blocks', async () => {
		const result = await rust(
			`---\nexport interface Server { x: string }\n---\n<script is:server>\n  // </script>\n  /* </script> */\n  let c = '"';\n  let r = r#"</script>"#;\n  Server { x: format!("{c}{r}</script>") }\n</script>\n<p>{server.x}</p>`,
		);
		expect(result.diagnostics).toEqual([]);
		expect(result.rust!.code).toContain('Server { x: format!("{c}{r}</script>") }');
	});

	it('links shared types under unique names', async () => {
		const a = await rust(
			'---\ninterface Item { name: string }\nexport interface Props { items: Item[] }\n---\n<p />',
			{
				filename: 'A.xph',
				scopeId: 'A',
			},
		);
		const b = await rust(
			'---\ninterface Item { id: number }\nexport interface Props { item: Item }\n---\n<p />',
			{
				filename: 'B.xph',
				scopeId: 'B',
			},
		);
		const files = linkRust([
			{ id: 'A', result: a },
			{ id: 'B', result: b },
		]);
		// Colliding names are numbered in a stable order, independent of component order.
		expect(files.get('a.rs')).toContain('pub items: Vec<super::types::Item2>,');
		expect(files.get('b.rs')).toContain('pub item: super::types::Item,');
		expect(files.get('types.rs')).toContain('pub struct Item {\n\tpub id: f64,');
		expect(files.get('types.rs')).toContain('pub struct Item2 {\n\tpub name: String,');
		expect([...files.keys()].sort()).toEqual(['a.rs', 'b.rs', 'mod.rs', 'types.rs']);
	});

	it('builds a module tree and removes stale files', async () => {
		const root = await mkdtemp(join(tmpdir(), 'xph-rust-build-'));
		try {
			await mkdir(join(root, 'src'));
			await writeFile(join(root, 'src', 'A.xph'), '<p>a</p>');
			await writeFile(join(root, 'src', 'B.xph'), '<p>b</p>');
			const config = { target: 'rust' as const, root, srcDir: 'src' };
			const first = await build(config);
			expect(first.diagnostics).toEqual([]);
			expect(first.outDir).toBe(join(root, 'src', 'views'));
			expect(existsSync(join(root, 'src', 'views', 'b.rs'))).toBe(true);
			expect(existsSync(join(root, 'src', 'views', 'xph.php'))).toBe(false);
			await rm(join(root, 'src', 'B.xph'));
			await build(config);
			expect(existsSync(join(root, 'src', 'views', 'b.rs'))).toBe(false);
			expect(await readFile(join(root, 'src', 'views', 'mod.rs'), 'utf8')).not.toContain(
				'pub mod b;',
			);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
