use crate::router::{Context, Result};
use worker::Response;

pub async fn get(_: Context) -> Result {
    let mut response = Response::ok(r#"{"app":true}"#)?;
    response.headers_mut().set("content-type", "application/json")?;
    Ok(response)
}
