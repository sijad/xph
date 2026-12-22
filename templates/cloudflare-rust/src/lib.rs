//! The Worker: every request goes to the page its path routes to (src/pages).

// Written by `npx xph-cloudflare build`: the compiled components and the router.
mod router;
mod views;

mod posts;

use worker::{Context, Env, Request, Response, Result, event};

#[event(fetch)]
async fn fetch(request: Request, env: Env, _ctx: Context) -> Result<Response> {
    router::handle(request, env).await
}
