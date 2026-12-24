use crate::router::{Context, Result};
use worker::Response;

mod handlers {
    use super::*;

    pub async fn send(_: Context) -> Result {
        Ok(Response::ok("posted")?)
    }
}

pub use handlers::{send as post};

/*
pub async fn delete(context: Context) -> Result {}
*/

pub(crate) async fn get<'a>(_: Context) -> Result {
    Ok(Response::ok("got")?)
}
