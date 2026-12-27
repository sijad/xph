# Go target

xph compiles components to one Go package with a typed props struct per component, so the Go
compiler checks the props you pass and the data your server block returns.

## Setup

`npx xph init --template=go` creates a Go server. To add xph to an existing project, set
`target: 'go'` in `xph.config.ts`. `outDir` is the package directory, and its name is the
package name:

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
go get github.com/sijad/xph/packages/xph-go@latest
```

Run this again whenever you update the `xph` npm package.

Then run `npx xph build` (or `npx xph dev`, which rebuilds on changes). To build with
`go generate ./...`, add a directive to a file in your main package:

```go
//go:generate npx xph build
```

From another directory, pass the config's path: `//go:generate npx xph build ../../xph.config.ts`.
Commit the generated package, so `go build` and `go install` work without Node.js.

The generated package contains:

| Item                                  | Contents                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `views.PageProps`, `views.PageServer` | The component's props and server structs                                       |
| `views.Page`                          | An `xph.Component[PageProps]` with `Render` and `RenderWith`                   |
| Shared types such as `views.Image`    | Nested objects, string literal unions and unions of objects, in `types.xph.go` |
| `views.Manifest`                      | Every component with its assets, and the asset files embedded with `go:embed`  |
| `assets/`                             | Built CSS and JavaScript, embedded in `Manifest.Files`                         |

Don't edit the `.xph.go` files; other files in `outDir` are kept. Components with the same file
name in different directories are named after their paths, such as `UIButton` for `ui/Button.xph`.

## Rendering

Render with typed props:

```go
html, err := views.Page.Render(views.PageProps{
	Title: "Hello",
	Items: []string{"One", "Two"},
})
```

In a request handler, pass the request's context, which server blocks receive as `ctx`:
`views.Page.RenderContext(r.Context(), props)`.

`xph.HTML` is a string type. Convert it with `template.HTML(html)` to put it in an
`html/template` view.

Use `xph.Renderer` to collect the stylesheets and scripts of everything a response renders:

```go
renderer := xph.NewRenderer(views.Manifest)
if err := renderer.Prepare("Page"); err != nil { // before emitting styles
	return err
}
body, err := views.Page.RenderWith(renderer, props) // or RenderWithContext(ctx, renderer, props)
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
literal unions, and union tags.

### Laravel Go

`npx xph init --template=laravel-go` adds xph to a Laravel Go app (`laravel new --go`), with an
example page, its routes, and `xph dev` as part of `laravel dev`.

[xph-laravel](https://github.com/sijad/xph/tree/main/packages/xph-laravel#helpers) has helpers for
components, such as for CSRF fields and translations.

### Errors

A render error's message names only the outermost component, such as
`Render failed for component Page.xph`, so that details don't leak into pages.
`(*xph.Error).Details()` has the original message and the components it passed through, and
`errors.Is` and `errors.As` find an error a server block panicked with, such as `sql.ErrNoRows`.

## Server blocks

On the Go target, `<script is:server>` holds the body of a Go function that receives
`ctx context.Context` and `props *Props`, and returns `Server`. It fails the render with
`panic(err)`. Imports at the start of the block are moved to the top of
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

### Checks

`xph build`, `xph check` and the editor check the syntax of server blocks with `gofmt`, and
report errors at their line in the `.xph` file. Where `gofmt` is not installed, they warn and
skip this check. They check syntax only: `go build` reports type errors, also at the `.xph`
file's lines.

`xph check` also reports the errors and warnings of gopls in server blocks, such as type errors,
when it is installed. `--no-lsp` skips this.

### Editor support

`xph lsp` can proxy gopls for server blocks: completion, hover, go-to-definition,
diagnostics, code actions and formatting.

The VS Code extension and the Neovim plugin find gopls themselves. Elsewhere, or to choose the
executable, configure it in the project:

```ts
export default {
	target: 'go',
	go: { languageServer: { command: 'gopls' } },
};
```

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
| Server methods                             | `func(…) …` fields                                                |

Set exactly one field of a union, such as `views.ImageOrText{Image: &views.Image{Src: "a.png"}}`.
Its variants are named after the tag values, and their structs omit the tag property. Untagged
unions name variants after their kinds (`Object`, `List`, …).

Templates use these types as TypeScript allows: `block.kind === 'image' ? block.src : block.body`
reads `Src` and `Body` from the variants that have them.

Structurally identical types share one Go type across components. Tuples and recursive types are
not supported.

## Differences from other targets

Templates render the same HTML on all targets. The differences:

- Props only hold what `Props` declares, so spreading `props` can't forward undeclared keys.
- Go can't require struct fields: a required prop left out of a struct literal is its zero
  value, such as `""`. Decoding JSON does report missing fields.
- A missing non-optional slot callback argument is a render error.
- The `debug` option has no effect, so render errors carry no source locations.
