// Package session accepts the phone's WebSocket connection, runs the
// encrypted handshake (internal/secure), pairs new phones with the user's
// approval, and feeds decrypted messages to the input handler.
// Only one phone is active at a time; a newly connected phone replaces it.
package session

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"glidepad/internal/handlers"
	"glidepad/internal/input"
	"glidepad/internal/protocol"
	"glidepad/internal/secure"
	"glidepad/internal/store"
)

// Defaults. The phone pings every 2 s, so 10 s of silence means it's gone.
const (
	DefaultIdleTimeout      = 10 * time.Second
	DefaultHandshakeTimeout = 10 * time.Second
	DefaultApprovalTimeout  = 60 * time.Second
	DefaultRateLimit        = 500 // messages per second
	writeTimeout            = 2 * time.Second
	maxDeviceNameRunes      = 40
	maxPendingHandshakes    = 8
	// Per-IP connection attempts: 6 at once, then one every 10 s (L3).
	ipBurst         = 6
	ipRatePerSecond = 0.1
	maxTrackedIPs   = 256
	ipLogEvery      = time.Minute
)

// Server is an http.Handler for the phone's WebSocket endpoint.
type Server struct {
	Identity *secure.KeyPair // PC static key; its public half is in the QR
	Store    *store.Store    // paired phones
	Name     string          // PC name shown on the phone
	Input    input.Input
	Handler  *handlers.Handler
	Log      *log.Logger
	Verbose  bool

	// Approve asks the user whether a newly paired phone may connect.
	// It must return false when ctx ends. Pairing is refused if nil.
	Approve func(ctx context.Context, name, ip string) bool
	// OnPaired is called after a new phone is approved (e.g. to hide the QR).
	OnPaired func(name string)

	IdleTimeout      time.Duration
	HandshakeTimeout time.Duration
	ApprovalTimeout  time.Duration
	RateLimit        int
	Now              func() time.Time // for tests; defaults to time.Now

	mu        sync.Mutex
	active    *client
	pairCode  []byte
	pairUntil time.Time
	approving bool
	pending   int
	ips       map[string]*ipState
}

type ipState struct {
	lim     *limiter
	dropped int
	logged  time.Time
}

type client struct {
	conn    *websocket.Conn
	ctx     context.Context
	cancel  context.CancelFunc
	addr    string
	device  string
	ch      *secure.Channel
	pairKey []byte     // phone static key, set when pairing
	wmu     sync.Mutex // serialises Seal+Write so frame counters stay in order
}

func (s *Server) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Server) logf(format string, a ...any) {
	if s.Log != nil {
		s.Log.Printf(format, a...)
	}
}

func orDefault(d, def time.Duration) time.Duration {
	if d == 0 {
		return def
	}
	return d
}

// ---- pairing window -------------------------------------------------------

// OpenPairing starts a pairing window and returns the one-time code that
// goes into the QR. Any previous code stops working.
func (s *Server) OpenPairing(ttl time.Duration) ([]byte, time.Time, error) {
	code, err := secure.NewCode()
	if err != nil {
		return nil, time.Time{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pairCode = code
	s.pairUntil = s.now().Add(ttl)
	return code, s.pairUntil, nil
}

// ClosePairing invalidates the current pairing code.
func (s *Server) ClosePairing() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pairCode = nil
}

// PairingOpen reports whether a pairing code is currently valid.
func (s *Server) PairingOpen() bool {
	_, ok := s.currentCode()
	return ok
}

func (s *Server) currentCode() ([]byte, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pairCode == nil || !s.now().Before(s.pairUntil) {
		return nil, false
	}
	return s.pairCode, true
}

// ---- connection admission (L1, L3) ---------------------------------------

func (s *Server) allowIP(ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ips == nil || len(s.ips) > maxTrackedIPs {
		s.ips = map[string]*ipState{}
	}
	st := s.ips[ip]
	if st == nil {
		st = &ipState{lim: newBucket(ipRatePerSecond, ipBurst, s.now)}
		s.ips[ip] = st
	}
	if st.lim.allow() {
		return true
	}
	st.dropped++
	if s.now().Sub(st.logged) >= ipLogEvery {
		s.logf("✖ Too many connection attempts from %s; ignoring them for a while (%d dropped)", ip, st.dropped)
		st.logged, st.dropped = s.now(), 0
	}
	return false
}

func (s *Server) acquirePending() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pending >= maxPendingHandshakes {
		return false
	}
	s.pending++
	return true
}

