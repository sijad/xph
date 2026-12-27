import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build, compile } from './fixtures/php.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { linkGo } from '../packages/xph/src/index.js';
import { componentName } from '../packages/xph/src/go/types.js';
import { cases, islandFiles, renderers, servers, shared, svg } from './fixtures/parity.js';

const runtime = resolve('packages/xph-go');
const hasGo = spawnSync('go', ['version']).status === 0;
const goEnv = {
	...process.env,
	GOWORK: 'off',
	GOTOOLCHAIN: 'local',
	GOFLAGS: '-mod=mod',
	CGO_ENABLED: '0',
};
const go = (cwd: string, args: string[]) =>
	spawnSync('go', args, { cwd, encoding: 'utf8', env: goEnv });

/**
 * The test app: renders each case by id. Props come from JSON through the generated
 * UnmarshalJSON methods, as an integration would decode them.
 */
const MAIN = (ids: string[]) => `package main

import (
	"encoding/json"
	"io"
	"os"

	"app/views"

	xph "github.com/sijad/xph/packages/xph-go"
)

func render[P any](component xph.Component[P], raw json.RawMessage) map[string]string {
	var props P
	if err := json.Unmarshal(raw, &props); err != nil {
		return map[string]string{"invalid": err.Error()}
	}
	html, err := component.Render(props)
	if err != nil {
		return map[string]string{"error": err.Error()}
	}
	return map[string]string{"ok": string(html)}
}

func main() {
	input, _ := io.ReadAll(os.Stdin)
	var cases [][2]json.RawMessage
	if err := json.Unmarshal(input, &cases); err != nil {
		panic(err)
	}
	results := []map[string]string{}
	for _, c := range cases {
		var id string
		_ = json.Unmarshal(c[0], &id)
		switch id {
${ids.map((id) => `		case ${JSON.stringify(id)}:\n			results = append(results, render(views.${componentName(id)}, c[1]))`).join('\n')}
		default:
			panic("unknown component " + id)
		}
	}
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode(results)
}
`;

type Rendered = { ok?: string; error?: string; invalid?: string };

async function project(target: 'php' | 'go', root: string) {
	await mkdir(join(root, 'src'), { recursive: true });
	for (const [name, source] of Object.entries(shared))
		await writeFile(join(root, 'src', name), source.replace('{{SERVER}}', servers[target]));
	for (const [name, source] of Object.entries({ ...islandFiles, 'logo.svg': svg }))
		await writeFile(join(root, 'src', name), source);
	return build(
		target === 'go'
			? {
					target,
					root,
					srcDir: 'src',
					outDir: 'app/views',
					assetBase: '/assets/',
					renderers,
				}
			: { root, srcDir: 'src', outDir: 'dist', assetBase: '/assets/', renderers },
	);
}

/** A Go module for the app, using the runtime from this checkout. */
async function goModule(app: string) {
	await writeFile(
		join(app, 'go.mod'),
		`module app\n\ngo 1.24\n\nrequire github.com/sijad/xph/packages/xph-go v0.0.0\n\nreplace github.com/sijad/xph/packages/xph-go => ${JSON.stringify(runtime)}\n`,
	);
}

const run = (binary: string, input: unknown): Rendered[] =>
	JSON.parse(execFileSync(binary, { input: JSON.stringify(input), encoding: 'utf8' }));

