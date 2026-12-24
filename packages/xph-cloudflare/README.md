# xph-cloudflare

Run XPH pages on Cloudflare Workers, in JavaScript or Rust. Add a `.xph` file to `src/pages`
and it has a URL, with Astro's routing rules. `wrangler dev` and `wrangler deploy` build it.

```sh
npx xph init my-site --template=cloudflare-js     # server blocks in TypeScript
npx xph init my-site --template=cloudflare-rust   # compiled to WebAssembly
```

Then `npm install` and `npm run dev`.

## Routes

Pages are the `.xph` files in `src/pages` (`srcDir/pages`). `.ts` and `.js` files there, or
`.rs` files in Rust, are [endpoints](#endpoints). Other components live elsewhere in `srcDir`
and get no URL.

| File                              | URL                                |
| --------------------------------- | ---------------------------------- |
| `index.xph`                       | `/`                                |
| `about.xph` or `about/index.xph`  | `/about`                           |
| `blog/[slug].xph`                 | `/blog/hello`                      |
| `[lang]-[version]/info.xph`       | `/en-v1/info`                      |
| `docs/[...path].xph`              | `/docs`, `/docs/a`, `/docs/a/b`    |
| `feed.json.ts` or `feed.json.rs`  | `/feed.json`                       |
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
- Pages answer `GET` and `HEAD`. Other methods get a 405.

One difference: two files that serve the same URL, such as `about.xph` and
`about/index.xph`, fail the build. Astro only warns.

Prerendering is not supported.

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

Run `npm run types` after changing `wrangler.jsonc`, so your code knows the types of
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

### The request and the response

`context()` is the request being answered. Through it, a page also sets its own status and
headers. A server block can redirect, or answer with any other response instead of the page.

JavaScript:

```astro
<script is:server>
  import { context } from 'xph-cloudflare/context';
  import { redirect } from 'xph-cloudflare/runtime';

  const { request, url, response } = context();
  const shop = url.searchParams.get('shop');
  if (!shop) throw redirect('/install'); // 302, or redirect('/install', 301)
  if (!request.headers.has('authorization'))
    throw new Response('Sign in first', { status: 401 });

  response.status = 203;
  response.headers.set('content-security-policy', `frame-ancestors https://${shop}`);
  return { theme: context().cookie('theme') ?? 'light' };
</script>
```

`context()` needs a `compatibility_date` of 2026-08-04 or later in `wrangler.jsonc`, or
`"compatibility_flags": ["nodejs_als"]`.

Rust:

```astro
<script is:server>
  use crate::router::{context, redirect, respond};
  use worker::Response;

  let Some(shop) = context().query("shop") else {
    return Err(redirect("/install", 302));
  };
  if !context().request().headers().has("authorization")? {
    return Err(respond(Response::error("Sign in first", 401)?));
  }

  context().set_status(203);
  context()
    .response_headers()
    .set("content-security-policy", &format!("frame-ancestors https://{shop}"))?;
  Server { theme: context().cookie("theme").unwrap_or("light".into()) }
</script>
```

Set cookies with a `set-cookie` header.

## Endpoints

An endpoint exports a function for each method it handles, and returns a `Response`. `ALL`
handles the methods without one, `HEAD` falls back to `GET`, and the rest get a 405.

`src/pages/api/posts/[id].ts`:

```ts
import { env } from 'cloudflare:workers';
import { notFound, type APIRoute } from 'xph-cloudflare/runtime';

export const GET: APIRoute = async ({ params }) => {
	const post = await env.POSTS.get(params.id!);
	if (!post) throw notFound();
	return Response.json({ post });
};

export const POST: APIRoute = async ({ params, request }) => {
	await env.POSTS.put(params.id!, await request.text());
	return new Response(null, { status: 201 });
};
```

`src/pages/api/posts/[id].rs`, with functions in lower case:

```rust
use crate::router::{Context, Result, env, not_found};
use worker::Response;

pub async fn get(context: Context) -> Result {
    let id = context.param("id").unwrap_or_default();
    let Some(post) = env().kv("POSTS")?.get(id).text().await? else {
        return Err(not_found());
    };
    Ok(Response::ok(post)?)
}

pub async fn post(context: Context) -> Result {
    let id = context.param("id").unwrap_or_default();
    let body = context.request().text().await?;
    env().kv("POSTS")?.put(id, body)?.execute().await?;
    Ok(Response::empty()?.with_status(201))
}
```

In Rust, a handler can have another error type, such as `anyhow::Result<Response>`, and return a
response of the `http` crate, such as axum's. With `features = ["http"]` on the `worker` crate, an
axum app can answer every path under `/api`, as `src/pages/api/[...path].rs`:

```rust
use crate::router::Context;
use axum::{Json, Router, response::Response, routing::get};
use tower_service::Service;
use worker::HttpRequest;

pub async fn all(context: Context) -> anyhow::Result<Response> {
    let mut app = Router::new().route("/api/health", get(|| async { Json("ok") }));
    let request: HttpRequest = context.request().try_into()?;
    Ok(app.call(request).await?)
}
```

Turn off axum's default features, which don't build for Workers.

Forms that other sites post get a 403. To accept them, such as from a sign-in
provider, an endpoint has `export const checkOrigin = false;`, or in Rust
`pub const CHECK_ORIGIN: bool = false;`.

## Work after the response

`waitUntil` lets work such as logging finish after the response is sent. JavaScript imports it
from `cloudflare:workers`, and Rust has it in the router:

```ts
waitUntil(saveEvent(event));
```

```rust
crate::router::wait_until(async move { save_event(event).await });
```

## Middleware

`src/middleware.ts` or `src/middleware.rs` runs before every page and endpoint, and before the
404 page, but not before static files.

```ts
import { redirect, type MiddlewareHandler } from 'xph-cloudflare/runtime';
import { findUser } from './lib/users.ts';

export const onRequest: MiddlewareHandler = async (context, next) => {
	const user = await findUser(context.cookie('session'));
	if (!user && context.path.startsWith('/admin')) return redirect('/login');
	context.locals.user = user;
	const response = await next();
	response.headers.set('x-frame-options', 'DENY');
	return response;
};
```

Pages then read `context().locals.user`. Declare its type in `src/env.d.ts`:

```ts
import type { User } from './lib/users.ts';

declare module 'xph-cloudflare/runtime' {
	interface Locals {
		user?: User;
	}
}
```

In Rust, values are inserted and read by their type, such as `context().get::<User>()`:

```rust
use crate::router::{Context, Next, Result, redirect};
use crate::users::{User, find_user};

pub async fn on_request(context: Context, next: Next) -> Result {
    match find_user(context.cookie("session")).await? {
        Some(user) => context.insert::<User>(user),
        None if context.path().starts_with("/admin") => {
            return Err(redirect("/login", 302));
        }
        None => {}
    }
    let mut response = next.run().await;
    response.headers_mut().set("x-frame-options", "DENY")?;
    Ok(response)
}
```

Check paths with `context.path`, or `context.path()` in Rust, not with `context.request`, where
`/admin` can also be `/%61dmin`, or `context.url`, where `/café` is `/caf%C3%A9`.
`context.route`, or `context.route()`, is the route that matched, such as `/admin/[id]`.

The router declares the endpoint and middleware modules, so leave them out of `src/worker.rs`.

## Cron, queues and Durable Objects

`src/worker.ts` or `src/worker.rs` is the Worker itself. Its `fetch` calls the router, and
handlers of other events go beside it. Durable Object classes are exported from it too.

```ts
import { handle } from '../dist/server/router.js';

export default {
	fetch: (request) => handle(request),

	async scheduled(controller, env) {
		await env.POSTS.delete('draft');
	},
} satisfies ExportedHandler<Env>;
```

```rust
#[event(fetch)]
async fn fetch(request: Request, env: Env, _ctx: Context) -> Result<Response> {
    router::handle(request, env).await
}

#[event(scheduled)]
async fn scheduled(_event: ScheduledEvent, env: Env, _ctx: ScheduleContext) {
    let posts = env.kv("POSTS").expect("the POSTS binding");
    if let Err(error) = posts.delete("draft").await {
        console_error!("{error}");
    }
}
```

Cron times are in `wrangler.jsonc`: `"triggers": { "crons": ["0 0 * * *", "*/5 * * * *"] }`. Every
one calls `scheduled`, where `controller.cron`, or `event.cron()` in Rust, is the one that ran.

## Setting up by hand

```sh
npm install --save-dev xph xph-cloudflare wrangler
```

`xph.config.ts` sets `target: 'js'` or `'rust'`, with the pages in `srcDir/pages`.
`npx xph-cloudflare build` builds the components and writes the router:

- JavaScript: `router.js` in `outDir`. Write `src/worker.ts` as [above](#cron-queues-and-durable-objects),
  and point `main` in `wrangler.jsonc` at it.
- Rust: `router.rs` beside `outDir`. Set `outDir: 'dist/server/views'`, outside the `src` that
  Wrangler watches, so that writing them doesn't start another build. Declare both modules in
  `src/worker.rs`, the `path` under `[lib]` in `Cargo.toml`, with `#[path = "../dist/server/router.rs"] mod router;` and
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
