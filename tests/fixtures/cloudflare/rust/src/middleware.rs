use crate::router::{Context, Next, Result, not_found, redirect};
use worker::Response;

pub struct User(pub String);

pub async fn on_request(context: Context, next: Next) -> Result {
    if context.route() == Some("/users/[name]") && context.cookie("user").is_none() {
        return Ok(Response::error("sign in", 401)?);
    }
    match context.path() {
        path if path.starts_with("/admin") => return Ok(Response::error("blocked", 403)?),
        "/private" => return Err(redirect("/login", 302)),
        "/hidden" => return Err(not_found()),
        "/broken" => return Err("secret".into()),
        _ => {}
    }
    if let Some(user) = context.cookie("user") {
        context.insert(User(user));
    }
    let mut response = next.run().await;
    let status = response.status_code().to_string();
    response.headers_mut().append("set-cookie", "seen=1")?;
    response.headers_mut().set("x-middleware", &status)?;
    Ok(response)
}
