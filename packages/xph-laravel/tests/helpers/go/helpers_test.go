// Package helpers renders ../Page.xph in a Laravel Go app. Run `node ../build.mjs go` first.
package helpers

import (
	"cmp"
	"os"
	"regexp"
	"strings"
	"testing"

	xph "github.com/sijad/xph/packages/xph-go"
	laravel "go.laravel.com"
	"go.laravel.com/config"
	"go.laravel.com/lang"
	"go.laravel.com/laraveltest"
	"go.laravel.com/routing"
	"go.laravel.com/vite"
	"go.laravel.com/web"

	"helpers/views"
)

func page(r *web.Request) *web.Response {
	r = r.WithContext(vite.WithCSPNonce(lang.WithLocale(r, "es"), "abc"))
	html, err := views.Page.RenderWithContext(r, xph.NewRenderer(views.Manifest), views.PageProps{})
	if err != nil {
		return web.Fail(err)
	}
	return web.HTML(string(html))
}

func TestHelpers(t *testing.T) {
	template, err := os.ReadFile("../expected.html")
	if err != nil {
		t.Fatal(err)
	}
	const root = "http://example.com"
	for _, assetURL := range []string{"", "https://cdn.example.com/"} {
		client := laraveltest.New(t, laravel.Options{
			Routes: laravel.Routes{Web: func(route *routing.Router, _ *config.Config) {
				route.Get("/", page)
			}},
			Translations: os.DirFS("../lang"),
		}, laraveltest.Env(map[string]string{
			"APP_BASE_PATH": "..", "APP_DEBUG": "false", "APP_URL": root, "ASSET_URL": assetURL,
		}))

		body := client.Get("/").AssertOK().Body
		token := regexp.MustCompile(`data-token="(\w+)"`).FindStringSubmatch(body)
		if token == nil {
			t.Fatalf("no token in %s", body)
		}
		html, assets, _ := strings.Cut(body, "<hr>")
		expected := strings.TrimSpace(strings.NewReplacer(
			"TOKEN", token[1], "ROOT", root, "ASSETS", strings.TrimRight(cmp.Or(assetURL, root), "/"),
		).Replace(string(template)))
		if html = strings.TrimSpace(html); html != expected {
			t.Errorf("got  %s\nwant %s", html, expected)
		}
		for _, part := range []string{`data-nonce="abc"`, "/build/assets/app-1.css", "/build/assets/app-2.js", ` nonce="abc"`} {
			if !strings.Contains(assets, part) {
				t.Errorf("%s is not in %s", part, assets)
			}
		}
	}
}
