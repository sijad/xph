import { mkdtemp, readFile, readdir, writeFile, cp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const root = resolve(import.meta.dirname, '..');
const dir = await mkdtemp(join(tmpdir(), 'xph-package-'));
const compiler = JSON.parse(await readFile(join(root, 'packages/xph/package.json'), 'utf8'));
const wordpress = JSON.parse(
	await readFile(join(root, 'packages/xph-wordpress/package.json'), 'utf8'),
);
const cloudflare = JSON.parse(
	await readFile(join(root, 'packages/xph-cloudflare/package.json'), 'utf8'),
);
const prettierPlugin = JSON.parse(
	await readFile(join(root, 'packages/prettier-plugin-xph/package.json'), 'utf8'),
);
const pnpm = process.env.npm_execpath ?? 'pnpm';
const run = (args, cwd = root) => execFileSync(pnpm, args, { cwd, stdio: 'inherit' });
try {
	run(['--filter', 'xph', 'pack', '--pack-destination', dir]);
	run(['--filter', 'xph-wordpress', 'pack', '--pack-destination', dir]);
	run(['--filter', 'xph-cloudflare', 'pack', '--pack-destination', dir]);
	run(['--filter', 'prettier-plugin-xph', 'pack', '--pack-destination', dir]);
	const project = join(dir, 'app');
	await mkdir(project);
	await writeFile(
		join(project, 'package.json'),
		JSON.stringify({
			private: true,
			type: 'module',
			dependencies: {
				xph: `file:${join(dir, `${compiler.name}-${compiler.version}.tgz`)}`,
				'xph-wordpress': `file:${join(dir, `${wordpress.name}-${wordpress.version}.tgz`)}`,
				'xph-cloudflare': `file:${join(dir, `${cloudflare.name}-${cloudflare.version}.tgz`)}`,
				'prettier-plugin-xph': `file:${join(dir, `${prettierPlugin.name}-${prettierPlugin.version}.tgz`)}`,
				prettier: '^3.9.10',
				svelte: '^5.43.6',
				vue: '^3.5.24',
			},
		}),
	);
	run(
		[
			'install',
			...(process.env.XPH_OFFLINE ? ['--offline', '--store-dir', process.env.XPH_STORE] : []),
		],
		project,
	);
	if ((await readdir(join(project, 'node_modules/xph'))).includes('neovim'))
		throw new Error('The xph package must not include the Neovim runtime.');
	await cp(join(root, 'examples/basic-php/src'), join(project, 'src'), { recursive: true });
	await cp(join(root, 'examples/basic-php/xph.config.ts'), join(project, 'xph.config.ts'));
	run(['exec', 'xph', 'build'], project);
	// The packed renderers build an island, with the project's own copy of its framework.
	const islands = join(project, 'islands');
	await mkdir(join(islands, 'src'), { recursive: true });
	await writeFile(
		join(islands, 'xph.config.ts'),
		"import svelte from 'xph/svelte';\nimport vue from 'xph/vue';\nexport default { target: 'js', renderers: [vue(), svelte()] };\n",
	);
	await writeFile(join(islands, 'src/Clock.vue'), '<template><b>packed island</b></template>\n');
	await writeFile(join(islands, 'src/Meter.svelte'), '<b>packed svelte island</b>\n');
	await writeFile(
		join(islands, 'src/Page.xph'),
		"---\nimport Clock from './Clock.vue';\nimport Meter from './Meter.svelte';\n---\n<Clock client:idle />\n<Meter />\n",
	);
	run(['exec', 'xph', 'build', join(islands, 'xph.config.ts')], project);
	const scripts = await Promise.all(
		(await readdir(join(islands, 'views/assets'))).map((file) =>
			readFile(join(islands, 'views/assets', file), 'utf8'),
		),
	);
	for (const text of ['packed island', 'packed svelte island'])
		if (!scripts.some((code) => code.includes(text)))
			throw new Error(`The packed island renderers did not bundle the "${text}" component.`);
	// The packed docs, and init with the repository's template (it downloads the published one).
	const docs = execFileSync(pnpm, ['exec', 'xph', 'docs', 'all'], {
		cwd: project,
		encoding: 'utf8',
	});
	if (
		!docs.includes('## Differences from Astro') ||
		!docs.includes('# PHP target') ||
		!docs.includes('# Rust target') ||
		!docs.includes('# Go target') ||
		!docs.includes('# JavaScript target')
	)
		throw new Error('xph docs does not print the packaged documentation.');
	run(['exec', 'xph', 'init', 'scaffold', `--template=${join(root, 'templates/php')}`], project);
	run(['exec', 'xph', 'check', join(project, 'scaffold/xph.config.ts')], project);
	// The packed Prettier plugin formats the new project, as its format:check script does.
	run(['exec', 'prettier', '--check', 'scaffold'], project);
	const wpProject = join(project, 'wordpress');
	await cp(join(root, 'examples/wordpress-blocks/src'), join(wpProject, 'src'), {
		recursive: true,
	});
	await cp(join(root, 'examples/wordpress-blocks/xph.config.ts'), join(wpProject, 'xph.config.ts'));
	run(['exec', 'xph-wordpress', 'build', join(wpProject, 'xph.config.ts')], project);
	// The packed Cloudflare router builds the cloudflare-js template; wrangler is not run here.
	const cfProject = join(project, 'cloudflare');
	await cp(join(root, 'templates/cloudflare-js'), cfProject, { recursive: true });
	run(['exec', 'xph-cloudflare', 'build', join(cfProject, 'xph.config.ts')], project);
	const worker = await readFile(join(cfProject, 'dist/server/worker.js'), 'utf8');
	if (!worker.includes("from 'xph-cloudflare/runtime'") || !worker.includes('/blog/[slug]'))
		throw new Error('Packed xph-cloudflare wrote an incorrect worker.js.');
	const { createWorker } = await import(
		pathToFileURL(join(project, 'node_modules/xph-cloudflare/dist/runtime.js')).href
	);
	if (typeof createWorker !== 'function')
		throw new Error('Packed xph-cloudflare/runtime is missing createWorker.');
	const block = JSON.parse(
		await readFile(join(wpProject, 'dist/blocks/xph-example/card/block.json'), 'utf8'),
	);
	if (block.apiVersion !== 3 || block.attributes.title.default !== 'Hello from XPH')
		throw new Error('Packed WordPress compiler emitted incorrect metadata.');
	execFileSync(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			`
for (const name of ['xph', 'xph-wordpress']) {
  const packed = JSON.parse(await (await import('node:fs/promises')).readFile('node_modules/' + name + '/package.json', 'utf8'));
  if ('xph-dev' in { ...packed.dependencies, ...packed.peerDependencies })
    throw new Error('xph-dev must be bundled into ' + name + ', not installed');
  const { dev } = await import('./node_modules/' + name + '/dist/dev.js');
  if (typeof dev !== 'function') throw new Error('Packed ' + name + ' is missing the bundled dev server');
}
const { LanguageServer } = await import('./node_modules/xph/dist/lsp.js');
const server = new LanguageServer(() => {}, { target: 'js' });
const uri = 'file:///xph-package-smoke.xph';
server.documents.set(uri, { text: '<input ', version: 1 });
const completions = await server.query('textDocument/completion', {
  textDocument: { uri }, position: { line: 0, character: 7 },
});
if (!completions?.items.some(item => item.label === 'placeholder'))
  throw new Error('Packed language server did not complete HTML attributes.');
server.documents.set(uri, { text: '<meta charset="utf-8" />', version: 2 });
const definitions = await server.query('textDocument/definition', {
  textDocument: { uri }, position: { line: 0, character: 8 },
});
if (!definitions?.[0]?.uri.endsWith('/xph.d.ts'))
  throw new Error('Packed language server did not resolve native attributes.');
const { readFile } = await import('node:fs/promises');
const declarations = await readFile(new URL(definitions[0].uri), 'utf8');
if (!declarations.split('\\n')[definitions[0].range.start.line].includes('charset?: string | null'))
  throw new Error('Packed native attribute declaration is missing or incorrect.');
const tag = await server.query('textDocument/definition', {
  textDocument: { uri }, position: { line: 0, character: 2 },
});
if (tag?.uri !== definitions[0].uri || !declarations.split('\\n')[tag.range.start.line].includes('meta:'))
  throw new Error('Packed tag and attribute definitions must use the same declaration file.');
try { await import('xph/astro'); throw new Error('xph must not provide an Astro integration'); }
catch (error) { if (error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error; }
`,
		],
		{ cwd: project, stdio: 'inherit' },
	);
	const php = `require ${JSON.stringify(join(project, 'app/dist/xph.php'))}; echo \\Xph\\render('Page', ['title'=>'Artifact works','items'=>['PHP only']]);`;
	// Remove Node installation before rendering: deployment must use only compiled output.
	await rm(join(project, 'node_modules'), { recursive: true, force: true });
	const html = execFileSync('php', ['-r', php], { encoding: 'utf8' });
	if (!html.includes('Artifact works') || !html.includes('PHP only'))
		throw new Error('Packed artifact rendered incorrect output.');
	const wpHtml = execFileSync(
		'php',
		[
			'-r',
			`
function add_action($name, $callback) { $callback(); }
function register_block_type($path) {}
function get_block_wrapper_attributes() { return 'class="wp-block-xph-example-card"'; }
require $argv[1] . '/register.php';
$attributes = ['title' => 'Packed WordPress block', 'featured' => false];
require $argv[1] . '/blocks/xph-example/card/render.php';
`,
			join(wpProject, 'dist'),
		],
		{ encoding: 'utf8' },
	);
	if (!wpHtml.includes('Packed WordPress block'))
		throw new Error('Packed WordPress block failed to render without Node.js.');
	console.log(
		'Packed compiler rendered with PHP after removing node_modules; Astro integration is absent.',
	);
} finally {
	await rm(dir, { recursive: true, force: true });
}
