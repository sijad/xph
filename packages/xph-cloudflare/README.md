# xph-cloudflare

Run XPH pages on Cloudflare Workers, in JavaScript or Rust. Add a `.xph` file to `src/pages`
and it has a URL, with Astro's routing rules. `wrangler dev` and `wrangler deploy` build it.

```sh
npx xph init my-site --template=cloudflare-js     # server blocks in TypeScript
npx xph init my-site --template=cloudflare-rust   # compiled to WebAssembly
```

Then `npm install` and `npm run dev`.

## Routes

Pages are the `.xph` files in `src/pages` (`srcDir/pages`). Other components live elsewhere
in `srcDir` and get no URL.

| File                              | URL                                |
| --------------------------------- | ---------------------------------- |
| `index.xph`                       | `/`                                |
| `about.xph` or `about/index.xph`  | `/about`                           |
| `blog/[slug].xph`                 | `/blog/hello`                      |
| `[lang]-[version]/info.xph`       | `/en-v1/info`                      |
| `docs/[...path].xph`              | `/docs`, `/docs/a`, `/docs/a/b`    |
| `_draft.xph`, `_partials/Nav.xph` | none: a leading `_` hides the file |

These follow Astro:

- When several routes match, the more specific one wins: more segments first, then static
  segments over parameters, then parameters over rest parameters. A segment with some static
  text, like `game-[title]`, comes before one that is only a parameter. Ties go
  alphabetically.
- A trailing slash is optional. Paths that end in more than one slash redirect to one.
- Paths are decoded before they are matched, so `/blog/caf%C3%A9` gives `slug` `café`. An
  encoded `/` stays encoded, as `%2F`. Malformed encoding gets a 400.
- `404.xph` answers unmatched paths and `500.xph` answers failed pages, with those statuses.
  Without them, the response is plain text.

One difference: two files that serve the same URL, such as `about.xph` and
`about/index.xph`, fail the build. Astro only warns.

Endpoints, redirects, middleware and prerendering are not supported.

### Props

Each route parameter arrives as a string prop of the same name:

```astro
---
export interface Props {
  slug: string;
}
---

<h1>{props.slug}</h1>
```

A rest parameter is `undefined` when it matches no segments, so declare it optional:
`path?: string`. The build fails when a page needs a prop that its URL doesn't provide.
`500.xph` can declare `error?: string`: the message names only the component that failed, as
in xph's own render errors. The details go to the Worker's log.

## Server blocks

Server blocks load the rest of a page's data, and can await. They read bindings (KV, D1,
secrets) and answer with the 404 page the same way in both languages.

JavaScript:

```astro
<script is:server>
  import { env } from 'cloudflare:workers';
  import { notFound } from 'xph-cloudflare/runtime';

  const post = await env.POSTS.get(props.slug);
  if (!post) throw notFound(); // answers with 404.xph
  return { post };
</script>
```

Run `npm run types` after changing `wrangler.jsonc`, so server blocks know the types of
your bindings. The template's `tsconfig.json` includes the file it writes.

Rust:

```astro
<script is:server>
  use crate::router::{env, not_found};

  let Some(post) = env().kv("POSTS")?.get(&props.slug).text().await? else {
    return Err(not_found()); // answers with 404.xph
  };
  Server { post }
</script>
```

`?` works on any error, and an error fails the page with the 500 page. The build
command in `wrangler.jsonc` installs `worker-build`, which adds the WebAssembly target through rustup.

## Setting up by hand

```sh
npm install --save-dev xph xph-cloudflare wrangler
```

`xph.config.ts` sets `target: 'js'` or `'rust'`, with the pages in `srcDir/pages`.
`npx xph-cloudflare build` builds the components and writes the router:

- JavaScript: `worker.js` in `outDir`. Point `main` in `wrangler.jsonc` at it.
- Rust: `router.rs` beside `outDir`. Set `outDir: 'dist/server/views'`, outside the `src` that
  Wrangler watches, so that writing them doesn't start another build. Declare both modules in
  `src/lib.rs` with `#[path = "../dist/server/router.rs"] mod router;` and
  `#[path = "../dist/server/views/mod.rs"] mod views;`, and call `router::handle(request, env).await` from the
  `#[event(fetch)]` function.

It copies `public/` and the built CSS and JavaScript to `dist/client`. Serve it with
Workers Static Assets, and run the build from Wrangler:

```jsonc
{
	"build": { "command": "npx xph-cloudflare build", "watch_dir": "src" },
	"assets": { "directory": "dist/client" },
}
```

For Rust, the command continues with `&& cargo install -q --root target "worker-build@^0.9" && "target/bin/worker-build" --release`,
and `main` is `build/index.js`.

Start it with `npx wrangler dev --live-reload`, which also reloads the browser after each rebuild.

`npx xph-cloudflare check` reports errors without writing anything; `--format=json` prints
them as JSON.
