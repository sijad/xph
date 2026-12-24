use crate::router::Context;
use axum::{Json, Router, extract::Path, response::Response, routing};
use tower_service::Service;
use worker::HttpRequest;

/// An axum app under a path of the site.
pub async fn all(context: Context) -> anyhow::Result<Response> {
    let mut app = Router::new()
        .route("/axum/users/{id}", routing::get(|Path(id): Path<u32>| async move { Json(id + 1) }))
        .route("/axum/echo", routing::post(|body: String| async move { body }));
    let request: HttpRequest = context.request().try_into()?;
    Ok(app.call(request).await?)
}
