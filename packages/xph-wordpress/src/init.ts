import { basename, resolve } from 'node:path';
import {
	agentsGuide,
	packageVersion,
	prettierSetup,
	scaffold,
	xphVersion,
	type ScaffoldResult,
} from 'xph';

export type ProjectKind = 'blocks' | 'theme';

const WORDPRESS = `### WordPress

- Build with \`npx xph-wordpress build\` (or \`dev\`) and check with \`npx xph-wordpress check\`, not \`xph build\`: they also generate block registration and theme files. \`npx xph components\` and \`npx xph docs\` work as usual.
- Server scripts are PHP and can call WordPress functions. Functions that echo, such as \`the_content()\` or \`wp_head()\`, need their output captured with \`ob_start()\`/\`ob_get_clean()\` and inserted with \`set:html\`, or a \`Server\` method that returns \`null\`.
- A component that exports \`block = defineBlock<Props>({ … })\` (from \`xph-wordpress\`) becomes a dynamic block; its \`attributes\` match \`Props\`. Include \`register.php\` from the build output in a plugin or theme.
- When \`src/theme\` exists, the output is a theme: templates there follow the WordPress template hierarchy (\`index.xph\`, \`single.xph\`, …), next to \`style.css\` with the theme header. Keep other components outside \`src/theme\`. \`export const template = 'Name';\` makes a page template.
- ACF field groups exported from \`src/acf.ts\` are registered automatically; type their values with \`AcfServer\` and \`AcfValue\` from \`xph-wordpress/acf\`.`;

/** A dynamic block component, registered by the build's register.php. */
const cardBlock = (slug: string) => `---
import { defineBlock } from "xph-wordpress";

interface Props {
  title: string;
  featured: boolean;
}

export const block = defineBlock<Props>({
  name: "${slug}/card",
  title: "Card",
  category: "widgets",
  attributes: {
    title: { default: "Hello from xph", control: "Card title" },
    featured: { default: false, control: "Featured card" },
  },
  supports: { html: false },
});
---

<article class:list={{ featured: props.featured }}>
  <h2>{props.title}</h2>
</article>

<style>
  article {
    padding: 1.5rem;
    border: 1px solid #ccc;
  }
  .featured {
    border-color: navy;
  }
</style>
`;