func (s *Server) releasePending() {
	s.mu.Lock()
	s.pending--
	s.mu.Unlock()
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	ip := hostOnly(r.RemoteAddr)
	if !s.allowIP(ip) {
		http.Error(w, "too many requests", http.StatusTooManyRequests)
		return
	}
	if !s.acquirePending() {
		http.Error(w, "busy", http.StatusServiceUnavailable)
		return
	}
	pendingHeld := true
	defer func() {
		if pendingHeld {
			s.releasePending()
		}
	}()

	// Origin check (L1): the library rejects a browser page whose Origin
	// host differs from the Host it connected to. The phone app sends
	// Origin http://<pc-ip>:<port>, which matches.
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		s.logf("✖ Refused connection from %s: %v", ip, err)
		return
	}
	conn.SetReadLimit(protocol.MaxPayloadBytes)

	ctx, cancel := context.WithCancel(context.Background())
	c := &client{conn: conn, ctx: ctx, cancel: cancel, addr: ip}
	defer func() {
		cancel()
		conn.Close(websocket.StatusNormalClosure, "")
	}()

	paired, ok := s.handshake(c)
	s.releasePending()
	pendingHeld = false
	if !ok {
		return
	}
	if paired && !s.approve(c) {
		return
	}

	s.activate(c)
	defer s.deactivate(c)
	label := c.device + " (" + c.addr + ")"
	s.logf("✔ Connected: %s", label)

	w0, h0 := s.Input.ScreenSize()
	if err := s.send(c, protocol.Hello{T: protocol.TypeHello, Name: s.Name, W: w0, H: h0}); err != nil {
		return
	}
	s.readLoop(c)
	s.logf("✖ Disconnected: %s (released held buttons)", label)
}

// ---- handshake ------------------------------------------------------------

// handshake authenticates the phone and sets c.ch. It reports whether this
// was a new pairing (which still needs the user's approval).
func (s *Server) handshake(c *client) (paired bool, ok bool) {
	ctx, cancel := context.WithTimeout(c.ctx, orDefault(s.HandshakeTimeout, DefaultHandshakeTimeout))
	defer cancel()

	fail := func(reason, why string) (bool, bool) {
		s.logf("✖ Handshake failed from %s: %s", c.addr, why)
		_ = wsjson.Write(ctx, c.conn, protocol.Bye{T: protocol.TypeBye, Reason: reason})
		return false, false
	}

	raw, err := readText(ctx, c.conn)
	if err != nil {
		return false, false
	}
	h1, err := protocol.ParseHS1(raw, secure.B64.DecodeString)
	if err != nil {
		return fail(protocol.ReasonBadHandshake, "malformed hello")
	}
	c.device = cleanDeviceName(h1.Name)
	if c.device == "" {
		c.device = "Phone"
	}

	var code []byte
	switch h1.Mode {
	case "auth":
		if _, known := s.Store.Known(h1.S); !known {
			return fail(protocol.ReasonUnknownDevice, "unknown phone "+c.device)
		}
	case "pair":
		var open bool
		if code, open = s.currentCode(); !open {
			return fail(protocol.ReasonPairingClosed, "no pairing code active ("+c.device+")")
		}
	}

	eph, err := secure.NewKeyPair(nil)
	if err != nil {
		return fail(protocol.ReasonBadHandshake, err.Error())
	}
	keys, err := secure.PCDerive(h1.Mode, code, s.Identity, eph, h1.E, h1.S)
	if err != nil {
		return fail(protocol.ReasonBadHandshake, "bad keys")
	}
	if err := wsjson.Write(ctx, c.conn, protocol.HS2{
		T: "hs2", E: secure.B64.EncodeToString(eph.Public()), MAC: secure.B64.EncodeToString(keys.PCMAC()),
	}); err != nil {
		return false, false
	}

	raw, err = readText(ctx, c.conn)
	if err != nil {
		return false, false
	}
	mac, err := protocol.ParseHS3(raw, secure.B64.DecodeString)
	if err != nil || !keys.VerifyPhoneMAC(mac) {
		// Wrong/expired pairing code, or a phone without the right key.
		return fail(protocol.ReasonBadHandshake, "confirmation failed ("+c.device+")")
	}
	c.ch = keys.PCChannel()
	if h1.Mode == "auth" {
		s.Store.Seen(h1.S, s.now())
		return false, true
	}
	c.pairKey = h1.S
	return true, true
}

