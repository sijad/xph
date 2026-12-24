// Package xph is the runtime for xph components compiled to Go (https://xph.js.org/).
//
// `xph build` with `target: 'go'` writes one Go package (by default `views`): each component
// has a typed props struct such as PageProps, a component value such as Page, and the package
// has a Manifest that lists every component with its stylesheets and scripts.
//
//	html, err := views.Page.Render(views.PageProps{Title: "Hello"})
//
//	// Collect the assets of everything rendered for one response.
//	r := xph.NewRenderer(views.Manifest)
//	body, err := views.Page.RenderWith(r, props)
//	head := r.Styles()
//
// The package has no dependencies outside the standard library and no web-framework code;
// integrations build on Component, Manifest and Renderer.
package xph

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
)

// Error is a render failure, with the components it passed through, innermost first.
//
// Like the PHP target outside debug mode, its Error method does not repeat the original
// message once the error has passed through a component: it is `Render failed for component
// X.xph`, naming the outermost one, so details such as server data don't leak into pages or
// logs by accident. Details, Message and Components keep them.
type Error struct {
	message    string
	components []string
	cause      error
}

// NewError returns an error with a message and no component.
func NewError(message string) *Error { return &Error{message: message} }

// Error returns `Render failed for component X.xph` once the error passed through a component.
func (e *Error) Error() string {
	if len(e.components) > 0 {
		return "Render failed for component " + e.components[len(e.components)-1] + ".xph"
	}
	return e.Details()
}

// Details returns the message and the component chain, such as
// `Missing value (in Child.xph < Page.xph)`.
func (e *Error) Details() string {
	text := e.message
	if len(e.components) > 0 {
		text += " (in " + e.components[0] + ".xph"
		for _, parent := range e.components[1:] {
			text += " < " + parent + ".xph"
		}
		text += ")"
	}
	return text
}

// Message returns the original message.
func (e *Error) Message() string { return e.message }

// Components returns the component ids from the failing component outward.
func (e *Error) Components() []string { return e.components }

// Unwrap returns the error the render panicked with, if any.
func (e *Error) Unwrap() error { return e.cause }

// Fail aborts the current render with a message. Rendering reports it as an *Error.
func Fail(message string) {
	panic(&Error{message: message})
}

// asError converts a recovered panic into an *Error.
func asError(recovered any) *Error {
	switch value := recovered.(type) {
	case *Error:
		if len(value.components) > 0 {
			return value
		}
		// A copy: a server block can panic with an error that other renders use too.
		return &Error{message: value.message, cause: value}
	case error:
		return &Error{message: value.Error(), cause: value}
	default:
		return &Error{message: fmt.Sprint(value)}
	}
}

// InComponent records that a failure passed through a component. Generated code defers it
// directly: `defer xph.InComponent("Page")`.
func InComponent(id string) {
	if recovered := recover(); recovered != nil {
		err := asError(recovered)
		err.components = append(err.components, id)
		panic(err)
	}
}

// catch stores a recovered render panic in *err.
func catch(err *error) {
	if recovered := recover(); recovered != nil {
		*err = asError(recovered)
	}
}

// HTML is rendered, trusted markup. Convert it with template.HTML(html) to embed it in
// html/template views.
type HTML string

// String returns the markup.
func (h HTML) String() string { return string(h) }

// SlotFunc renders slot content into out, receiving the positional values a child passes to
// `xph.slots.render(name, args)`.
type SlotFunc func(out *Out, args []Data)

// Slots is the named slot content passed to a component; nil has none.
type Slots map[string]SlotFunc

// Has reports whether content was supplied for a slot.
func (s Slots) Has(name string) bool { return s[name] != nil }

// Render renders a slot into out; false when no content was supplied for it.
func (s Slots) Render(out *Out, name string, args []Data) bool {
	render := s[name]
	if render == nil {
		return false
	}
	render(out, args)
	return true
}

// RenderString renders a slot to a string; empty when no content was supplied for it.
func (s Slots) RenderString(name string, args []Data) string {
	var out Out
	s.Render(&out, name, args)
	return out.String()
}

// Component is a compiled component. Generated packages declare one per component, such as
// `var Page = xph.Component[PageProps]{…}`.
type Component[P any] struct {
	// ID is the component id: its path in srcDir without `.xph`, such as `ui/Button`.
	ID string
	// RenderInto writes the component to out. It panics on failure; Render recovers.
	RenderInto func(out *Out, props *P, slots Slots)
}

// sizeHints holds each component's last output size, by ID, so a render allocates its buffer
// once instead of growing it.
var sizeHints sync.Map // string → *atomic.Int64

// maxSizeHint keeps one large render from making every later render allocate as much.
const maxSizeHint = 1 << 20

// Render renders the component to HTML.
func (c Component[P]) Render(props P) (HTML, error) {
	return c.RenderContext(context.Background(), props)
}

