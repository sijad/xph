import { it, expect } from 'vitest';
import { createBuilder } from './fixtures/php.js';
import react from '../packages/xph-islands/src/react.js';
import vue from '../packages/xph-islands/src/vue.js';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

it('shares dependency code and module identity across component scripts and rebuilds', async () => {
	const root = await mkdtemp(join(tmpdir(), 'xph-shared-'));
	try {
		await mkdir(join(root, 'src'));
		await writeFile(join(root, 'package.json'), '{"type":"module"}');
		await writeFile(
			join(root, 'src/shared.js'),
			'globalThis.loads = (globalThis.loads || 0) + 1; export const value = "shared-library-marker";',
		);
		for (const name of ['A', 'B'])
			await writeFile(
				join(root, `src/${name}.xph`),
				`<script>import { value } from './shared.js'; console.log('${name}', value);</script>`,
			);
		const build = createBuilder({ root });
		for (const marker of ['shared-library-marker', 'updated-library-marker']) {
			await writeFile(
				join(root, 'src/shared.js'),
				`globalThis.loads = (globalThis.loads || 0) + 1; export const value = "${marker}";`,
			);
			const result = await build();
			expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			const files = await readdir(join(root, 'dist/assets'));
			const contents = await Promise.all(
				files.map((file) => readFile(join(root, 'dist/assets', file), 'utf8')),
			);
			expect(contents.join('').split(marker)).toHaveLength(2);
			const entries = ['A', 'B'].map(
				(name) => result.manifest[name].assets.find((a) => a.type === 'js')!.url,
			);
			const code =
				entries.map((url) => `await import(${JSON.stringify('./dist' + url)});`).join('\n') +
				'\nconsole.log(globalThis.loads);';
			const output = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
				cwd: root,
				encoding: 'utf8',
			});
			expect(output).toContain(`A ${marker}`);
			expect(output).toContain(`B ${marker}`);
			expect(output.trim().split('\n').at(-1)).toBe('1');
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it.each([
	['production', false],
	['development', true],
])('shares a module between scripts and islands in %s', async (_, dev) => {
	const root = await mkdtemp(join(tmpdir(), 'xph-shared-islands-'));
	try {
		await mkdir(join(root, 'src/ui'), { recursive: true });
		await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
		for (const [name, content] of Object.entries({
			'package.json': '{"type":"module"}',
			'src/util.ts':
				"globalThis.loads = (globalThis.loads || 0) + 1;\nexport const util = () => 'shared-util-marker';",
			'src/lazy.ts': "import { util } from './util.ts';\nconsole.log(util());",
			// However each spells the path.
			'src/ui/A.tsx':
				"import { util } from '../util';\nconsole.log(util());\nexport default () => <b>{util()}</b>;",
			'src/ui/B.vue':
				'<script setup lang="ts">import { util } from \'../util.js\';</script><template>{{ util() }}</template>',
			'src/Side.xph':
				"---\nimport A from './ui/A.tsx';\nimport B from './ui/B.vue';\n---\n<A /><B />\n<script>import { util } from './util.js'; console.log(util());</script>",
			'src/Page.xph':
				"---\nimport A from './ui/A.tsx';\nimport Side from './Side.xph';\n---\n<A /><Side />\n<script>import { util } from './util.ts'; console.log(util()); import('./lazy.ts');</script>",
		}))
			await writeFile(join(root, name), content);
		const result = await createBuilder({ root, renderers: [react(), vue()] })({ dev });
		expect(result.diagnostics).toEqual([]);
		const assets = join(root, 'dist/assets');
		const files = (await readdir(assets)).filter((file) => file.endsWith('.js'));
		const contents = await Promise.all(files.map((file) => readFile(join(assets, file), 'utf8')));
		expect(contents.join('').split('shared-util-marker')).toHaveLength(2);
		// Everything that uses it, in one page.
		const users = files.filter((_, i) => /console\.log/.test(contents[i]));
		expect(users.length).toBeGreaterThan(2);
		const code = `globalThis.window = globalThis;
globalThis.HTMLElement = class {};
globalThis.customElements = { define() {}, get() {} };
${users.map((file) => `await import(${JSON.stringify(`./dist/assets/${file}`)});`).join('\n')}
console.log(globalThis.loads);`;
		const output = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
			cwd: root,
			encoding: 'utf8',
		});
		expect(output.match(/shared-util-marker/g)!.length).toBeGreaterThan(3);
		expect(output.trim().split('\n').at(-1)).toBe('1');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
