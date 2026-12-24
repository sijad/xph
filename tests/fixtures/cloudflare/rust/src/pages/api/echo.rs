use crate::router::{Context, Result, middleware::User, not_found};
use std::collections::BTreeMap;
use worker::Response;

pub async fn get(context: Context) -> Result {
    if context.query("missing").is_some() {
        return Err(not_found());
    }
    Ok(Response::from_json(&BTreeMap::from([
        ("q", context.query("q")),
        ("user", context.get::<User>().map(|user| user.0.clone())),
        ("cookie", context.cookie("a")),
        ("header", context.request().headers().get("x-test")?),
    ]))?)
}

pub async fn post(context: Context) -> Result {
    let body = context.request().text().await?;
    Ok(Response::ok(body)?.with_status(201))
}
