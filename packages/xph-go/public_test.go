package xph

import (
	"errors"
	"sync"
	"testing"
	"time"
)

func TestPublicJSON(t *testing.T) {
	got := PublicJSON(PublicObject(
		Public("text", "<\u2028\\u2028\ufffd", false),
		Public("left out", nil, true),
		Public("kept", nil, false),
		Public("inf", Inf(-1), false),
	))
	want := `{"text":"<` + "\u2028" + `\\u2028` + "\ufffd" + `","kept":null,"inf":-1e999}`
	if got != want {
		t.Errorf("got %s, want %s", got, want)
	}
}

func TestDate(t *testing.T) {
	zone := time.FixedZone("", 90*60)
	date := time.Date(2024, 1, 1, 1, 30, 0, 5_900_000, zone)
	got := PublicJSON(PublicObject(Public("at", ToData(struct {
		On   Date  `json:"on"`
		Till *Date `json:"till"`
	}{On: date}), false)))
	if want := `{"at":{"on":"2024-01-01T00:00:00.005Z","till":null}}`; got != want {
		t.Errorf("got %s, want %s", got, want)
	}
	var back Date
	if err := FromData("2024-01-01T01:30:00+01:30", &back); err != nil || !back.Equal(date.Truncate(time.Second)) {
		t.Errorf("got %v, %v", back, err)
	}
	for year, text := range map[int]string{
		-1:    "-000001-02-28T00:00:00.000Z",
		0:     "0000-02-28T00:00:00.000Z",
		9999:  "9999-02-28T00:00:00.000Z",
		10000: "+010000-02-28T00:00:00.000Z",
	} {
		date := time.Date(year, 2, 28, 0, 0, 0, 0, time.UTC)
		if got := ToData(date); got != text {
			t.Errorf("got %v, want %s", got, text)
		}
		if err := FromData(text, &back); err != nil || !back.Equal(date) {
			t.Errorf("got %v, %v, want %v", back, err, date)
		}
	}
	if err := FromData("soon", &back); err == nil {
		t.Error("read a date that is none")
	}
}

func TestSharedErrors(t *testing.T) {
	missing := NewError("no such page")
	page := Component[struct{}]{ID: "Page", RenderInto: func(*Out, *struct{}, Slots) {
		defer InComponent("Page")
		panic(missing)
	}}
	var wait sync.WaitGroup
	for range 10 {
		wait.Add(1)
		go func() {
			defer wait.Done()
			_, err := page.Render(struct{}{})
			var failure *Error
			if !errors.Is(err, missing) || !errors.As(err, &failure) || failure.Details() != "no such page (in Page.xph)" {
				t.Errorf("got %v", err)
			}
		}()
	}
	wait.Wait()
	if missing.Error() != "no such page" {
		t.Errorf("a render changed the error: %v", missing)
	}
}
