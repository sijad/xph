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
hold PHP or Rust, so they are kept exactly as written; the xph editor extensions format PHP
blocks with a PHP language server.

The plugin reads the server blocks' language from `target`, and which whitespace is
significant from `compressHTML`, in the nearest `xph.config.ts`. Set the `xphTarget` option
to `php` or `rust` to choose the language instead.

`npx xph init` and `npx xph-wordpress init` set this up in new projects.
