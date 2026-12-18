// The Go half of the template benchmark: xph's Go target and html/template, the engine
// behind Laravel Go's views. Run by ../run.mjs, which prints the results.
//
// Usage: xph-bench <fixtures.json> <iterations> <samples> <renders>
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"html/template"
	"os"
	"strconv"
	"time"

	xph "github.com/sijad/xph/packages/xph-go"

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

func main() {
	if len(os.Args) != 5 {
		panic("usage: xph-bench <fixtures.json> <iterations> <samples> <renders>")
	}
	count := func(value string) int {
		n, err := strconv.Atoi(value)
		if err != nil || n < 1 {
			panic("counts must be positive integers")
		}
		return n
	}
	iterations, samples, renders := count(os.Args[2]), count(os.Args[3]), count(os.Args[4])
	source, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	var fixtures []fixture
	if err := json.Unmarshal(source, &fixtures); err != nil {
		panic(err)
	}

	results := map[string]any{}
	for _, f := range fixtures {
		xphRender, props := renderer(f.Name, f.Data)
		compile := func() *template.Template {
			return template.Must(template.New(f.Name).Parse(f.Template))
		}
		tmpl := compile()
		var buffer bytes.Buffer
		goTemplate := func() string {
			buffer.Reset()
			if err := tmpl.Execute(&buffer, props); err != nil {
				panic(err)
			}
			return buffer.String()
		}

		html := map[string]string{"xph": xphRender(), "template": goTemplate()}
		for range 10 {
			xphRender()
			goTemplate()
			compile()
		}
		var xphTimes, templateTimes, compileTimes []float64
		for range samples {
			compileTimes = append(compileTimes, measure(iterations, func() { compile() }))
			xphTimes = append(xphTimes, measure(renders, func() { xphRender() }))
			templateTimes = append(templateTimes, measure(renders, func() { goTemplate() }))
		}
		results[f.Name] = map[string]any{
			"html":    html,
			"compile": map[string]any{"template": compileTimes},
			"render":  map[string]any{"xph": xphTimes, "template": templateTimes},
		}
	}
	if err := json.NewEncoder(os.Stdout).Encode(results); err != nil {
		panic(err)
	}
}
