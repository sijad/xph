use crate::router::Context;
use anyhow::Context as _;
use worker::Response;

fn find(id: &str) -> anyhow::Result<u32> {
    let id = id.parse().context("reading the id")?;
    if id > 9 {
        Err(xph::Error::new("No such item").with_code("not_found"))?;
    }
    Ok(id)
}

/// Any error type works, and one with xph's `not_found` code is a 404 through anyhow.
pub async fn get(context: Context) -> anyhow::Result<Response> {
    let id = find(&context.query("id").unwrap_or_default()).context("finding the item")?;
    let id = uuid::Uuid::from_u128(id.into());
    let date = chrono::DateTime::from_timestamp(0, 0).context("no date")?;
    Ok(Response::ok(format!("{id} {}", date.to_rfc3339()))?)
}
