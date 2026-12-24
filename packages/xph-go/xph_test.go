package xph

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"
)

func TestNumberText(t *testing.T) {
	// Variables, so the sum is not folded at compile time.
	tenth, fifth := 0.1, 0.2
	cases := []struct {
		value float64
		text  string
	}{
		{1, "1"}, {-1.5, "-1.5"}, {tenth + fifth, "0.30000000000000004"}, {1e21, "1e+21"},
		{1e20, "100000000000000000000"}, {1.5e-7, "1.5e-7"}, {0.000001, "0.000001"},
		{123456.789, "123456.789"}, {math.Copysign(0, -1), "0"}, {math.NaN(), "NaN"},
		{math.Inf(-1), "-Infinity"}, {2e-7, "2e-7"}, {1.7976931348623157e308, "1.7976931348623157e+308"},
		{-42, "-42"}, {1 << 53, "9007199254740992"}, {-(1 << 53), "-9007199254740992"}, {1 << 60, "1152921504606847000"},
		{-123456789012345680000, "-123456789012345680000"}, {-1.2345678901234567e-6, "-0.0000012345678901234567"},
		{9.99e-7, "9.99e-7"}, {5e-324, "5e-324"}, {-1.5e-10, "-1.5e-10"}, {1.5e300, "1.5e+300"},
	}
	for _, c := range cases {
		if got := NumberText(c.value); got != c.text {
			t.Errorf("NumberText(%v) = %q, want %q", c.value, got, c.text)
		}
	}
}

func TestStringNumber(t *testing.T) {
	cases := map[string]float64{
		"": 0, "  42  ": 42, "1.5e3": 1500, ".5": 0.5, "5.": 5, "-12": -12, "0x10": 16,
		"0B11": 3, "0o17": 15, "Infinity": math.Inf(1), "-Infinity": math.Inf(-1),
		" 0x1F\n": 31, "\ufeff\u20285\u3000": 5, "0x100000000000000000000000000000000": math.Pow(2, 128),
	}
	for text, want := range cases {
		if got := stringNumber(text); got != want {
			t.Errorf("stringNumber(%q) = %v, want %v", text, got, want)
		}
	}
	for _, text := range []string{"inf", "infinity", "nan", "NaN", "-0x10", "0x", "1e", "1_000", ".", "12px", "0x+1F", "0b-1", "\u0085 5"} {
		if got := stringNumber(text); !math.IsNaN(got) {
			t.Errorf("stringNumber(%q) = %v, want NaN", text, got)
		}
	}
}

func TestPow(t *testing.T) {
	if !math.IsNaN(Pow(1, math.NaN())) || !math.IsNaN(Pow(1, math.Inf(1))) || !math.IsNaN(Pow(-1, math.Inf(-1))) {
		t.Error("Pow(±1, NaN or ±Inf) must be NaN")
	}
	if Pow(math.NaN(), 0) != 1 || Pow(2, 10) != 1024 || Pow(0.5, math.Inf(1)) != 0 {
		t.Error("Pow differs from JavaScript")
	}
}

func TestEscape(t *testing.T) {
	if got := Escape(`<a href="x">'&'</a>`); got != "&lt;a href=&quot;x&quot;&gt;&#039;&amp;&#039;&lt;/a&gt;" {
		t.Error(got)
	}
}

// failure runs f and returns the message it failed with, if any.
func failure(f func()) (message string) {
	defer func() {
		if recovered := recover(); recovered != nil {
			message = asError(recovered).Message()
		}
	}()
	f()
	return ""
}

func TestAttributes(t *testing.T) {
	var out Out
	out.Attr("disabled", AttrBoolean, "button", true)
	out.Attr("hidden", AttrBoolean, "div", false)
	out.Attr("aria-hidden", AttrAriaData, "div", true)
	out.Attr("title", AttrText, "div", Ptr(`a"b`))
	out.Attr("title", AttrText, "div", (*string)(nil))
	out.Attr("width", AttrText, "img", 2.5)
	out.Attribute("draggable", "a", false)
	out.Attribute("download", "a", true)
	out.Attribute("@click.once", "a", "b")
	if got := out.String(); got != ` disabled aria-hidden="true" title="a&quot;b" width="2.5" draggable="false" download="" @click.once="b"` {
		t.Error(got)
	}
}

