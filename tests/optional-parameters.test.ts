import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { build, renderComponent } from '../packages/xph/src/index.js';
import { phpDoc } from '../packages/xph/src/contracts.js';
import type { Contract } from '../packages/xph/src/contracts.js';
import type { Target } from '../packages/xph/src/index.js';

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
	const root = await mkdtemp(join(tmpdir(), 'xph-optional-'));
	roots.push(root);
	for (const [name, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, name)), { recursive: true });
		await writeFile(join(root, name), content);
	}
	return root;
}

/** The same methods in each language, with a default for each optional parameter. */
const languages: Record<
	Target,
	{ available: boolean; block: string; files?: Record<string, string> }
> = {
	js: {
		available: true,
		block: `
  return {
    route: (name, params) => '/' + name + Object.entries(params ?? {}).map(([k, v]) => '/' + k + '=' + v).join(''),
    tag: (text, size = 'm', count = 1, open = true, extra) => [text, size, count, open ? 'open' : 'shut', extra?.label ?? 'none'].join('-'),
  };`,
	},
	php: {
		available: runs('php', '--version'),
		// Not nullable, so that a null for an omitted argument would fail.
		block: `
  return [
    'route' => static fn (string $name, array $params = []): string => '/' . $name . implode('', array_map(fn ($k, $v) => "/$k=$v", array_keys($params), $params)),
    'tag' => static fn (string $text, string $size = 'm', int|float $count = 1, bool $open = true, array $extra = ['label' => 'none']): string => implode('-', [$text, $size, $count, $open ? 'open' : 'shut', $extra['label']]),
  ];`,
	},
	go: {
		available: runs('go', 'version'),
		block: `
  import "fmt"

  return Server{
    Route: func(name string, params *xph.Map[xph.Scalar]) string {
      path := "/" + name
      if params != nil {
        for _, entry := range *params {
          path += fmt.Sprintf("/%s=%v", entry.Key, entry.Value)
        }
      }
      return path
    },
    Tag: func(text string, size *Size, count *float64, open *bool, extra *Extra) string {
      s, n, o, label := "m", 1.0, "open", "none"
      if size != nil {
        s = string(*size)
      }
      if count != nil {
        n = *count
      }
      if open != nil && !*open {
        o = "shut"
      }
      if extra != nil {
        label = extra.Label
      }
      return fmt.Sprintf("%s-%s-%v-%s-%s", text, s, n, o, label)
    },
  }`,
		files: {
			'go.mod': `module app\n\ngo 1.24\n\nrequire github.com/sijad/xph/packages/xph-go v0.0.0\n\nreplace github.com/sijad/xph/packages/xph-go => ${JSON.stringify(resolve('packages/xph-go'))}\n`,
		},
	},
	rust: {
		available: runs('cargo', '--version'),
		block: `
  Server {
    route: |name: &str, params: Option<&::xph::IndexMap<String, ::xph::Scalar>>| {
      let params = params.into_iter().flatten().map(|(k, v)| match v {
        ::xph::Scalar::Str(v) => format!("/{k}={v}"),
        ::xph::Scalar::Num(v) => format!("/{k}={v}"),
        ::xph::Scalar::Bool(v) => format!("/{k}={v}"),
      }).collect::<String>();
      format!("/{name}{params}")
    },
    tag: |text: &str, size: Option<types::Size>, count: Option<f64>, open: Option<bool>, extra: Option<&types::Extra>| {
      let size = size.as_ref().map_or("m", |size| size.as_str());
      let open = if open.unwrap_or(true) { "open" } else { "shut" };
      format!("{text}-{size}-{}-{open}-{}", count.unwrap_or(1.0), extra.map_or("none", |extra| extra.label.as_str()))
    },
  }`,
		files: {
			'Cargo.toml': `[package]\nname = "app"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(resolve('packages/xph-rust'))} }\n`,
			'src/lib.rs': '',
		},
	},
};

const types = `export type Size = 's' | 'm';
export interface Extra { label: string }
export interface Server {
  route(name: string, params?: Record<string, string | number>): string;
  tag(text: string, size?: Size, count?: number, open?: boolean, extra?: Extra): string;
}
`;
const script = (code: string) => `<script is:server>\n${code}\n</script>\n`;
const calls = (object: string) =>
	[
		`route('home')`,
		`route('post', { id: 1 })`,
		`tag('a')`,
		`tag(props.name, 's')`,
		`tag('a', 's', 2, false)`,
		`tag('a', 'm', 3, true, { label: 'x' })`,
	]
		.map((call) => `<li title={${object}${call}}>{${object}${call}}</li>`)
		.join('');
