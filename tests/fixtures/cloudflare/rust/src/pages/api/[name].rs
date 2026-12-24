use crate::router::{Context, Result};
use worker::Response;

pub async fn all(context: Context) -> Result {
    let method = context.request().inner().method();
    Ok(Response::ok(format!("{method} {}", context.param("name").unwrap_or_default()))?)
}
