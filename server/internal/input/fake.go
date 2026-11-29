package input

import (
	"fmt"
	"sync"
)

// Fake records calls instead of moving the real mouse. Used in tests.
type Fake struct {
	mu    sync.Mutex
	Calls []string
	W, H  int
}

func (f *Fake) record(format string, a ...any) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Calls = append(f.Calls, fmt.Sprintf(format, a...))
	return nil
}

// Snapshot returns a copy of the recorded calls.
func (f *Fake) Snapshot() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.Calls...)
}

func (f *Fake) MoveBy(dx, dy int) error          { return f.record("move %d %d", dx, dy) }
func (f *Fake) Button(b Button, down bool) error { return f.record("button %s %t", b, down) }
func (f *Fake) Click(b Button, count int) error  { return f.record("click %s %d", b, count) }
func (f *Fake) Scroll(dx, dy int) error          { return f.record("scroll %d %d", dx, dy) }
func (f *Fake) ScreenSize() (int, int)           { return f.W, f.H }
