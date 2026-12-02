# Rust target

xph can compile components to Rust instead of PHP. Each component becomes a Rust module with
typed `Props` and `Server` structs, so `rustc` checks the props you pass and the data your
server block returns. Templates, scoped CSS and browser scripts work the same as on the PHP
target and render the same HTML.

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
xph = { git = "https://github.com/sijad/xph" } # packages/xph-rust
```

Run `npx xph build` (or `npx xph dev`), then declare the module in your crate:

```rust
mod views;
```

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

### Rendering by name

When the component is only known at runtime, as in a framework's view engine, render it by id
with JSON props. Serde checks the JSON against `Props`:

```rust
let html = views::MANIFEST.render("Page", serde_json::json!({ "title": "Hello", "items": [] }))?;
// Invalid props: missing field `title` (in Page.xph)
```

The runtime has no web-framework dependencies. Integrations, such as a view engine for a web
framework, are built as separate crates on `xph::Component`, `xph::Manifest` (`render`,
`assets`, `file`) and `xph::Renderer`.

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

## Types

Props and Server contracts map to Rust types:

| TypeScript                                 | Rust                                                                       |
| ------------------------------------------ | -------------------------------------------------------------------------- |
| `string`, template literal types           | `String`                                                                   |
| `number`, number literals                  | `f64`                                                                      |
| `boolean`                                  | `bool`                                                                     |
| `'a' \| 'b'`                               | an enum in `types`, serialized as `"a"`/`"b"`                              |
| `T \| null`, `T \| undefined`, `x?: T`     | `Option<T>`                                                                |
| `string \| number` and other scalar mixes  | `xph::Scalar`                                                              |
| `T[]`                                      | `Vec<T>`                                                                   |
| `Record<string, T>`, index signatures      | `xph::IndexMap<String, T>`, keeping key order                              |
| `{ title: string; [key: string]: string }` | a struct with a `#[serde(flatten)] extra` map for the other keys           |
| `{ kind: 'a'; … } \| { kind: 'b'; … }`     | an enum tagged by `kind`: `#[serde(tag = "kind")]`, one variant per member |
| other unions of object or array types      | an untagged enum: serde picks the first variant that matches               |
| object types and interfaces                | a struct in `types`, named after the interface when it has one             |
| `unknown`, `any`                           | `serde_json::Value`                                                        |
| Server methods                             | `Box<dyn Fn(…) -> … + 'a>`                                                 |

Every generated type derives `Debug`, `Clone`, `PartialEq`, `Serialize` and `Deserialize`, and
structs derive `Default` when all their fields have one. Structurally identical types share one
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

Like the PHP target, the Rust target does not support tuples or recursive types.

## Differences from PHP

- `null` and `undefined` are both `None`, so `x === null` is true for a missing optional value.
- Props are checked when they are deserialized: JSON outside the declared types, such as an
  unknown union tag, is an `Invalid props` error, where PHP renders what it can.
- Struct fields serialize before index-signature keys, so spreading such an object orders its
  declared properties first.
- Reading a missing array index or dictionary key gives `undefined`, as in JavaScript.
- Slot callback arguments pass through JSON: `xph.slots.render('row', [item])` serializes
  `item`, and the callback deserializes it into its parameter type.
- The `debug` option has no effect; render errors name the components they passed through.
- The language server checks templates but does not provide Rust IntelliSense in server blocks.
