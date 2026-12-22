# Rust target

xph compiles each component to a Rust module with typed `Props` and `Server` structs, so `rustc`
checks the props you pass and the data your server block returns.

## Setup

`npx xph init --template=rust` creates a Rust server. To add xph to an existing project, set
`target: 'rust'` in `xph.config.ts`. `outDir` is a Rust module directory inside your crate:

```ts
export default {
	target: 'rust',
	srcDir: 'components',
	outDir: 'src/views', // the default for the Rust target
	assetBase: '/assets/',
};
```

Add the runtime crate:

```toml
[dependencies]
xph = "0.2"
```

Run `npx xph build` (or `npx xph dev`), then declare the module in your crate:

```rust
mod views;
```

### Building from `build.rs`

To build with `cargo build` instead, with no separate step and no generated files in `src/`,
enable the runtime crate's `build` feature for a build script. It runs the `xph` CLI, so
Node.js and the `xph` npm package are still required:

```toml
[build-dependencies]
xph = { version = "0.2.0", features = ["build"] }
```

```rust
// build.rs
fn main() {
    xph::build::Builder::new().build();
}
```

```rust
// src/main.rs: declares `mod views`
include!(concat!(env!("OUT_DIR"), "/xph.rs"));
```

The config's `outDir` is ignored. Cargo rebuilds when the config, a component or a file it
imports changes. The build script looks for `node_modules/.bin/xph` in the crate directory and
its parents; set `XPH_BIN` or call `Builder::program` to use another executable.
`Builder::config` and `Builder::module` change the config path and the module name.

For live reload, run `npx xph dev --cargo` next to a server that restarts on changes, such as
`cargo watch -x run`.

The generated module contains:

| Item              | Contents                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `views::page`     | `Props`, `Server`, `render(&Props)`, `render_into(…)` and the `Page` unit struct implementing `xph::Component` |
| `views::types`    | Types shared by components: nested objects and string literal unions                                           |
| `views::Page`     | A re-export of each component's unit struct                                                                    |
| `views::MANIFEST` | Every component with its assets and embedded asset files                                                       |
| `assets/`         | Built CSS and JavaScript, also embedded in `MANIFEST.files`                                                    |

Don't edit these files or put others in `outDir`.

## Rendering

Rendering is async, so server blocks can await. Render with typed props; missing or mistyped
props are compile errors:

```rust
use views::page;

let html: xph::Html = page::render(&page::Props {
    title: "Hello".into(),
    items: vec!["One".into(), "Two".into()],
})
.await?;
```

Code that is not async, such as a `main` without a runtime, can run a render with
`xph::block_on(page::render(&props))`. It runs on the current thread, so a server block that
awaits something must not need another runtime, such as tokio's timers or sockets.

Use `xph::Renderer` to collect the stylesheets and scripts of everything a response renders:

```rust
let mut renderer = xph::Renderer::new(&views::MANIFEST);
renderer.prepare(&["Page"])?; // before emitting styles
let body = renderer.render::<views::Page>(&props).await?;
let head = renderer.styles(); // <link rel="stylesheet" …>
let tail = renderer.scripts(); // <script type="module" …>
```

Serve the files under `assetBase`. They are embedded in the binary:

```rust
if let Some(file) = views::MANIFEST.file(name) {
    // respond with file.content_type and file.bytes
}
```

### Props from other sources

To turn data from a request or a database into props, enable the `serde` feature of the `xph`
crate and use one of these, which accept the same JSON:

- **`xph::Data`**: deserialize it, and convert with the `FromData`/`ToData` impls every
  generated type has:

  ```rust
  let data: xph::Data = serde_json::from_str(body)?;
  let props = <views::page::Props as xph::FromData>::from_data(data)?; // checked against Props
  let html = views::page::render(&props).await?;
  ```

- **serde derives**: with `rust: { serde: true }` in `xph.config.ts`, generated types also derive
  `Serialize` and `Deserialize`, for code such as axum's `Json<views::page::Props>`.

```toml
[dependencies]
xph = { version = "0.2", features = ["serde"] }
```

### Errors

A render error displays only the outermost component, such as
`Render failed for component Page.xph`, so that details don't leak into pages.
`Error::details()` has the original message and the components it passed through.

### Futures and threads

Components call each other directly, so a page's future is `Send`, as multithreaded servers
such as axum need, when everything its server blocks hold across an `.await` is. On a
single-threaded host such as Cloudflare Workers, server blocks can await futures that are not
`Send`. One exception: a component that passes slot content to itself (`<xph.self>` with
children) makes the page's future not `Send`.

