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
        let (html, assets) = body.split_once("<hr>").expect("a separator");
        let expected = include_str!("../../expected.html")
            .replace("TOKEN", token)
            .replace("ROOT", root)
            .replace("ASSETS", assets_root);
        assert_eq!(html.trim(), expected.trim());
        for part in [
            "data-nonce=\"abc\"",
            "/build/assets/app-1.css",
            "/build/assets/app-2.js",
            " nonce=\"abc\"",
        ] {
            assert!(assets.contains(part), "{part} is not in {assets}");
        }
    }
}