func TestUnsafeURLs(t *testing.T) {
	var out Out
	if failure(func() { out.Attr("href", AttrURL, "a", " JaVa\tScript:alert(1)") }) == "" {
		t.Error("javascript: URL accepted")
	}
	if message := failure(func() { out.Attr("src", AttrURL, "img", "data:image/png;base64,AAAA") }); message != "" {
		t.Error(message)
	}
	if failure(func() { out.Attr("src", AttrURL, "iframe", "data:image/png;base64,AAAA") }) == "" {
		t.Error("data: URL accepted in an iframe")
	}
	if failure(func() { out.Attr("srcset", AttrURLList, "img", "a.png 1x, javascript:x 2x") }) == "" {
		t.Error("javascript: URL accepted in srcset")
	}
	for _, tag := range []string{"set", "Animate"} {
		if failure(func() { out.Attribute("values", tag, "#a; javascript:x") }) == "" {
			t.Error("javascript: URL accepted in " + tag)
		}
	}
	if message := failure(func() { out.Attribute("to", "x-range", "javascript:x") }); message != "" {
		t.Error(message)
	}
}

func TestClassLists(t *testing.T) {
	props := ClassProps(
		PropsOf(P("class", "a")),
		PropsOf(P("class:list", []Data{"b", Map[Data]{{"c", true}, {"d", false}}, 0.0, "", nil})),
	)
	if class, _ := props.Get("class"); class != "a b c" {
		t.Error(class)
	}
	if _, ok := props.Get("class:list"); ok {
		t.Error("class:list kept")
	}
	if class, _ := ScopedClassProps("xph-1", nil).Get("class"); class != "xph-1" {
		t.Error(class)
	}
}

func TestSpreadAttributes(t *testing.T) {
	var out Out
	out.Attributes(PropsOf(
		P("id", "x"),
		P("style", Map[Data]{{"fontSize", 12.0}, {"--gap", "1rem"}, {"color", nil}, {"width", math.NaN()}}),
		P("hidden", true),
	), "div")
	if got := out.String(); got != ` id="x" style="font-size:12;--gap:1rem;width:NaN" hidden` {
		t.Error(got)
	}
	if failure(func() { out.Attributes(PropsOf(P("onclick", "x")), "div") }) == "" {
		t.Error("event handler accepted")
	}
}

type kind2 string

func (kind2) XphValues() []string { return []string{"image", "text"} }

type image struct {
	Src string  `json:"src"`
	Alt *string `json:"alt,omitempty"`
}
type text struct {
	Body string `json:"body"`
}
type block struct {
	Image *image `xph:"image"`
	Text  *text  `xph:"text"`
}

func (block) XphUnion() string { return "kind" }

type record struct {
	Title string      `json:"title"`
	Kind  kind2       `json:"kind"`
	Score *float64    `json:"score,omitempty"`
	Block block       `json:"block"`
	Extra Map[string] `json:"-" xph:"extra"`
}

func TestData(t *testing.T) {
	var r record
	err := DecodeJSON([]byte(`{"title":"T","kind":"text","block":{"kind":"image","src":"/a.png"},"b":"2","a":"1"}`), &r)
	if err != nil {
		t.Fatal(err)
	}
	if r.Block.Image == nil || r.Block.Image.Src != "/a.png" || r.Score != nil {
		t.Errorf("%+v", r)
	}
	if strings.Join(r.Extra.Keys(), ",") != "b,a" {
		t.Error(r.Extra)
	}
	encoded, _ := EncodeJSON(r)
	if string(encoded) != `{"title":"T","kind":"text","block":{"kind":"image","src":"/a.png"},"b":"2","a":"1"}` {
		t.Error(string(encoded))
	}
	errorsOf := map[string]string{
		`{"title":1,"kind":"text","block":{"kind":"text","body":""}}`:          "invalid type: integer `1`, expected a string",
		`{"title":"","kind":"video","block":{"kind":"text","body":""}}`:        "unknown variant `video`, expected `image` or `text`",
		`{"title":"","kind":"text","block":{"kind":"x"}}`:                      "unknown variant `x`, expected `image` or `text`",
		`{"kind":"text","block":{"kind":"text","body":""}}`:                    "missing field `title`",
		`{"title":"","kind":"text","block":{"kind":"text","body":""},"x":1.5}`: "invalid type: floating point `1.5`, expected a string",
	}
	for input, want := range errorsOf {
		var r record
		if err := json.Unmarshal([]byte(input), (*recordJSON)(&r)); err == nil || err.Error() != want {
			t.Errorf("%s: got %v, want %s", input, err, want)
		}
	}
}

