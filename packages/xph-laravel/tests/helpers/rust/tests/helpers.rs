use laravel::testing::prelude::*;

#[tokio::test]
async fn helpers_match_the_other_targets() {
    let root = "http://localhost";
    for (asset_url, assets_root) in [
        ("", root),
        ("https://cdn.example.com/", "https://cdn.example.com"),
    ] {
        let app = helpers::create(asset_url);
        let body = app.get("/").await.assert_ok().text();
        let token = body
            .split_once("data-token=\"")
            .and_then(|(_, rest)| rest.split_once('"'))
            .expect("a token")
            .0;
        let expected = include_str!("../../expected.txt")
            .replace("TOKEN", token)
            .replace("ROOT", root)
            .replace("ASSETS", assets_root);
        assert_eq!(body.trim(), expected.trim());

        let unsafe_link = app.get("/unsafe").await;
        assert!(!unsafe_link.assert_status(500).text().contains("alert(1)"));
    }
}

#[tokio::test]
async fn the_method_field_needs_no_session() {
    let app = helpers::create("");
    let body = app.get("/api/method").await.assert_ok().text();
    assert_eq!(
        body.trim(),
        r#"<input type="hidden" name="_method" value="put">"#
    );
    app.get("/api/page").await.assert_status(500);
}
