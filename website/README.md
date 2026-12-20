# xph website

Static site for https://xph.js.org/, deployed by `.github/workflows/pages.yml`.

From the repository root, `pnpm preview:website` builds and serves it at
http://localhost:8000/ (`--port 8080` for another port), rebuilding on changes.
`pnpm build:website` only builds, to `website/dist/`.

## Syntax reference

Edit it in [`docs/reference.md`](../docs/reference.md), not in `website/index.html`.
`scripts/reference.mjs` renders it and supports only `##` groups, `###` topics, paragraphs
with inline code, and exactly one fenced example per topic. Anchors come from the headings,
so renaming one breaks links to it. Mark an example's server language on its fence, such as
` ```astro rust `.

## Landing page

Write examples in `website/index.html` as escaped text in
`<pre><code data-language="xph">…</code></pre>`; the build highlights them with the VS Code
extension's grammar. `xph` highlights server blocks as PHP, and `xph-js`, `xph-rust` and
`xph-go` as the other languages. `data-theme="dark"` gives a block a dark background.

Mark content for one server language with `data-only="js"`, `"php"`, `"rust"` or `"go"`.
JavaScript shows by default, and `?target=rust` links to the Rust version.
