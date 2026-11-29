// Package protocol defines the JSON messages exchanged between the phone app
// and the PC app, and validates incoming ones.
//
// Keep in sync with app/lib/protocol.ts and protocol/fixtures/.
package protocol

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
)

// Message types sent by the phone.
const (
	TypeMove        = "m"    // relative pointer move, in pixels (fractional allowed)
	TypeClick       = "c"    // single click
	TypeDoubleClick = "dc"   // double click
	TypeButton      = "d"    // button down/up (drag)
	TypeScroll      = "s"    // scroll, in wheel notches (fractional allowed); dy > 0 = up, dx > 0 = right
	TypePing        = "ping" // heartbeat / latency
)

// Message types sent by the PC app.
const (
	TypeHello = "hello"
	TypePong  = "pong"
	TypeBye   = "bye"
)

// Mouse buttons.
const (
	ButtonLeft   = "l"
	ButtonRight  = "r"
	ButtonMiddle = "m"
)

// Limits. Values outside them are rejected rather than clamped, because a
// sane client never sends them.
const (
	MaxPayloadBytes = 4096
	MaxMoveDelta    = 10000 // px per message
	MaxScrollDelta  = 100   // notches per message
)

// Message is a validated message from the phone. Only the fields relevant
// to T are meaningful.
type Message struct {
	T      string
	DX, DY float64
	Button string
	Down   bool
	TS     float64
}

// wire mirrors the JSON shape. Pointers let validation tell "missing" from zero.
type wire struct {
	T    *string  `json:"t"`
	DX   *float64 `json:"dx,omitempty"`
	DY   *float64 `json:"dy,omitempty"`
	B    *string  `json:"b,omitempty"`
	Down *bool    `json:"down,omitempty"`
	TS   *float64 `json:"ts,omitempty"`
}

// ErrInvalid wraps every validation failure.
var ErrInvalid = errors.New("invalid message")

func invalid(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, a...))
}

// Parse decodes and validates one message. Unknown types, unknown fields,
// missing fields and out-of-range values are all rejected.
func Parse(raw []byte) (Message, error) {
	var w wire
	if err := strictDecode(raw, &w); err != nil {
		return Message{}, err
	}
	if w.T == nil {
		return Message{}, invalid("missing t")
	}

	m := Message{T: *w.T}
	switch m.T {
	case TypeMove, TypeScroll:
		limit := float64(MaxMoveDelta)
		if m.T == TypeScroll {
			limit = MaxScrollDelta
		}
		if err := only(w, "dx", "dy"); err != nil {
			return Message{}, err
		}
		var err error
		if m.DX, err = num(w.DX, "dx", limit); err != nil {
			return Message{}, err
		}
		if m.DY, err = num(w.DY, "dy", limit); err != nil {
			return Message{}, err
		}
	case TypeClick, TypeDoubleClick:
		if err := only(w, "b"); err != nil {
			return Message{}, err
		}
		b, err := button(w.B)
		if err != nil {
			return Message{}, err
		}
		m.Button = b
	case TypeButton:
		if err := only(w, "b", "down"); err != nil {
			return Message{}, err
		}
		b, err := button(w.B)
		if err != nil {
			return Message{}, err
		}
		if w.Down == nil {
			return Message{}, invalid("missing down")
		}
		m.Button, m.Down = b, *w.Down
	case TypePing:
		if err := only(w, "ts"); err != nil {
			return Message{}, err
		}
		ts, err := num(w.TS, "ts", math.MaxFloat64)
		if err != nil {
			return Message{}, err
		}
		m.TS = ts
	default:
		return Message{}, invalid("unknown type %q", m.T)
	}
	return m, nil
}

// only rejects fields that don't belong to the message type.
func only(w wire, allowed ...string) error {
	present := map[string]bool{
		"dx": w.DX != nil, "dy": w.DY != nil, "b": w.B != nil,
		"down": w.Down != nil, "ts": w.TS != nil,
	}
	ok := map[string]bool{}
	for _, a := range allowed {
		ok[a] = true
	}
	for name, has := range present {
		if has && !ok[name] {
			return invalid("unexpected field %q", name)
		}
	}
	return nil
}

func num(v *float64, name string, limit float64) (float64, error) {
	if v == nil {
		return 0, invalid("missing %s", name)
	}
	if math.IsNaN(*v) || math.IsInf(*v, 0) || math.Abs(*v) > limit {
		return 0, invalid("%s out of range", name)
	}
	return *v, nil
}

