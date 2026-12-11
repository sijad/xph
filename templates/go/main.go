// Serves the Page component and its assets on http://localhost:8080, using only the standard
// library. `go run . -print` prints the page instead. In a web framework, render the same way
// in a request handler and serve views.Manifest.Handler() under the config's assetBase.
package main

//go:generate npx xph build

import (
	"flag"
	"fmt"
	"log"
	"net/http"

	xph "github.com/sijad/xph/packages/xph-go"

	"{{name}}/views"
)

func page() (string, error) {
	renderer := xph.NewRenderer(views.Manifest)
	// Collects the styles and scripts of the components this page renders.
	if err := renderer.Prepare("Page"); err != nil {
		return "", err
	}
	body, err := views.Page.RenderWith(renderer, views.PageProps{
		Title: "Hello from xph",
		Items: []string{"Typed props", "Scoped CSS", "Native Go"},
	})
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>xph</title>\n%s\n</head>\n<body>\n%s\n%s\n</body>\n</html>\n",
		renderer.Styles(), body, renderer.Scripts()), nil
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
