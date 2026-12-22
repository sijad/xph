//! The Worker: every request goes to the page its path routes to (src/pages).

// Written by `npx xph-cloudflare build`: the router and the compiled components.
#[path = "../dist/server/router.rs"]
mod router;
#[path = "../dist/server/views/mod.rs"]
mod views;

mod posts;

use worker::{Context, Env, Request, Response, Result, event};

#[event(fetch)]
async fn fetch(request: Request, env: Env, _ctx: Context) -> Result<Response> {
    router::handle(request, env).await
}
