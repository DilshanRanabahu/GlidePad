// Package handlers maps validated protocol messages to input actions.
package handlers

import (
	"errors"
	"fmt"
	"math"
	"sync"

	"glidepad/internal/input"
	"glidepad/internal/protocol"
)

// WheelDelta is one wheel notch in Win32 units.
const WheelDelta = 120

// Handler applies messages to an Input. It keeps sub-pixel / sub-notch
// remainders so slow movements aren't lost to rounding, and tracks held
// buttons so they can always be released. Safe for concurrent use.
type Handler struct {
	mu   sync.Mutex
	in   input.Input
	remX float64
	remY float64
	scrX float64
	scrY float64
	held map[input.Button]bool
}

func New(in input.Input) *Handler {
	return &Handler{in: in, held: map[input.Button]bool{}}
}

var buttons = map[string]input.Button{
	protocol.ButtonLeft:   input.Left,
	protocol.ButtonRight:  input.Right,
	protocol.ButtonMiddle: input.Middle,
}

// Handle applies one input message. Ping and other non-input messages are
// the session's job and return an error here.
func (h *Handler) Handle(m protocol.Message) error {
	return h.HandleIf(m, nil)
}

// HandleIf applies m only if allowed() is still true while holding the
// handler lock. The session passes "is this phone still the active one?",
// so a message from a phone that was just replaced can't press a button
// after ReleaseAll ran for it (security-audit.md L2).
func (h *Handler) HandleIf(m protocol.Message, allowed func() bool) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if allowed != nil && !allowed() {
		return nil
	}

	switch m.T {
	case protocol.TypeMove:
		dx, dy := take(&h.remX, m.DX), take(&h.remY, m.DY)
		return h.in.MoveBy(dx, dy)
	case protocol.TypeScroll:
		dx := take(&h.scrX, m.DX*WheelDelta)
		dy := take(&h.scrY, m.DY*WheelDelta)
		return h.in.Scroll(dx, dy)
	case protocol.TypeClick:
		return h.in.Click(buttons[m.Button], 1)
	case protocol.TypeDoubleClick:
		return h.in.Click(buttons[m.Button], 2)
	case protocol.TypeButton:
		b := buttons[m.Button]
		if h.held[b] == m.Down {
			return nil // already in that state; avoid unbalanced up/down
		}
		if err := h.in.Button(b, m.Down); err != nil {
			return err
		}
		h.held[b] = m.Down
		return nil
	}
	return fmt.Errorf("handlers: not an input message: %q", m.T)
}

// ReleaseAll releases every held button and clears remainders. Called when
// the phone disconnects so a drag can never get stuck.
func (h *Handler) ReleaseAll() error {
	h.mu.Lock()
	defer h.mu.Unlock()
	var errs []error
	for b, down := range h.held {
		if down {
			if err := h.in.Button(b, false); err != nil {
				errs = append(errs, err)
			}
		}
	}
	clear(h.held)
	h.remX, h.remY, h.scrX, h.scrY = 0, 0, 0, 0
	return errors.Join(errs...)
}

// take adds v to the remainder and returns the whole part, keeping the
// fraction for next time.
func take(rem *float64, v float64) int {
	*rem += v
	whole := math.Trunc(*rem)
	*rem -= whole
	return int(whole)
}
