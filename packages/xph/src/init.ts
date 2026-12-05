import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Target } from './types.js';

/**
 * The version in the nearest package.json above `moduleUrl`, for the package.json of a new
 * project. Read on use: bundled copies of the CLI live in other directories.
 */
export function packageVersion(moduleUrl: string): string {
	for (let directory = dirname(fileURLToPath(moduleUrl)); ; directory = dirname(directory)) {
		const manifest = join(directory, 'package.json');
		if (existsSync(manifest)) return JSON.parse(readFileSync(manifest, 'utf8')).version;
		if (dirname(directory) === directory) throw new Error('Cannot find package.json');
	}
}

/** The installed xph version. */
export const xphVersion = () => packageVersion(import.meta.url);

/** The `xph` crate a new Rust project depends on; 0.1.1 added the `build` feature. */
const RUST_CRATE_VERSION = '0.1.1';

/**
 * prettier-plugin-xph's version. CI fails when it differs from the plugin's package.json, so a
 * release of xph always scaffolds the current plugin.
 */
export const PRETTIER_PLUGIN_VERSION = '0.1.1';

/**
 * Prettier with prettier-plugin-xph, which formats components along with the project's other
 * files. xph check is the linter.
 */
export const prettierSetup = {
	files: { '.prettierrc': '{ "plugins": ["prettier-plugin-xph"] }\n' },
	scripts: { format: 'prettier --write .', 'format:check': 'prettier --check .' },
	devDependencies: { prettier: '^3.9.10', 'prettier-plugin-xph': `^${PRETTIER_PLUGIN_VERSION}` },
};

export interface ScaffoldOptions {
	/** Project files, by path relative to the directory. Existing files are kept. */
	files: Record<string, string>;
	/** Scripts and dependencies merged into package.json without replacing existing entries. */
	packageJson?: {
		scripts?: Record<string, string>;
		devDependencies?: Record<string, string>;
	};
	/** Lines added to .gitignore when missing. */
	gitignore?: string[];
	/** The xph section of AGENTS.md, replaced on each run. */
	agents?: string;
}

export interface ScaffoldResult {
	created: string[];
	updated: string[];
	/** Files that already existed and were left unchanged. */
	skipped: string[];
}

const AGENTS_START = '<!-- xph:start -->';
const AGENTS_END = '<!-- xph:end -->';

