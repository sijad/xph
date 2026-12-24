package xph

import "testing"

func TestPublicJSON(t *testing.T) {
	got := PublicJSON(PublicObject(
		Public("text", "<\u2028\\u2028\ufffd", false),
		Public("left out", nil, true),
		Public("kept", nil, false),
	))
	want := `{"text":"<` + "\u2028" + `\\u2028` + "\ufffd" + `","kept":null}`
	if got != want {
		t.Errorf("got %s, want %s", got, want)
	}
}
