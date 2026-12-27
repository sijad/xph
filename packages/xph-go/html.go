package xph

import (
	"context"
	"math"
	"strconv"
	"strings"
)

// Attribute serialization modes; the compiler passes these for attribute names it classified.
const (
	// AttrText attributes write booleans as "true" and "false".
	AttrText = iota
	// AttrBoolean attributes are the name alone for a truthy value, and absent for a falsy one.
	AttrBoolean
	// AttrOptional attributes are the name alone for true, absent for false, and otherwise text.
	AttrOptional
	AttrURL
	AttrURLList
	AttrStyle
	// AttrAnimation attributes hold, on <set> and <animate>, values for another attribute,
	// which may be a URL.
	AttrAnimation
)

var voidElements = set("area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr")
var urlAttributes = set("href", "src", "action", "formaction", "poster", "data", "background", "cite", "longdesc", "manifest", "codebase", "profile", "xlink:href")
var urlLists = set("srcset", "imagesrcset", "ping", "archive")
var animationValues = set("to", "from", "by", "values")
var booleanAttributes = set("allowfullscreen", "async", "autofocus", "autoplay", "checked", "controls", "default", "defer", "disabled", "disablepictureinpicture", "disableremoteplayback", "formnovalidate", "inert", "ismap", "itemscope", "loop", "multiple", "muted", "nomodule", "novalidate", "open", "playsinline", "readonly", "required", "reversed", "scoped", "seamless", "selected")
var optionalAttributes = set("hidden", "download", "popover")
var unsafeElements = set("script", "style", "base", "meta", "object", "embed", "iframe", "xmp", "plaintext", "noscript", "noembed", "noframes")

func set(values ...string) map[string]bool {
	m := make(map[string]bool, len(values))
	for _, v := range values {
		m[v] = true
	}
	return m
}

// escapeInto appends text with HTML special characters escaped.
func escapeInto(out *strings.Builder, text string) {
	last := 0
	for i := 0; i < len(text); i++ {
		var entity string
		switch text[i] {
		case '&':
			entity = "&amp;"
		case '<':
			entity = "&lt;"
		case '>':
			entity = "&gt;"
		case '"':
			entity = "&quot;"
		case '\'':
			entity = "&#039;"
		default:
			continue
		}
		out.WriteString(text[last:i])
		out.WriteString(entity)
		last = i + 1
	}
	out.WriteString(text[last:])
}

// Escape returns text with HTML special characters escaped.
func Escape(text string) string {
	var out strings.Builder
	escapeInto(&out, text)
	return out.String()
}

// appendNumber appends JavaScript's Number.prototype.toString().
func appendNumber(out []byte, value float64) []byte {
	// Up to 2^53, where integers are exact, digits need no formatting. This covers -0 too.
	if integer := int64(value); math.Abs(value) <= 1<<53 && float64(integer) == value {
		return strconv.AppendInt(out, integer, 10)
	}
	switch abs := math.Abs(value); {
	case math.IsNaN(value):
		return append(out, "NaN"...)
	case math.IsInf(value, 1):
		return append(out, "Infinity"...)
	case math.IsInf(value, -1):
		return append(out, "-Infinity"...)
	case abs >= 1e-6 && abs < 1e21:
		// The shortest digits that round-trip, as JavaScript prints.
		return strconv.AppendFloat(out, value, 'f', -1, 64)
	}
	out = strconv.AppendFloat(out, value, 'e', -1, 64)
	// Go pads the exponent to two digits, and JavaScript does not.
	if n := len(out); out[n-2] == '0' && (out[n-3] == '-' || out[n-3] == '+') {
		out[n-2] = out[n-1]
		out = out[:n-1]
	}
	return out
}

// NumberText is JavaScript's Number.prototype.toString().
func NumberText(value float64) string {
	var buffer [32]byte
	return string(appendNumber(buffer[:0], value))
}

// numberInto appends a number to out without an intermediate string.
func numberInto(out *strings.Builder, value float64) {
	var buffer [32]byte
	out.Write(appendNumber(buffer[:0], value))
}

