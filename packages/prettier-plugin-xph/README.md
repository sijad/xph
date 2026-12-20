# prettier-plugin-xph

A [Prettier](https://prettier.io/) plugin for [xph](https://xph.js.org/) components, so one
Prettier run formats `.xph` files along with the rest of a project.

```sh
npm install --save-dev prettier prettier-plugin-xph
```

```json
{ "plugins": ["prettier-plugin-xph"] }
```

```sh
npx prettier --write .
```

It formats frontmatter, templates, styles and browser scripts. `<script is:server>` blocks
hold your server's language, so they are kept exactly as written; the xph editor extensions
format PHP, Rust and Go blocks with a language server.

The server blocks' language comes from `target` in the nearest `xph.config.ts`. Without a
config, set the `xphTarget` option to `js`, `php`, `rust` or `go`.

`npx xph init` sets this up in new projects.
