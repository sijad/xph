# xph for VS Code

Language support for [xph](https://xph.js.org/) components: highlighting, diagnostics, completion, hover, go-to-definition and formatting, including `<script is:server>` blocks in TypeScript, PHP, Rust or Go.

## Setup

Install [xph from the Marketplace](https://marketplace.visualstudio.com/items?itemName=xph.xph-vscode), or run:

```sh
code --install-extension xph.xph-vscode
```

The extension needs Node.js on PATH and runs the xph installed in your project, else `xph` on PATH. Set `xph.executable` to an absolute path to use another one.

It uses the `xph.config.ts` nearest to the open `.xph` file. If a workspace has several projects, open a file of the one you want, then reload the window. Reload it after config changes too.

## Server blocks

The language comes from `target` in `xph.config.ts`, which must be a literal such as `target: 'js'`. Completion, hover, go-to-definition and diagnostics then come from:

| Target | Language server                                                 | Turn off with                  |
| ------ | --------------------------------------------------------------- | ------------------------------ |
| `js`   | Built in, with your `tsconfig.json`                             |                                |
| `php`  | The PHP Intelephense extension                                  | `"xph.php.autoDetect": false`  |
| `rust` | The rust-analyzer extension                                     | `"xph.rust.autoDetect": false` |
| `go`   | `gopls`, from the Go extension's settings, `GOPATH/bin` or PATH | `"xph.go.autoDetect": false`   |

Your settings for those extensions apply. Build Rust and Go components once first. To use another language server, set it in `xph.config.ts`, which takes precedence:

```ts
export default {
	target: 'php',
	php: { languageServer: { command: 'phpactor', args: ['language-server'] } },
};
```

Syntax errors in PHP, Rust and Go blocks come from `php` (8.0+), `rustfmt` and `gofmt` on PATH.

## Formatting

**Format Document** formats server blocks with the language server; JavaScript ones are left as they are. To format the rest of the component, install Prettier 3+ and the plugin in your project:

```sh
npm install --save-dev prettier prettier-plugin-xph
```

To format on save:

```json
{
	"[xph][xph-rust][xph-go][xph-js]": {
		"editor.defaultFormatter": "xph.xph-vscode",
		"editor.formatOnSave": true
	}
}
```

Components have a language id per target: `xph` for PHP, and `xph-rust`, `xph-go` and `xph-js`. List them all to cover every target.

## Troubleshooting

**View → Output → xph** shows the config and language servers in use, and startup errors.

## Development

Run `pnpm package:vscode` from the workspace root, then **Extensions: Install from VSIX…** with the `.vsix` it creates in `packages/vscode`.
