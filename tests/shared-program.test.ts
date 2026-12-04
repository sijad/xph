import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { build, createBuilder } from '../packages/xph/src/build.js';
import { compile } from '../packages/xph/src/index.js';

// A build type-checks the components it compiles in one TypeScript program; each component
// must still see only its own declarations and imports, as a standalone compile does.
let root: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'xph-shared-'));
	await mkdir(join(root, 'src'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const write = (name: string, source: string) => writeFile(join(root, 'src', name), source);
const errors = (result: Awaited<ReturnType<typeof build>>, name: string) =>
	result.diagnostics
		.filter((d) => d.filename === join(root, 'src', name) && d.severity === 'error')
		.map((d) => d.message);

it('reports a type error only for its own component', async () => {
	const props = '---\nexport interface Props { title: string }\n---\n';
	const a = props + '<p>{props.title.toFixed()}</p>';
	await write('A.xph', a);
	await write('B.xph', props + '<p>{props.title}</p>');
	await write('C.xph', '---\nconst title = 1;\n---\n<p>{title}</p>');
	const result = await build({ root });
	const alone = await compile(a, { filename: join(root, 'src', 'A.xph') });
	expect(errors(result, 'A.xph')).toEqual(alone.diagnostics.map((d) => d.message));
	expect(errors(result, 'A.xph')[0]).toMatch(/^Property 'toFixed' does not exist/);
	expect(errors(result, 'B.xph')).toEqual([]);
	expect(errors(result, 'C.xph')).toEqual([]);
	// Same-named frontmatter declarations of different components do not collide.
	await write('D.xph', "---\nconst title = 'x';\n---\n<p>{title}</p>");
	expect(errors(await build({ root }), 'D.xph')).toEqual([]);
});

it('tracks the modules each component imports separately', async () => {
	await writeFile(join(root, 'src', 'a.ts'), "export const a = 'a';\n");
	await writeFile(join(root, 'src', 'b.ts'), "export const b = 'b';\n");
	await write('A.xph', "---\nimport { a } from './a.ts';\n---\n<p>{a}</p>");
	await write('B.xph', "---\nimport { b } from './b.ts';\n---\n<p>{b}</p>");
	const rebuild = createBuilder({ root });
	const first = await rebuild();
	expect(first.diagnostics).toEqual([]);
	const a = first.components.get(join(root, 'src', 'A.xph'))!;
	const b = first.components.get(join(root, 'src', 'B.xph'))!;
	expect(a.inputs).toContain(join(root, 'src', 'a.ts'));
	expect(a.inputs).not.toContain(join(root, 'src', 'b.ts'));
	expect(b.inputs).toContain(join(root, 'src', 'b.ts'));
	await writeFile(join(root, 'src', 'b.ts'), "export const b = 'changed';\n");
	const second = await rebuild({ changed: [join(root, 'src', 'b.ts')] });
	expect(second.components.get(join(root, 'src', 'A.xph'))).toBe(a);
	expect(second.components.get(join(root, 'src', 'B.xph'))).not.toBe(b);
});

it('does not leak globals declared by one component’s imports into another', async () => {
	await writeFile(
		join(root, 'src', 'globals.ts'),
		'export {};\ndeclare global { var injected: string }\nexport const ok = 1;\n',
	);
	await write('A.xph', "---\nimport { ok } from './globals.ts';\n---\n<p>{ok}</p>");
	const b = '<p>{injected}</p>';
	await write('B.xph', b);
	await write('C.xph', '---\nexport interface Props { n: number }\n---\n<p>{props.n}</p>');
	const result = await build({ root });
	expect(errors(result, 'A.xph')).toEqual([]);
	const alone = await compile(b, { filename: join(root, 'src', 'B.xph') });
	expect(alone.diagnostics.map((d) => d.message)).toContain("Cannot find name 'injected'.");
	expect(errors(result, 'B.xph')).toEqual(alone.diagnostics.map((d) => d.message));
	expect(errors(result, 'C.xph')).toEqual([]);
});

it('recompiles a parent when only whether its child renders anything changes', async () => {
	const child = join(root, 'src', 'Child.xph');
	await writeFile(child, '<p>child</p>');
	await write('Parent.xph', '---\nimport Child from "./Child.xph";\n---\n<div><Child /></div>');
	const rebuild = createBuilder({ root });
	const first = await rebuild();
	expect(first.diagnostics).toEqual([]);
	await writeFile(child, '<p>child</p><script>console.log(1)</script>');
	const second = await rebuild();
	expect(second.diagnostics).toEqual([]);
	const clean = await build({ root });
	const parent = join(root, 'src', 'Parent.xph');
	expect(second.components.get(parent)!.php).toBe(clean.components.get(parent)!.php);
	expect(await readFile(join(root, 'dist/components/Parent.php'), 'utf8')).toBe(
		clean.components.get(parent)!.php,
	);
});
