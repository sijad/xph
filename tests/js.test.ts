import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { build, compile, createBuilder } from './fixtures/php.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dev } from '../packages/xph-dev/src/index.js';
import { type Config } from '../packages/xph/src/index.js';
import { cases, islandFiles, renderers, servers, shared, svg } from './fixtures/parity.js';

const roots: string[] = [];
afterAll(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

async function project(files: Record<string, string>) {
	const root = await mkdtemp(join(tmpdir(), 'xph-js-'));
	roots.push(root);
	for (const [file, content] of Object.entries({
		'package.json': '{"type":"module"}',
		...files,
	})) {
		await mkdir(dirname(join(root, file)), { recursive: true });
		await writeFile(join(root, file), content);
	}
	return root;
}
const configOf = (root: string): Config => ({ target: 'js', root, srcDir: 'src' });
const errors = (result: { diagnostics: { severity: string; message: string }[] }) =>
	result.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message);

/** Build a project and import its modules. Vitest would otherwise transform them. */
async function load(files: Record<string, string>, config: Partial<Config> = {}) {
	const root = await project(files);
	const result = await build({ ...configOf(root), ...config });
	expect(errors(result)).toEqual([]);
	const load = (path: string) =>
		import(/* @vite-ignore */ pathToFileURL(join(root, 'views', path)).href);
	return { root, result, load };
}
const server = (contract: string, block: string, template: string) =>
	`---\nexport interface Props { name: string }\nexport interface Server ${contract}\n---\n<script is:server>\n${block}\n</script>\n${template}`;

describe('JavaScript target parity with PHP', () => {
	let php: { ok?: string; error?: string }[];
	let js: { ok?: string; error?: string }[];
	beforeAll(async () => {
		const files = (target: 'php' | 'js') => ({
			...Object.fromEntries(
				Object.entries(shared).map(([name, source]) => [
					`src/${name}`,
					source.replace('{{SERVER}}', servers[target]),
				]),
			),
			...Object.fromEntries(Object.entries(islandFiles).map(([k, v]) => [`src/${k}`, v])),
			'src/logo.svg': svg,
		});
		const phpRoot = await project(files('php'));
		expect(errors(await build({ root: phpRoot, srcDir: 'src', renderers }))).toEqual([]);
		const script = `require 'dist/xph.php'; $out = []; foreach (json_decode(stream_get_contents(STDIN), true) as [$id, $props]) { try { $out[] = ['ok' => \\Xph\\render($id, $props)]; } catch (\\Throwable $e) { $out[] = ['error' => $e->getMessage()]; } } echo json_encode($out);`;
		const input = JSON.stringify(cases);
		php = JSON.parse(
			execFileSync('php', ['-r', script], { cwd: phpRoot, input, encoding: 'utf8' }),
		);
		const root = await project({
			...files('js'),
			'main.js': `let input = '';
for await (const chunk of process.stdin) input += chunk;
const out = [];
for (const [id, props] of JSON.parse(input)) {
	const { default: component } = await import('./views/components/' + id + '.js');
	try { out.push({ ok: await component.render(props) }); } catch (e) { out.push({ error: e.message }); }
}
console.log(JSON.stringify(out));`,
		});
		expect(errors(await build({ ...configOf(root), renderers }))).toEqual([]);
		js = JSON.parse(
			execFileSync(process.execPath, ['main.js'], { cwd: root, input, encoding: 'utf8' }),
		);
	}, 60_000);

	it.each(cases.map((c, i) => [i, c[0]] as const))('renders case %i (%s) like PHP', (i) => {
		expect(js[i]).toEqual(php[i]);
		if (['Booleans', 'Json', 'Libraries', 'Maps'].includes(cases[i][0]))
			expect(php[i].error).toBeUndefined();
	});
});

