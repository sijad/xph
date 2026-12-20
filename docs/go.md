# Go target

xph compiles components to Go. All components become one Go package with a
typed props struct per component, so the Go compiler checks the props you pass and the data
your server block returns. Templates, scoped CSS and browser scripts work the same as on the
other targets and render the same HTML.

## Setup

Set `target: 'go'` in `xph.config.ts`. `outDir` is the package directory, and its name is
the package name:

```ts
export default {
	target: 'go',
	srcDir: 'components',
	outDir: 'views', // the default for the Go target
	assetBase: '/assets/',
};
```

Add the runtime module, which uses only the standard library:

```sh
go get github.com/sijad/xph/packages/xph-go
```

Then run `npx xph build` (or `npx xph dev`, which rebuilds on changes). To build with
`go generate ./...`, add a directive to a file in your main package:

```go
//go:generate npx xph build
```

From another directory, pass the config's path: `//go:generate npx xph build ../../xph.config.ts`.
Node.js and the `xph` npm package are needed to compile components, but not to build or run
the program. Commit the generated package, so `go build` and `go install` work without Node.

The generated package contains:

| Item                                  | Contents                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `views.PageProps`, `views.PageServer` | The component's props and server structs                                       |
| `views.Page`                          | An `xph.Component[PageProps]` with `Render` and `RenderWith`                   |
| Shared types such as `views.Image`    | Nested objects, string literal unions and unions of objects, in `types.xph.go` |
| `views.Manifest`                      | Every component with its assets, and the asset files embedded with `go:embed`  |
| `assets/`                             | Built CSS and JavaScript, embedded in `Manifest.Files`                         |

Generated files end in `.xph.go` and are owned by the build: don't edit them. Other files in
outDir, such as one holding the `go:generate` directive, are kept. Components with the same
file name in different directories are named after their paths, such as `UIButton` for
`ui/Button.xph`.

## Rendering

Render with typed props:

```go
html, err := views.Page.Render(views.PageProps{
	Title: "Hello",
	Items: []string{"One", "Two"},
})
```

`xph.HTML` is a string type. Convert it with `template.HTML(html)` to put it in an
`html/template` view.

Use `xph.Renderer` to collect the stylesheets and scripts of everything a response renders:

```go
renderer := xph.NewRenderer(views.Manifest)
if err := renderer.Prepare("Page"); err != nil { // before emitting styles
	return err
}
body, err := views.Page.RenderWith(renderer, props)
head := renderer.Styles()  // <link rel="stylesheet" …>
tail := renderer.Scripts() // <script type="module" …>
```

Serve the files under `assetBase`. They are embedded in the binary:

```go
mux.Handle("/assets/", http.StripPrefix("/assets/", views.Manifest.Handler()))
```

`Manifest.File(name)` returns a file's bytes and content type, for routers that need them.

### Props from other sources

Every generated type has `MarshalJSON` and `UnmarshalJSON` methods, so `encoding/json` decodes
props from a request body or a database:

```go
var props views.PageProps
if err := json.Unmarshal(body, &props); err != nil {
	// "missing field `title`", "unknown variant `video`, expected `image` or `text`", …
}
```

Decoding checks what Go's types can't express: required fields, the allowed values of string
literal unions, and union tags. Dictionaries keep their key order. `xph.ToData`, `xph.FromData`
and `xph.Cast` convert values to and from `xph.Data` the same way.

The runtime has no web-framework dependencies. Integrations, such as a view engine for a web
framework, build on `xph.Component`, `xph.Manifest` (`AssetsOf`, `File`, `IDs`) and
`xph.Renderer`. A view engine that picks a component by name matches the name to a component
value itself.

### Laravel Go

`npx xph init --template=laravel-go` adds xph to a Laravel Go app (`laravel new --go`):

- A `handlers/xphpages` package that renders `resources/xph/Welcome.xph` with `web.HTML`.
- Routes for the page and its assets in `routes/web.go`.
- An `xph dev` process in `npm run dev`, so `laravel dev` regenerates the views package, which
  air then rebuilds.

## Server blocks

On the Go target, `<script is:server>` holds the body of a Go function that receives
`props *Props` and returns `Server`. Imports at the start of the block are moved to the top of
the generated file:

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
	import "strings"

	return Server{
		Heading: strings.ToUpper(props.Title),
		Count:   float64(len(props.Items)),
		Label:   func(name string) string { return name + "!" },
	}
</script>