// approve asks the user about a newly paired phone, then saves it.
func (s *Server) approve(c *client) bool {
	s.mu.Lock()
	busy := s.approving
	s.approving = !busy
	s.mu.Unlock()
	if busy {
		_ = s.send(c, protocol.Bye{T: protocol.TypeBye, Reason: protocol.ReasonBusy})
		return false
	}
	defer func() {
		s.mu.Lock()
		s.approving = false
		s.mu.Unlock()
	}()

	if err := s.send(c, protocol.Wait{T: "wait"}); err != nil {
		return false
	}
	// The phone sends nothing until it gets "hello", so there's nothing to
	// read meanwhile. (Don't Read here: cancelling a Read closes the conn.)
	ctx, cancel := context.WithTimeout(c.ctx, orDefault(s.ApprovalTimeout, DefaultApprovalTimeout))
	defer cancel()
	if s.Approve == nil || !s.Approve(ctx, c.device, c.addr) {
		s.logf("✖ Pairing declined: %s (%s)", c.device, c.addr)
		_ = s.send(c, protocol.Bye{T: protocol.TypeBye, Reason: protocol.ReasonRejected})
		return false
	}
	if err := s.Store.Add(c.pairKey, c.device, s.now()); err != nil {
		s.logf("✖ Could not save paired phone: %v", err)
		_ = s.send(c, protocol.Bye{T: protocol.TypeBye, Reason: protocol.ReasonRejected})
		return false
	}
	s.ClosePairing() // one-time code
	s.logf("✔ Paired new phone: %s (%s)", c.device, c.addr)
	if s.OnPaired != nil {
		s.OnPaired(c.device)
	}
	return true
}

func readText(ctx context.Context, conn *websocket.Conn) ([]byte, error) {
	typ, data, err := conn.Read(ctx)
	if err != nil {
		return nil, err
	}
	if typ != websocket.MessageText {
		return nil, errors.New("binary frame")
	}
	return data, nil
}

// ---- encrypted session ----------------------------------------------------

func (s *Server) readLoop(c *client) {
	idle := orDefault(s.IdleTimeout, DefaultIdleTimeout)
	rate := s.RateLimit
	if rate == 0 {
		rate = DefaultRateLimit
	}
	lim := newLimiter(rate, s.now)
	stillActive := func() bool { return s.isActive(c) }

	for {
		ctx, cancel := context.WithTimeout(c.ctx, idle)
		data, err := readText(ctx, c.conn)
		cancel()
		if err != nil {
			return
		}
		// Always open (it advances the frame counter), even when rate limited.
		plain, err := c.ch.Open(string(data))
		if err != nil {
			s.logf("✖ Rejected a tampered or replayed frame from %s; disconnecting", c.addr)
			return
		}
		if !s.isActive(c) {
			return // replaced while this message was in flight
		}
		if !lim.allow() {
			continue
		}
		m, err := protocol.Parse(plain)
		if err != nil {
			if s.Verbose {
				s.logf("  dropped message: %v", err)
			}
			continue
		}
		if m.T == protocol.TypePing {
			if err := s.send(c, protocol.Pong{T: protocol.TypePong, TS: m.TS}); err != nil {
				return
			}
			continue
		}
		if err := s.Handler.HandleIf(m, stillActive); err != nil {
			s.logf("  input error: %v", err)
		}
	}
}

// send seals v and writes it.
func (s *Server) send(c *client, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(c.ctx, writeTimeout)
	defer cancel()
	c.wmu.Lock()
	defer c.wmu.Unlock()
	return c.conn.Write(ctx, websocket.MessageText, []byte(c.ch.Seal(data)))
}

func (s *Server) isActive(c *client) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.active == c
}

func (s *Server) activate(c *client) {
	s.mu.Lock()
	old := s.active
	s.active = c
	s.mu.Unlock()
	if old != nil {
		s.release()
		s.kick(old, protocol.Bye{T: protocol.TypeBye, Reason: protocol.ReasonReplaced, By: c.device})
		s.logf("  %s replaced %s", c.device, old.device)
	}
}

func (s *Server) deactivate(c *client) {
	s.mu.Lock()
	wasActive := s.active == c
	if wasActive {
		s.active = nil
	}
	s.mu.Unlock()
	if wasActive {
		s.release()
	}
}

func (s *Server) kick(c *client, bye protocol.Bye) {
	_ = s.send(c, bye)
	// Close waits for the peer's close frame (up to 5 s); don't block.
	go func() {
		c.conn.Close(websocket.StatusNormalClosure, bye.Reason)
		c.cancel()
	}()
}

func (s *Server) release() {
	if err := s.Handler.ReleaseAll(); err != nil {
		s.logf("  release error: %v", err)
	}
}

// Shutdown disconnects the active phone and releases held input.
func (s *Server) Shutdown() {
	s.mu.Lock()
	c := s.active
	s.active = nil
	s.mu.Unlock()
	if c != nil {
		s.kick(c, protocol.Bye{T: protocol.TypeBye, Reason: protocol.ReasonShutdown})
	}
	s.release()
}

func hostOnly(addr string) string {
	if i := strings.LastIndex(addr, ":"); i > 0 {
		return strings.Trim(addr[:i], "[]")
	}
	return addr
}

// cleanDeviceName keeps the phone-supplied name safe to print in a terminal.
func cleanDeviceName(s string) string {
	var b strings.Builder
	n := 0
	for _, r := range s {
		if n >= maxDeviceNameRunes {
			break
		}
		if unicode.IsPrint(r) {
			b.WriteRune(r)
			n++
		}
	}
	return strings.TrimSpace(b.String())
}
