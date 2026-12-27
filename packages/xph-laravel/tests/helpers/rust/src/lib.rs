//! Renders `../Page.xph` in a Laravel Rust app. Run `node ../build.mjs rust` first.

use laravel::Application;
use laravel::view::Html;

mod views;

async fn page() -> laravel::Result<Html> {
    laravel::lang::set_locale("es");
    laravel::view::use_csp_nonce("abc");
    let mut renderer = xph::Renderer::new(&views::MANIFEST);
    let html = renderer
        .render::<views::Page>(&views::page::Props::default())
        .await?;
    Ok(Html::raw(html))
}

pub fn create(asset_url: &str) -> Application {
    Application::configure()
        .for_testing(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
        .with_envs([
            ("APP_URL", "http://localhost"),
            ("APP_DEBUG", "false"),
            ("ASSET_URL", asset_url),
        ])
        .with_routing(|routing, _| {
            routing.web(|route| {
                route.get("/", page);
            });
        })
        .create()
}
