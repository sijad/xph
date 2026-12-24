// Opens e2e/styles, rendered by each target, in the installed Google Chrome.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, extname, join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build, type BuildResult, type Config } from '../packages/xph/src/index.js';
import { copyProject } from './development.js';
import { animatedTo, checkStyles, islands, mounted, renderers } from './styles.js';

type Target = 'js' | 'php' | 'go' | 'rust';
/** Each with what it adds to the elements of a component. */
const strategies = {
	attribute: / data-xph-\w+/,
	where: / class="[^"]*xph-\w+"/,
	class: / class="[^"]*xph-\w+"/,
};
type Strategy = keyof typeof strategies;
type Rendered = { styles: string; body: string; scripts: string };

const env = {
	...process.env,
	PATH: [process.env.PATH, join(homedir(), '.cargo/bin'), '/opt/homebrew/opt/rustup/bin'].join(
		delimiter,
	),
	CARGO_TARGET_DIR: resolve('packages/xph-rust/target'),
	GOFLAGS: '-mod=mod',
};
const run = (cwd: string, command: string, args: string[]) =>
	execFileSync(command, args, { cwd, env, encoding: 'utf8' });
const installed = (command: string, version: string) =>
	spawnSync(command, [version], { env }).status === 0;

/** Renders the page with the real runtime, as JSON: styles, body and scripts. */
const targets: Record<
	Target,
	{ outDir: string; installed: boolean; files: Record<string, string>; run: [string, string[]] }
> = {
	js: {
		outDir: 'dist',
		installed: true,
		files: {
			'main.mjs': `import Page from './dist/components/Page.js';
import { renderer } from './dist/xph.js';
const r = renderer();
const body = await r.render(Page, {});
console.log(JSON.stringify({ styles: r.styles(), body: String(body), scripts: r.scripts() }));`,
		},
		run: [process.execPath, ['main.mjs']],
	},
	php: {
		outDir: 'dist',
		installed: installed('php', '--version'),
		files: {
			'main.php': `<?php
require __DIR__ . '/dist/xph.php';
$r = \\Xph\\renderer(['Page']);
$body = $r->render('Page', []);
echo json_encode(['styles' => $r->styles(), 'body' => $body, 'scripts' => $r->scripts()]);`,
		},
		run: ['php', ['main.php']],
	},
	go: {
		outDir: 'views',
		installed: installed('go', 'version'),
		files: {
			'go.mod': `module app\n\ngo 1.24\n\nrequire github.com/sijad/xph/packages/xph-go v0.0.0\n\nreplace github.com/sijad/xph/packages/xph-go => ${JSON.stringify(resolve('packages/xph-go'))}\n`,
			'main.go': `package main

import (
	"encoding/json"
	"fmt"
	"os"

	"app/views"

	xph "github.com/sijad/xph/packages/xph-go"
)

func main() {
	r := xph.NewRenderer(views.Manifest)
	body, err := views.Page.RenderWith(r, views.PageProps{})
	if err != nil {
		panic(err)
	}
	json.NewEncoder(os.Stdout).Encode(map[string]string{
		"styles": fmt.Sprint(r.Styles()), "body": fmt.Sprint(body), "scripts": fmt.Sprint(r.Scripts()),
	})
}`,
		},
		run: ['go', ['run', '.']],
	},
	rust: {
		outDir: 'src/views',
		installed: installed('cargo', '--version'),
		files: {
			'Cargo.toml': `[package]\nname = "xph-e2e-styles"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(resolve('packages/xph-rust'))}, features = ["serde"] }\nserde_json = "1"\n`,
			'src/main.rs': `mod views;

fn main() {
    let mut r = xph::Renderer::new(&views::MANIFEST);
    let body = xph::block_on(r.render::<views::Page>(&views::page::Props {})).unwrap();
    println!("{}", serde_json::json!({
        "styles": r.styles().to_string(), "body": body.to_string(), "scripts": r.scripts().to_string(),
    }));
}`,
		},
		run: ['cargo', ['run', '--quiet']],
	},
};