describe.skipIf(!hasGo)('Go target parity with PHP', () => {
	let root: string;
	let php: { ok?: string; error?: string }[];
	let rendered: Rendered[];
	let binary: string;
	let app: string;
	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'xph-go-'));
		const phpBuild = await project('php', join(root, 'php'));
		expect(phpBuild.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		const goBuild = await project('go', join(root, 'go'));
		expect(goBuild.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
		app = join(root, 'go', 'app');
		await goModule(app);
		await writeFile(
			join(app, 'main.go'),
			MAIN(Object.keys(shared).map((file) => file.replace(/\.xph$/, ''))),
		);
		binary = join(app, 'parity');
		const compiled = go(app, ['build', '-o', binary, '.']);
		expect(compiled.stderr).toBe('');
		expect(compiled.status).toBe(0);
		rendered = run(binary, cases);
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

	it('passes go vet', () => {
		const vetted = go(app, ['vet', './...']);
		expect(vetted.stderr).toBe('');
		expect(vetted.status).toBe(0);
	}, 300_000);

	it('renders the cases on both targets', () => {
		if (process.env.XPH_DUMP) console.log(JSON.stringify({ php, go: rendered }, null, 1));
		expect(rendered).toHaveLength(cases.length);
		// The three unsafe Attrs cases and two unsafe Animated cases fail on both targets.
		expect(php.filter((result) => result.ok !== undefined)).toHaveLength(cases.length - 5);
	});

	it.each(cases.map((c, i) => [i, c[0]] as const))('renders case %i (%s) like PHP', (i) => {
		// Outside debug mode both targets hide the original message.
		if (php[i].error !== undefined) expect(rendered[i].error).toBe(php[i].error);
		else {
			expect(rendered[i].error).toBeUndefined();
			expect(rendered[i].invalid).toBeUndefined();
			expect(rendered[i].ok).toBe(php[i].ok);
		}
	});

	it('lets the app reject JSON outside the generated props types', () => {
		const [result] = run(binary, [['Server', { name: 1 }]]);
		expect(result.invalid).toMatch(/^invalid type: integer `1`, expected a string/);
		const [missing] = run(binary, [['Server', { n: 1 }]]);
		expect(missing.invalid).toBe('missing field `name`');
	});

	it('generates props that reject an unknown union tag, which PHP renders leniently', () => {
		const props = {
			blocks: [{ kind: 'video' }],
			meta: { title: 'T' },
			value: '',
			pick: 'x',
			shapes: [],
		};
		const [result] = run(binary, [['Unions', props]]);
		expect(result.invalid).toBe('unknown variant `video`, expected `image` or `text`');
	});

	it('generates typed props, string types and server structs', async () => {
		const views = join(app, 'views');
		const exprs = await readFile(join(views, 'exprs.xph.go'), 'utf8');
		expect(exprs).toContain('package views');
		expect(exprs).toContain('\tVariant ExprsVariant `json:"variant"`');
		expect(exprs).toContain('\tScores xph.Map[float64] `json:"scores"`');
		expect(exprs).toContain('\tUser *ExprsUser `json:"user,omitempty"`');
		const server = await readFile(join(views, 'server.xph.go'), 'utf8');
		expect(server).toContain('\tDouble func(float64) float64\n');
		expect(server).toContain('\t"strings"\n');
		expect(server).toMatch(/^\/\/line \.\.\/\.\.\/src\/Server\.xph:\d+:\d+$/m);
		const types = await readFile(join(views, 'types.xph.go'), 'utf8');
		expect(types).toContain('type ExprsVariant string');
		expect(types).toContain('\tExprsVariantPrimary ExprsVariant = "primary"');
		expect(types).toContain(
			'type ImageOrText struct {\n\tImage *Image `xph:"image"`\n\tText *Text `xph:"text"`\n}',
		);
		expect(types).toContain('func (ImageOrText) XphUnion() string { return "kind" }');
		const manifest = await readFile(join(views, 'manifest.xph.go'), 'utf8');
		expect(manifest).toContain('var Manifest = &xph.Manifest{');
		expect(manifest).toContain('//go:embed all:assets');
	});

	it('reports compiler errors in a server block at the component', async () => {
		const file = join(app, 'views', 'server.xph.go');
		const original = await readFile(file, 'utf8');
		try {
			await writeFile(file, original.replace('strings.ToUpper(props.Name)', '1'));
			const checked = go(app, ['build', '-o', join(root, 'broken'), '.']);
			expect(checked.status).not.toBe(0);
			expect(checked.stderr).toMatch(/src\/Server\.xph:\d+:\d+: cannot use 1/);
		} finally {
			await writeFile(file, original);
		}
	}, 300_000);
});