/** Create a WordPress theme or blocks plugin, or add one to an existing directory. */
export function init(directory: string, kind: ProjectKind = 'theme'): Promise<ScaffoldResult> {
	const name = basename(resolve(directory));
	const title = name.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
	const slug =
		name
			.toLowerCase()
			.replace(/[^a-z0-9-]+/g, '-')
			.replace(/^-+|-+$/g, '') || 'xph';
	const common = {
		packageJson: {
			scripts: {
				build: 'xph-wordpress build',
				dev: 'xph-wordpress dev',
				check: 'xph-wordpress check',
				...prettierSetup.scripts,
			},
			devDependencies: {
				xph: `^${xphVersion()}`,
				'xph-wordpress': `^${packageVersion(import.meta.url)}`,
				...prettierSetup.devDependencies,
			},
		},
		gitignore: ['node_modules/'],
	};
	if (kind === 'theme')
		return scaffold(directory, {
			...common,
			files: {
				...prettierSetup.files,
				// Build output; the theme's outDir defaults to dist.
				'.prettierignore': 'dist/\n',
				'xph.config.ts': `// Point outDir at a theme directory WordPress loads, such as '../wp-content/themes/${slug}'.
export default { srcDir: "src", outDir: "dist" };
`,
				// Blocks live outside src/theme; the theme's functions.php registers them.
				'src/blocks/Card.xph': cardBlock(slug),
				'src/acf.ts': `import { createAcfField, createAcfGroup } from "xph-wordpress/acf";

export const heroField = createAcfField({
  type: "group",
  name: "hero",
  label: "Hero",
  sub_fields: [
    { type: "text", name: "title", label: "Title" },
    { type: "textarea", name: "text", label: "Text" },
    { type: "link", name: "cta", label: "Call to action" },
  ],
});

// Shown in the page editor when the Landing Page template is selected.
export const landing = createAcfGroup({
  key: "landing_page",
  title: "Landing Page",
  fields: [heroField],
  location: [
    [{ param: "page_template", operator: "==", value: "landing.php" }],
  ],
});
`,
				'src/components/Hero.xph': `---
import type { AcfValue } from "xph-wordpress/acf";
import type { heroField } from "../acf";

export interface Props {
  hero: AcfValue<typeof heroField>;
}
---

<section class="hero">
  <h1>{props.hero.title || "Welcome"}</h1>
  {props.hero.text && <p>{props.hero.text}</p>}
  {props.hero.cta && <a
    href={props.hero.cta.url}
    target={props.hero.cta.target || undefined}
  >
    {props.hero.cta.title}
  </a>}
</section>

<style>
  .hero {
    padding: 3rem 0;
  }
</style>
`,
				'src/theme/landing.xph': `---
import type { AcfServer } from "xph-wordpress/acf";
import type { landing } from "../acf";
import Hero from "../components/Hero.xph";
import Layout from "../layouts/Layout.xph";

export const template = "Landing Page";
export interface Server {
  page: AcfServer<typeof landing>;
}
---

<script is:server>
	return ['page' => xph_acf_group('landing_page')];
</script>

<Layout>
  <Hero hero={server.page.hero} />
</Layout>
`,
				'src/theme/style.css': `/*
Theme Name: ${title}
Version: 0.1.0
Requires at least: 6.5
Requires PHP: 8.0
*/
`,
				'src/theme/functions.xph': `<script is:server>
	add_action('after_setup_theme', static function () {
		add_theme_support('title-tag');
	});
	return [];
</script>
`,
				'src/theme/index.xph': `---
import Layout from "../layouts/Layout.xph";

export interface Server {
  content: string;
}
---

<script is:server>
	ob_start();
	if (have_posts()) {
		while (have_posts()) {
			the_post();
			the_title('<h1>', '</h1>');
			the_content();
		}
	} else {
		echo '<p>No posts yet.</p>';
	}
	return ['content' => ob_get_clean()];
</script>

<Layout>
  <Fragment set:html={server.content} />
</Layout>
`,
				'src/layouts/Layout.xph': `---
export interface Server {
  language: string;
  charset: string;
  bodyClass: string;
  wp_head(): null;
  wp_body_open(): null;
  wp_footer(): null;
}
---

<script is:server>
	return [
		'language' => get_bloginfo('language'),
		'charset' => get_bloginfo('charset'),
		'bodyClass' => implode(' ', get_body_class()),
		'wp_head' => fn() => wp_head(),
		'wp_body_open' => fn() => wp_body_open(),
		'wp_footer' => fn() => wp_footer(),
	];
</script>

<!doctype html>
<html lang={server.language}>
  <head>
    <meta charset={server.charset} />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    {server.wp_head()}
  </head>
  <body class={server.bodyClass}>
    {server.wp_body_open()}
    <main>
      <slot />
    </main>
    {server.wp_footer()}
  </body>
</html>

<style>
  body {
    max-width: 60rem;
    margin: 3rem auto;
    padding: 0 1rem;
    font-family: system-ui, sans-serif;
  }
</style>
`,
			},
			agents: agentsGuide({
				target: 'php',
				cli: 'xph-wordpress',
				srcDir: 'src',
				output: 'the theme directory set as `outDir`',
				extra: WORDPRESS,
			}),
		});
	return scaffold(directory, {
		...common,
		files: {
			...prettierSetup.files,
			'.prettierignore': 'dist/\n',
			'xph.config.ts': `export default { srcDir: "src", outDir: "dist" };
`,
			'plugin.php': `<?php
/**
 * Plugin Name: ${title}
 * Requires at least: 6.5
 * Requires PHP: 8.0
 */
require __DIR__ . '/dist/register.php';
`,
			'src/Card.xph': cardBlock(slug),
		},
		agents: agentsGuide({
			target: 'php',
			cli: 'xph-wordpress',
			srcDir: 'src',
			output: '`dist/`',
			extra: WORDPRESS,
		}),
	});
}
