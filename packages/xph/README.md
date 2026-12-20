# xph

A fast, typesafe template engine built for both humans and LLMs.

Write Astro-like components with typed props, scoped CSS and bundled JavaScript, and compile
them to native JavaScript, PHP, Rust or Go.

[Website](https://xph.js.org/) · [Syntax reference](https://github.com/sijad/xph/blob/main/docs/reference.md) · [JavaScript guide](https://github.com/sijad/xph/blob/main/docs/js.md) · [PHP guide](https://github.com/sijad/xph/blob/main/docs/php.md) · [Rust guide](https://github.com/sijad/xph/blob/main/docs/rust.md) · [Go guide](https://github.com/sijad/xph/blob/main/docs/go.md) · [WordPress](https://www.npmjs.com/package/xph-wordpress) · [Laravel](https://github.com/sijad/xph-laravel)

## Get started

```sh
npx xph init my-site --template=js
```

Pick the starter for your server: `js`, `php`, `rust`, `go`, `laravel`, `laravel-rust`,
`laravel-go`, `wordpress-theme` or `wordpress-blocks`. Run it inside an existing project to
add xph to it; it asks before changing any of your files.

The website's [Getting started](https://xph.js.org/#get-started) section shows the full
commands for each starter, and a manual setup for JavaScript, PHP, Rust and Go.

## A component

```astro
---
export interface Props {
  title: string;
  items: string[];
}
export interface Server {
  heading: string;
}
---

<script is:server>
  return { heading: props.title.toUpperCase() };
</script>

<h1>{server.heading}</h1>
<ul>
  {props.items.map((item) => <li>{item}</li>)}
</ul>

<style>
  h1 { color: navy; }
</style>
```

`Props` are the component's inputs. The `<script is:server>` block runs on each request, in
your server's language (TypeScript here), and returns the `Server` data. Templates, styles and browser scripts
are the same on every target. See the [syntax reference](https://github.com/sijad/xph/blob/main/docs/reference.md),
and the [JavaScript](https://github.com/sijad/xph/blob/main/docs/js.md),
[PHP](https://github.com/sijad/xph/blob/main/docs/php.md),
[Rust](https://github.com/sijad/xph/blob/main/docs/rust.md) and
[Go](https://github.com/sijad/xph/blob/main/docs/go.md) guides for their server blocks.

## Coding agents

Every starter comes with an `AGENTS.md`. Agents can also use:

- `npx xph check --format=json`: diagnostics with fix hints
- `npx xph components`: each component's props, slots and server data
- `npx xph render Card --props='{"title":"Hi"}'`: a component's HTML, without starting
  the app; `--server` supplies server data instead of running server blocks
- `npx xph docs`: the docs for the installed version; `npx xph docs named slots` prints only
  the matching sections
- `npx xph agents`: adds the `AGENTS.md` rules to an existing project, or updates them

All the docs are also at <https://xph.js.org/llms-full.txt>.

## Tooling

- [VS Code](https://marketplace.visualstudio.com/items?itemName=xph.xph-vscode) and
  [Neovim](https://github.com/sijad/xph/tree/main/packages/neovim) support; other editors can
  use `xph lsp`.
- [`prettier-plugin-xph`](https://github.com/sijad/xph/tree/main/packages/prettier-plugin-xph)
  formats `.xph` files.
- `xph check` type-checks templates and JavaScript server blocks, and checks the syntax of PHP,
  Rust and Go ones with `php`, `rustfmt` and `gofmt`.
