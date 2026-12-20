# xph for Neovim

Requires Neovim 0.11+, Node.js 22+, and the built xph CLI. The plugin provides `.xph` file detection, Astro-style highlighting with embedded PHP, and a client for `xph lsp`. It uses Neovim's built-in LSP and syntax runtime; no `nvim-lspconfig`, Astro plugin, or PHP language server is required.

## Install

From this workspace, run `pnpm build`. Add this to your `init.lua`, replacing both paths:

```lua
vim.opt.runtimepath:prepend('/absolute/path/to/xph/packages/neovim')

require('xph').setup({
  cmd = { 'node', '/absolute/path/to/xph/packages/xph/dist/cli.js', 'lsp' },
})

vim.cmd('syntax enable')
```

The Neovim runtime lives separately in `packages/neovim` and is not included in the `xph` npm package. Clone this repository and add that directory to your runtime path as shown above. If you installed the xph CLI through npm and `xph` is already on PATH, use `require('xph').setup()` without a `cmd` override. Configure the runtime path before calling `setup()`.

Restart Neovim and open a `.xph` file. The client starts in the nearest directory containing `xph.config.ts`, falling back to the nearest `package.json` or `.git`, then the file's directory. Each project gets its own server, and the CLI loads that project's PHP configuration. Calling `setup()` also attaches to existing xph buffers.

## lazy.nvim