let browser: Browser;
beforeAll(async () => {
	browser = await chromium.launch({ channel: 'chrome' });
	// Chrome can take over 10 seconds to start in CI, beside the other tests' browsers and builds.
}, 60_000);
afterAll(() => browser?.close());

describe.each(
	(Object.keys(targets) as Target[]).flatMap((target) =>
		(Object.keys(strategies) as Strategy[]).map((strategy): [Target, Strategy] => [
			target,
			strategy,
		]),
	),
)('styles rendered by %s, scoped by %s', (target, scopedStyleStrategy) => {
	const { outDir, files, run: command, installed } = targets[target];
	describe.skipIf(!installed)('in the browser', () => {
		let root: string;
		let result: BuildResult;
		let rendered: Rendered;
		let server: Server | undefined;
		let page: Page;
		const problems: string[] = [];

		beforeAll(async () => {
			root = await copyProject(resolve('e2e/styles'));
			const config = {
				target,
				root,
				srcDir: 'components',
				outDir,
				assetBase: '/assets/',
				scopedStyleStrategy,
			};
			result = await build({ ...config, renderers } as Config);
			expect(result.diagnostics).toEqual([]);
			await mkdir(join(root, 'src'), { recursive: true });
			for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
			rendered = JSON.parse(run(root, ...command)) as Rendered;
			const { styles, body, scripts } = rendered;
			for (const id of ['scoped', 'merged', 'tag', 'tag-merged'])
				expect(new RegExp(`<\\w+[^>]* id="${id}"[^>]*>`).exec(body)?.[0]).toMatch(
					strategies[scopedStyleStrategy],
				);
			const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="data:,">${styles}</head><body>${body}${scripts}</body></html>`;
			server = createServer(async (request, response) => {
				if (request.url === '/') {
					response.setHeader('Content-Type', 'text/html; charset=utf-8');
					response.end(html);
					return;
				}
				const file = await readFile(join(result.outDir, request.url!)).catch(() => undefined);
				response.statusCode = file ? 200 : 404;
				response.setHeader(
					'Content-Type',
					extname(request.url!) === '.css' ? 'text/css' : 'text/javascript',
				);
				response.end(file);
			});
			await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
			page = await browser.newPage();
			page.setDefaultTimeout(5000);
			page.on('pageerror', (error) => problems.push(String(error)));
			page.on('console', (message) => {
				if (message.type() === 'error') problems.push(message.text());
			});
			await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
			await mounted(page);
		}, 120_000);

		afterAll(async () => {
			await page?.close();
			server?.close();
			if (root) await rm(root, { recursive: true, force: true });
		});

		it('applies Sass and CSS modules in components, scripts and islands', async () => {
			await checkStyles(page);
			expect(await animatedTo(page, '#one-title')).toEqual(['0.5']);
			expect(await animatedTo(page, '#two-title')).toEqual(['0.25']);
			for (const id of islands) {
				await page.locator(`#${id} button`).click();
				await page.locator(`#${id} button:text-is("1")`).waitFor();
			}
			expect(problems).toEqual([]);
		});

		it('loads each stylesheet and rule once', async () => {
			const links = [...rendered.styles.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
			expect(new Set(links).size).toBe(links.length);
			const css = await page.evaluate(() =>
				[...document.styleSheets].map((sheet) =>
					[...sheet.cssRules].map((rule) => rule.cssText).join('\n'),
				),
			);
			const all = css.join('\n');
			for (const name of ['root', 'base', 'one', 'two', 'card', 'card-title', 'small', 'large'])
				expect([...all.matchAll(new RegExp(`^\\._${name}_\\w{8} \\{`, 'gm'))], name).toHaveLength(
					1,
				);
			expect(all).not.toMatch(/@apply|@reference|@use/);
		});
	});
});
