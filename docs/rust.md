# Rust target

xph compiles components to Rust. Each component becomes a Rust module with
typed `Props` and `Server` structs, so `rustc` checks the props you pass and the data your
server block returns. Templates, scoped CSS and browser scripts work the same as on the
other targets and render the same HTML.

## Setup

Set `target: 'rust'` in `xph.config.ts`. `outDir` is a Rust module directory inside your crate:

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
xph = "0.1"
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
xph = { version = "0.1.3", features = ["build"] }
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

The components are compiled into `OUT_DIR`, and the config's `outDir` is ignored. Cargo
reruns the build when `xph.config.ts`, a file in `srcDir` or a file a component imports
changes. xph warnings show up as Cargo warnings, and errors fail the build. The build script
looks for `node_modules/.bin/xph` in the crate directory and its parents. Set `XPH_BIN` or call
`Builder::program` to use another executable. `Builder::config` and `Builder::module` change
the config path and the module name.

For live reload, run `npx xph dev --cargo` next to a server that restarts on changes, such as
`cargo watch -x run`. It checks the components on each change without writing them, and debug
builds load its live reload script. Open pages reload once the restarted server renders the new
build. Release builds never load it.

The generated module contains:

| Item              | Contents                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `views::page`     | `Props`, `Server`, `render(&Props)`, `render_into(…)` and the `Page` unit struct implementing `xph::Component` |
| `views::types`    | Types shared by components: nested objects and string literal unions                                           |
| `views::Page`     | A re-export of each component's unit struct                                                                    |
| `views::MANIFEST` | Every component with its assets and embedded asset files                                                       |
| `assets/`         | Built CSS and JavaScript, also embedded in `MANIFEST.files`                                                    |

Generated files are owned by the build: don't edit them or put other files in `outDir`.

## Rendering

Render with typed props. Missing or mistyped props are compile errors:

```rust
use views::page;

let html: xph::Html = page::render(&page::Props {
    title: "Hello".into(),
    items: vec!["One".into(), "Two".into()],
})?;
```

Use `xph::Renderer` to collect the stylesheets and scripts of everything a response renders:

```rust
let mut renderer = xph::Renderer::new(&views::MANIFEST);
renderer.prepare(&["Page"])?; // before emitting styles
let body = renderer.render::<views::Page>(&props)?;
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

Components render only from typed props; there is no JSON or render-by-name entry point.
Rendering needs no serde. To turn data from a request or a database into props, in your code
where you choose how to handle bad input, use one of these:

- **`xph::Data`**: enable the `serde` feature of the `xph` crate, which implements
  `Serialize`/`Deserialize` for `xph::Data`, and convert with the `FromData`/`ToData` impls
  every generated type has:

  ```rust
  let data: xph::Data = serde_json::from_str(body)?;
  let props = <views::page::Props as xph::FromData>::from_data(data)?; // checked against Props
  let html = views::page::render(&props)?;
  ```

- **serde derives**: with `rust: { serde: true }` in `xph.config.ts` (and the `serde` feature),
  generated types also derive `Serialize` and `Deserialize`, for code that needs the traits on
  the types themselves, such as axum's `Json<views::page::Props>`. Both routes accept and
  produce the same JSON.

```toml
[dependencies]
xph = { version = "0.1", features = ["serde"] }
```

The runtime has no web-framework dependencies. Integrations, such as a view engine for a web
framework, are built as separate crates on `xph::Component`, `xph::Manifest` (`assets`,
`file`, `ids`) and `xph::Renderer`. A view engine that picks a component by name matches the
name to a component type itself.

## Server blocks

On the Rust target, `<script is:server>` holds the body of a Rust function that receives
`props: &Props` and returns `Server`:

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
    label: Box::new(|name: String| format!("{name}!")),
  }
</script>

<h1>{server.heading} ({server.count})</h1>
<p>{server.label(props.title)}</p>
```

Field names are snake case (`itemCount` becomes `item_count`). Server methods are boxed
closures (`Box<dyn Fn(String) -> String + 'a>`) that may borrow `props`; annotate their
parameter types. Shared types are available as `types::Name` inside the block.

### Checks

`xph build`, `xph check` and the editor check the syntax of server blocks with `rustfmt`, and
report errors at their line in the `.xph` file. Where `rustfmt` is not installed, they warn and
skip this check. They check syntax only: `cargo build` reports type errors.

### Editor support