func button(b *string) (string, error) {
	if b == nil {
		return "", invalid("missing b")
	}
	switch *b {
	case ButtonLeft, ButtonRight, ButtonMiddle:
		return *b, nil
	}
	return "", invalid("bad button %q", *b)
}

// Hello is sent once after a phone authenticates.
type Hello struct {
	T    string `json:"t"`
	Name string `json:"name"`
	W    int    `json:"w"`
	H    int    `json:"h"`
}

// Pong answers a ping with the same timestamp.
type Pong struct {
	T  string  `json:"t"`
	TS float64 `json:"ts"`
}

// Bye tells the phone why it is being disconnected.
type Bye struct {
	T      string `json:"t"`
	Reason string `json:"reason"`
	By     string `json:"by,omitempty"` // for "replaced": the other phone's name
}

// Reasons for Bye.
const (
	ReasonReplaced      = "replaced"       // another phone connected
	ReasonShutdown      = "shutdown"       // PC app closed
	ReasonUnknownDevice = "unknown_device" // auth mode, but this phone isn't paired
	ReasonPairingClosed = "pairing_closed" // pair mode, but no pairing code is active
	ReasonRejected      = "rejected"       // the user declined on the PC
	ReasonBadHandshake  = "bad_handshake"  // wrong/expired code, wrong keys, tampering
	ReasonBusy          = "busy"           // another pairing is waiting for approval
)

// Wait tells a newly paired phone to wait for approval on the PC.
type Wait struct {
	T string `json:"t"`
}

// ---- handshake (plaintext, before encryption; see internal/secure) --------

const HandshakeVersion = 1

// HS1 is the phone's first message.
type HS1 struct {
	Mode string // "pair" or "auth"
	E, S []byte // phone ephemeral and static X25519 public keys
	Name string // phone model, for display only
}

// HS2 is the PC's reply.
type HS2 struct {
	T   string `json:"t"`
	E   string `json:"e"`
	MAC string `json:"mac"`
}

const maxNameBytes = 128

// ParseHS1 validates the phone's hello. b64 decodes keys (base64url, no padding).
func ParseHS1(raw []byte, b64 func(string) ([]byte, error)) (HS1, error) {
	var w struct {
		T    *string `json:"t"`
		V    *int    `json:"v"`
		Mode *string `json:"mode"`
		E    *string `json:"e"`
		S    *string `json:"s"`
		Name *string `json:"name"`
	}
	if err := strictDecode(raw, &w); err != nil {
		return HS1{}, err
	}
	if w.T == nil || *w.T != "hs1" || w.V == nil || *w.V != HandshakeVersion {
		return HS1{}, invalid("not a v%d hs1", HandshakeVersion)
	}
	if w.Mode == nil || (*w.Mode != "pair" && *w.Mode != "auth") {
		return HS1{}, invalid("bad mode")
	}
	h := HS1{Mode: *w.Mode}
	var err error
	if h.E, err = key32(w.E, b64); err != nil {
		return HS1{}, err
	}
	if h.S, err = key32(w.S, b64); err != nil {
		return HS1{}, err
	}
	if w.Name == nil || len(*w.Name) > maxNameBytes {
		return HS1{}, invalid("bad name")
	}
	h.Name = *w.Name
	return h, nil
}

// ParseHS3 validates the phone's confirmation and returns its MAC.
func ParseHS3(raw []byte, b64 func(string) ([]byte, error)) ([]byte, error) {
	var w struct {
		T   *string `json:"t"`
		MAC *string `json:"mac"`
	}
	if err := strictDecode(raw, &w); err != nil {
		return nil, err
	}
	if w.T == nil || *w.T != "hs3" || w.MAC == nil {
		return nil, invalid("not an hs3")
	}
	mac, err := b64(*w.MAC)
	if err != nil || len(mac) != 32 {
		return nil, invalid("bad mac")
	}
	return mac, nil
}

func key32(s *string, b64 func(string) ([]byte, error)) ([]byte, error) {
	if s == nil {
		return nil, invalid("missing key")
	}
	k, err := b64(*s)
	if err != nil || len(k) != 32 {
		return nil, invalid("bad key")
	}
	return k, nil
}

func strictDecode(raw []byte, v any) error {
	if len(raw) > MaxPayloadBytes {
		return invalid("payload too large")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return invalid("bad json: %v", err)
	}
	if dec.More() {
		return invalid("trailing data")
	}
	return nil
}