Install the CLI with `npm install -g xph` so `xph` is on PATH, then add this
spec to your [lazy.nvim](https://lazy.folke.io/spec) plugin list:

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

The repository contains multiple packages, so the configuration adds
`packages/neovim` to the runtime path before calling `setup()`. `lazy = false`
loads the setup at startup so `.xph` file detection is registered before files
are opened. The language server starts only for xph buffers.

For a plugin file such as `lua/plugins/xph.lua` in a configuration that imports
`plugins`, prefix the table above with `return`.

If the CLI is not on PATH, pass a `cmd` override to `setup()` as in the manual
installation example. The Neovim runtime is installed from GitHub; the CLI is
installed separately. Add other options, such as `treesitter = true` or
`on_attach`, to the same setup call.

### lazy.nvim with Tree-sitter

To enable Tree-sitter, replace the xph spec above with this combined spec (or
return this list from `lua/plugins/xph.lua`):

```lua
return {
  {
    'nvim-treesitter/nvim-treesitter',
    branch = 'main',
    lazy = false,
    build = ':TSUpdate',
    config = function()
      require('nvim-treesitter').install({ 'astro', 'php_only', 'typescript', 'css' })
    end,
  },
  {
    'sijad/xph',
    lazy = false,
    dependencies = { 'nvim-treesitter/nvim-treesitter' },
    config = function(plugin)
      vim.opt.runtimepath:prepend(plugin.dir .. '/packages/neovim')
      require('xph').setup({ treesitter = true })
    end,
  },
}
```

This example uses nvim-treesitter's `main` API. Check its
[requirements](https://github.com/nvim-treesitter/nvim-treesitter#requirements):
currently Neovim 0.12+, a C compiler, `tar`, `curl`, and `tree-sitter-cli` 0.26.1+
are required. Parser installation is asynchronous; wait for it to finish, then
reopen your `.xph` buffer. xph uses Vim syntax until the parsers and queries are
available.

For Neovim 0.11, keep nvim-treesitter's compatible `master` branch and install
`astro`, `php_only`, `typescript`, and `css` through that branch's existing
`ensure_installed` configuration or `:TSInstall`. Enable `treesitter = true` in
the xph setup call; do not use the `main` installation API above on `master`.

If you already configure nvim-treesitter, merge the parser list into that setup
and add the dependency and `treesitter = true` to your existing xph spec instead
of configuring either plugin twice.

## Editing

Diagnostics appear through `vim.diagnostic`. Hover, TypeScript contract completion, and Go to Definition use the same server as VS Code. Component tags/imports navigate to component files; contract properties, constants, and TypeScript references navigate to their source declarations.

Use `K` for hover and `<C-x><C-o>` in Insert mode for LSP completion. For a buffer-local definition mapping and automatic completion, pass an `on_attach` callback:

```lua
require('xph').setup({
  -- Set cmd here if xph is not on PATH.
  on_attach = function(client, bufnr)
    vim.keymap.set('n', 'gd', vim.lsp.buf.definition, { buffer = bufnr })
    vim.lsp.completion.enable(true, client.id, bufnr, { autotrigger = true })
  end,
})
```

For a project with `target: 'rust'` in `xph.config.ts`, hover, completion, diagnostics, and formatting in server blocks come from rust-analyzer. The plugin reuses the `rust_analyzer` command your Neovim LSP config runs (for example, from Mason), otherwise the `rust-analyzer` on PATH, unless `rust.languageServer` is set in `xph.config.ts`. It runs as a second rust-analyzer process; pass `rust = false` to disable it.

For `target: 'js'`, they need no other language server.

For `target: 'go'`, they come from gopls the same way: the plugin reuses the `gopls` command of your Neovim LSP config, otherwise the `gopls` on PATH, unless `go.languageServer` is set in `xph.config.ts`. Pass `go = false` to disable it.

Call `setup()` once with your combined options. It accepts Neovim LSP client options such as `cmd`, `capabilities`, and `on_attach`. Existing completion plugins can supply their capabilities through the same options. See [Neovim's LSP documentation](https://neovim.io/doc/user/lsp/).

Syntax highlighting reuses Neovim's Astro, TypeScript, HTML, CSS, and PHP syntax files. Server PHP blocks do not need `<?php` tags. PHP strings and comments can contain `</script>` without ending the highlighting region. Highlighting works before the language server starts.

## Tree-sitter highlighting

Neovim already supports Astro through `nvim-treesitter`. xph reuses that parser and its highlight queries, with separate xph injection rules to parse `<script is:server>` bodies using `php_only`, `rust` when `xph.config.ts` sets `target: 'rust'`, `go` for `target: 'go'`, or `typescript` for `target: 'js'` (install the matching parser for those projects). Ordinary `.astro` buffers keep their existing queries. Frontmatter, expressions, and browser scripts use TypeScript; styles use CSS.

Install the `astro`, `php_only`, `typescript`, and `css` parsers and their queries using your existing `nvim-treesitter` installation. On its `main` branch (see the requirements above):

```lua
require('nvim-treesitter').install({ 'astro', 'php_only', 'typescript', 'css' })
```

Or use `:TSInstall astro php_only typescript css`. After installation finishes, enable highlighting in your existing setup call and reopen the buffer:

```lua
require('xph').setup({
  treesitter = true,
  -- Include your cmd and on_attach options here as needed.
})
```

The injection queries adapt [nvim-treesitter’s Astro queries](https://github.com/nvim-treesitter/nvim-treesitter/tree/main/runtime/queries/astro); their license is included in `queries/xph/nvim-treesitter-LICENSE.txt`.

No xph parser needs to be installed. The plugin loads the installed Astro binary under a separate query namespace, so PHP is not also injected as TypeScript. If the required parsers or highlight queries are unavailable, it keeps Vim syntax highlighting. Tree-sitter is opt-in; omit the option or set `treesitter = false` for Vim syntax.

The Astro parser uses HTML script boundaries: a literal `</script>` inside a PHP string or comment can terminate its script node early. Use Vim syntax for components containing those literals; its PHP rules handle them. Fixing this in Tree-sitter would require changing the upstream parser.

Syntax errors in PHP, Rust and Go server blocks come from `php` (8.0+), `rustfmt` and `gofmt` on Neovim's PATH; without the tool, xph shows a warning instead. To use another PHP, set `php.executable` in `xph.config.ts`.

For PHP LSP diagnostics, formatting, completion, hover, navigation, and code actions, xph automatically discovers a PHP client running in the same project, then a configured `intelephense` or `phpactor` server, then `intelephense` on Neovim's PATH. Mason-resolved commands are supported. Configure the PHP server before opening an xph buffer. Its executable, arguments, settings, and initialization options are passed to xph, which starts a separate stdio process for its virtual PHP documents. Discovery supports command lists; Lua command functions and editor callbacks are not forwarded.

An explicit `php.languageServer` in `xph.config.ts` takes precedence. Set `php = false` in `require('xph').setup({...})` to disable editor discovery. This option does not disable a backend explicitly configured in the project.

Use `vim.lsp.buf.format()` for formatting and `vim.lsp.buf.code_action()` inside a PHP server block for backend-provided fixes. If no PHP backend is available, formatting preserves PHP contents exactly. The rest of the component can still be formatted when the project's optional Prettier and Astro plugin dependencies are installed.

Inspect clients with `:checkhealth vim.lsp` and diagnostics with `:lua vim.diagnostic.open_float()`. If attachment fails, verify the CLI path and run `xph lsp` from your project directory.

## Validation

`pnpm build && pnpm exec vitest run tests/neovim.test.ts` runs a headless Neovim check against the real CLI, covering file detection, highlighting, project configuration, diagnostics, completion, hover, and definition ranges. The test is skipped when Neovim is unavailable. A second test checks real Tree-sitter PHP captures, injection boundaries, Astro query isolation, and fallback behavior when the parsers and queries are installed at Neovim’s default `data/site` directory. Set `XPH_NVIM_TS_RUNTIME` to test a different installation directory.
