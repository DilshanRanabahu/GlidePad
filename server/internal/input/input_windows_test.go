//go:build windows

package input

import (
	"os"
	"testing"
	"unsafe"
)

// SendInput fails with ERROR_INVALID_PARAMETER if cbSize is wrong, so pin the
// layouts to the Win32 sizes.
func TestStructSizes(t *testing.T) {
	if unsafe.Sizeof(uintptr(0)) != 8 {
		t.Skip("layout check is for 64-bit Windows")
	}
	if got := unsafe.Sizeof(mouseInput{}); got != 32 {
		t.Errorf("MOUSEINPUT size = %d, want 32", got)
	}
	if got := unsafe.Sizeof(inputMouseT{}); got != 40 {
		t.Errorf("INPUT size = %d, want 40", got)
	}
}

// TestRealMove moves the real cursor, so it only runs when asked:
//
//	$env:PT_REAL_INPUT=1; go test ./internal/input -run TestRealMove
func TestRealMove(t *testing.T) {
	if os.Getenv("PT_REAL_INPUT") != "1" {
		t.Skip("set PT_REAL_INPUT=1 to move the real cursor")
	}
	w, err := New()
	if err != nil {
		t.Fatal(err)
	}
	pos := func() point {
		var p point
		procGetCursorPos.Call(uintptr(unsafe.Pointer(&p)))
		return p
	}
	start := pos()
	// Move away from edges first so clamping can't hide a failure.
	sw, sh := w.ScreenSize()
	procSetCursorPos.Call(uintptr(sw/2), uintptr(sh/2))
	mid := pos()
	if err := w.MoveBy(40, -25); err != nil {
		t.Fatal(err)
	}
	got := pos()
	procSetCursorPos.Call(uintptr(start.X), uintptr(start.Y))
	if got.X-mid.X != 40 || got.Y-mid.Y != -25 {
		t.Errorf("moved by (%d,%d), want (40,-25)", got.X-mid.X, got.Y-mid.Y)
	}
	t.Logf("screen %dx%d, cursor moved (%d,%d) → (%d,%d)", sw, sh, mid.X, mid.Y, got.X, got.Y)
}

func TestClamp(t *testing.T) {
	cases := []struct{ v, lo, hi, want int }{
		{5, 0, 10, 5}, {-3, 0, 10, 0}, {12, 0, 10, 10}, {-1930, -1920, 1919, -1920},
	}
	for _, c := range cases {
		if got := clamp(c.v, c.lo, c.hi); got != c.want {
			t.Errorf("clamp(%d,%d,%d) = %d, want %d", c.v, c.lo, c.hi, got, c.want)
		}
	}
}
