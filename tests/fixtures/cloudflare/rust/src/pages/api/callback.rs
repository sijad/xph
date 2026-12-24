use crate::router::{Context, Result};
use worker::Response;

pub const CHECK_ORIGIN: bool = false;

pub async fn post(_: Context) -> Result {
    Ok(Response::ok("called back")?)
}
