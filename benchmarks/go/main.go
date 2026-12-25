// The Go half of the template benchmark: xph's Go target, html/template, the engine
// behind Laravel Go's views, and Laravel Go's Inertia adapter rendering through the Inertia
// SSR server. Run by ../run.mjs, which prints the results.
//
// It times one engine, so that none affects another.
//
// Usage: xph-bench <xph|template|inertia> <fixtures.json> <ssr url> <warmup ms> <iterations> <samples> <renders> <sample ms>
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"html/template"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing/fstest"
	"time"

	xph "github.com/sijad/xph/packages/xph-go"
	laravel "go.laravel.com"
	"go.laravel.com/config"
	"go.laravel.com/crypt"
	"go.laravel.com/inertia"
	"go.laravel.com/routing"
	"go.laravel.com/web"

	"xph-bench/views"
)

type fixture struct {
	Name     string          `json:"name"`
	Data     json.RawMessage `json:"data"`
	Template string          `json:"gotmpl"`
}

// prepared decodes a fixture's data into the component's typed props once, as a handler would,
// and returns its render and the props, which html/template renders too.
func prepared[P any](component xph.Component[P], data json.RawMessage) (func() string, any) {
	var props P
	if err := json.Unmarshal(data, &props); err != nil {
		panic(fmt.Sprintf("%s props: %v", component.ID, err))
	}
	return func() string {
		html, err := component.Render(props)
		if err != nil {
			panic(err)
		}
		return string(html)
	}, props
}

func renderer(name string, data json.RawMessage) (func() string, any) {
	switch name {
	case "static":
		return prepared(views.Static, data)
	case "escaped":
		return prepared(views.Escaped, data)
	case "list-100":
		return prepared(views.List100, data)
	case "control-flow-100":
		return prepared(views.ControlFlow100, data)
	case "dashboard-nested":
		return prepared(views.DashboardNested, data)
	}
	panic("unknown fixture " + name)
}

// measure returns microseconds per call.
func measure(count int, operation func()) float64 {
	start := time.Now()
	for range count {
		operation()
	}
	return float64(time.Since(start).Nanoseconds()) / 1e3 / float64(count)
}

// warm runs an operation for a while, so that it is measured at its usual speed. It returns how
// many fit in a sample, which are at most limit.
func warm(duration, sample time.Duration, limit int, operation func()) int {
	warmed := 0
	for start := time.Now(); time.Since(start) < duration; warmed++ {
		operation()
	}
	return min(limit, int(math.Ceil(float64(warmed)*float64(sample)/float64(duration))))
}

// inertiaApp is a Laravel Go application whose web routes render each fixture's page with
// Inertia, server-side rendered by the SSR server at ssr. Only Inertia's middleware runs, and
// the root view puts the page's head and body in a document, like the starter's app.html.
func inertiaApp(ssr string, fixtures []fixture) *laravel.App {
	props := map[string]inertia.Props{}
	for _, f := range fixtures {
		var data map[string]any
		if err := json.Unmarshal(f.Data, &data); err != nil {
			panic(fmt.Sprintf("%s data: %v", f.Name, err))
		}
		props[f.Name] = data
	}
	env := config.NewEnv(map[string]string{
		"APP_ENV":           "production",
		"APP_DEBUG":         "false",
		"APP_KEY":           crypt.GenerateKey(crypt.AES256CBC),
		"CACHE_STORE":       "memory",
		"SESSION_DRIVER":    "memory",
		"QUEUE_CONNECTION":  "sync",
		"OTEL_SDK_DISABLED": "true",
		"INERTIA_SSR":       "true",
		"INERTIA_SSR_URL":   ssr,
	})
	app, err := laravel.New(laravel.Options{
		Env:    env,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
		// A failed server-side render would render in the browser instead: stop rather than time it.
		Errors: web.Errors{Report: func(_ context.Context, err error) { panic(err) }},
		Views: fstest.MapFS{"app.html": {Data: []byte("<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n" +
			"<meta charset=\"utf-8\">\n{{.Head}}\n</head>\n<body>\n{{.Body}}\n</body>\n</html>\n")}},
		Middleware: func(m *laravel.Middleware, cfg *config.Config) {
			m.Global = nil
			// Without Vite, the asset version is fixed rather than the manifest's hash.
			m.Web = web.Stack{inertia.Middleware{Version: func(*web.Request) string { return "1" }}}
		},
		Routes: laravel.Routes{
			Web: func(route *routing.Router, cfg *config.Config) {
				route.Get("/{page}", func(r *web.Request) *web.Response {
					return inertia.Render(r.PathValue("page"), props[r.PathValue("page")])
				})
			},
		},
	})
	if err != nil {
		panic(err)
	}
	return app
}

