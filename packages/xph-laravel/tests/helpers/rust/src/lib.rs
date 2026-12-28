//! Renders `../Page.xph` in a Laravel Rust app. Run `node ../build.mjs rust` first.

use laravel::Application;
use laravel::view::Html;

mod views;

const EVIL: &str = r#""'><script>alert(1)</script> &amp; <img src=x onerror=alert(1)>"#;

async fn page(link: &str) -> laravel::Result<Html> {
    laravel::lang::set_locale("es");
    let mut renderer = xph::Renderer::new(&views::MANIFEST);
    let html = renderer
        .render::<views::Page>(&views::page::Props {
            evil: EVIL.into(),
            link: link.into(),
        })
        .await?;
    Ok(Html::raw(html))
}

async fn method() -> laravel::Result<Html> {
    let mut renderer = xph::Renderer::new(&views::MANIFEST);
    let html = renderer
        .render::<views::Method>(&views::method::Props {})
        .await?;
    Ok(Html::raw(html))
}

pub fn create(asset_url: &str) -> Application {
    Application::configure()
        .for_testing(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
        .with_envs([
            ("APP_NAME", r#"Acme & <b>"Co""#),
            ("APP_URL", "http://localhost"),
            ("APP_DEBUG", "false"),
            ("ASSET_URL", asset_url),
        ])
        .with_routing(|routing, _| {
            routing.web(|route| {
                route.get("/", async || page("javascript:alert(1)").await);
                route.get("/unsafe", async || page("javascript://%0aalert(1)").await);
            });
            routing.api(|route| {
                route.get("/method", method);
                route.get("/page", async || page("javascript:alert(1)").await);
            });
        })
        .create()
}