<h1>{server.heading} ({server.count})</h1>
<p>{server.label(props.title)}</p>
```

`Props` and `Server` are aliases of the component's structs, such as `PageProps`. Field names
are exported PascalCase, with common initialisms in capitals: `itemCount` becomes `ItemCount`,
`id` becomes `ID` and `aria-label` becomes `AriaLabel`. Server methods are `func` fields.
Shared types and the `xph` runtime package are in scope.

The generated file has `//line` directives around the block, so `go build` and `go vet` report
errors in it at the `.xph` file's lines.

### Checks

`xph build`, `xph check` and the editor check the syntax of server blocks with `gofmt`, and
report errors at their line in the `.xph` file. Where `gofmt` is not installed, they warn and
skip this check. They check syntax only: `go build` reports type errors.

### Editor support

`xph lsp` can proxy gopls for server blocks: completion, hover, go-to-definition,
diagnostics and formatting, with the module's packages. It runs its own gopls process beside your editor's.

In VS Code, the xph extension uses the gopls of the Go extension (its `go.alternateTools`
setting, else `gopls` in `GOPATH/bin` or on `PATH`). Set `xph.go.autoDetect` to `false` to turn
this off. In Neovim, the plugin uses the `gopls` config of nvim-lspconfig, else `gopls` on
`PATH`. Elsewhere, or to choose the executable, configure it in the project, which takes
precedence:

```ts
export default {
	target: 'go',
	go: { languageServer: { command: 'gopls' } },
};
```

The client overlays the component's generated file with the block you are editing, so build
the components once first.

Formatting a component also formats its server block, with its imports, through gopls. The block
is indented like the rest of the component, not always with tabs. This needs no build. A block with a syntax error is left as it is.

## Types

Props and Server contracts map to Go types:

| TypeScript                                 | Go                                                                |
| ------------------------------------------ | ----------------------------------------------------------------- |
| `string`, template literal types           | `string`                                                          |
| `number`, number literals                  | `float64`                                                         |
| `boolean`                                  | `bool`                                                            |
| `'a' \| 'b'`                               | a string type with a constant per value, such as `PageVariantA`   |
| `T \| null`, `T \| undefined`, `x?: T`     | `*T`; build values with `xph.Ptr(v)`                              |
| `string \| number` and other scalar mixes  | `xph.Scalar`, holding a `string`, `float64` or `bool`             |
| `T[]`                                      | `[]T`                                                             |
| `Record<string, T>`, index signatures      | `xph.Map[T]`, a slice of `{Key, Value}` pairs that keeps order    |
| `{ title: string; [key: string]: string }` | a struct with an `Extra` map for the other keys                   |
| `{ kind: 'a'; … } \| { kind: 'b'; … }`     | a struct with a pointer field per variant, tagged by `kind`       |
| other unions of object or array types      | the same, untagged: decoding takes the first variant that matches |
| object types and interfaces                | a struct, named after the interface when it has one               |
| `unknown`, `any`                           | `xph.Data` (`any` holding JSON's shapes)                          |
| Server methods                             | `func(…) …` fields                                                |

Set exactly one field of a union, such as `views.ImageOrText{Image: &views.Image{Src: "a.png"}}`.
Its variants are named after the tag values, and their structs omit the tag property. Untagged
unions name variants after their kinds (`Object`, `List`, …).

Templates use these types as TypeScript allows: `block.kind === 'image' ? block.src : block.body`
reads `Src` and `Body` from the variants that have them. Reading a property that a variant
lacks, which TypeScript's narrowing rules out, is a render error rather than a panic.

Structurally identical types share one Go type across components; colliding names are numbered.
Like the other targets, the Go target does not support tuples or recursive types.

## Differences from other targets

Templates accept the same expressions and render the same HTML on all targets: `null` and
`undefined` compare equal, spreads put declared properties first, numbers print the same way
(including `NaN` and `1e+21`), and build-time values are checked against their types. A render
error's `Error()` is `Render failed for component Page.xph`, naming the outermost component;
`(*xph.Error).Details()` has the original message and the
components it passed through, and `errors.Unwrap` returns an error a server block panicked
with. The differences that remain:

- Props are typed structs, so they can only hold what `Props` declares. Undeclared keys can't be passed, so spreading `props` does not
  forward them.
- Go can't require struct fields: a required prop left out of a struct literal is its zero
  value, such as `""`. Decoding JSON does report missing fields.
- Slot callback arguments pass through `xph.Data`: `xph.slots.render('row', [item])` converts
  `item`, and the callback converts it into its parameter type, so a missing non-optional
  argument is an error.
- The `debug` option has no effect, so render errors carry no source locations.