describe('JavaScript server blocks', () => {
	it('awaits, imports modules relative to the component, and uses frontmatter types', async () => {
		const { load: module } = await load({
			'lib/users.ts':
				'export interface User { name: string }\nexport const find = async (name: string): Promise<User> => ({ name });\nexport default 3;',
			'src/ui/Card.xph': `---
import type { User } from '../../lib/users.ts';
export interface Props { name: string }
interface Extra { note: string }
export interface Server { user: User; extra: Extra; greet(name: string): string; sep: string }
---
<script is:server>
	import three, { find, type User as Person } from '../../lib/users.ts'
	import { sep } from 'node:path';
	const user: Person = await find(props.name);
	const other = await import('../../lib/users.ts');
	const extra: Extra = { note: \`\${three}\${other.default}\` };
	return { user, extra, sep, greet: (name) => \`Hi \${name}\` };
</script>
<p>{server.user.name} {server.extra.note} {server.greet(props.name)}</p>`,
		});
		const { default: Card } = await module('components/ui/Card.js');
		expect(Card.id).toBe('ui/Card');
		expect(await Card.render({ name: '<A>' })).toBe('<p>&lt;A&gt; 33 Hi &lt;A&gt;</p>');
	});

	it('accepts plain JavaScript', async () => {
		const { load: module } = await load({
			'src/A.xph': server(
				'{ text: string }',
				"function twice(text) { return text + text; }\nconst parts = [];\nparts.push(twice(props.name));\nreturn { text: parts.join(',') };",
				'{server.text}',
			),
		});
		expect(await (await module('components/A.js')).default.render({ name: 'x' })).toBe('xx');
	});

	const check = async (block: string, contract = '{ loud: string }', files = {}) => {
		const source = server(contract, block, '<b />');
		const root = await project({ 'src/A.xph': source, ...files });
		const { diagnostics } = await build(configOf(root));
		return diagnostics.map((d) => ({
			code: d.code,
			...(d.severity === 'warning' ? { severity: d.severity } : {}),
			message: d.message,
			at: source.slice(d.start, d.end),
		}));
	};
	it('type-checks blocks at their place in the component', async () => {
		expect(await check('return { loud: props.name.length };')).toEqual([
			{ code: 'TS2322', message: "Type 'number' is not assignable to type 'string'.", at: 'loud' },
		]);
		expect(await check('return { loud: props.nme };')).toEqual([
			expect.objectContaining({ code: 'TS2551', at: 'nme' }),
		]);
		expect(await check("import { x } from './missing.ts';\nreturn { loud: x };")).toEqual([
			expect.objectContaining({ code: 'TS2307', at: "'./missing.ts'" }),
		]);
		expect(await check('if (props.name) return { loud: "" };')).toEqual([
			{
				code: 'TS2366',
				message: 'The server block must return `Server` on every path.',
				at: '<script is:server>',
			},
		]);
		expect(await check('return { loud: "" ')).toEqual([
			expect.objectContaining({ code: 'TS1005', message: "'}' expected." }),
		]);
		expect(await check("import { sep } from 'node:path';\nreturn { loud: sep };")).toEqual([
			expect.objectContaining({ code: 'TS2591', severity: 'warning' }),
		]);
		// Frontmatter constants are build-time values, which the block cannot read.
		expect(await check('return { loud: JSON.stringify(server) };')).toEqual([
			expect.objectContaining({ code: 'TS2304', at: 'server' }),
		]);
	});
	it("uses the project's tsconfig.json", async () => {
		const block = 'const id = (text) => text;\nreturn { loud: id(props.name) };';
		expect(await check(block)).toEqual([]);
		expect(
			await check(block, undefined, {
				'tsconfig.json':
					'{"compilerOptions":{"strict":true,"composite":true,"noUnusedLocals":true}}',
			}),
		).toEqual([expect.objectContaining({ code: 'TS7006', at: 'text' })]);
	});
	it("ignores the project's rootDir", async () => {
		const tsconfig = '{"compilerOptions":{"strict":true,"rootDir":"lib","outDir":"dist"}}';
		expect(
			await check('return { loud: props.name };', undefined, { 'tsconfig.json': tsconfig }),
		).toEqual([]);
		expect(await check('return { loud: 1 };', undefined, { 'tsconfig.json': tsconfig })).toEqual([
			expect.objectContaining({ code: 'TS2322' }),
		]);
	});
	it("uses the project's global declarations", async () => {
		const root = await project({
			'src/A.xph': server(
				'{ a: string }',
				"import { b } from 'untyped';\nreturn { a: BUILD + appDb.name + b };",
				'{server.a}',
			),
			'types/build.d.ts': 'declare const BUILD: string;',
			'types/db.d.ts': 'export {};\ndeclare global { var appDb: { name: string } }',
			'types/untyped.d.ts': "declare module 'untyped' { export const b: string; }",
			'types/module.d.ts': 'export const unrelated: string;',
			'tsconfig.json':
				'{"compilerOptions":{"strict":true,"module":"nodenext"},"include":["src","types"]}',
		});
		const rebuild = createBuilder(configOf(root));
		const result = await rebuild();
		expect(errors(result)).toEqual([]);
		const file = join(root, 'types/build.d.ts');
		expect(result.inputs).toContain(file);
		expect(result.inputs).not.toContain(join(root, 'types/module.d.ts'));
		await writeFile(file, 'declare const OTHER: string;');
		expect(errors(await rebuild({ changed: [file] }))).toEqual([
			expect.stringContaining("Cannot find name 'BUILD'"),
		]);
	});
	it('keeps frontmatter types whose imports the tsconfig.json does not allow', async () => {
		const root = await project({
			'src/A.xph':
				"---\nimport type { User } from '../lib/types';\nexport interface Props { user: User }\nexport interface Server { u: User }\n---\n<script is:server>\nconst bad: number = props.user.name;\nreturn { u: { name: bad } };\n</script>\n{server.u.name}",
			// The types may come from further modules.
			'lib/types.ts': "import type { Name } from './name';\nexport interface User { name: Name }",
			'lib/name.ts': 'export type Name = string;',
			'tsconfig.json': '{"compilerOptions":{"strict":true,"module":"nodenext"}}',
		});
		expect(errors(await build(configOf(root)))).toEqual([
			"Type 'string' is not assignable to type 'number'.",
			"Type 'number' is not assignable to type 'string'.",
		]);
	});
	it.each([
		['division after an increment', 'let i = 1;\nconst r = [i++ / 2, `/x/${i}`];'],
		['a regular expression after a condition', 'if (props.name) /[`\'"]/.test(props.name);'],
		['a regular expression after await', 'await /[`]/.test(props.name);'],
		['a closing tag in a string', "const s = '</script>';"],
		['a closing tag in a template literal', 'const s = `${`a`}\n</script>`;'],
		['a closing tag in a substitution', "const s = `${'</script>'}`;"],
		['a closing tag in a regular expression', 'const s = /[</script>]/;'],
		['a closing tag in a line comment', 'const s = 1; // </script>'],
		['a closing tag in a first line comment', '// </script>'],
		['a closing tag in a comment', '/*\n</script> */'],
	])('finds the end of a block with %s', async (_, code) => {
		expect(await check(`${code}\nreturn { loud: props.name };`)).toEqual([]);
	});
	it('ends a block after a string that its line cuts off', async () => {
		const diagnostics = await check("return { loud: 'a };");
		expect(diagnostics[0]).toMatchObject({ code: 'TS1002' });
		expect(diagnostics.map((d) => d.message).join()).not.toContain('server block.');
	});
	const importing = server(
		'{ a: string }',
		"import { a } from '../lib/x.ts';\nreturn { a };",
		'{server.a}',
	);

	it('recovers when a missing module is created', async () => {
		const root = await project({ 'src/A.xph': importing });
		const rebuild = createBuilder(configOf(root));
		const failed = await rebuild();
		expect(errors(failed)[0]).toContain("Cannot find module '../lib/x.ts'");
		const file = join(root, 'lib/x.ts');
		expect(failed.inputs).toContain(file);
		await mkdir(dirname(file));
		await writeFile(file, "export const a = 'x';");
		const fixed = await rebuild({ changed: [file] });
		expect(errors(fixed)).toEqual([]);
		expect(fixed.inputs).toContain(file);
	});

	it.each(['lib/x.ts', 'tsconfig.base.json'])(
		'rebuilds in development when %s is fixed',
		async (fixed) => {
			const missing = fixed === 'lib/x.ts';
			const root = await realpath(
				await project({
					'src/A.xph': missing ? importing : importing.replace('../lib/x.ts', '#x'),
					'lib/y.ts': "export const a = 'y';",
					'tsconfig.json': '{"extends":"./tsconfig.base.json"}',
					'tsconfig.base.json':
						'{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler"}}',
				}),
			);
			const rebuild = createBuilder(configOf(root));
			const results: string[][] = [];
			const development = await dev({
				root,
				paths: [join(root, 'src')],
				logger: { info() {}, warn() {}, error() {}, dim: String, bold: String },
				async build({ changed, watch }) {
					const result = await rebuild({ changed, write: false });
					watch(result.inputs);
					results.push(errors(result));
					if (errors(result).length) throw new Error('failed');
				},
			});
			try {
				await vi.waitFor(() => expect(results.at(-1)).toHaveLength(1), 10_000);
				// Let the watcher settle on the files the build reported.
				await new Promise((done) => setTimeout(done, 1500));
				await writeFile(
					join(root, fixed),
					missing
						? "export const a = 'x';"
						: '{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler","paths":{"#x":["./lib/y.ts"]}}}',
				);
				await vi.waitFor(() => expect(results.at(-1)).toEqual([]), 10_000);
			} finally {
				await development.close();
			}
		},
		30_000,
	);

	it('checks again when an imported module changes', async () => {
		const root = await project({
			'lib/a.ts': 'export const a = "a";',
			'src/A.xph': server(
				'{ a: string }',
				"import { a } from '../lib/a.ts';\nreturn { a };",
				'{server.a}',
			),
		});
		const rebuild = createBuilder(configOf(root));
		const first = await rebuild();
		expect(errors(first)).toEqual([]);
		expect(first.inputs).toContain(join(root, 'lib/a.ts'));
		await writeFile(join(root, 'lib/a.ts'), 'export const a: number = 12345;');
		expect(errors(await rebuild({ changed: [join(root, 'lib/a.ts')] }))).toEqual([
			"Type 'number' is not assignable to type 'string'.",
		]);
	});

	it('requires a block for a Server contract', async () => {
		const result = await compile(
			'---\nexport interface Server { x: string }\n---\n<p>{server.x}</p>',
			{ target: 'js', filename: 'A.xph' },
		);
		expect(errors(result)).toContainEqual(
			expect.stringContaining('A Server contract requires a <script is:server> block'),
		);
		expect(result.php).toBeUndefined();
	});

	it('requires a block for a Server contract with only an index signature', async () => {
		const result = await compile(
			'---\nexport interface Server { [k: string]: string }\n---\n<p>{server.k}</p>',
			{ target: 'js', filename: 'A.xph' },
		);
		expect(errors(result)).toContainEqual(
			expect.stringContaining('A Server contract requires a <script is:server> block'),
		);
	});

	it.each([
		"const a = '</script>';",
		'const a = `</script>${`${"</script>"}`}</script>`;',
		'const a = `${{ b: { c: "`" } }.b.c}</script>`;',
		'// </script>\n/* </script> */',
		'const a = "x".split(/`/), b = 4 / 2; const c = "</script>";',
		'const a = [/[/`]</, /"/].length / 2; // `\n',
		'const f = () => /[\'"`]/; const s = f() / 1 + "</script>";',
	])('finds the end of %j', async (code) => {
		const result = await compile(`<script is:server>\n${code}\n</script>\n<p>after</p>`, {
			target: 'js',
			filename: 'A.xph',
		});
		expect(errors(result)).toEqual([]);
		expect(result.js!.server!.block.code).toBe(`\n${code}\n`);
		expect(result.js!.render).toContain('<p>after</p>');
	});

	it('maps stack traces to the component', async () => {
		const root = await project({
			'src/ui/Bad.xph': server(
				'{ a: string }',
				"import { sep } from 'node:path';\nif (sep) {\n  throw new Error('secret');\n}\nreturn { a: '' };",
				'{server.a}',
			),
			'src/Page.xph': '---\nimport Bad from \'./ui/Bad.xph\';\n---\n<div><Bad name="x" /></div>',
			'main.js': `import Page from './views/components/Page.js';
import { RenderError } from './views/xph.js';
await Page.render().catch((e) => console.log(JSON.stringify([e instanceof RenderError, e.message, e.details(), e.cause.stack])));`,
		});
		expect(errors(await build(configOf(root)))).toEqual([]);
		const { stdout } = spawnSync(process.execPath, ['--enable-source-maps', 'main.js'], {
			cwd: root,
			encoding: 'utf8',
		});
		const [known, message, details, stack] = JSON.parse(stdout);
		expect(known).toBe(true);
		expect(message).toBe('Render failed for component Page.xph');
		expect(details).toBe('secret (in ui/Bad.xph < Page.xph)');
		expect(stack).toMatch(/src\/ui\/Bad\.xph:8:9/);
	});

	it('maps stack traces after imports on several lines', async () => {
		const root = await project({
			'src/Bad.xph':
				"<script is:server>\nimport {\n\tsep, // the separator\n\tjoin as j,\n} from 'node:path'\nimport type {\n\tStats,\n} from 'node:fs';\nif (j(sep)) throw new Error('secret');\n</script>\n<p></p>",
			'main.js':
				"import Bad from './views/components/Bad.js';\nawait Bad.render().catch((e) => console.log(e.cause.stack));",
		});
		expect(errors(await build(configOf(root)))).toEqual([]);
		const { stdout } = spawnSync(process.execPath, ['--enable-source-maps', 'main.js'], {
			cwd: root,
			encoding: 'utf8',
		});
		expect(stdout).toMatch(/src\/Bad\.xph:9:19/);
	});
});

