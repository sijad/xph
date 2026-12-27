import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build, compile } from './fixtures/php.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { linkRust } from '../packages/xph/src/index.js';
import { endsInValue } from '../packages/xph/src/rust/emit.js';
import { componentStruct, moduleName } from '../packages/xph/src/rust/types.js';
import { cases, islandFiles, renderers, servers, shared, svg } from './fixtures/parity.js';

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

/**
 * The test app: renders each case by id. xph has no JSON entry point, so the app turns JSON
 * into each component's typed `Props` itself, as an integration would: through `xph::Data`
 * (the `serde` feature of xph), or with `rust: { serde: true }`, through the serde derives,
 * also checking that both paths serialize props the same way.
 */
const MAIN = (ids: string[], serde: boolean) => `use std::io::Read;

mod views;

use serde_json::{Value, json};

/// Numbers as floats: serde writes an f64 field as \`1.0\` where Data writes \`1\`, the same number.
#[allow(dead_code)]
fn numbers(value: Value) -> Value {
    match value {
        Value::Number(n) => json!(n.as_f64()),
        Value::Array(items) => Value::Array(items.into_iter().map(numbers).collect()),
        Value::Object(map) => Value::Object(map.into_iter().map(|(k, v)| (k, numbers(v))).collect()),
        other => other,
    }
}

fn render(id: &str, props: Value) -> Value {
    let result = match id {
${ids
	.map((id) => {
		const path = `views::${moduleName(id)}`;
		const props = serde
			? `serde_json::from_value::<${path}::Props>(props).map_err(|e| e.to_string())`
			: `serde_json::from_value::<xph::Data>(props).map_err(|e| e.to_string()).and_then(|data| <${path}::Props as xph::FromData>::from_data(data).map_err(|e| e.to_string()))`;
		const same = serde
			? `if numbers(serde_json::to_value(&props).unwrap()) != numbers(serde_json::to_value(xph::ToData::to_data(&props)).unwrap()) { return json!({ "mismatch": serde_json::to_value(&props).unwrap() }); }\n                `
			: '';
		return `        ${JSON.stringify(id)} => match ${props} {
            Ok(props) => {
                ${same}xph::block_on(<${path}::${componentStruct(id)} as xph::Component>::render(&props))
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
	for (const [name, source] of Object.entries({ ...islandFiles, 'logo.svg': svg }))
		await writeFile(join(root, 'src', name), source);
	return build(
		target === 'rust'
			? {
					target,
					root,
					srcDir: 'src',
					outDir: 'app/src/views',
					assetBase: '/assets/',
					renderers,
					rust: { serde },
				}
			: { root, srcDir: 'src', outDir: 'dist', assetBase: '/assets/', renderers },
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
		// The three unsafe Attrs cases and two unsafe Animated cases fail on both targets.
		expect(php.filter((result) => result.ok !== undefined)).toHaveLength(cases.length - 5);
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
		expect(server).toContain(
			'pub struct Server<DoubleFn, LabelFn>\nwhere\n\tDoubleFn: Fn(f64) -> f64,',
		);
		expect(server).toContain('pub double: DoubleFn,');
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
		expect(result.php).toBeUndefined();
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
			'let __xph_props = super::child::Props { count: 2.0_f64, label: Some(String::from("x")) };',
		);
		expect(parent.rust!.code).toContain(
			'super::child::render_into(&__xph_props, &__xph_slots, out).await?;',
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
		expect(union.variants!.map((v) => [v.ident, v.json])).toEqual([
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
		expect(def.variants!.map((v) => v.ident)).toEqual(['Object', 'List']);
	});

	it('requires a server block for a Server contract', async () => {
		const result = await rust('---\nexport interface Server { x: string }\n---\n<p>{server.x}</p>');
		expect(result.diagnostics.map((d) => d.message)).toContainEqual(
			expect.stringContaining('A Server contract requires a <script is:server> block'),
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

describe.skipIf(!hasCargo)('Rust server values', () => {
	it('converts the whole server value to data', async () => {
		const root = await mkdtemp(join(tmpdir(), 'xph-rust-server-'));
		try {
			await mkdir(join(root, 'src'));
			await writeFile(
				join(root, 'src', 'Card.xph'),
				'---\nexport interface Props { pageTitle: string; "data-x": string; note?: string }\n---\n<b {...props}>{props.pageTitle}</b>',
			);
			await writeFile(
				join(root, 'src', 'Game.xph'),
				'---\nimport Card from "./Card.xph";\nexport interface Server { pageTitle: string; "data-x": string; note?: string; count: number }\n---\n<script is:server>\nServer { page_title: "T".into(), data_x: "y".into(), note: None, count: 1000000.0 }\n</script>\n<a {...server}>x</a><Card {...server} />',
			);
			const built = await build({ target: 'rust', root, srcDir: 'src', outDir: 'app/src/views' });
			expect(built.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			const app = join(root, 'app');
			await writeFile(
				join(app, 'Cargo.toml'),
				`[package]\nname = "xph-server-data"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(runtime)} }\n`,
			);
			await writeFile(
				join(app, 'src', 'main.rs'),
				'mod views;\n\nfn main() {\n    use xph::Component;\n    print!("{}", xph::block_on(views::game::Game::render(&views::game::Props {})).unwrap());\n}\n',
			);
			const ran = cargo(app, ['run', '--quiet']);
			expect(ran.stderr).toBe('');
			expect(ran.stdout).toBe(
				'<a pageTitle="T" data-x="y" count="1000000">x</a><b pageTitle="T" data-x="y">T</b>',
			);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}, 600_000);

	it('passes method arguments by reference', async () => {
		const root = await mkdtemp(join(tmpdir(), 'xph-rust-methods-'));
		try {
			await mkdir(join(root, 'src'));
			await writeFile(
				join(root, 'src', 'Box.xph'),
				'---\nexport interface Props { title: string }\n---\n<b title={props.title}><slot /></b>',
			);
			await writeFile(
				join(root, 'src', 'Page.xph'),
				`---
import Box from "./Box.xph";
export interface Post { title: string; tags: string[]; note: string | null }
export type Size = 'small' | 'large';
export interface Props {
	posts: Post[]; first: Post | null; size: Size; on: boolean; n: number; id: string | number;
	names: Record<string, string>; at: Date; more: string[] | null; maybe: number | null;
}
export interface Server {
	text(value: string): string;
	note(value: string | null): string;
	post(value: Post): string;
	maybePost(value: Post | null): string;
	list(values: string[]): string;
	maybeList(values: string[] | null): string;
	names(values: Record<string, string>): string;
	id(value: string | number): string;
	copied(size: Size, on: boolean, n: number, at: Date, maybe: number | null): string;
}
const site = { name: 'Site', words: ['x', 'y'] };
---
<script is:server>
  let prefix = &props.id;
  Server {
    text: |value| format!("{value}."),
    note: |value: Option<&str>| value.unwrap_or("none").to_owned(),
    post: |value: &types::Post| format!("{}/{}", value.title, value.tags.len()),
    maybe_post: |value: Option<&types::Post>| value.map_or("none".into(), |post| post.title.clone()),
    list: |values: &[String]| values.join("+"),
    maybe_list: |values: Option<&[String]>| values.map_or("none".into(), |values| values.join("+")),
    names: |values| values.values().cloned().collect::<Vec<_>>().join("+"),
    id: move |value| format!("{}{}", xph::string(value), xph::string(prefix)),
    copied: |size: types::Size, on: bool, n: f64, at: xph::Date, maybe: Option<f64>| format!("{size} {on} {n} {at} {maybe:?}"),
  }
</script>
{props.posts.map((post) => <Box title={server.text(post.title)}>{server.post(post)} {server.note(post.note)} {server.list(post.tags)} {server.maybePost(post)}</Box>)}
<p>{server.text('a')} {server.text(\`b\${props.n}\`)} {server.text(props.size)} {server.text(props.on ? props.posts[0].title : 'c')} {server.text(props.on ? \`d\${props.n}\` : props.size)} {server.text(props.first?.title ?? 'e')} {server.text(site.name)}</p>
<p>{server.note(null)} {server.note('f')} {server.note(\`g\${props.n}\`)} {server.note(props.on ? null : 'h')} {server.note(props.first?.note ?? null)}</p>
<p>{props.first && server.post(props.first)} {server.post({ title: 'i', tags: [], note: null })} {server.maybePost(props.first)} {server.maybePost(null)}</p>
<p>{server.list(['j', props.size])} {server.list(site.words)} {server.maybeList(props.more)} {server.maybeList(['k'])} {server.names(props.names)}</p>
<p>{server.id(props.id)} {server.id(1)} {server.id('l')} {server.copied(props.size, props.on, props.n, props.at, props.maybe)}</p>
`,
			);
			const built = await build({ target: 'rust', root, srcDir: 'src', outDir: 'app/src/views' });
			expect(built.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			const page = await readFile(join(root, 'app/src/views/page.rs'), 'utf8');
			expect(page).toMatch(/PostFn: Fn\(&super::types::\w+\) -> String,/);
			expect(page).toContain('NoteFn: Fn(Option<&str>) -> String,');
			// Stored values are borrowed as they are.
			expect(page).toMatch(/\(server\.post\)\(&\(\*\w+\)\)/);
			expect(page).toMatch(/\(server\.text\)\(\(\*\w+\)\.title\.as_str\(\)\)/);
			const app = join(root, 'app');
			await writeFile(
				join(app, 'Cargo.toml'),
				`[package]\nname = "xph-methods"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(runtime)} }\n`,
			);
			await writeFile(
				join(app, 'src', 'main.rs'),
				`mod views;
use views::{page, types};

fn send<F: std::future::Future + Send>(future: F) -> F {
    future
}

fn main() {
    let post = types::Post { title: "T".into(), tags: vec!["a".into(), "b".into()], note: Some("N".into()) };
    let props = page::Props {
        posts: vec![post.clone()],
        first: Some(post),
        size: types::Size::Large,
        on: true,
        n: 2.0,
        id: xph::Scalar::from("id"),
        names: [("k".to_string(), "v".to_string())].into_iter().collect(),
        at: xph::Date::from_millis(0),
        more: None,
        maybe: Some(3.0),
    };
    print!("{}", xph::block_on(send(page::render(&props))).unwrap());
}
`,
			);
			const ran = cargo(app, ['run', '--quiet']);
			expect(ran.stderr).toBe('');
			expect(ran.stdout.replace(/>\s+</g, '><').trim()).toBe(
				'<b title="T.">T/2 N a+b T</b>' +
					'<p>a. b2. large. T. d2. T. Site.</p>' +
					'<p>none f g2 none N</p>' +
					'<p>T/2 i/0 T none</p>' +
					'<p>j+large x+y none k v</p>' +
					'<p>idid 1id lid large true 2 1970-01-01T00:00:00.000Z Some(3.0)</p>',
			);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}, 600_000);
});

describe.skipIf(!hasCargo)('Rust async rendering', () => {
	const components: Record<string, string> = {
		// Passes its slot content on to itself, with an argument: slots behind a pointer.
		'Tree.xph':
			"---\nexport interface Props { depth: number }\n---\n<ul>{props.depth > 0 ? <xph.self depth={props.depth - 1}>{(n: number) => <i set:html={xph.slots.render('default', [n + 1])} />}</xph.self> : <b set:html={xph.slots.render('default', [0])} />}</ul>",
		// Passes its default slot on to itself.
		'Nest.xph':
			'---\nexport interface Props { n: number }\n---\n{props.n > 0 ? <xph.self n={props.n - 1}>{props.n}<slot /></xph.self> : <slot />}',
		// Holds a value that is not Send across an await, as Workers bindings are.
		// The ways a block may end: a value, a final return, or a value after early returns.
		'Plain.xph':
			'---\nexport interface Server { n: number }\n---\n<script is:server>\n  let n: f64 = "5".parse()?;\n  Server { n }\n</script>\n<w>{server.n}</w>',
		'Returned.xph':
			'---\nexport interface Server { n: number }\n---\n<script is:server>\n  return Ok(Server { n: 6.0 }); // as a function would\n</script>\n<r>{server.n}</r>',
		'Early.xph':
			'---\nexport interface Props { big: boolean }\nexport interface Server { n: number }\n---\n<script is:server>\n  if props.big {\n    return Ok(Server { n: 100.0 });\n  }\n  if props.big && props.big {\n    return Err("unreachable".into());\n  }\n  Server { n: 7.0 }\n</script>\n<e>{server.n}</e>',
		'Local.xph':
			'---\nexport interface Server { n: number }\n---\n<script is:server>\n  let shared = std::rc::Rc::new(4.0);\n  std::future::ready(()).await;\n  Server { n: *shared }\n</script>\n<s>{server.n}</s>',
		'Card.xph':
			"---\nexport interface Props { title: string }\n---\n<section><h2>{props.title}</h2><slot /><div set:html={xph.slots.render('row', [props.title, 2])} /></section>",
		'Countdown.xph':
			'---\nexport interface Props { count: number }\n---\n<li>{props.count}</li>{props.count > 1 && <xph.self count={props.count - 1} />}',
		// Awaits, calls itself and passes slot content: its future must still be Send.
		'Page.xph':
			'---\nimport Card from "./Card.xph";\nimport Countdown from "./Countdown.xph";\nexport interface Server { label: string; twice(n: number): number }\n---\n<script is:server>\n  let label = std::future::ready(String::from("ready")).await;\n  Server { label, twice: |n| n * 2.0 }\n</script>\n{["a", "b"].map((item) => <Card title={item}><p>{item} {server.label} {server.twice(2)}</p><Fragment slot="row">{(label: string, n: number) => <em>{label} x{n}</em>}</Fragment></Card>)}<ol><Countdown count={2} /></ol>',
		'Recursive.xph':
			'---\nimport Tree from "./Tree.xph";\nimport Nest from "./Nest.xph";\nimport Local from "./Local.xph";\nimport Plain from "./Plain.xph";\nimport Returned from "./Returned.xph";\nimport Early from "./Early.xph";\n---\n<Tree depth={2}>{(n: number) => <u>{n}</u>}</Tree><Nest n={3}>!</Nest><Local /><Plain /><Returned /><Early big={true} /><Early big={false} />',
	};

	it('renders recursion, slot content and futures that are not Send', async () => {
		const root = await mkdtemp(join(tmpdir(), 'xph-rust-async-'));
		try {
			await mkdir(join(root, 'src'));
			for (const [name, source] of Object.entries(components))
				await writeFile(join(root, 'src', name), source);
			const built = await build({ target: 'rust', root, srcDir: 'src', outDir: 'app/src/views' });
			expect(built.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			const tree = await readFile(join(root, 'app/src/views/tree.rs'), 'utf8');
			expect(tree).toContain(
				'Box::pin(render_into(&__xph_props, &::xph::DynSlots::new(&__xph_slots), out)).await?;',
			);
			const page = await readFile(join(root, 'app/src/views/page.rs'), 'utf8');
			expect(page).toContain('super::card::render_into(&__xph_props, &__xph_slots, out).await?;');
			const app = join(root, 'app');
			await writeFile(
				join(app, 'Cargo.toml'),
				`[package]\nname = "xph-async"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(runtime)} }\n`,
			);
			await writeFile(
				join(app, 'src', 'main.rs'),
				[
					'mod views;',
					'',
					'/// Multithreaded servers such as axum need Send futures.',
					'fn send<F: std::future::Future + Send>(future: F) -> F {',
					'    future',
					'}',
					'',
					'fn main() {',
					'    let page = xph::block_on(send(views::page::render(&views::page::Props {}))).unwrap();',
					'    let recursive = xph::block_on(views::recursive::render(&views::recursive::Props {})).unwrap();',
					'    print!("{page}\\n{recursive}");',
					'}',
				].join('\n'),
			);
			const ran = cargo(app, ['run', '--quiet']);
			expect(ran.stderr).toBe('');
			expect(ran.stdout).toBe(
				'<section><h2>a</h2><p>a ready 4</p><div><em>a x2</em></div></section>' +
					'<section><h2>b</h2><p>b ready 4</p><div><em>b x2</em></div></section>' +
					'<ol><li>2</li><li>1</li></ol>\n' +
					'<ul><ul><ul><b><i><i><u>2</u></i></i></b></ul></ul></ul>' +
					'123!<s>4</s><w>5</w><r>6</r><e>100</e><e>7</e>',
			);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}, 600_000);
});

describe('Rust server block endings', () => {
	it('tells a final value from a final statement', () => {
		expect(endsInValue('Server { n: 1.0 }')).toBe(true);
		expect(endsInValue('Ok(Server { url: "http://x".into() }) // done')).toBe(true);
		expect(endsInValue('return Ok(Server { n: 1.0 }); // done\n// more\n/* end */\n')).toBe(false);
		expect(endsInValue('let s = "a // b";')).toBe(false);
		expect(endsInValue('// nothing')).toBe(false);
	});

	it.skipIf(!hasCargo)(
		'rejects a block that ends in Ok(…) with a clear error',
		async () => {
			const root = await mkdtemp(join(tmpdir(), 'xph-rust-ok-'));
			try {
				await mkdir(join(root, 'src'));
				await writeFile(
					join(root, 'src', 'Wrapped.xph'),
					'---\nexport interface Server { n: number }\n---\n<script is:server>\n  Ok(Server { n: 1.0 })\n</script>\n<p>{server.n}</p>',
				);
				const built = await build({ target: 'rust', root, srcDir: 'src', outDir: 'app/src/views' });
				expect(built.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
				const app = join(root, 'app');
				await writeFile(
					join(app, 'Cargo.toml'),
					`[package]\nname = "xph-ok"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(runtime)} }\n`,
				);
				await writeFile(join(app, 'src', 'main.rs'), 'mod views;\n\nfn main() {}\n');
				const checked = cargo(app, ['check', '--quiet']);
				expect(checked.status).not.toBe(0);
				expect(checked.stderr).toContain('end the server block in `Server { … }`, not `Result<');
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		},
		600_000,
	);
});
