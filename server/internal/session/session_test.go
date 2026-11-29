package session

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"glidepad/internal/handlers"
	"glidepad/internal/input"
	"glidepad/internal/secure"
	"glidepad/internal/store"
)

type harness struct {
	s       *Server
	fake    *input.Fake
	url     string
	pc      *secure.KeyPair
	approve chan bool // answers for Approve; closed = always no
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	pc, err := st.Identity()
	if err != nil {
		t.Fatal(err)
	}
	f := &input.Fake{W: 1920, H: 1080}
	h := &harness{fake: f, pc: pc, approve: make(chan bool, 4)}
	h.s = &Server{
		Identity: pc, Store: st, Name: "TEST-PC", Input: f, Handler: handlers.New(f),
		Approve: func(ctx context.Context, name, ip string) bool {
			select {
			case ok := <-h.approve:
				return ok
			case <-ctx.Done():
				return false
			}
		},
		ApprovalTimeout: 2 * time.Second,
	}
	ts := httptest.NewServer(h.s)
	t.Cleanup(ts.Close)
	h.url = "ws" + strings.TrimPrefix(ts.URL, "http") + "/"
	return h
}

// phone is a test client implementing the phone side of the protocol.
type phone struct {
	t    *testing.T
	conn *websocket.Conn
	ch   *secure.Channel
	s    *secure.KeyPair
}

func newPhoneKey(t *testing.T) *secure.KeyPair {
	k, err := secure.NewKeyPair(nil)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func ctx2s() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), 2*time.Second)
}

