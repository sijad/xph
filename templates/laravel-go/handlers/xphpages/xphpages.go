// Package xphpages renders pages with xph components, compiled from resources/xph into the
// views package, and serves the CSS and JavaScript they load.
package xphpages

//go:generate npx xph build ../../xph.config.ts

import (
	"net/http"

	xph "github.com/sijad/xph/packages/xph-go"
	"go.laravel.com/web"

	"app/views"
)

func Welcome(r *web.Request) *web.Response {
	renderer := xph.NewRenderer(views.Manifest)
	// Collects the styles and scripts of the components this response renders.
	if err := renderer.Prepare("Welcome"); err != nil {
		return web.Fail(err)
	}
	body, err := views.Welcome.RenderWith(renderer, views.WelcomeProps{
		Title: "Hello from xph",
		Items: []string{"Typed props", "Scoped CSS", "Native Go"},
	})
	if err != nil {
		return web.Fail(err)
	}
	return web.HTML("<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n" +
		"<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>xph</title>\n" +
		renderer.Styles() + "\n</head>\n<body>\n" + string(body) + "\n" + renderer.Scripts() +
		"\n</body>\n</html>\n")
}

// Assets serves the built CSS and JavaScript, embedded in the binary, under the config's
// assetBase.
var Assets = http.StripPrefix("/xph/", views.Manifest.Handler())
