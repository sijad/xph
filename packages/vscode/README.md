# xph for VS Code

Language support for `.xph` components: Astro-style syntax highlighting, diagnostics, TypeScript contract completion/hover, and component navigation.

Frontmatter, markup, expressions, browser scripts, and styles use Astro highlighting. `<script is:server>` blocks are highlighted as the project's server language: PHP (without requiring `<?php` tags), Rust, Go or TypeScript. The Astro extension is not required.

The server language comes from `target` in the nearest `xph.config.ts`, which must be a literal such as `target: 'js'`. The extension switches components of other targets than PHP from the `xph` language to `xph-rust`, `xph-go` or `xph-js`, shown in the status bar. Settings for a language need the matching id, so to cover every target write `"[xph][xph-rust][xph-go][xph-js]"`.

## Setup

Install [xph from the Marketplace](https://marketplace.visualstudio.com/items?itemName=xph.xph-vscode), or run:

```sh
code --install-extension xph.xph-vscode
```

The extension runs the xph installed in your project's `node_modules`, searching from the config file's folder up to the workspace folder, else `xph` on PATH. To use another CLI, set `xph.executable`:

```json
{
	"xph.executable": "/absolute/path/to/xph"
}
```

Node.js must be available on the extension host's PATH. Syntax errors in PHP, Rust and Go server blocks come from `php` (8.0+), `rustfmt` and `gofmt` on that PATH; without the tool, xph shows a warning instead. To use another PHP, set `php.executable` in `xph.config.ts`.

Startup errors appear in **View → Output → xph**.

## PHP

PHP formatting, completion, hover, go-to-definition and semantic diagnostics inside server blocks use an optional PHP language server. If the PHP Intelephense VS Code extension is installed, xph automatically uses its bundled server and your `intelephense` settings. No separate global installation is needed. xph starts its own stdio process for virtual PHP documents; it does not attach to the other extension’s running client.

For another backend or an explicit executable, configure `php.languageServer` in `xph.config.ts`. Project configuration takes precedence over automatic detection:

```ts
export default {
	target: 'php',
	srcDir: 'src',
	php: {
		languageServer: {
			command: 'intelephense',
			args: ['--stdio'],
		},
	},
};
```

Restart the xph extension host after configuration changes or installing Intelephense. Set `xph.php.autoDetect` to `false` to disable automatic discovery. For an explicit backend, the configured command must be available on the extension host's PATH (or use an absolute path). The bridge maps PHP results to `.xph` and preserves completion snippets and edits within server blocks. Rename, signature help and completion resolution are not supported yet.

## Rust, JavaScript and Go

For Rust projects (`target: 'rust'`), Rust completion, hover, go-to-definition, diagnostics and formatting inside server blocks use rust-analyzer. If the rust-analyzer VS Code extension is installed, xph uses the same executable it does (its bundled server, or `rust-analyzer.server.path`) and your `rust-analyzer` settings. xph runs it as a second process for the generated Rust modules, so build the crate once first. Set `xph.rust.autoDetect` to `false` to disable this, or configure `rust.languageServer` in `xph.config.ts`, which takes precedence.

For JavaScript projects (`target: 'js'`), completion, hover, go-to-definition, diagnostics and quick fixes in server blocks need no other extension: xph runs TypeScript itself, with your `tsconfig.json`. Server blocks keep their formatting.

For Go projects (`target: 'go'`), the same features use gopls: the Go extension's `go.alternateTools.gopls` setting, else `gopls` in `GOBIN`, `GOPATH/bin` or on `PATH`, with your `gopls` settings. xph runs it as a second process for the generated Go files, so build the components once first. Set `xph.go.autoDetect` to `false` to disable this, or configure `go.languageServer` in `xph.config.ts`, which takes precedence.

## Project discovery

At startup, the extension automatically finds the nearest `xph.config.ts` above the active or open `.xph` file, stopping at the workspace folder. If no parent config exists, it uses the sole config found inside that workspace folder. No VS Code config-path setting is needed. For workspaces containing multiple projects, open a `.xph` file in the desired project before reloading the window.

The xph Output panel shows the selected configuration, discovery of the installed Intelephense server, and PHP backend launch errors. An absolute backend command, such as a Mason executable path, works even when Mason's bin directory is absent from VS Code's PATH.

## Code actions

PHP code actions are available from the lightbulb or **Quick Fix…** inside a server block. Backend-provided Fix All actions also support VS Code's `editor.codeActionsOnSave` with `"source.fixAll": "explicit"`. Available fixes depend on the PHP server and its enabled features. The bridge supports edit-based actions and resolves deferred edits; all edits must stay within the current component's PHP blocks. Actions requiring backend commands, generated-wrapper edits, or changes to other files are omitted.

## Formatting

Use **Format Document** to format the full component. Prettier with the Astro plugin formats frontmatter, markup, expressions, browser scripts and styles; the PHP, Rust or Go language server formats server blocks. The language server loads your project's own Prettier and Astro plugin versions. These are optional dependencies: install them in the project to enable Astro formatting:

```sh
pnpm add -D prettier prettier-plugin-xph
```

[`prettier-plugin-xph`](https://github.com/sijad/xph/tree/main/packages/prettier-plugin-xph) brings the Astro plugin and also formats components from the command line (`prettier --write .`); installing `prettier-plugin-astro` directly works too. Prettier 3+ is required. If either package is absent, the rest of the component is preserved and server blocks are still formatted. Neither the Astro nor Prettier VS Code extension is required. To format on save:

```json
{
	"[xph][xph-rust][xph-go][xph-js]": {
		"editor.defaultFormatter": "xph.xph-vscode",
		"editor.formatOnSave": true
	}
}
```

Formatting uses project Prettier settings (including EditorConfig), with the editor's tab size and spaces setting as defaults. Each server block is formatted independently to preserve its scope and keep it out of Astro's JavaScript parser. It is indented like the rest of the component, whatever the language's formatter uses. The Astro formatting pass preserves each server block exactly, including whitespace and line endings. Without a language server, or before rust-analyzer has loaded the crate, server blocks remain unchanged while the rest of the component is formatted. Server block formatting is separate from code actions and does not require `source.fixAll` on save.

## Development

Build a local VSIX from the workspace root:

```sh
pnpm package:vscode
```

In VS Code, run **Extensions: Install from VSIX…** and select the `xph-vscode-<version>.vsix` it created in `packages/vscode`. Reload VS Code after installing. Rebuild and reinstall after changing the extension source.
