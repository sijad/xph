# xph

A fast, typesafe template engine built for both humans and LLMs.

Write Astro-like components with type-checked props, scoped CSS and bundled JavaScript,
and compile them to native PHP, Rust or Go. Coding agents get the same footing as people:
an `AGENTS.md` in every starter, version-matched docs from `xph docs`, and machine-readable
diagnostics with fix hints from `xph check --format=json`.

[Website](https://xph.js.org/) · [Syntax reference](https://github.com/sijad/xph/blob/main/docs/reference.md) · [Rust guide](https://github.com/sijad/xph/blob/main/docs/rust.md) · [Go guide](https://github.com/sijad/xph/blob/main/docs/go.md) · [WordPress integration](https://www.npmjs.com/package/xph-wordpress) · [Laravel integration](https://github.com/sijad/xph-laravel)

## Get started

Pick a starter on the website's [Getting started](https://xph.js.org/#get-started) section:
a PHP site, a Rust binary, a Go program, Laravel, Laravel Rust, Laravel Go, a WordPress theme
or WordPress blocks. Each
shows every command to run, including the ones that come before xph, such as
`laravel new`.

`xph init` downloads the starter from the [`templates/`](https://github.com/sijad/xph/tree/main/templates)
directory on GitHub, at the tag of the installed xph version. It creates a project, or adds xph
to an existing one without overwriting files, along with an `AGENTS.md` for coding agents.
When it needs to change files you already have, such as adding routes or the `xph` crate, it
shows the diff and asks first; `--yes` makes the changes without asking. `--template` also
takes a local directory or `github:owner/repo/path#ref`, laid out the same way. The sections
below set up a project by hand.

## Components

A component declares its inputs as `Props`. Request-time work goes in a
`<script is:server>` block, written in the target's language, which returns the data
described by `Server`:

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
  return ['heading' => strtoupper($props['title'])];
</script>

<h1>{server.heading}</h1>
<ul>
  {props.items.map((item) => <li>{item}</li>)}
</ul>

<style>
  h1 { color: navy; }
</style>
```

On the Rust target, the server block is the body of a Rust function that receives
`props: &Props` and returns `Server`:

```astro
<script is:server>
  Server {
    heading: props.title.to_uppercase(),
  }
</script>
```

On the Go target, it is the body of a Go function that receives `props *Props` and returns
`Server`, with exported field names:

```astro
<script is:server>
  import "strings"

  return Server{Heading: strings.ToUpper(props.Title)}
</script>
```

Templates, styles and browser scripts are the same on every target and render the same
HTML. The [syntax reference](https://github.com/sijad/xph/blob/main/docs/reference.md)
covers them.

## Render with PHP

```sh
npm install --save-dev xph
```

Put the component in `src/Page.xph` and create `xph.config.ts`:

```ts
export default {
	srcDir: 'src',
	outDir: 'public/dist',
	assetBase: '/dist/assets/',
};
```

Run `npx xph build`, or `npx xph dev` to rebuild on changes, then create
`public/index.php`:

```php
<?php
require __DIR__ . '/dist/xph.php';
$renderer = \Xph\renderer(['Page']);
?>
<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <title>Hello from xph</title>
    <?php echo $renderer->styles(); ?>
</head>
<body>
    <?php echo $renderer->render('Page', ['title' => 'Hello', 'items' => ['One', 'Two']]); ?>
    <?php echo $renderer->scripts(); ?>
</body>
</html>
```

Register every page component with `renderer()` before calling `styles()` so its CSS
and component dependencies are included. Component names are relative to `srcDir`,
without the `.xph` extension. Serve it with `php -S localhost:8080 -t public`.

## Render with Rust

Each component compiles to a Rust module with typed `Props` and `Server` structs, so
`rustc` checks the props you pass and the data your server block returns.

```sh
npm install --save-dev xph
```

Put the component in `components/Page.xph` and create `xph.config.ts`:

```ts
export default {
	target: 'rust',
	srcDir: 'components',
	assetBase: '/assets/',
};
```

Add the [`xph` crate](https://github.com/sijad/xph/tree/main/packages/xph-rust), and
compile the components on `cargo build` from a build script:

```toml
[dependencies]
xph = "0.1.2"

[build-dependencies]
xph = { version = "0.1.2", features = ["build"] }
```

```rust
// build.rs
fn main() {
    xph::build::Builder::new().build();
}
```

```rust
// src/main.rs
include!(concat!(env!("OUT_DIR"), "/xph.rs")); // declares `mod views`

fn main() -> xph::Result<()> {
    let mut renderer = xph::Renderer::new(&views::MANIFEST);
    renderer.prepare(&["Page"])?;
    let body = renderer.render::<views::Page>(&views::page::Props {
        title: "Hello".into(),
        items: vec!["One".into(), "Two".into()],
    })?;
    println!("{}{body}{}", renderer.styles(), renderer.scripts());
    Ok(())
}
```

Assets are embedded in the binary: serve `views::MANIFEST.file(name)` under `assetBase`.
The [Rust guide](https://github.com/sijad/xph/blob/main/docs/rust.md) covers rendering
without a build script, type mapping and converting request data into props.

## Render with Go

All components compile to one Go package with a typed props struct per component, so the Go
compiler checks the props you pass and the data your server block returns. With
`target: 'go'` and `srcDir: 'components'` in `xph.config.ts`, `npx xph build` writes the
`views` package; add the [`xph-go` runtime module](https://github.com/sijad/xph/tree/main/packages/xph-go)
and render:

```sh
go get github.com/sijad/xph/packages/xph-go
```

```go
//go:generate npx xph build

renderer := xph.NewRenderer(views.Manifest)
body, err := views.Page.RenderWith(renderer, views.PageProps{
	Title: "Hello",
	Items: []string{"One", "Two"},
})
fmt.Println(renderer.Styles() + string(body) + renderer.Scripts())
```

Assets are embedded in the binary: serve `views.Manifest.Handler()` under `assetBase`. The
[Go guide](https://github.com/sijad/xph/blob/main/docs/go.md) covers decoding JSON into props,
type mapping and Laravel Go.

## Coding agents

xph syntax looks like Astro's, so agents tend to write Astro code. These commands help them
correct course:

- `npx xph check --format=json` reports diagnostics as JSON with stable codes and fix hints.
  Pass component files, such as `npx xph check src/Card.xph`, to report only theirs.
- `npx xph components` lists each component's props, server data, slots and children.
- `npx xph docs` prints the syntax reference of the installed version (`rust`, `go`, `start`
  and `all` print other guides).
- `npx xph init` writes an `AGENTS.md` section with xph's rules, kept between
  `<!-- xph:start -->` markers so running it again updates it, and a `CLAUDE.md` that
  imports it.

The whole documentation is also at <https://xph.js.org/llms-full.txt>.

## Formatting

[`prettier-plugin-xph`](https://github.com/sijad/xph/tree/main/packages/prettier-plugin-xph)
formats `.xph` components in the same Prettier run as the rest of the project, keeping
server blocks as written. `init` sets it up; to add it by hand:

```sh
npm install --save-dev prettier prettier-plugin-xph
echo '{ "plugins": ["prettier-plugin-xph"] }' > .prettierrc
```

`xph check` is the linter: it type-checks templates and checks server-block syntax.

## Editors

- [VS Code](https://github.com/sijad/xph/tree/main/packages/vscode): syntax highlighting,
  diagnostics, completion, and navigation.
- [Neovim](https://github.com/sijad/xph/tree/main/packages/neovim): file detection,
  highlighting, and language-server setup.
- Other LSP clients can launch `xph lsp`. IntelliSense in server blocks uses a PHP language
  server, rust-analyzer or gopls, installed separately; see the editor guides.