// connect runs the handshake. It returns the phone and the server's first
// reply after hs3 (decrypted if the handshake succeeded, plaintext bye if not).
func (h *harness) connect(t *testing.T, s *secure.KeyPair, mode string, code []byte, pcPub []byte) (*phone, map[string]any) {
	t.Helper()
	ctx, cancel := ctx2s()
	defer cancel()
	conn, _, err := websocket.Dial(ctx, h.url, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	p := &phone{t: t, conn: conn, s: s}
	e := newPhoneKey(t)
	_ = wsjson.Write(ctx, conn, map[string]any{
		"t": "hs1", "v": 1, "mode": mode, "name": "Test Phone",
		"e": secure.B64.EncodeToString(e.Public()), "s": secure.B64.EncodeToString(s.Public()),
	})
	var hs2 map[string]any
	if err := wsjson.Read(ctx, conn, &hs2); err != nil {
		t.Fatalf("read hs2: %v", err)
	}
	if hs2["t"] != "hs2" {
		return p, hs2 // plaintext bye
	}
	ePC, _ := secure.B64.DecodeString(hs2["e"].(string))
	mac, _ := secure.B64.DecodeString(hs2["mac"].(string))
	keys, err := secure.PhoneDerive(mode, code, s, e, ePC, pcPub)
	if err != nil {
		t.Fatal(err)
	}
	if !keys.VerifyPCMAC(mac) {
		return p, map[string]any{"t": "client_rejected_pc"}
	}
	_ = wsjson.Write(ctx, conn, map[string]any{"t": "hs3", "mac": secure.B64.EncodeToString(keys.PhoneMAC())})
	p.ch = keys.PhoneChannel()
	return p, p.recv()
}

func (p *phone) recv() map[string]any {
	p.t.Helper()
	ctx, cancel := ctx2s()
	defer cancel()
	_, data, err := p.conn.Read(ctx)
	if err != nil {
		return map[string]any{"t": "closed"}
	}
	var v map[string]any
	if p.ch != nil {
		plain, err := p.ch.Open(string(data))
		if err != nil {
			// Server sends plaintext bye on handshake failure.
			_ = json.Unmarshal(data, &v)
			return v
		}
		data = plain
	}
	_ = json.Unmarshal(data, &v)
	return v
}

func (p *phone) send(raw string) {
	p.t.Helper()
	ctx, cancel := ctx2s()
	defer cancel()
	if err := p.conn.Write(ctx, websocket.MessageText, []byte(p.ch.Seal([]byte(raw)))); err != nil {
		p.t.Fatalf("send: %v", err)
	}
}

func waitFor(t *testing.T, f *input.Fake, want string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if slices.Contains(f.Snapshot(), want) {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("never saw %q; calls = %v", want, f.Snapshot())
}

// pair pairs a new phone and returns it connected.
func (h *harness) pair(t *testing.T) (*phone, *secure.KeyPair) {
	t.Helper()
	code, _, err := h.s.OpenPairing(time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	s := newPhoneKey(t)
	h.approve <- true
	p, first := h.connect(t, s, "pair", code, h.pc.Public())
	if first["t"] != "wait" {
		t.Fatalf("want wait, got %v", first)
	}
	if hello := p.recv(); hello["t"] != "hello" || hello["name"] != "TEST-PC" {
		t.Fatalf("want hello, got %v", hello)
	}
	return p, s
}

func TestPairThenInput(t *testing.T) {
	h := newHarness(t)
	p, _ := h.pair(t)
	p.send(`{"t":"ping","ts":42}`)
	if pong := p.recv(); pong["t"] != "pong" || pong["ts"] != 42.0 {
		t.Fatalf("bad pong: %v", pong)
	}
	p.send(`{"t":"exec","cmd":"calc"}`) // dropped, but the channel stays up
	p.send(`{"t":"m","dx":5,"dy":-3}`)
	p.send(`{"t":"c","b":"r"}`)
	waitFor(t, h.fake, "click right 1")
	if !slices.Equal(h.fake.Snapshot(), []string{"move 5 -3", "click right 1"}) {
		t.Errorf("calls = %v", h.fake.Snapshot())
	}
	if h.s.PairingOpen() {
		t.Error("pairing code must be single-use")
	}
}

func TestKnownPhoneReconnectsWithoutCode(t *testing.T) {
	h := newHarness(t)
	p, s := h.pair(t)
	p.conn.Close(websocket.StatusNormalClosure, "")
	p2, hello := h.connect(t, s, "auth", nil, h.pc.Public())
	if hello["t"] != "hello" {
		t.Fatalf("auth reconnect failed: %v", hello)
	}
	p2.send(`{"t":"c","b":"l"}`)
	waitFor(t, h.fake, "click left 1")
}

func TestUnknownPhoneRejected(t *testing.T) {
	h := newHarness(t)
	_, reply := h.connect(t, newPhoneKey(t), "auth", nil, h.pc.Public())
	if reply["reason"] != "unknown_device" {
		t.Fatalf("got %v", reply)
	}
}

func TestPairingClosedRejected(t *testing.T) {
	h := newHarness(t)
	_, reply := h.connect(t, newPhoneKey(t), "pair", make([]byte, 16), h.pc.Public())
	if reply["reason"] != "pairing_closed" {
		t.Fatalf("got %v", reply)
	}
}

func TestWrongCodeRejected(t *testing.T) {
	h := newHarness(t)
	if _, _, err := h.s.OpenPairing(time.Minute); err != nil {
		t.Fatal(err)
	}
	_, reply := h.connect(t, newPhoneKey(t), "pair", make([]byte, 16), h.pc.Public())
	// The phone itself notices first: the PC's MAC doesn't match its code.
	if reply["t"] != "client_rejected_pc" {
		t.Fatalf("got %v", reply)
	}
}

func TestImpostorPCRejectedByPhone(t *testing.T) {
	h := newHarness(t)
	_, s := h.pair(t)
	fakePC := newPhoneKey(t) // the phone expects a different PC key
	_, reply := h.connect(t, s, "auth", nil, fakePC.Public())
	if reply["t"] != "client_rejected_pc" {
		t.Fatalf("phone accepted a PC with the wrong key: %v", reply)
	}
}

func TestDeclinedPairing(t *testing.T) {
	h := newHarness(t)
	code, _, _ := h.s.OpenPairing(time.Minute)
	h.approve <- false
	p, first := h.connect(t, newPhoneKey(t), "pair", code, h.pc.Public())
	if first["t"] != "wait" {
		t.Fatalf("want wait, got %v", first)
	}
	if bye := p.recv(); bye["reason"] != "rejected" {
		t.Fatalf("want rejected, got %v", bye)
	}
	if len(h.s.Store.Devices()) != 0 {
		t.Fatal("declined phone was saved")
	}
}

func TestTamperedFrameDisconnects(t *testing.T) {
	h := newHarness(t)
	p, _ := h.pair(t)
	frame := p.ch.Seal([]byte(`{"t":"c","b":"l"}`))
	raw, _ := secure.B64.DecodeString(frame)
	raw[len(raw)-1] ^= 1
	ctx, cancel := ctx2s()
	defer cancel()
	_ = p.conn.Write(ctx, websocket.MessageText, []byte(secure.B64.EncodeToString(raw)))
	if r := p.recv(); r["t"] != "closed" {
		t.Fatalf("want disconnect, got %v", r)
	}
	if len(h.fake.Snapshot()) != 0 {
		t.Fatal("tampered frame caused input")
	}
}

func TestPlaintextAfterHandshakeDisconnects(t *testing.T) {
	h := newHarness(t)
	p, _ := h.pair(t)
	ctx, cancel := ctx2s()
	defer cancel()
	_ = p.conn.Write(ctx, websocket.MessageText, []byte(`{"t":"c","b":"l"}`))
	if r := p.recv(); r["t"] != "closed" {
		t.Fatalf("want disconnect, got %v", r)
	}
	if len(h.fake.Snapshot()) != 0 {
		t.Fatal("plaintext injection caused input")
	}
}

func TestDisconnectReleasesButtons(t *testing.T) {
	h := newHarness(t)
	p, _ := h.pair(t)
	p.send(`{"t":"d","b":"l","down":true}`)
	waitFor(t, h.fake, "button left true")
	p.conn.Close(websocket.StatusNormalClosure, "")
	waitFor(t, h.fake, "button left false")
}

func TestNewPhoneReplacesOld(t *testing.T) {
	h := newHarness(t)
	a, sA := h.pair(t)
	a.send(`{"t":"d","b":"l","down":true}`)
	waitFor(t, h.fake, "button left true")

	_ = sA
	b, _ := h.pair(t) // a second paired phone
	if bye := a.recv(); bye["t"] != "bye" || bye["reason"] != "replaced" || bye["by"] != "Test Phone" {
		t.Fatalf("old phone got %v", bye)
	}
	waitFor(t, h.fake, "button left false")
	b.send(`{"t":"c","b":"l"}`)
	waitFor(t, h.fake, "click left 1")
}

func TestBrowserOriginRejected(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := ctx2s()
	defer cancel()
	hdr := http.Header{"Origin": []string{"http://evil.example"}}
	_, resp, err := websocket.Dial(ctx, h.url, &websocket.DialOptions{HTTPHeader: hdr})
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("want 403, got %v %v", resp, err)
	}
}

func TestPerIPRateLimit(t *testing.T) {
	h := newHarness(t)
	codes := []int{}
	for range ipBurst + 2 {
		ctx, cancel := ctx2s()
		c, resp, err := websocket.Dial(ctx, h.url, nil)
		cancel()
		if err == nil {
			c.CloseNow()
			codes = append(codes, 101)
		} else if resp != nil {
			codes = append(codes, resp.StatusCode)
		}
	}
	if codes[len(codes)-1] != http.StatusTooManyRequests {
		t.Fatalf("no rate limit: %v", codes)
	}
}

func TestIdleTimeoutDisconnects(t *testing.T) {
	h := newHarness(t)
	h.s.IdleTimeout = 100 * time.Millisecond
	p, _ := h.pair(t)
	if r := p.recv(); r["t"] != "closed" {
		t.Fatalf("expected the server to close an idle connection, got %v", r)
	}
}

func TestLimiter(t *testing.T) {
	now := time.Unix(0, 0)
	l := newLimiter(3, func() time.Time { return now })
	for i := range 3 {
		if !l.allow() {
			t.Fatalf("event %d denied", i)
		}
	}
	if l.allow() {
		t.Fatal("4th event within the same instant allowed")
	}
	now = now.Add(time.Second / 2)
	if !l.allow() {
		t.Fatal("event after refill denied")
	}
}

func TestCleanDeviceName(t *testing.T) {
	if got := cleanDeviceName("Pixel\x1b[31m 7\n"); got != "Pixel[31m 7" {
		t.Errorf("got %q", got)
	}
	if got := cleanDeviceName(strings.Repeat("a", 100)); len(got) != maxDeviceNameRunes {
		t.Errorf("len = %d", len(got))
	}
}