describe('JavaScript target output', () => {
	it('renders slots, async children and markup props', async () => {
		const { load: module } = await load({
			'src/Wait.xph': server(
				'{ text: string }',
				'await new Promise((done) => setTimeout(done, 5));\nreturn { text: props.name };',
				'<i>{server.text}</i>',
			),
			'src/Box.xph':
				'---\nexport interface Props { head: string }\n---\n<div><header set:html={props.head} /><slot /><slot name="foot">none</slot><em set:html={xph.slots.render("row", [1, "b"])} /></div>',
			'src/Page.xph': `---
import Box from './Box.xph';
import Wait from './Wait.xph';
export interface Props { names: string[] }
---
<Box head={<Wait name="head" />}>
{props.names.map((name, i) => <Wait name={\`\${name}\${i}\`} />)}
<Fragment slot="row">{(n: number, text: string) => <b>{n}{text}</b>}</Fragment>
</Box>`,
		});
		const { default: Page } = await module('components/Page.js');
		expect((await Page.render({ names: ['a', 'b'] })).replace(/\s+/g, '')).toBe(
			'<div><header><i>head</i></header><i>a0</i><i>b1</i>none<em><b>1b</b></em></div>',
		);
		const { default: Box } = await module('components/Box.js');
		expect(
			await Box.render(
				{ head: 'h' },
				{ default: '<p>d</p>', foot: async () => 'f', row: (n: number) => `r${n}` },
			),
		).toBe('<div><header>h</header><p>d</p>f<em>r1</em></div>');
	});

	it('awaits only what is asynchronous', async () => {
		const { root, load: module } = await load({
			'src/Leaf.xph':
				'---\nexport interface Props { item: { n: number } }\n---\n<b>{"await"}{props.item.n}</b>',
			'src/Wait.xph': server(
				'{ text: string }',
				'await new Promise((done) => setTimeout(done, 5));\nreturn { text: props.name };',
				'<i>{server.text}</i>',
			),
			'src/Box.xph':
				'---\nexport interface Props { head: string }\n---\n<div><em set:html={props.head} /><slot /></div>',
			'src/Page.xph': `---
import Box from './Box.xph';
import Leaf from './Leaf.xph';
import Wait from './Wait.xph';
export interface Props { items: { n: number }[] }
---
{props.items.map((item) => <Box head={<u>{item.n}</u>}><Leaf item={item} /><Wait name="w" /><Leaf item={item} /></Box>)}`,
		});
		const code = (name: string) => readFile(join(root, 'views/components', name + '.js'), 'utf8');
		expect(await code('Leaf')).not.toContain('async');
		expect(await code('Page')).toContain('(__xph_markup_0(');
		const { default: Page } = await module('components/Page.js');
		const box = (n: number) =>
			`<div><em><u>${n}</u></em><b>await${n}</b><i>w</i><b>await${n}</b></div>`;
		expect(await Page.render({ items: [{ n: 1 }, { n: 2 }] })).toBe(box(1) + box(2));

		// A component that needs no promise still rejects, rather than throwing.
		const { default: Leaf } = await module('components/Leaf.js');
		const rendering = Leaf.render({ item: null });
		expect(rendering).toBeInstanceOf(Promise);
		await expect(rendering).rejects.toMatchObject({ components: ['Leaf'] });
		await expect(Page.render({ items: [{ n: 1 }, { n: {} }] })).rejects.toMatchObject({
			message: 'Render failed for component Page.xph',
			cause: { message: 'Only scalar values can be escaped' },
		});
		const { default: Box } = await module('components/Box.js');
		await expect(
			Box.render({ head: '' }, { default: () => Promise.reject(new Error('late')) }),
		).rejects.toMatchObject({ components: ['Box'], cause: { message: 'late' } });
	});

	it('reads present, missing, inherited and nullish properties', async () => {
		const { load: module } = await load({
			'src/A.xph': `---
export interface Props { item: { name?: string | null; count?: number; constructor?: string; big?: string } }
---
{props.item.name}|{props.item.count}|{props.item.constructor}|{props.item.big}`,
		});
		const { default: A } = await module('components/A.js');
		expect(await A.render({ item: {} })).toBe('|||');
		expect(await A.render({ item: { name: '', count: 0, big: 'b' } })).toBe('|0||b');
		expect(await A.render({ item: { name: null, constructor: 'c' } })).toBe('||c|');
		await expect(A.render({ item: null })).rejects.toMatchObject({
			cause: { message: 'Property access on a nullish value' },
		});
	});

	it('reads own properties only, however a template reaches them', async () => {
		const { load: module } = await load({
			'src/A.xph': `---
export interface Item { name?: string; size?: number; own?: string }
export interface Props { items: Item[]; item: Item }
---
{props.items.map((item) => <p>{item.name}{item.size}{item.own}|{item?.name}{item?.size}{item?.own}</p>)}<p>{props.item.name}{props.item.size}{props.item.own}</p>`,
		});
		const { default: A } = await module('components/A.js');
		class User {
			own = 'own';
			get name() {
				return 'getter';
			}
		}
		const user = new User();
		expect(await A.render({ items: [user], item: user })).toBe('<p>own|own</p><p>own</p>');
		const map = new Map([['a', 1]]);
		expect(await A.render({ items: [map], item: map })).toBe('<p>|</p><p></p>');
		const bare = Object.assign(Object.create(null), { name: 'n', own: 'o' });
		expect(await A.render({ items: [bare], item: bare })).toBe('<p>no|no</p><p>no</p>');
		const prototype = Object.prototype as { name?: string };
		prototype.name = 'polluted';
		try {
			expect(await A.render({ items: [{ own: 'o' }], item: { name: 'n' } })).toBe(
				'<p>o|o</p><p>n</p>',
			);
		} finally {
			delete prototype.name;
		}
	});

	it('reports places in templates in debug builds only', async () => {
		const files = {
			'src/A.xph':
				'---\nexport interface Props { user?: { name: string }; tag: string }\n---\n<p>a</p>\n<props.tag>x</props.tag>',
		};
		for (const debug of [true, false]) {
			const { load: module } = await load(files, { debug });
			const error = await (
				await module('components/A.js')
			).default
				.render({ tag: 'script' })
				.catch((e: unknown) => e);
			expect(error.message).toBe('Render failed for component A.xph');
			expect(error.details()).toBe(
				'Unsafe dynamic element name. (in A.xph)' + (debug ? '\nat A.xph:5:1' : ''),
			);
		}
	});

	it('collects assets for a response', async () => {
		const { root, load: module } = await load({
			'src/Child.xph': '<p>c</p><style>p { color: red }</style>',
			'src/Page.xph':
				"---\nimport Child from './Child.xph';\n---\n<Child /><style>b { color: blue }</style><script>console.log(1)</script>",
		});
		const { default: Page } = await module('components/Page.js');
		const { default: Child } = await module('components/Child.js');
		const { renderer } = await module('xph.js');
		const response = renderer([Child]);
		await response.render(Page);
		expect(response.styles()).toMatch(
			/^<link rel="stylesheet" href="\/assets\/\w+\.css"><link rel="stylesheet" href="\/assets\/\w+\.css">$/,
		);
		expect(response.styles()).toBe('');
		expect(response.scripts()).toMatch(
			/^<script type="module" src="\/assets\/[\w-]+\.js"><\/script>$/,
		);
		for (const { url } of response.assets())
			expect(existsSync(join(root, 'views', url))).toBe(true);
		const late = renderer([Child]);
		late.styles();
		expect(() => late.prepare(Page)).toThrow('Cannot prepare new CSS after styles()');
	});

	it('declares props that TypeScript checks', async () => {
		const { root } = await load({
			'src/A.xph':
				"---\nexport interface Props { title: string; kind?: 'a' | 'it\\'s'; items?: { n: number }[] }\n---\n<p>{props.title}</p>",
			'src/None.xph': '<p />',
		});
		await writeFile(
			join(root, 'main.ts'),
			`import A, { type Props } from './views/components/A.js';
import None from './views/components/None.js';
import { renderer } from './views/xph.js';
const props: Props = { title: 'a', kind: "it's", items: [{ n: 1 }] };
const html: string = await A.render(props, { default: '<p>' });
await None.render();
await renderer([A, None]).render(A, props);
// @ts-expect-error a missing prop
await A.render({});
// @ts-expect-error required props
await A.render();
// @ts-expect-error a wrong type
await renderer().render(A, { title: 1 });
// @ts-expect-error an unknown prop
await None.render({ x: 1 });
export { html };
`,
		);
		const tsc = spawnSync(
			process.execPath,
			[
				resolve('packages/xph/node_modules/typescript/lib/tsc.js'),
				...'--noEmit --strict --module nodenext --target es2022 main.ts'.split(' '),
			],
			{ cwd: root, encoding: 'utf8' },
		);
		expect(tsc.stdout).toBe('');
	});

	it('removes stale files and keeps others', async () => {
		const root = await project({
			'src/A.xph': '<p>a</p>',
			'src/ui/B.xph': '<p>b</p><style>p { color: red }</style>',
			'views/mine.js': '',
			'views/components/Own.js': 'own',
			'views/assets/own.css': 'own',
		});
		await build(configOf(root));
		expect((await readdir(join(root, 'views'))).sort()).toEqual([
			'.xph-files.json',
			'assets',
			'components',
			'mine.js',
			'xph.d.ts',
			'xph.js',
		]);
		expect(await readFile(join(root, 'views/xph.js'), 'utf8')).not.toMatch(/^import /m);
		await rm(join(root, 'src/ui'), { recursive: true });
		await build(configOf(root));
		expect((await readdir(join(root, 'views'))).sort()).toEqual([
			'.xph-files.json',
			'assets',
			'components',
			'mine.js',
			'xph.d.ts',
			'xph.js',
		]);
		expect((await readdir(join(root, 'views/components'))).sort()).toEqual([
			'A.d.ts',
			'A.js',
			'Own.js',
		]);
		expect(await readdir(join(root, 'views/assets'))).toEqual(['own.css']);
	});

	it('rejects sources inside outDir and keeps them', async () => {
		const root = await project({ 'web/components/A.xph': '<p>a</p>' });
		for (const srcDir of ['web/components', 'web'])
			await expect(build({ target: 'js', root, srcDir, outDir: 'web' })).rejects.toThrow(
				'srcDir must not be inside outDir.',
			);
		expect(await readdir(join(root, 'web/components'))).toEqual(['A.xph']);
	});
});