/** Write a project skeleton into `directory` without overwriting existing files. */
export async function scaffold(
	directory: string,
	options: ScaffoldOptions,
): Promise<ScaffoldResult> {
	const result: ScaffoldResult = { created: [], updated: [], skipped: [] };
	const write = async (path: string, content: string, kind: 'created' | 'updated') => {
		const file = join(directory, path);
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, content);
		result[kind].push(path);
	};
	const read = async (path: string) => {
		try {
			return await readFile(join(directory, path), 'utf8');
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
			throw e;
		}
	};
	for (const [path, content] of Object.entries(options.files)) {
		if ((await read(path)) === undefined) await write(path, content, 'created');
		else result.skipped.push(path);
	}
	if (options.packageJson) {
		const existing = await read('package.json');
		const json = existing === undefined ? {} : JSON.parse(existing);
		let changed = existing === undefined;
		if (existing === undefined) {
			json.name = packageName(directory);
			json.private = true;
			json.type = 'module';
		}
		for (const field of ['scripts', 'devDependencies'] as const) {
			for (const [name, value] of Object.entries(options.packageJson[field] ?? {})) {
				const taken =
					field === 'devDependencies'
						? (json.dependencies?.[name] ?? json.devDependencies?.[name])
						: json.scripts?.[name];
				if (taken !== undefined) continue;
				json[field] = { ...json[field], [name]: value };
				changed = true;
			}
		}
		const indent = existing?.match(/^[ \t]+(?=")/m)?.[0] ?? '  ';
		if (changed)
			await write(
				'package.json',
				JSON.stringify(json, null, indent) + '\n',
				existing === undefined ? 'created' : 'updated',
			);
		else result.skipped.push('package.json');
	}
	if (options.gitignore) {
		const existing = (await read('.gitignore')) ?? '';
		const lines = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
		const missing = options.gitignore.filter((line) => !lines.has(line));
		if (missing.length)
			await write(
				'.gitignore',
				existing + (existing && !existing.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n',
				existing ? 'updated' : 'created',
			);
		else result.skipped.push('.gitignore');
	}
	if (options.agents) {
		// Blank lines around the content keep it as Prettier formats Markdown.
		const block = `${AGENTS_START}\n\n${options.agents.trim()}\n\n${AGENTS_END}`;
		const existing = await read('AGENTS.md');
		if (existing === undefined) await write('AGENTS.md', block + '\n', 'created');
		else {
			const start = existing.indexOf(AGENTS_START);
			const end = existing.indexOf(AGENTS_END, start);
			const next =
				start >= 0 && end >= 0
					? existing.slice(0, start) + block + existing.slice(end + AGENTS_END.length)
					: existing.trimEnd() + '\n\n' + block + '\n';
			if (next !== existing) await write('AGENTS.md', next, 'updated');
			else result.skipped.push('AGENTS.md');
		}
		// Claude Code reads CLAUDE.md, which can import AGENTS.md.
		if ((await read('CLAUDE.md')) === undefined)
			await write('CLAUDE.md', '@AGENTS.md\n', 'created');
	}
	return result;
}

function packageName(directory: string) {
	return (
		basename(resolve(directory))
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, '-')
			.replace(/^[._-]+|-+$/g, '') || 'xph-project'
	);
}

export interface AgentsGuideOptions {
	target: Target;
	/** The CLI that builds and checks the project. */
	cli?: string;
	srcDir: string;
	/** Where generated code goes, described for the "don't edit" rule. */
	output: string;
	/** Further sections, such as an integration's own rules. */
	extra?: string;
}

/** The AGENTS.md section that teaches coding agents how xph differs from what they expect. */
export function agentsGuide(options: AgentsGuideOptions): string {
	const cli = options.cli ?? 'xph';
	const rust = options.target === 'rust';
	const server = rust
		? 'a `<script is:server>` block: the body of a Rust function that receives `props: &Props` and returns `Server { … }` (snake_case fields)'
		: 'a `<script is:server>` block: PHP (no `<?php` tag) that reads `$props` and returns an array matching `Server`';
	return `## xph components

This project writes UI as \`.xph\` components in \`${options.srcDir}/\`, compiled by xph to ${rust ? 'Rust' : 'PHP'}, scoped CSS, and bundled browser JavaScript. Generated code in ${options.output} is build output: never edit it.

### Workflow

- After editing components, run \`npx ${cli} check\`. Add \`--format=json\` for diagnostics with codes and fix hints, or pass files, such as \`npx ${cli} check ${options.srcDir}/Card.xph\`, to see only theirs.
- \`npx xph components\` lists every component's props, server data, and slots.
- Format with \`npm run format\` (Prettier with prettier-plugin-xph, which leaves server blocks as written).
- \`npx xph docs\` prints the syntax reference for the installed version${rust ? '; `npx xph docs rust` covers the Rust target' : ''}. Read it before using syntax you have not seen in this project.

### xph looks like Astro but is not Astro

- Frontmatter (between \`---\` fences) runs once at build time, never per request. It holds imports, types, constants, and helpers. It cannot read props or the request.
- There is no \`Astro\` global. Declare inputs with \`export interface Props { … }\` and read them as \`props.name\` in the template.
- Request-time work goes in ${server}. Declare its shape with \`export interface Server { … }\` and read it as \`server.name\`.
- Template expressions are a small language: property access, \`?.\`, \`??\`, arithmetic, comparisons, \`!\`/\`&&\`/\`||\`, ternaries, \`+\` for strings, and \`.map((item, index) => …)\` for lists. Other calls (\`.toUpperCase()\`, \`.filter()\`, \`.join()\`, template literals) are unsupported: compute those values in the server block, or declare a \`Server\` method.
- Components render on the server only. There are no \`client:*\` directives and no React/Vue/Svelte components. Put browser behavior in a plain \`<script>\` (TypeScript, bundled) and pass it data through \`data-*\` attributes.
- Only \`.xph\` files can be imported as components: \`import Card from './Card.xph';\`.
${options.extra ? '\n' + options.extra.trim() + '\n' : ''}`;
}

export interface InitOptions {
	target?: Target;
}

/** Create an xph project, or add xph to an existing one, in `directory`. */
export async function init(directory: string, options: InitOptions = {}): Promise<ScaffoldResult> {
	const target = options.target ?? 'php';
	if (target === 'rust') return initRust(directory);
	if (target !== 'php') throw new Error(`Unknown target "${target as string}". Use php or rust.`);
	return scaffold(directory, {
		files: {
			'xph.config.ts': `export default {
  srcDir: "src",
  outDir: "public/dist",
  assetBase: "/dist/assets/",
};
`,
			'src/Page.xph': `---
import Card from "./Card.xph";

export interface Props {
  title: string;
  items: string[];
}

export interface Server {
  year: string;
}
---

<script is:server>
	return [
		'year' => date('Y'),
	];
</script>

<main>
  <Card title={props.title}>
    <ul>
      {props.items.map((item) => <li>{item}</li>)}
    </ul>
  </Card>
  <footer>© {server.year}</footer>
</main>

<style>
  main {
    max-width: 40rem;
    margin: 3rem auto;
    font-family: system-ui, sans-serif;
  }
</style>
`,
			'src/Card.xph': CARD,
			...prettierSetup.files,
			'public/index.php': `<?php
require __DIR__ . '/dist/xph.php';
// Register every page component before styles() so its dependencies' CSS is included.
$renderer = \\Xph\\renderer(['Page']);
?>
<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title>xph</title>
	<?php echo $renderer->styles(); ?>
</head>
<body>
	<?php echo $renderer->render('Page', [
		'title' => 'Hello from xph',
		'items' => ['Typed props', 'Scoped CSS', 'Plain PHP'],
	]); ?>
	<?php echo $renderer->scripts(); ?>
</body>
</html>
`,
		},
		packageJson: {
			scripts: {
				// Rebuilds on changes and serves public/; either one exiting stops both.
				dev: 'concurrently --kill-others --names xph,php "npm:watch" "npm:serve"',
				watch: 'xph dev',
				serve: 'php -S localhost:8080 -t public',
				build: 'xph build',
				check: 'xph check',
				...prettierSetup.scripts,
			},
			devDependencies: {
				xph: `^${xphVersion()}`,
				concurrently: '^10.0.7',
				...prettierSetup.devDependencies,
			},
		},
		gitignore: ['node_modules/', 'public/dist/'],
		agents: agentsGuide({ target: 'php', srcDir: 'src', output: '`public/dist/`' }),
	});
}

const CARD = `---
export interface Props {
  title: string;
}
---

<section class="card">
  <h1>{props.title}</h1>
  <slot />
</section>

<style>
  .card {
    padding: 1.5rem;
    border: 1px solid #ccd;
    border-radius: 0.75rem;
  }
  h1 {
    margin-top: 0;
  }
</style>
`;

function initRust(directory: string) {
	const name = packageName(directory).replace(/\./g, '-');
	const files: Record<string, string> = {
		'xph.config.ts': `// build.rs compiles these components into cargo's OUT_DIR on \`cargo build\`.
export default {
  target: "rust",
  srcDir: "components",
  assetBase: "/assets/",
};
`,
		'components/Page.xph': `---
import Card from "./Card.xph";

export interface Props {
  title: string;
  items: string[];
}

export interface Server {
  itemCount: number;
}
---

<script is:server>
	Server {
		item_count: props.items.len() as f64,
	}
</script>

<main>
  <Card title={props.title}>
    <p>{server.itemCount} features:</p>
    <ul>
      {props.items.map((item) => <li>{item}</li>)}
    </ul>
  </Card>
</main>

<style>
  main {
    max-width: 40rem;
    margin: 3rem auto;
    font-family: system-ui, sans-serif;
  }
</style>
`,
		'components/Card.xph': CARD,
		...prettierSetup.files,
		'build.rs': `//! Compiles the components into \`OUT_DIR\` on \`cargo build\`.
fn main() {
    xph::build::Builder::new().build();
}
`,
	};
	// An existing crate keeps its manifest and entry point; the next steps say what to add.
	if (!existsSync(join(directory, 'Cargo.toml')))
		files['Cargo.toml'] = `[package]
name = "${name}"
version = "0.1.0"
edition = "2024"

[dependencies]
xph = "${RUST_CRATE_VERSION}"

[build-dependencies]
xph = { version = "${RUST_CRATE_VERSION}", features = ["build"] }
`;
	if (!existsSync(join(directory, 'src/main.rs')) && !existsSync(join(directory, 'src/lib.rs')))
		files['src/main.rs'] =
			`//! Prints the rendered Page. In a web server, render the same way per request and serve
//! \`views::MANIFEST.file(name)\` under the config's \`assetBase\`.

// Declares \`mod views\`, the components compiled by build.rs.
include!(concat!(env!("OUT_DIR"), "/xph.rs"));

use views::page;

fn main() -> xph::Result<()> {
    let mut renderer = xph::Renderer::new(&views::MANIFEST);
    renderer.prepare(&["Page"])?;
    let body = renderer.render::<views::Page>(&page::Props {
        title: "Hello from xph".into(),
        items: vec!["Typed props".into(), "Scoped CSS".into(), "Native Rust".into()],
    })?;
    println!(
        "<!doctype html>\\n<html lang=\\"en\\">\\n<head>\\n<meta charset=\\"utf-8\\">\\n{}\\n</head>\\n<body>\\n{body}\\n{}\\n</body>\\n</html>",
        renderer.styles(),
        renderer.scripts(),
    );
    Ok(())
}
`;
	return scaffold(directory, {
		files,
		packageJson: {
			scripts: { check: 'xph check', components: 'xph components', ...prettierSetup.scripts },
			devDependencies: { xph: `^${xphVersion()}`, ...prettierSetup.devDependencies },
		},
		gitignore: ['node_modules/', 'target/'],
		agents: agentsGuide({
			target: 'rust',
			srcDir: 'components',
			output: "cargo's `OUT_DIR` (written by `build.rs`)",
			extra: `### Rust

- \`cargo build\` compiles the components through \`build.rs\`; xph errors fail the build.
- Render with typed props: \`views::page::render(&views::page::Props { … })\`, or \`xph::Renderer\` to collect styles and scripts.`,
		}),
	});
}
