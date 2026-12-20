import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as prettier from 'prettier';
import { afterEach, describe, expect, it } from 'vitest';
import { compile } from './fixtures/php.js';
import { formatComponent } from '../packages/language-server/src/format.js';

const plugin = resolve('packages/prettier-plugin-xph/src/index.ts');
const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(config?: string) {
	const root = await mkdtemp(join(tmpdir(), 'xph-prettier-'));
	roots.push(root);
	if (config) await writeFile(join(root, 'xph.config.ts'), config);
	return root;
}

const format = (source: string, filepath: string, options: prettier.Options = {}) =>
	prettier.format(source, { filepath, plugins: [plugin], ...options });

describe('prettier-plugin-xph', () => {
	it('formats the template and keeps PHP server blocks as written', async () => {
		const root = await project("export default { target: 'php' };");
		const source =
			'---\nexport interface Server { tag: string }\n---\n<script is:server>\n   $x = "</script>";\n   return [ "tag"=>$x ];\n</script>\n<p   class="a">{server.tag}</p>\n<style>p{color:red}</style>\n';
		const formatted = await format(source, join(root, 'A.xph'));
		expect(formatted).toBe(
			'---\nexport interface Server {\n  tag: string;\n}\n---\n\n<script is:server>\n   $x = "</script>";\n   return [ "tag"=>$x ];\n</script>\n<p class="a">{server.tag}</p>\n<style>\n  p {\n    color: red;\n  }\n</style>\n',
		);
		expect(await format(formatted, join(root, 'A.xph'))).toBe(formatted);
	});

	it('reads Rust server blocks for a Rust project', async () => {
		const root = await project("export default { target: 'rust', srcDir: 'src' };");
		const source =
			'<script is:server>\n  Server { n: 1.0 }\n</script>\n<p   class="a">{server.n}</p>\n';
		expect(await format(source, join(root, 'src/A.xph'))).toBe(
			'<script is:server>\n  Server { n: 1.0 }\n</script>\n<p class="a">{server.n}</p>\n',
		);
	});

	it('takes the server language from the xphTarget option', async () => {
		const root = await project();
		// A Rust string holding `</script>` ends the block only if it is read as PHP.
		const source =
			'<script is:server>\n  Server { s: r#"</script>"#.into() }\n</script>\n<p>x</p>\n';
		await expect(
			format(source, join(root, 'A.xph'), { xphTarget: 'rust' } as prettier.Options),
		).resolves.toBe(source);
	});

	// Formatting may add whitespace where browsers ignore it, such as just inside a block
	// element, but never between inline elements or inside <pre>.
	it.each([
		[
			'compressed',
			'',
			'<p><span class="first-long-class-name">alpha</span><span class="second-long-class-name">beta</span><span class="third">gamma</span>\n<b>x</b>   y</p>',
			['alpha</span><span', 'beta</span><span', 'gamma</span> <b>x</b> y'],
		],
		[
			'uncompressed',
			'compressHTML: false, ',
			'<pre>  a\n b</pre>\n<p><span class="first-long-class-name">alpha</span><span class="second-long-class-name">beta</span><span class="third">gamma</span></p>',
			['<pre>  a\n b</pre>', 'alpha</span><span', 'beta</span><span'],
		],
	])('keeps %s inline HTML rendering the same', async (_name, option, source, fragments) => {
		const root = await project(`export default { target: 'php', ${option}srcDir: 'src' };`);
		const file = join(root, 'src/A.xph');
		const formatted = await format(source, file);
		expect(formatted).not.toBe(source);
		const { php } = await compile(formatted, { filename: file, compressHTML: !option });
		for (const fragment of fragments) expect(php).toContain(fragment);
	});

	it('rejects an unterminated server block', async () => {
		const root = await project("export default { target: 'php' };");
		await expect(format('<script is:server>\nreturn [];\n', join(root, 'A.xph'))).rejects.toThrow(
			'Unterminated PHP server block.',
		);
	});
});

it('needs a target only for components with a server block', async () => {
	const file = join(await project(), 'A.xph');
	expect(await format('<p   class="a">x</p>', file)).toBe('<p class="a">x</p>\n');
	const server = '<script is:server>\nreturn [];\n</script>\n';
	await expect(format(server, file)).rejects.toThrow('Set `target` in xph.config.ts');
	expect(await format(server, file, { xphTarget: 'php' } as prettier.Options)).toBe(server);
});

it("formats in the editor with the project's prettier-plugin-xph", async () => {
	const root = await project("export default { target: 'php' };");
	const modules = join(root, 'node_modules');
	await mkdir(modules);
	// Only Prettier and the xph plugin are installed, as pnpm leaves them.
	await symlink(resolve('node_modules/prettier'), join(modules, 'prettier'));
	await symlink(resolve('packages/prettier-plugin-xph'), join(modules, 'prettier-plugin-xph'));
	await writeFile(join(root, '.prettierrc'), '{ "plugins": ["prettier-plugin-xph"] }');
	const file = join(root, 'A.xph');
	const source = await readFile(resolve('examples/basic-php/src/Page.xph'), 'utf8');
	const log: string[] = [];
	const formatted = await formatComponent(
		source.replace('<main>', '<main   >'),
		file,
		{ tabSize: 2, insertSpaces: true },
		(message) => log.push(message),
		'php',
	);
	expect(log).toEqual([]);
	expect(formatted).toBe(await format(source, file));
	// The editor passes the project's target, which the plugin would read from the config.
	const rust = '<script is:server>\n  Server { s: r#"</script>"#.into() }\n</script>\n<p>x</p>\n';
	expect(
		await formatComponent(rust, file, { tabSize: 2, insertSpaces: true }, () => {}, 'rust'),
	).toBe(rust);
});
