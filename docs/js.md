# JavaScript target

xph compiles components to JavaScript. Each component becomes an ES module
with type declarations, and server blocks are written in TypeScript or JavaScript. Templates,
scoped CSS and browser scripts work the same as on the other targets and render the same HTML.

## Setup

`npx xph init --template=js` creates a Node.js server. To add xph to an existing project, set
`target: 'js'` in `xph.config.ts`:

```ts
export default {
	target: 'js',
	srcDir: 'components',
	outDir: 'views', // the default for the JavaScript target
	assetBase: '/assets/',
};
```

Then run `npx xph build` (or `npx xph dev`, which rebuilds on changes). The output is ES
modules, so `package.json` needs `"type": "module"`, unless a bundler loads them.

The output directory contains:

| File                   | Contents                                                         |
| ---------------------- | ---------------------------------------------------------------- |
| `components/Page.js`   | The component, as the default export, with `Page.d.ts` beside it |
| `components/ui/Nav.js` | `ui/Nav.xph`: directories are kept                               |
| `xph.js`               | The runtime: `renderer`, `Renderer` and `RenderError`            |
| `assets/`              | Built CSS and JavaScript                                         |

Generated files are owned by the build: don't edit them. `.xph-files.json` lists those in
`components/` and `assets/`, so that a later build removes the ones it no longer generates. Other
files in outDir are kept. `srcDir` can't be inside `outDir`. The output has no dependencies, so the `xph` package is only needed to build. The runtime
uses no Node.js APIs, so components also run in Deno, Bun and edge workers, as far as your
server blocks do.

## Rendering

`render` takes typed props and returns a promise of the HTML:

```ts
import Page from './views/components/Page.js';

const html = await Page.render({ title: 'Hello', items: ['One', 'Two'] });
```

The second argument fills slots, each with trusted HTML or a function that returns it:

```ts
await Card.render({ title: 'Hi' }, { default: '<p>Body</p>', footer: async () => loadFooter() });
```

Slot strings are not escaped, so don't put user input in them.

Use a renderer to collect the stylesheets and scripts of everything a response renders:

```ts
import { renderer } from './views/xph.js';

const response = renderer();
response.prepare(Page); // only needed to write styles before rendering
const body = await response.render(Page, props);
const head = response.styles(); // <link rel="stylesheet" …>
const tail = response.scripts(); // <script type="module" …>
```

Create one renderer per response. Serve `assets/` under `assetBase` with your framework's
static file handler, such as `app.use('/assets', express.static('views/assets'))`.

Components have no web-framework code. In Express, for example:

```ts
app.get('/', async (req, res) => {
	res.send(await Page.render({ title: 'Hello', items: [] }));
});
```

### Errors

A failed render rejects with a `RenderError`. Its message names only the outermost component,
such as `Render failed for component Page.xph`, so that details don't leak into pages.
`error.details()` has the original message and the components it passed through, and
`error.cause` is the original error. With `debug: true` in the config, `error.location` has the
line and column in the template.

Run Node.js with `--enable-source-maps` to see errors in server blocks at their line in the
`.xph` file.

## Server blocks

On the JavaScript target, `<script is:server>` holds the body of an async function that receives
`props` and returns `Server`. It can use `await`, and imports at its top level are moved to the
top of the module:

```astro
---
export interface Props {
  id: number;
}
export interface Server {
  name: string;
  posts: { title: string }[];
  date(value: string): string;
}
---

<script is:server>
  import { db } from '../lib/db.ts';

  const user = await db.user(props.id);
  return {
    name: user.name,
    posts: await db.posts(user.id),
    date: (value) => new Date(value).toLocaleDateString('en'),
  };
</script>

<h1>{server.name}</h1>
<ul>{server.posts.map((post) => <li>{post.title}</li>)}</ul>
```

- Code is TypeScript. Plain JavaScript works as it is.
- Relative imports start from the `.xph` file. The build rewrites them for the output, keeping
  the extension. Node.js needs the extension, and runs `.ts` files from version 22.18; older
  versions need a tool such as `tsx`, or a bundler.
- `Props`, `Server` and the frontmatter's other types are in scope. Its constants and functions
  are not: they are build-time values. Import what you need in the block instead.
- `Server` methods are called while the template renders, so they can't be async. Load the data
  before returning.
- The block runs each time the component renders. A component's children render one after
  another, so start independent requests together, with `Promise.all`.
- Return plain objects and arrays. Templates read own properties, not getters of a class.

### Type checking

`xph build`, `xph check` and the editor type-check server blocks: the props they read, the
modules they import and the data they return. They use the compiler options of the nearest
`tsconfig.json`. Without one, checks are strict but allow values without a type, so plain
JavaScript needs no annotations.

Install `@types/node` to use Node.js modules. Without it, xph warns and leaves them untyped.

### Editor support

`xph lsp` completes, describes and navigates code in server blocks, reports its type errors
and offers quick fixes. It needs no other language server. Server blocks are not formatted.

## Differences from other targets

Templates accept the same expressions and render the same HTML on all targets. The differences:

- Rendering is asynchronous.
- A `Server` contract needs a server block that returns it.
- TypeScript checks props where you call `render`. Nothing checks them at run time, so
  validate data from requests first.