// RenderContext renders the component to HTML. Server blocks receive ctx.
func (c Component[P]) RenderContext(ctx context.Context, props P) (html HTML, err error) {
	defer catch(&err)
	hint, ok := sizeHints.Load(c.ID)
	if !ok {
		hint, _ = sizeHints.LoadOrStore(c.ID, new(atomic.Int64))
	}
	size := hint.(*atomic.Int64)
	out := Out{ctx: ctx}
	out.buffer.Grow(int(size.Load()))
	c.RenderInto(&out, &props, nil)
	size.Store(int64(min(out.buffer.Len(), maxSizeHint)))
	return out.Markup(), nil
}

// RenderWith renders the component and includes its assets in r.
func (c Component[P]) RenderWith(r *Renderer, props P) (HTML, error) {
	return c.RenderWithContext(context.Background(), r, props)
}

// RenderWithContext renders the component and includes its assets in r. Server blocks
// receive ctx.
func (c Component[P]) RenderWithContext(ctx context.Context, r *Renderer, props P) (HTML, error) {
	if err := r.Prepare(c.ID); err != nil {
		return "", err
	}
	return c.RenderContext(ctx, props)
}

// AssetKind is the kind of a built asset.
type AssetKind int

const (
	CSS AssetKind = iota
	JS
)

// Asset is a stylesheet or browser script.
type Asset struct {
	Kind AssetKind
	URL  string
}

// Tag returns the <link> or <script> tag that loads the asset.
func (a Asset) Tag() string {
	var out Out
	if a.Kind == CSS {
		out.Raw(`<link rel="stylesheet"`)
		out.Attr("href", AttrURL, "link", a.URL)
		out.Raw(">")
	} else {
		out.Raw(`<script type="module"`)
		out.Attr("src", AttrURL, "script", a.URL)
		out.Raw("></script>")
	}
	return out.String()
}

// Entry is a generated component entry.
type Entry struct {
	ID string
	// Assets are indexes into Manifest.Assets: the component's and its dependencies' assets
	// in load order.
	Assets []int
}

// AssetCollection is the assets of several components, each once, in load order.
type AssetCollection struct {
	records []Asset
	urls    map[string]bool
}

// Prepare adds the assets of components.
func (c *AssetCollection) Prepare(m *Manifest, ids ...string) error {
	var added []Asset
	seen := map[string]bool{}
	for _, id := range ids {
		assets, err := m.AssetsOf(id)
		if err != nil {
			return err
		}
		for _, asset := range assets {
			if !c.urls[asset.URL] && !seen[asset.URL] {
				seen[asset.URL] = true
				added = append(added, asset)
			}
		}
	}
	if c.urls == nil {
		c.urls = map[string]bool{}
	}
	for _, asset := range added {
		c.urls[asset.URL] = true
		c.records = append(c.records, asset)
	}
	return nil
}

// All returns the collected assets in load order.
func (c *AssetCollection) All() []Asset { return c.records }

// Renderer renders components for one response and emits the <link> and <script> tags they
// need.
type Renderer struct {
	manifest     *Manifest
	assets       AssetCollection
	emitted      map[string]bool
	stylesClosed bool
}

// NewRenderer returns a renderer for the components of a manifest.
func NewRenderer(m *Manifest) *Renderer {
	return &Renderer{manifest: m, emitted: map[string]bool{}}
}

// Prepare includes components' assets before rendering them, such as every page component
// before the layout emits styles.
func (r *Renderer) Prepare(ids ...string) error {
	next := AssetCollection{records: append([]Asset(nil), r.assets.records...), urls: map[string]bool{}}
	for url := range r.assets.urls {
		next.urls[url] = true
	}
	if err := next.Prepare(r.manifest, ids...); err != nil {
		return err
	}
	if r.stylesClosed {
		for _, asset := range next.records {
			if asset.Kind == CSS && !r.emitted[asset.URL] {
				return NewError("Cannot prepare new CSS after Styles() has been called. Prepare components before emitting styles.")
			}
		}
	}
	r.assets = next
	return nil
}

// Styles returns <link> tags for prepared stylesheets not emitted yet.
func (r *Renderer) Styles() string {
	r.stylesClosed = true
	return r.tags(CSS)
}

// Scripts returns <script> tags for prepared scripts not emitted yet.
func (r *Renderer) Scripts() string { return r.tags(JS) }

// Assets returns the prepared assets, for integrations that place tags themselves.
func (r *Renderer) Assets() []Asset { return r.assets.All() }

func (r *Renderer) tags(kind AssetKind) string {
	var tags strings.Builder
	for _, asset := range r.assets.All() {
		if asset.Kind == kind && !r.emitted[asset.URL] {
			r.emitted[asset.URL] = true
			tags.WriteString(asset.Tag())
		}
	}
	return tags.String()
}