## Server blocks

On the Rust target, `<script is:server>` holds the body of an async Rust function that receives
`props: &Props` and ends in `Server { … }`. It can `.await`, and `?` works on any error type:

```astro
---
export interface Props {
  title: string;
  items: string[];
}
export interface Server {
  heading: string;
  count: number;
  label(name: string): string;
}
---

<script is:server>
  Server {
    heading: props.title.to_uppercase(),
    count: props.items.len() as f64,
    label: |name: String| format!("{name}!"),
  }
</script>

<h1>{server.heading} ({server.count})</h1>
<p>{server.label(props.title)}</p>
```

Field names are snake case (`itemCount` becomes `item_count`). Server methods are closures,
which may borrow `props`. Each is a type parameter of `Server` (`Server<LabelFn>` where
`LabelFn: Fn(String) -> String`), so calling one is a direct call. Shared types are available
as `types::Name` inside the block.

xph adds the `Ok` to the block's value. A `return` leaves the function, which returns a
`Result`, so it is `return Ok(Server { … })` or `return Err(…)`. An error the block returns
fails the render, like any render error. An `xph::Error` keeps its
code (`xph::Error::new(…).with_code("not_found")`), so the code that answers the request can
tell what failed with `error.code()`.

### Checks

`xph build`, `xph check` and the editor check the syntax of server blocks with `rustfmt`, and
report errors at their line in the `.xph` file. Where `rustfmt` is not installed, they warn and
skip this check. They check syntax only: `cargo build` reports type errors.

`xph check` also reports the errors and warnings of rust-analyzer in server blocks, when it is
installed and the crate was built once. It misses some that `cargo build` finds, such as those of
the borrow checker. `--no-lsp` skips this.

### Editor support

`xph lsp` can proxy rust-analyzer for server blocks: completion, hover, go-to-definition,
diagnostics, code actions and formatting. Build the crate once first.

The VS Code extension and the Neovim plugin find rust-analyzer themselves. Elsewhere, or to
choose the executable, configure it in the project:

```ts
export default {
	target: 'rust',
	rust: { languageServer: { command: 'rust-analyzer' } },
};
```

## Types

Props and Server contracts map to Rust types:

| TypeScript                                 | Rust                                                            |
| ------------------------------------------ | --------------------------------------------------------------- |
| `string`, template literal types           | `String`                                                        |
| `number`, number literals                  | `f64`                                                           |
| `boolean`                                  | `bool`                                                          |
| `'a' \| 'b'`                               | an enum in `types`, serialized as `"a"`/`"b"`                   |
| `T \| null`, `T \| undefined`, `x?: T`     | `Option<T>`                                                     |
| `string \| number` and other scalar mixes  | `xph::Scalar`                                                   |
| `T[]`                                      | `Vec<T>`                                                        |
| `Record<string, T>`, index signatures      | `xph::IndexMap<String, T>`, keeping key order                   |
| `{ title: string; [key: string]: string }` | a struct with an `extra` map for the other keys                 |
| `{ kind: 'a'; … } \| { kind: 'b'; … }`     | an enum tagged by `kind`, one variant per member                |
| other unions of object or array types      | an untagged enum: the first variant that matches is taken       |
| object types and interfaces                | a struct in `types`, named after the interface when it has one  |
| `unknown`, `any`                           | `xph::Data`                                                     |
| Server methods                             | a closure: a type parameter of `Server` bounded by `Fn(…) -> …` |

Every generated type derives `Debug`, `Clone` and `PartialEq`, and structs derive `Default` when
all their fields have one. Structurally identical types share one Rust type across components.

A union is tagged when every member is an object with a required property whose single
literal value differs between members, like `kind` above. Its variants are named after the tag
values, and their structs omit the tag property. Other unions name variants after their kinds
(`Object`, `List`, …); prefer tagged unions when members could match the same JSON. A union of
named interfaces is named after them, such as `ImageOrText`.

Templates use these types as TypeScript allows: `block.kind === 'image' ? block.src : block.body`
reads `src` and `body` from the variants that have them. Reading a property that a variant
lacks, which TypeScript's narrowing rules out, is a render error rather than a panic.

Tuples and recursive types are not supported.

## Differences from other targets

Templates render the same HTML on all targets. The differences:

- Props only hold what `Props` declares, so spreading `props` can't forward undeclared keys.
- A missing non-optional slot callback argument is a render error.
- The `debug` option has no effect, so render errors carry no source locations.