// inertiaPage is the server-rendered page inside Inertia's root element.
func inertiaPage(document string) string {
	open := `<div data-server-rendered="true" id="app">`
	start := strings.Index(document, open)
	if start < 0 {
		panic("Inertia did not render on the server: " + document)
	}
	start += len(open)
	end := start + strings.LastIndex(document[start:], "</div>")
	return document[start:end]
}

func main() {
	if len(os.Args) != 9 {
		panic("usage: xph-bench <engine> <fixtures.json> <ssr url> <warmup ms> <iterations> <samples> <renders> <sample ms>")
	}
	count := func(value string) int {
		n, err := strconv.Atoi(value)
		if err != nil || n < 1 {
			panic("counts must be positive integers")
		}
		return n
	}
	warmup := time.Duration(count(os.Args[4])) * time.Millisecond
	iterations, samples, renders := count(os.Args[5]), count(os.Args[6]), count(os.Args[7])
	sampleTime := time.Duration(count(os.Args[8])) * time.Millisecond
	source, err := os.ReadFile(os.Args[2])
	if err != nil {
		panic(err)
	}
	var fixtures []fixture
	if err := json.Unmarshal(source, &fixtures); err != nil {
		panic(err)
	}

	engine := os.Args[1]
	var app *laravel.App
	if engine == "inertia" {
		app = inertiaApp(os.Args[3], fixtures)
		defer app.Close()
	}

	results := map[string]any{}
	for _, f := range fixtures {
		var render func() string
		var compile func()
		switch engine {
		case "xph":
			render, _ = renderer(f.Name, f.Data)
		case "template":
			_, props := renderer(f.Name, f.Data)
			parse := func() *template.Template {
				return template.Must(template.New(f.Name).Parse(f.Template))
			}
			// Set to measure memory, which compiling would add to.
			if os.Getenv("BENCH_RENDER_ONLY") == "" {
				compile = func() { parse() }
			}
			tmpl := parse()
			var buffer bytes.Buffer
			render = func() string {
				buffer.Reset()
				if err := tmpl.Execute(&buffer, props); err != nil {
					panic(err)
				}
				return buffer.String()
			}
		case "inertia":
			render = func() string {
				response := httptest.NewRecorder()
				app.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/"+f.Name, nil))
				if response.Code != http.StatusOK {
					panic(fmt.Sprintf("Inertia responded %d: %s", response.Code, response.Body))
				}
				return response.Body.String()
			}
		default:
			panic("unknown engine " + engine)
		}

		html := render()
		if engine == "inertia" {
			html = inertiaPage(html)
		}
		renderCount := warm(warmup, sampleTime, renders, func() { render() })
		compileCount := 0
		if compile != nil {
			compileCount = warm(warmup, sampleTime, iterations, compile)
		}
		var renderTimes, compileTimes []float64
		for range samples {
			if compile != nil {
				compileTimes = append(compileTimes, measure(compileCount, compile))
			}
			renderTimes = append(renderTimes, measure(renderCount, func() { render() }))
		}
		results[f.Name] = map[string]any{
			"html":    html,
			"compile": compileTimes,
			"render":  renderTimes,
		}
	}
	if err := json.NewEncoder(os.Stdout).Encode(results); err != nil {
		panic(err)
	}
}