const props = 'export interface Props { name: string }\n';
const html = [
	'/home',
	'/post/id=1',
	'a-m-1-open-none',
	'n-s-1-open-none',
	'a-s-2-shut-none',
	'a-m-3-open-x',
]
	.map((text) => `<li title="${text}">${text}</li>`)
	.join('');

describe.each(Object.keys(languages) as Target[])('optional parameters in %s', (target) => {
	const { available, block, files } = languages[target];
	let root: string;
	beforeAll(async () => {
		root = await project({
			...files,
			'components/types.ts': types,
			'components/Own.xph': `---\n${types}${props}---\n${script(block)}${calls('server.')}`,
			'components/Imported.xph': `---\nimport type { Server as Methods } from './types';\nexport type Server = Methods;\n${props}---\n${script(block)}${calls('server.')}`,
			'components/Links.server.xph': `---\n${types}---\n${script(block)}`,
			'components/Shared.xph': `---\nimport Links from './Links.server.xph';\n${props}---\n<Links>{({ route, tag }) => <>${calls('')}</>}</Links><Links>{(links) => <>${calls('links.')}</>}</Links>`,
		});
	});

	it.runIf(available)('uses the defaults of omitted arguments', { timeout: 300_000 }, async () => {
		const config = { root, target, srcDir: 'components' };
		for (const [name, expected] of [
			['Own', html],
			['Imported', html],
			['Shared', html + html],
		]) {
			const result = await renderComponent(config, name, { props: { name: 'n' } });
			expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			expect(result.html?.trim()).toBe(expected);
		}
	});
});

it.runIf(languages.php.available)('passes missing arguments as null to PHP', async () => {
	const root = await project({
		'components/Page.xph': `---
export interface Props { s?: string; on: boolean; names: Record<string, string>; list: string[] }
export interface Server { t(a: string, size?: string, n?: number | null): string }
---
${script(`  return ['t' => static fn (string $a, ?string $size = 'm', $n = 1): string => $a . '-' . json_encode($size) . '-' . json_encode($n)];`)}${[
			`'a'`,
			`'a', props.s`,
			`'a', undefined, 2`,
			`'a', 's', undefined`,
			`'a', props.on ? props.s : 'x'`,
			`'a', props.names.none`,
			`'a', props.names['none']`,
			`'a', props.list[3]`,
			`'a', props.s ?? 'd'`,
		]
			.map((args) => `<li>{server.t(${args})}</li>`)
			.join('')}`,
	});
	const config = { root, target: 'php' as const, srcDir: 'components' };
	const result = await renderComponent(config, 'Page', {
		props: { on: true, names: { a: 'b' }, list: [] },
	});
	expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
	expect(result.html?.trim().replaceAll('&quot;', '"').replaceAll('&#34;', '"')).toBe(
		[
			'a-"m"-1',
			'a-null-1',
			'a-null-2',
			'a-"s"-null',
			'a-null-1',
			'a-null-1',
			'a-null-1',
			'a-null-1',
			'a-"d"-1',
		]
			.map((text) => `<li>${text}</li>`)
			.join(''),
	);
});

it('declares that optional PHP parameters can be null', () => {
	const type = (type: Contract) =>
		phpDoc({
			kind: 'function',
			parameters: [{ name: 'a', type, optional: true }],
			returns: { kind: 'string' },
		});
	expect(type({ kind: 'string' })).toBe('\\Closure(string|null=): string');
	expect(type({ kind: 'union', types: [{ kind: 'string' }, { kind: 'null' }] })).toBe(
		'\\Closure(string|null=): string',
	);
});

it.each([
	['route()', 'Expected 1-2 arguments, but got 0.'],
	['route("a", {}, 1)', 'Expected 1-2 arguments, but got 3.'],
	['route("a", 1)', "Argument of type 'number' is not assignable to parameter of type"],
	['tag("a", "l")', `Argument of type '"l"' is not assignable to parameter of type`],
])('type checks %s on every target', async (call, message) => {
	for (const target of Object.keys(languages) as Target[]) {
		const root = await project({
			'src/Page.xph': `---\n${types}---\n${script(languages[target].block)}{server.${call}}`,
		});
		const { diagnostics } = await build({ root, target }, { write: false, check: false });
		expect(diagnostics.map((d) => d.message)).toEqual([expect.stringContaining(message)]);
	}
});
