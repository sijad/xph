use crate::router::{Context, Next, Result, not_found, redirect};

pub struct User(pub String);

pub async fn on_request(context: Context, next: Next) -> Result {
    match context.request().path().as_str() {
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
    response.headers_mut().set("x-middleware", &status)?;
    Ok(response)
}
