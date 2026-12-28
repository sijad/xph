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
	"go.laravel.com/web"

	"helpers/views"
)

const evil = `"'><script>alert(1)</script> &amp; <img src=x onerror=alert(1)>`

func page(r *web.Request) *web.Response {
	r = r.WithContext(lang.WithLocale(r, "es"))
	html, err := views.Page.RenderWithContext(r, xph.NewRenderer(views.Manifest), views.PageProps{Evil: evil, Link: r.URL.Query().Get("link")})
	if err != nil {
		return web.Fail(err)
	}
	return web.HTML(string(html))
}

func method(r *web.Request) *web.Response {
	html, err := views.Method.RenderWithContext(r, xph.NewRenderer(views.Manifest), views.MethodProps{})
	if err != nil {
		return web.Fail(err)
	}
	return web.HTML(string(html))
}

func TestMethodNeedsNoSession(t *testing.T) {
	client := laraveltest.New(t, laravel.Options{
		Routes: laravel.Routes{API: func(route *routing.Router, _ *config.Config) {
			route.Get("/method", method)
			route.Get("/page", page)
		}},
	}, laraveltest.Env(map[string]string{"APP_BASE_PATH": "..", "APP_DEBUG": "false"}))

	body := client.Get("/api/method").AssertOK().Body
	if html := strings.TrimSpace(body); html != `<input type="hidden" name="_method" value="put">` {
		t.Errorf("got %s", html)
	}
	client.Get("/api/page").AssertStatus(500)
}

func TestHelpers(t *testing.T) {
	template, err := os.ReadFile("../expected.txt")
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
			"APP_NAME": `Acme & <b>"Co"`, "APP_BASE_PATH": "..", "APP_DEBUG": "false", "APP_URL": root, "ASSET_URL": assetURL,
		}))

		body := client.Get("/?link=javascript:alert(1)").AssertOK().Body
		token := regexp.MustCompile(`data-token="(\w+)"`).FindStringSubmatch(body)
		if token == nil {
			t.Fatalf("no token in %s", body)
		}
		expected := strings.TrimSpace(strings.NewReplacer(
			"TOKEN", token[1], "ROOT", root, "ASSETS", strings.TrimRight(cmp.Or(assetURL, root), "/"),
		).Replace(string(template)))
		if html := strings.TrimSpace(body); html != expected {
			t.Errorf("got  %s\nwant %s", html, expected)
		}

		unsafe := client.Get("/?link=javascript://%250aalert(1)").AssertStatus(500)
		if strings.Contains(unsafe.Body, "alert(1)") {
			t.Errorf("the unsafe link is in %s", unsafe.Body)
		}
	}
}