`xph lsp` can proxy rust-analyzer for server blocks: completion, hover, go-to-definition,
diagnostics and formatting, with the crate's types, imports and dependencies. It runs its own rust-analyzer
process beside your editor's.

In VS Code, the xph extension uses the rust-analyzer of the installed rust-analyzer extension
(or its `rust-analyzer.server.path`) and your `rust-analyzer` settings. Set
`xph.rust.autoDetect` to `false` to turn this off. Elsewhere, or to choose the executable,
configure it in the project, which takes precedence:

```ts
export default {
	target: 'rust',
	rust: { languageServer: { command: 'rust-analyzer' } },
};
```

The client overlays the component's generated module with the block you are editing, so build
the crate once first. It finds the module in `outDir` or, with `xph::build`, in cargo's
`OUT_DIR`. rust-analyzer does not report diagnostics for files under `target/`, so with
`xph::build` you get completion, hover and definitions; `cargo build` still reports errors.
Formatting a component also formats its server block with rustfmt, through rust-analyzer. It
follows the `rustfmt.toml` that applies to the component's directory, except that the block is
indented like the rest of the component. It needs no build, and starts once rust-analyzer has
loaded the crate. A block with a syntax error is left as it is.

## Types

Props and Server contracts map to Rust types:

| TypeScript                                 | Rust                                                           |
| ------------------------------------------ | -------------------------------------------------------------- |
| `string`, template literal types           | `String`                                                       |
| `number`, number literals                  | `f64`                                                          |
| `boolean`                                  | `bool`                                                         |
| `'a' \| 'b'`                               | an enum in `types`, serialized as `"a"`/`"b"`                  |
| `T \| null`, `T \| undefined`, `x?: T`     | `Option<T>`                                                    |
| `string \| number` and other scalar mixes  | `xph::Scalar`                                                  |
| `T[]`                                      | `Vec<T>`                                                       |
| `Record<string, T>`, index signatures      | `xph::IndexMap<String, T>`, keeping key order                  |
| `{ title: string; [key: string]: string }` | a struct with an `extra` map for the other keys                |
| `{ kind: 'a'; … } \| { kind: 'b'; … }`     | an enum tagged by `kind`, one variant per member               |
| other unions of object or array types      | an untagged enum: the first variant that matches is taken      |
| object types and interfaces                | a struct in `types`, named after the interface when it has one |
| `unknown`, `any`                           | `xph::Data`                                                    |
| Server methods                             | `Box<dyn Fn(…) -> … + 'a>`                                     |

Every generated type derives `Debug`, `Clone` and `PartialEq`, and implements `xph::ToData` and
`xph::FromData`, which convert it to and from `xph::Data`, xph's dynamic value (JSON's shapes,
keeping `NaN`, `±Infinity` and key order). Structs derive `Default` when all their fields have
one. With `rust: { serde: true }`, they also derive `Serialize` and `Deserialize`. Structurally identical types share one
Rust type across components; colliding names are numbered.

A union is tagged when every member is an object with a required property whose single
literal value differs between members, like `kind` above. Its variants are named after the tag
values, and their structs omit the tag property. Other unions of objects and arrays are untagged,
with variants named after their kinds (`Object`, `List`, …). Untagged deserialization tries the
variants in order, so prefer tagged unions when members could match the same JSON. A union of
named interfaces is named after them, such as `ImageOrText`.

Templates use these types as TypeScript allows: `block.kind === 'image' ? block.src : block.body`
reads `src` and `body` from the variants that have them. Reading a property that a variant
lacks, which TypeScript's narrowing rules out, is a render error rather than a panic.

Like the other targets, the Rust target does not support tuples or recursive types.

## Differences from other targets

Templates accept the same expressions and render the same HTML on all targets: `null` and
`undefined` compare equal, spreads put declared properties first, numbers print the same way
(including `NaN` and `1e+21`), and build-time values are checked against their types. A render
error displays as `Render failed for component Page.xph`, naming the outermost
component; `Error::details()` has the original message and the
components it passed through. The differences that remain:

- Props are typed structs, so they can only hold what `Props` declares. Undeclared keys can't be passed, so spreading `props` does not
  forward them.
- Slot callback arguments pass through `xph::Data`: `xph.slots.render('row', [item])`
  converts `item`, and the callback converts it into its parameter type, so a missing
  non-optional argument is an error.
- The `debug` option has no effect, so render errors carry no source locations.