describe('Go target compilation', () => {
	const goCompile = (source: string, options = {}) =>
		compile(source, { filename: 'Card.xph', target: 'go', ...options });

	it('emits no PHP and a file per component', async () => {
		const result = await goCompile(
			'---\nexport interface Props { title: string; size?: number }\n---\n<h1 class="t">{props.title}</h1>',
		);
		expect(result.diagnostics).toEqual([]);
		expect(result.php).toBeUndefined();
		const code = linkGo([{ id: 'Card', result }]).get('card.xph.go')!;
		expect(code).toContain('type CardProps struct {');
		expect(code).toContain('\tSize *float64 `json:"size,omitempty"`');
		expect(code).toContain('out.Raw("<h1 class=\\"t\\">")');
		expect(code).toContain('out.TextString(props.Title)');
		expect(code).toContain(
			'var Card = xph.Component[CardProps]{ID: "Card", RenderInto: renderCard}',
		);
	});

	it('names fields in PascalCase and keeps JSON names', async () => {
		const result = await goCompile(
			'---\nexport interface Props { pageTitle: string; type: string; id: string; "aria-label"?: string }\n---\n<p title={props.type} id={props.id} aria-label={props["aria-label"]}>{props.pageTitle}</p>',
		);
		expect(result.diagnostics).toEqual([]);
		const code = result.go!.code;
		expect(code).toContain('\tPageTitle string `json:"pageTitle"`');
		expect(code).toContain('\tType string `json:"type"`');
		expect(code).toContain('\tID string `json:"id"`');
		expect(code).toContain('\tAriaLabel *string `json:"aria-label,omitempty"`');
	});

	it('checks child props against the generated struct', async () => {
		const child = await goCompile(
			'---\nexport interface Props { count: number; label?: string }\n---\n<b>{props.count}</b>',
			{ filename: 'Child.xph', scopeId: 'Child' },
		);
		const parent = await goCompile(
			'---\nimport Child from "./Child.xph";\n---\n<Child count={2} label="x" />',
			{
				filename: 'Parent.xph',
				scopeId: 'Parent',
				components: { Child: { id: 'Child', props: child.props } },
			},
		);
		expect(parent.diagnostics).toEqual([]);
		const files = linkGo([
			{ id: 'Child', result: child },
			{ id: 'Parent', result: parent },
		]);
		expect(files.get('parent.xph.go')).toContain(
			'renderChild(out, &ChildProps{Count: float64(2.0), Label: xph.Ptr[string]("x")}, nil)',
		);
		const wrong = await goCompile(
			'---\nimport Child from "./Child.xph";\n---\n<Child count="2" />',
			{
				filename: 'Parent.xph',
				components: { Child: { id: 'Child', props: child.props } },
			},
		);
		expect(wrong.diagnostics.map((d) => d.source)).toContain('typescript');
	});

	it('requires a server block for a Server contract', async () => {
		const result = await goCompile(
			'---\nexport interface Server { x: string }\n---\n<p>{server.x}</p>',
		);
		expect(result.diagnostics.map((d) => d.message)).toContainEqual(
			expect.stringContaining('A Server contract requires a <script is:server> block'),
		);
	});

	it('scans Go strings, raw strings and comments in server blocks', async () => {
		const result = await goCompile(
			'---\nexport interface Server { x: string }\n---\n<script is:server>\nimport (\n\t"fmt"\n)\n// </script>\n/* </script> */\nc := \'"\'\nr := `</script>`\nreturn Server{X: fmt.Sprint(c, r, "</script>")}\n</script>\n<p>{server.x}</p>',
		);
		expect(result.diagnostics).toEqual([]);
		expect(result.go!.code).toContain('\t"fmt"\n');
		expect(result.go!.code).toContain('return Server{X: fmt.Sprint(c, r, "</script>")}');
		expect(result.go!.code).not.toMatch(/^import \(\n\t"fmt"\n\)\n\/\/ <\/script>/m);
	});

	it('links shared types and components under unique names', async () => {
		const a = await goCompile(
			'---\ninterface Item { name: string }\nexport interface Props { items: Item[] }\n---\n<p />',
			{ filename: 'A.xph', scopeId: 'ui/Item' },
		);
		const b = await goCompile(
			'---\ninterface Item { id: number }\nexport interface Props { item: Item }\n---\n<p />',
			{ filename: 'B.xph', scopeId: 'forms/Item' },
		);
		const files = linkGo([
			{ id: 'ui/Item', result: a },
			{ id: 'forms/Item', result: b },
		]);
		// Components that share a file name are named by path; types avoid component names.
		expect(files.get('ui_item.xph.go')).toContain('type UIItemProps struct {');
		expect(files.get('forms_item.xph.go')).toContain('var FormsItem = ');
		expect(files.get('types.xph.go')).toContain('type Item struct {\n\tID float64 `json:"id"`');
		expect(files.get('types.xph.go')).toContain('type Item2 struct {\n\tName string `json:"name"`');
		expect([...files.keys()].sort()).toEqual([
			'forms_item.xph.go',
			'manifest.xph.go',
			'types.xph.go',
			'ui_item.xph.go',
		]);
	});

	it('builds a package and removes stale files', async () => {
		const root = await mkdtemp(join(tmpdir(), 'xph-go-build-'));
		try {
			await mkdir(join(root, 'src'));
			await writeFile(join(root, 'src', 'A.xph'), '<p>a</p>');
			await writeFile(join(root, 'src', 'B.xph'), '<p>b</p>');
			await mkdir(join(root, 'views'));
			await writeFile(join(root, 'views', 'doc.go'), 'package views\n');
			const config = { target: 'go' as const, root, srcDir: 'src' };
			const first = await build(config);
			expect(first.diagnostics).toEqual([]);
			expect(first.outDir).toBe(join(root, 'views'));
			expect(existsSync(join(root, 'views', 'b.xph.go'))).toBe(true);
			await rm(join(root, 'src', 'B.xph'));
			await build(config);
			expect(existsSync(join(root, 'views', 'b.xph.go'))).toBe(false);
			// Files xph did not generate stay.
			expect(existsSync(join(root, 'views', 'doc.go'))).toBe(true);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

describe.skipIf(!hasGo)('Go target names and folding', () => {
	it('builds components whose names Go would drop, clash or not compile', async () => {
		const root = await mkdtemp(join(tmpdir(), 'xph-go-names-'));
		try {
			const sources: Record<string, string> = {
				// Constant left operands fold the branch without leaving an unused local.
				'Folded.xph':
					'---\nconst SHOW = true;\n---\n{true && <p>a</p>}{SHOW && <b>b</b>}{false || <i>c</i>}',
				// The whole server value converts with its JSON names.
				'Game.xph':
					'---\nexport interface Server { pageTitle: string; "data-x": string; note?: string }\n---\n<script is:server>\nreturn Server{PageTitle: "T", DataX: "y"}\n</script>\n<a {...server}>x</a>',
				// Server blocks receive the context, also in slots, and may declare or import their own.
				'Ctx.xph':
					'---\nexport interface Server { user: string }\n---\n<script is:server>\nreturn Server{User: ctx.Value("user").(string)}\n</script>\n{server.user}',
				'OwnCtx.xph':
					'---\nexport interface Server { user: string }\n---\n<script is:server>\nimport "context"\n\nctx := context.WithValue(ctx, "user", "own")\nreturn Server{User: ctx.Value("user").(string)}\n</script>\n{server.user}',
				'Box.xph': '<p title={xph.slots.render("default")}><slot /></p>',
				'Contexts.xph':
					'---\nimport Box from "./Box.xph";\nimport Ctx from "./Ctx.xph";\nimport OwnCtx from "./OwnCtx.xph";\n---\n<Box><Ctx /> <OwnCtx /></Box>',
				'GameServer.xph': '<p>gs</p>',
				'CardProps.xph': '<p>cp</p>',
				'Card.xph': '<p>c</p>',
				'icons/Windows.xph': '<p>w</p>',
				'_partials/Nav.xph': '<p>n</p>',
			};
			for (const [file, source] of Object.entries(sources)) {
				await mkdir(join(root, 'src', file, '..'), { recursive: true });
				await writeFile(join(root, 'src', file), source);
			}
			const result = await build({ target: 'go', root, srcDir: 'src', outDir: 'app/go' });
			expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			const out = join(root, 'app', 'go');
			const files = (await readdir(out)).filter((f) => f.endsWith('.go'));
			expect(files).toContain('icons_windows_.xph.go');
			expect(files).toContain('x_partials_nav.xph.go');
			const folded = await readFile(join(out, 'folded.xph.go'), 'utf8');
			expect(folded).toMatch(/^package goviews$/m);
			expect(folded).not.toContain('__xph_logical_');
			const app = join(root, 'app');
			await goModule(app);
			await writeFile(
				join(app, 'main.go'),
				`package main

import (
	"context"
	"fmt"

	views "app/go"

	xph "github.com/sijad/xph/packages/xph-go"
)

func main() {
	show := func(html xph.HTML, err error) {
		if err != nil {
			panic(err)
		}
		fmt.Println(html)
	}
	show(views.Folded.Render(views.FoldedProps{}))
	show(views.Game.Render(views.GameProps{}))
	show(views.GameServer2.Render(views.GameServer2Props{}))
	show(views.CardProps2.Render(views.CardProps2Props{}))
	show(views.Windows.Render(views.WindowsProps{}))
	show(views.Nav.Render(views.NavProps{}))
	show(views.Contexts.RenderContext(context.WithValue(context.Background(), "user", "jo"), views.ContextsProps{}))
}
`,
			);
			const ran = go(app, ['run', '.']);
			expect(ran.stderr).toBe('');
			expect(ran.stdout.trim().split('\n')).toEqual([
				'<p>a</p><b>b</b><i>c</i>',
				'<a pageTitle="T" data-x="y">x</a>',
				'<p>gs</p>',
				'<p>cp</p>',
				'<p>w</p>',
				'<p>n</p>',
				'<p title="jo own">jo own</p>',
			]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}, 120_000);
});
