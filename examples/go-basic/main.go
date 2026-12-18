// Renders the Page component with typed props and serves it, with its assets, on
// http://localhost:8080, using only the standard library. `pnpm build` (or `go generate ./...`)
// compiles the components into the views package; `go run . -print` prints the page.
package main

//go:generate pnpm exec xph build

import (
	"flag"
	"fmt"
	"html"
	"log"
	"net/http"

	xph "github.com/sijad/xph/packages/xph-go"

	"xph-example-go-basic/views"
)

// document wraps a page: its title, <link> tags, body and <script> tags.
const document = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>%s</title>
    %s
  </head>
  <body>
    %s
    %s
  </body>
</html>
`

func page() (string, error) {
	title := "Hello from xph"
	renderer := xph.NewRenderer(views.Manifest)
	// RenderWith collects the styles and scripts of the components it renders, so render
	// the body before asking the renderer for them.
	body, err := views.Page.RenderWith(renderer, views.PageProps{
		Title: title,
		Items: []string{"Typed props", "Native Go", "Scoped CSS"},
	})
	if err != nil {
		return "", err
	}
	return fmt.Sprintf(document, html.EscapeString(title), renderer.Styles(), body, renderer.Scripts()), nil
}

func main() {
	print := flag.Bool("print", false, "print the page instead of serving it")
	flag.Parse()
	if *print {
		html, err := page()
		if err != nil {
			log.Fatal(err)
		}
		fmt.Print(html)
		return
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		html, err := page()
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, html)
	})
	// The built CSS and JavaScript, embedded in the binary.
	mux.Handle("/assets/", http.StripPrefix("/assets/", views.Manifest.Handler()))

	log.Println("Listening on http://localhost:8080")
	log.Fatal(http.ListenAndServe("127.0.0.1:8080", mux))
}
