package handlers

import (
	"reflect"
	"testing"

	"glidepad/internal/input"
	"glidepad/internal/protocol"
)

func run(t *testing.T, msgs ...protocol.Message) []string {
	t.Helper()
	f := &input.Fake{}
	h := New(f)
	for _, m := range msgs {
		if err := h.Handle(m); err != nil {
			t.Fatalf("Handle(%+v): %v", m, err)
		}
	}
	return f.Snapshot()
}

func TestSubPixelMovesAccumulate(t *testing.T) {
	got := run(t,
		protocol.Message{T: protocol.TypeMove, DX: 0.4, DY: -0.4},
		protocol.Message{T: protocol.TypeMove, DX: 0.4, DY: -0.4},
		protocol.Message{T: protocol.TypeMove, DX: 0.4, DY: -0.4},
	)
	want := []string{"move 0 0", "move 0 0", "move 1 -1"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestScrollUsesWheelUnits(t *testing.T) {
	got := run(t,
		protocol.Message{T: protocol.TypeScroll, DY: 1},
		protocol.Message{T: protocol.TypeScroll, DX: 0.5, DY: -0.25},
	)
	want := []string{"scroll 0 120", "scroll 60 -30"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestClicks(t *testing.T) {
	got := run(t,
		protocol.Message{T: protocol.TypeClick, Button: protocol.ButtonLeft},
		protocol.Message{T: protocol.TypeClick, Button: protocol.ButtonRight},
		protocol.Message{T: protocol.TypeDoubleClick, Button: protocol.ButtonLeft},
		protocol.Message{T: protocol.TypeClick, Button: protocol.ButtonMiddle},
	)
	want := []string{"click left 1", "click right 1", "click left 2", "click middle 1"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestButtonStateIsBalanced(t *testing.T) {
	got := run(t,
		protocol.Message{T: protocol.TypeButton, Button: protocol.ButtonLeft, Down: true},
		protocol.Message{T: protocol.TypeButton, Button: protocol.ButtonLeft, Down: true},
		protocol.Message{T: protocol.TypeButton, Button: protocol.ButtonLeft, Down: false},
		protocol.Message{T: protocol.TypeButton, Button: protocol.ButtonLeft, Down: false},
	)
	want := []string{"button left true", "button left false"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestReleaseAllReleasesHeldButtons(t *testing.T) {
	f := &input.Fake{}
	h := New(f)
	_ = h.Handle(protocol.Message{T: protocol.TypeButton, Button: protocol.ButtonLeft, Down: true})
	_ = h.Handle(protocol.Message{T: protocol.TypeMove, DX: 0.7})
	if err := h.ReleaseAll(); err != nil {
		t.Fatal(err)
	}
	got := f.Snapshot()
	want := []string{"button left true", "move 0 0", "button left false"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	// Remainder was cleared, so another 0.7 must not produce a pixel.
	_ = h.Handle(protocol.Message{T: protocol.TypeMove, DX: 0.7})
	if last := f.Snapshot()[3]; last != "move 0 0" {
		t.Errorf("remainder not cleared: %s", last)
	}
	// Releasing twice does nothing.
	_ = h.ReleaseAll()
	if n := len(f.Snapshot()); n != 4 {
		t.Errorf("second ReleaseAll sent input: %v", f.Snapshot())
	}
}

func TestHandleIfSkipsWhenNotAllowed(t *testing.T) {
	f := &input.Fake{}
	h := New(f)
	no := func() bool { return false }
	if err := h.HandleIf(protocol.Message{T: protocol.TypeButton, Button: protocol.ButtonLeft, Down: true}, no); err != nil {
		t.Fatal(err)
	}
	if calls := f.Snapshot(); len(calls) != 0 {
		t.Fatalf("input sent for a replaced phone: %v", calls)
	}
}

func TestPingIsNotInput(t *testing.T) {
	h := New(&input.Fake{})
	if err := h.Handle(protocol.Message{T: protocol.TypePing}); err == nil {
		t.Error("want error for ping")
	}
}