func isAlpha(c byte) bool { return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' }
func isAlnum(c byte) bool { return isAlpha(c) || c >= '0' && c <= '9' }

// isAttributeName reports names as written in HTML, including Alpine's, such as @click.prevent.
func isAttributeName(name string) bool {
	if name == "" || !(isAlpha(name[0]) || strings.IndexByte("_@:", name[0]) >= 0) {
		return false
	}
	for i := 1; i < len(name); i++ {
		c := name[i]
		if !(isAlnum(c) || strings.IndexByte("_.-:@%", c) >= 0) {
			return false
		}
	}
	return true
}

// attributeKind classifies a validated, lowercase attribute name.
func attributeKind(lower, tag string) int {
	switch {
	case lower == "style":
		return AttrStyle
	case urlAttributes[lower]:
		return AttrURL
	case urlLists[lower]:
		return AttrURLList
	case animationValues[lower]:
		return AttrAnimation
	case strings.Contains(tag, "-") && lower != "popover":
		// Custom elements define what their attributes mean; `popover` is the browser's own.
		return AttrText
	case optionalAttributes[lower]:
		return AttrOptional
	case booleanAttributes[lower]:
		return AttrBoolean
	}
	return AttrText
}

// SafeURL rejects javascript:, vbscript: and data: URLs, except base64 images in <img src>.
func SafeURL(value, name, tag string) error {
	// Without a colon there is no scheme to check.
	if strings.IndexByte(value, ':') < 0 {
		return nil
	}
	url := strings.Map(func(r rune) rune {
		if r == '\t' || r == '\r' || r == '\n' {
			return -1
		}
		return r
	}, value)
	url = strings.TrimFunc(url, func(r rune) bool { return r <= ' ' })
	colon := strings.IndexByte(url, ':')
	if colon < 0 {
		return nil
	}
	scheme := url[:colon]
	if scheme == "" || !isAlpha(scheme[0]) {
		return nil
	}
	for i := 1; i < len(scheme); i++ {
		if c := scheme[i]; !(isAlnum(c) || c == '+' || c == '.' || c == '-') {
			return nil
		}
	}
	scheme = strings.ToLower(scheme)
	if scheme == "data" && tag == "img" && name == "src" {
		lower := strings.ToLower(url)
		for _, format := range []string{"png", "jpeg", "gif", "webp", "avif", "bmp", "x-icon"} {
			if data, ok := strings.CutPrefix(lower, "data:image/"+format+";base64,"); ok {
				if strings.Trim(data, "abcdefghijklmnopqrstuvwxyz0123456789+/=\t\n\x0b\x0c\r ") == "" {
					return nil
				}
				break
			}
		}
	}
	if scheme == "javascript" || scheme == "vbscript" || scheme == "data" {
		return NewError("Unsafe URL scheme in " + name)
	}
	return nil
}

func scalarText(s scalar) string {
	switch s.kind {
	case kStr:
		return s.s
	case kNum:
		return NumberText(s.n)
	case kBool:
		if s.b {
			return "1"
		}
	}
	return ""
}

// obviouslySafeURL reports common URLs that cannot carry a scheme, or carry http(s):
// paths, fragments, queries and web links.
func obviouslySafeURL(url string) bool {
	if url == "" {
		return false
	}
	switch url[0] {
	case '/', '#', '?', '.':
		return true
	}
	return len(url) >= 8 && strings.EqualFold(url[:8], "https://") ||
		len(url) >= 7 && strings.EqualFold(url[:7], "http://")
}

func attributeValue(out *strings.Builder, name string, s scalar, kind int, tag string, spread bool) {
	if (kind == AttrText || kind == AttrOptional || kind == AttrURL && obviouslySafeURL(s.s)) && s.kind == kStr {
		out.WriteByte(' ')
		out.WriteString(name)
		out.WriteString(`="`)
		escapeInto(out, s.s)
		out.WriteByte('"')
		return
	}
	switch s.kind {
	case kUndefined, kNull:
		return
	case kOther:
		if spread {
			Fail("Spread attributes require scalar values")
		}
		Fail("HTML attributes require scalar values")
	}
	if kind == AttrURL {
		if err := SafeURL(scalarText(s), strings.ToLower(name), strings.ToLower(tag)); err != nil {
			panic(err)
		}
	} else if kind == AttrURLList {
		lower, lowerTag := strings.ToLower(name), strings.ToLower(tag)
		for _, url := range strings.FieldsFunc(scalarText(s), func(r rune) bool {
			return r == ' ' || r == '\t' || r == '\n' || r == '\f' || r == '\r' || r == ',' || r == '\x0b'
		}) {
			if err := SafeURL(url, lower, lowerTag); err != nil {
				panic(err)
			}
		}
	} else if kind == AttrAnimation && (strings.EqualFold(tag, "set") || strings.EqualFold(tag, "animate")) {
		for _, url := range strings.Split(scalarText(s), ";") {
			if err := SafeURL(url, strings.ToLower(name), strings.ToLower(tag)); err != nil {
				panic(err)
			}
		}
	}
	var text string
	switch {
	case kind == AttrBoolean || kind == AttrOptional && s.kind == kBool:
		if s.truthy() {
			out.WriteByte(' ')
			out.WriteString(name)
		}
		return
	case s.kind == kBool:
		text = strconv.FormatBool(s.b)
	case s.kind == kStr:
		text = Escape(s.s)
	default:
		text = scalarText(s)
	}
	out.WriteByte(' ')
	out.WriteString(name)
	out.WriteString(`="`)
	out.WriteString(text)
	out.WriteByte('"')
}

// StyleString returns a CSS declaration list from a style object; numbers get no units.
func StyleString(styles Map[Data]) string {
	var parts []string
	for _, pair := range styles {
		var text string
		switch v := pair.Value.(type) {
		case nil:
			continue
		case string:
			if strings.TrimSpace(v) == "" {
				continue
			}
			text = v
		case float64:
			text = NumberText(v)
		default:
			Fail("Style properties require strings or numbers")
		}
		name := pair.Key
		if !strings.HasPrefix(name, "--") {
			var b strings.Builder
			for i := 0; i < len(name); i++ {
				if c := name[i]; c >= 'A' && c <= 'Z' {
					b.WriteByte('-')
					b.WriteByte(c + 'a' - 'A')
				} else {
					b.WriteByte(c)
				}
			}
			name = b.String()
		}
		parts = append(parts, name+":"+text)
	}
	return strings.Join(parts, ";")
}

// Style returns a `style` attribute value from a string or a CSS property object; nil for
// none.
func Style(value any) *string {
	switch v := ToData(value).(type) {
	case nil:
		return nil
	case string:
		return &v
	case Map[Data]:
		text := StyleString(v)
		return &text
	}
	Fail("Style requires a string or CSS property object")
	return nil
}

// ElementName validates a dynamic element name, such as <Tag> or <props.tag>.
func ElementName(value any) string {
	s := view(value)
	name := s.s
	valid := s.kind == kStr && name != "" && isAlpha(name[0])
	for i := 1; valid && i < len(name); i++ {
		c := name[i]
		valid = isAlnum(c) || c == ':' || c == '.' || c == '_' || c == '-'
	}
	if !valid {
		Fail("Invalid dynamic element name.")
	}
	if unsafeElements[strings.ToLower(name)] {
		Fail("Unsafe dynamic element name.")
	}
	return name
}

// IsVoid reports whether an element has no closing tag.
func IsVoid(name string) bool { return voidElements[strings.ToLower(name)] }

// ClassList flattens class values with clsx semantics: strings, arrays of class values, and
// objects mapping class names to conditions.
func ClassList(value Data, object bool) string {
	switch v := value.(type) {
	case nil, bool:
		return ""
	case string:
		return v
	case float64:
		if v == 0 || math.IsNaN(v) {
			return ""
		}
		return NumberText(v)
	case []Data:
		var parts []string
		for i, item := range v {
			if object {
				if Truthy(item) {
					parts = append(parts, strconv.Itoa(i))
				}
			} else if text := ClassList(item, false); text != "" {
				parts = append(parts, text)
			}
		}
		return strings.Join(parts, " ")
	case Map[Data]:
		var parts []string
		for _, pair := range v {
			if Truthy(pair.Value) {
				parts = append(parts, pair.Key)
			}
		}
		return strings.Join(parts, " ")
	}
	return ClassList(ToData(value), object)
}

// Props are attribute or prop values by name, in source order.
type Props = Map[Data]

// P is one named attribute of a group.
func P(name string, value Data) Pair[Data] { return Pair[Data]{name, value} }

// PropsOf returns a group of named attributes.
func PropsOf(entries ...Pair[Data]) Props { return Props(entries) }

// Object returns a spread object as an attribute group.
func Object(value Data) Props {
	switch v := value.(type) {
	case Map[Data]:
		return v
	case nil:
		return nil
	}
	Fail("Spread attributes require an object.")
	return nil
}

// Merge merges attribute groups in source order; later values win and keep the first
// position.
func Merge(groups ...Props) Props {
	var merged Props
	for _, group := range groups {
		for _, pair := range group {
			merged.Set(pair.Key, pair.Value)
		}
	}
	return merged
}

func combineClasses(props Props, scope *string) Props {
	class, _ := props.Get("class")
	list, _ := props.Get("class:list")
	// `class={false}` is text, as other attributes are, but `class:list={[false]}` adds nothing.
	if value, ok := class.(bool); ok {
		class = strconv.FormatBool(value)
	}
	values := []Data{class, list}
	if scope != nil {
		values = append(values, *scope)
	}
	classes := ClassList(values, false)
	props.Delete("class:list")
	if classes == "" {
		props.Set("class", nil)
	} else {
		props.Set("class", classes)
	}
	return props
}

// ClassProps merges groups and combines `class` with the `class:list` directive.
func ClassProps(groups ...Props) Props { return combineClasses(Merge(groups...), nil) }

// ScopedClassProps is ClassProps, appending a scoped-style class.
func ScopedClassProps(scope string, groups ...Props) Props {
	return combineClasses(Merge(groups...), &scope)
}

// Out is rendered HTML being written by a component.
type Out struct {
	buffer strings.Builder
	ctx    context.Context
}

// Context is context.Context, for generated code, whose server blocks may import that package.
type Context = context.Context

// Context returns the context of the render.
func (o *Out) Context() Context {
	if o.ctx == nil {
		return context.Background()
	}
	return o.ctx
}

// New returns an empty Out of the same render.
func (o *Out) New() *Out { return &Out{ctx: o.ctx} }

// SlotString renders a slot to a string; empty when no content was supplied for it.
func (o *Out) SlotString(slots Slots, name string, args []Data) string {
	out := o.New()
	slots.Render(out, name, args)
	return out.String()
}

// Raw appends trusted markup.
func (o *Out) Raw(markup string) { o.buffer.WriteString(markup) }

// Text appends an escaped value; null, undefined and booleans render nothing.
func (o *Out) Text(value any) {
	if text, ok := value.(string); ok {
		escapeInto(&o.buffer, text)
		return
	}
	switch s := view(value); s.kind {
	case kStr:
		escapeInto(&o.buffer, s.s)
	case kNum:
		numberInto(&o.buffer, s.n)
	}
}

// TextString appends an escaped string. Generated code calls it for string-typed values,
// which avoids boxing them into `any`.
func (o *Out) TextString(text string) { escapeInto(&o.buffer, text) }

// HTML appends a value unescaped, as `set:html` does.
func (o *Out) HTML(value any) {
	switch s := view(value); s.kind {
	case kStr:
		o.buffer.WriteString(s.s)
	case kNum:
		numberInto(&o.buffer, s.n)
	case kBool:
		if s.b {
			o.buffer.WriteByte('1')
		}
	}
}

// Attr appends an attribute whose name the compiler validated and classified.
func (o *Out) Attr(name string, kind int, tag string, value any) {
	attributeValue(&o.buffer, name, view(value), kind, tag, false)
}

// AttrString is Attr for a string-typed value, which avoids boxing it into `any`.
func (o *Out) AttrString(name string, kind int, tag string, value string) {
	attributeValue(&o.buffer, name, scalar{kind: kStr, s: value}, kind, tag, false)
}

// Attribute appends an attribute of a dynamically named element.
func (o *Out) Attribute(name, tag string, value any) {
	lower := strings.ToLower(name)
	if !isAttributeName(name) || strings.HasPrefix(lower, "on") || lower == "srcdoc" {
		Fail("Unsupported HTML attribute: " + name)
	}
	attributeValue(&o.buffer, name, view(value), attributeKind(lower, tag), tag, false)
}

// Attributes appends merged attributes, such as those of spreads and `class:list`.
func (o *Out) Attributes(props Props, tag string) {
	for _, pair := range props {
		name := pair.Key
		lower := strings.ToLower(name)
		if !isAttributeName(name) || strings.HasPrefix(lower, "on") || name == "slot" {
			Fail("Unsupported spread attribute")
		}
		if lower == "srcdoc" {
			switch pair.Value.(type) {
			case []Data, Map[Data]:
				Fail("Spread attributes require scalar values")
			}
			Fail("Unsupported HTML attribute: " + name)
		}
		kind := attributeKind(lower, tag)
		if styles, ok := pair.Value.(Map[Data]); ok && kind == AttrStyle {
			attributeValue(&o.buffer, name, scalar{kind: kStr, s: StyleString(styles)}, kind, tag, true)
		} else {
			attributeValue(&o.buffer, name, view(pair.Value), kind, tag, true)
		}
	}
}

// String returns the HTML written so far.
func (o *Out) String() string { return o.buffer.String() }

// Markup returns the HTML written so far as trusted markup.
func (o *Out) Markup() HTML { return HTML(o.buffer.String()) }
