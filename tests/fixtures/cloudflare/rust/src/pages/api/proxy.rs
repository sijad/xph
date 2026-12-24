use crate::router::{Context, Result};
use worker::Fetch;

/// A response whose headers are immutable.
pub async fn get(context: Context) -> Result {
    let url = context.request().url()?.join("/favicon.svg")?;
    Ok(Fetch::Url(url).send().await?)
}
