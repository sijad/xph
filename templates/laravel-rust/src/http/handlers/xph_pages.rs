//! Pages rendered by xph components, and the CSS and JavaScript they load. build.rs compiles
//! the components in `resources/xph` into the `views` module.

use laravel::prelude::*;
use laravel::view::Html;

include!(concat!(env!("OUT_DIR"), "/xph.rs"));

pub async fn welcome() -> laravel::Result<Html> {
    let mut renderer = xph::Renderer::new(&views::MANIFEST);
    // Collects the styles and scripts of the components this response renders.
    renderer.prepare(&["Welcome"])?;
    let body = renderer
        .render::<views::Welcome>(&views::welcome::Props {
            title: "Hello from xph".into(),
            items: vec![
                "Typed props".into(),
                "Scoped CSS".into(),
                "Native Rust".into(),
            ],
        })
        .await?;
    Ok(Html::raw(format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>xph</title>\n{}\n</head>\n<body>\n{body}\n{}\n</body>\n</html>\n",
        renderer.styles(),
        renderer.scripts(),
    )))
}

/// The built assets, embedded in the binary and served under the config's `assetBase`.
pub async fn asset(Params(path): Params<String>) -> Response {
    match views::MANIFEST.file(&path) {
        Some(file) => file
            .bytes
            .to_vec()
            .with_header("content-type", file.content_type)
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
