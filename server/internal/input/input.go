// Package input turns abstract mouse actions into OS input.
// It is the only package that talks to Win32; everything else uses Input.
package input

// Button is a mouse button.
type Button int

const (
	Left Button = iota
	Right
	Middle
)

func (b Button) String() string {
	switch b {
	case Left:
		return "left"
	case Right:
		return "right"
	case Middle:
		return "middle"
	}
	return "unknown"
}

// Input is the OS input backend.
type Input interface {
	// MoveBy moves the cursor by whole pixels, clamped to the screen.
	MoveBy(dx, dy int) error
	// Button presses (down=true) or releases a mouse button.
	Button(b Button, down bool) error
	// Click presses and releases a button count times as one batch.
	Click(b Button, count int) error
	// Scroll scrolls by wheel units (120 = one notch). Positive dy scrolls
	// up (away from the user), positive dx scrolls right.
	Scroll(dx, dy int) error
	// ScreenSize returns the primary screen size in pixels.
	ScreenSize() (w, h int)
}