func TestJSONObjects(t *testing.T) {
	// A repeated key keeps its first position and its last value.
	data, err := ParseJSON([]byte(`{"a":1,"b":2,"a":3}`))
	if err != nil {
		t.Fatal(err)
	}
	if m := data.(Map[Data]); len(m) != 2 || m[0].Key != "a" || m[0].Value != 3.0 || m[1].Key != "b" {
		t.Error(m)
	}
	// Numbers encode as JavaScript prints them, which integer decoders accept.
	encoded, _ := EncodeJSON(Map[float64]{{"n", 1000000}, {"m", 1234567}, {"f", 0.5}, {"e", 1e21}})
	if string(encoded) != `{"n":1000000,"m":1234567,"f":0.5,"e":1e+21}` {
		t.Error(string(encoded))
	}
	// Parsing stays linear in the number of keys.
	var big strings.Builder
	big.WriteByte('{')
	for i := range 200000 {
		if i > 0 {
			big.WriteByte(',')
		}
		fmt.Fprintf(&big, `"k%d":0`, i)
	}
	big.WriteByte('}')
	start := time.Now()
	if _, err := ParseJSON([]byte(big.String())); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Errorf("parsing 200000 keys took %v", elapsed)
	}
}

// recordJSON decodes through encoding/json, as generated types do.
type recordJSON record

func (r *recordJSON) UnmarshalJSON(b []byte) error { return DecodeJSON(b, (*record)(r)) }

func TestCast(t *testing.T) {
	type a struct {
		Name string `json:"name"`
	}
	type b struct {
		Name string    `json:"name"`
		Tags *[]string `json:"tags,omitempty"`
	}
	if got := Cast[*b](a{"x"}); got == nil || got.Name != "x" {
		t.Error(got)
	}
	if message := failure(func() { Cast[float64]("x") }); message != `Invalid value: invalid type: string "x", expected f64` {
		t.Error(message)
	}
}

func TestValues(t *testing.T) {
	if !StrictEqual(nil, (*string)(nil)) || !StrictEqual(Undefined{}, Null{}) || StrictEqual("1", 1.0) {
		t.Error("StrictEqual")
	}
	if Truthy((*string)(nil)) || !Truthy(Ptr("x")) || Truthy(math.NaN()) || !Truthy([]string{}) || Truthy(kind2("")) {
		t.Error("Truthy")
	}
	if String((*float64)(nil)) != "undefined" || String(nil) != "null" || String(Ptr(1e21)) != "1e+21" {
		t.Error("String")
	}
	if v := DataAt([]Data{"a", "b"}, 1.0); v != "b" {
		t.Error(v)
	}
	if v := DataAt([]Data{"a", "b"}, 1.5); v != nil {
		t.Error(v)
	}
}

func TestErrors(t *testing.T) {
	render := func(out *Out, props *struct{}, slots Slots) {
		defer InComponent("Page")
		func() {
			defer InComponent("Child")
			Fail("Missing value")
		}()
	}
	_, err := Component[struct{}]{ID: "Page", RenderInto: render}.Render(struct{}{})
	var e *Error
	if !errors.As(err, &e) || err.Error() != "Render failed for component Page.xph" || e.Details() != "Missing value (in Child.xph < Page.xph)" {
		t.Errorf("%v", err)
	}
}

// The string methods and the URL fast path must match the general path exactly.
func TestStringMethodsMatchGeneral(t *testing.T) {
	for _, value := range []string{"", `<a href="x">'&'</a>`, "/a?b&c", "#top", "?q=1", "./x", "//cdn.example", "HTTPS://x", "http://x", "mailto:a@b", "JavaScript:x", " javascript:x", "java\tscript:x"} {
		for _, kind := range []int{AttrText, AttrAriaData, AttrURL} {
			var general, typed Out
			want := failure(func() { general.Attr("href", kind, "a", value) })
			got := failure(func() { typed.AttrString("href", kind, "a", value) })
			if got != want || typed.String() != general.String() {
				t.Errorf("%q kind %d: %q %q, want %q %q", value, kind, typed.String(), got, general.String(), want)
			}
		}
		var general, typed Out
		general.Text(value)
		typed.TextString(value)
		if typed.String() != general.String() {
			t.Errorf("%q: %q, want %q", value, typed.String(), general.String())
		}
	}
	var out Out
	if failure(func() { out.AttrString("href", AttrURL, "a", "javascript:alert(1)") }) == "" {
		t.Error("javascript: URL accepted")
	}
}
