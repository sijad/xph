# xph for Neovim

File detection, highlighting and the `xph lsp` client for [xph](https://xph.js.org/) components. Requires Neovim 0.11+ and Node.js 22+.

## Install

Install the CLI with `npm install -g xph`, then add the plugin with [lazy.nvim](https://lazy.folke.io/spec):

```lua
{
  'sijad/xph',
  lazy = false,
  config = function(plugin)
    vim.opt.runtimepath:prepend(plugin.dir .. '/packages/neovim')
    require('xph').setup()
  end,
}
```

Without a plugin manager, clone this repository and do the same in `init.lua`:

```lua
vim.opt.runtimepath:prepend('/absolute/path/to/xph/packages/neovim')
require('xph').setup()
```

If `xph` is not on PATH, pass the command: `setup({ cmd = { '/path/to/xph', 'lsp' } })`.

## Options

Call `setup()` once. It accepts Neovim's LSP client options, such as `cmd`, `capabilities` and `on_attach`:

```lua
require('xph').setup({
  on_attach = function(client, bufnr)
    vim.keymap.set('n', 'gd', vim.lsp.buf.definition, { buffer = bufnr })
    vim.lsp.completion.enable(true, client.id, bufnr, { autotrigger = true })
  end,
})
```

`vim.lsp.buf.format()` formats the component. Everything outside server blocks needs `prettier` and `prettier-plugin-xph` installed in your project.

## Server blocks

The language comes from `target` in `xph.config.ts`. JavaScript needs no other language server. For the others, xph runs the server from your Neovim LSP config, else the one on PATH:

| Target | Language server            | Turn off with  |
| ------ | -------------------------- | -------------- |
| `php`  | `intelephense`, `phpactor` | `php = false`  |
| `rust` | `rust_analyzer`            | `rust = false` |
| `go`   | `gopls`                    | `go = false`   |

Configure that server before opening a component, and build Rust and Go components once first. A `languageServer` set in `xph.config.ts` takes precedence.

Syntax errors in PHP, Rust and Go blocks come from `php` (8.0+), `rustfmt` and `gofmt` on PATH.

## Tree-sitter

Highlighting uses Vim syntax by default. To use Tree-sitter, install these parsers with [nvim-treesitter](https://github.com/nvim-treesitter/nvim-treesitter), plus `rust` or `go` for those targets:

```vim
:TSInstall astro php_only typescript css
```

Then pass `treesitter = true` to `setup()` and reopen the buffer. Without the parsers, xph keeps Vim syntax.

A literal `</script>` in a PHP string or comment ends Tree-sitter highlighting of the block early; Vim syntax handles it.

## Troubleshooting

Run `:checkhealth vim.lsp`. If the client doesn't attach, check that `xph lsp` runs from your project directory.

The Tree-sitter queries adapt [nvim-treesitter's Astro queries](https://github.com/nvim-treesitter/nvim-treesitter/tree/main/runtime/queries/astro); see `queries/xph/nvim-treesitter-LICENSE.txt`.
