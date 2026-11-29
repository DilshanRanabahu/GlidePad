//go:build windows

package input

import (
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32                            = windows.NewLazySystemDLL("user32.dll")
	procSendInput                     = user32.NewProc("SendInput")
	procSetCursorPos                  = user32.NewProc("SetCursorPos")
	procGetCursorPos                  = user32.NewProc("GetCursorPos")
	procGetSystemMetrics              = user32.NewProc("GetSystemMetrics")
	procSetProcessDpiAwarenessContext = user32.NewProc("SetProcessDpiAwarenessContext")
)

const (
	inputMouse = 0

	mouseeventfLeftDown   = 0x0002
	mouseeventfLeftUp     = 0x0004
	mouseeventfRightDown  = 0x0008
	mouseeventfRightUp    = 0x0010
	mouseeventfMiddleDown = 0x0020
	mouseeventfMiddleUp   = 0x0040
	mouseeventfWheel      = 0x0800
	mouseeventfHWheel     = 0x1000

	smCxScreen        = 0
	smCyScreen        = 1
	smXVirtualScreen  = 76
	smYVirtualScreen  = 77
	smCxVirtualScreen = 78
	smCyVirtualScreen = 79
)

// mouseInput is MOUSEINPUT. On 64-bit Windows it is 32 bytes: Go inserts the
// same 4 bytes of padding before ExtraInfo that the C compiler does.
type mouseInput struct {
	Dx, Dy    int32
	MouseData uint32
	Flags     uint32
	Time      uint32
	ExtraInfo uintptr
}

// inputMouseT is INPUT with the MOUSEINPUT union member. 40 bytes on 64-bit:
// 4 (type) + 4 (padding) + 32 (union). SendInput rejects any other size.
type inputMouseT struct {
	Type uint32
	_    uint32
	Mi   mouseInput
}

type point struct{ X, Y int32 }

// Win32 implements Input with SendInput / SetCursorPos.
type Win32 struct{}

// New loads user32 and makes the process per-monitor DPI aware, so cursor
// coordinates are real pixels on scaled (125%, 150%...) displays.
func New() (*Win32, error) {
	if err := user32.Load(); err != nil {
		return nil, fmt.Errorf("load user32: %w", err)
	}
	if procSetProcessDpiAwarenessContext.Find() == nil {
		// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4. Fails harmlessly
		// if awareness was already set (e.g. by a manifest).
		ctx := -4
		procSetProcessDpiAwarenessContext.Call(uintptr(ctx))
	}
	return &Win32{}, nil
}

func metric(i int) int {
	r, _, _ := procGetSystemMetrics.Call(uintptr(i))
	return int(int32(r))
}

func (Win32) ScreenSize() (int, int) {
	return metric(smCxScreen), metric(smCyScreen)
}

func (Win32) MoveBy(dx, dy int) error {
	if dx == 0 && dy == 0 {
		return nil
	}
	var p point
	if r, _, err := procGetCursorPos.Call(uintptr(unsafe.Pointer(&p))); r == 0 {
		return fmt.Errorf("GetCursorPos: %w", err)
	}
	// Clamp to the virtual screen (all monitors) so the cursor doesn't
	// "stick" past an edge and need to travel back.
	vx, vy := metric(smXVirtualScreen), metric(smYVirtualScreen)
	vw, vh := metric(smCxVirtualScreen), metric(smCyVirtualScreen)
	x := clamp(int(p.X)+dx, vx, vx+vw-1)
	y := clamp(int(p.Y)+dy, vy, vy+vh-1)
	if r, _, err := procSetCursorPos.Call(uintptr(x), uintptr(y)); r == 0 {
		return fmt.Errorf("SetCursorPos: %w", err)
	}
	return nil
}

func clamp(v, lo, hi int) int {
	if hi < lo {
		return v
	}
	return max(lo, min(v, hi))
}

func buttonFlags(b Button) (down, up uint32) {
	switch b {
	case Right:
		return mouseeventfRightDown, mouseeventfRightUp
	case Middle:
		return mouseeventfMiddleDown, mouseeventfMiddleUp
	}
	return mouseeventfLeftDown, mouseeventfLeftUp
}

func (Win32) Button(b Button, down bool) error {
	d, u := buttonFlags(b)
	f := u
	if down {
		f = d
	}
	return send([]inputMouseT{mouse(f, 0)})
}

func (Win32) Click(b Button, count int) error {
	d, u := buttonFlags(b)
	ins := make([]inputMouseT, 0, 2*count)
	for range count {
		ins = append(ins, mouse(d, 0), mouse(u, 0))
	}
	return send(ins)
}

func (Win32) Scroll(dx, dy int) error {
	var ins []inputMouseT
	if dy != 0 {
		ins = append(ins, mouse(mouseeventfWheel, int32(dy)))
	}
	if dx != 0 {
		ins = append(ins, mouse(mouseeventfHWheel, int32(dx)))
	}
	if len(ins) == 0 {
		return nil
	}
	return send(ins)
}

func mouse(flags uint32, data int32) inputMouseT {
	return inputMouseT{Type: inputMouse, Mi: mouseInput{Flags: flags, MouseData: uint32(data)}}
}

func send(ins []inputMouseT) error {
	n, _, err := procSendInput.Call(
		uintptr(len(ins)),
		uintptr(unsafe.Pointer(&ins[0])),
		unsafe.Sizeof(ins[0]),
	)
	if int(n) != len(ins) {
		// Usually UIPI: the foreground window is elevated and we are not.
		return fmt.Errorf("SendInput sent %d/%d: %w", n, len(ins), err)
	}
	return nil
}
