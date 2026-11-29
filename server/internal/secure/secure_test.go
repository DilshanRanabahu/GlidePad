package secure

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"testing"
)

var update = flag.Bool("update", false, "rewrite protocol/fixtures/crypto.json")

func fixedKey(t *testing.T, b byte) *KeyPair {
	t.Helper()
	k, err := KeyPairFromPrivate(bytes.Repeat([]byte{b}, KeySize))
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func handshake(t *testing.T, mode string, codePC, codePhone []byte) (*Keys, *Keys) {
	t.Helper()
	S, e := fixedKey(t, 1), fixedKey(t, 2)
	s, ep := fixedKey(t, 3), fixedKey(t, 4)
	pc, err := PCDerive(mode, codePC, S, e, ep.Public(), s.Public())
	if err != nil {
		t.Fatal(err)
	}
	ph, err := PhoneDerive(mode, codePhone, s, ep, e.Public(), S.Public())
	if err != nil {
		t.Fatal(err)
	}
	return pc, ph
}

var code = bytes.Repeat([]byte{9}, CodeSize)

func TestHandshakeAgrees(t *testing.T) {
	for _, mode := range []string{ModePair, ModeAuth} {
		pc, ph := handshake(t, mode, code, code)
		if pc.PhoneToPC != ph.PhoneToPC || pc.PCToPhone != ph.PCToPhone {
			t.Fatalf("%s: keys differ", mode)
		}
		if !ph.VerifyPCMAC(pc.PCMAC()) || !pc.VerifyPhoneMAC(ph.PhoneMAC()) {
			t.Fatalf("%s: MACs don't verify", mode)
		}
		if bytes.Equal(pc.PCMAC(), pc.PhoneMAC()) {
			t.Fatal("PC and phone MACs must differ (no reflection)")
		}
	}
}

func TestWrongCodeFails(t *testing.T) {
	wrong := bytes.Repeat([]byte{8}, CodeSize)
	pc, ph := handshake(t, ModePair, code, wrong)
	if ph.VerifyPCMAC(pc.PCMAC()) || pc.VerifyPhoneMAC(ph.PhoneMAC()) {
		t.Fatal("wrong code must fail confirmation")
	}
}

func TestWrongPhoneKeyFails(t *testing.T) {
	// An attacker who knows the PC public key but not the phone's static
	// private key can't complete auth mode.
	S, e := fixedKey(t, 1), fixedKey(t, 2)
	real, ep := fixedKey(t, 3), fixedKey(t, 4)
	fake := fixedKey(t, 5)
	pc, _ := PCDerive(ModeAuth, nil, S, e, ep.Public(), real.Public())
	att, _ := PhoneDerive(ModeAuth, nil, fake, ep, e.Public(), S.Public())
	if pc.VerifyPhoneMAC(att.PhoneMAC()) {
		t.Fatal("impostor phone accepted")
	}
}

func TestPairNeedsCode(t *testing.T) {
	S, e, s, ep := fixedKey(t, 1), fixedKey(t, 2), fixedKey(t, 3), fixedKey(t, 4)
	if _, err := PCDerive(ModePair, nil, S, e, ep.Public(), s.Public()); err == nil {
		t.Fatal("pair mode without code accepted")
	}
}

func TestLowOrderPointRejected(t *testing.T) {
	S, e := fixedKey(t, 1), fixedKey(t, 2)
	zero := make([]byte, KeySize)
	if _, err := PCDerive(ModeAuth, nil, S, e, zero, zero); !errors.Is(err, ErrBadKey) {
		t.Fatalf("want ErrBadKey, got %v", err)
	}
	if _, err := PCDerive(ModeAuth, nil, S, e, []byte{1, 2, 3}, zero); !errors.Is(err, ErrBadKey) {
		t.Fatalf("short key: want ErrBadKey, got %v", err)
	}
}

func TestChannelRoundTripAndReplay(t *testing.T) {
	pcK, phK := handshake(t, ModeAuth, nil, nil)
	pc, ph := pcK.PCChannel(), phK.PhoneChannel()

	f1 := ph.Seal([]byte(`{"t":"c","b":"l"}`))
	f2 := ph.Seal([]byte(`{"t":"c","b":"r"}`))
	if m, err := pc.Open(f1); err != nil || string(m) != `{"t":"c","b":"l"}` {
		t.Fatalf("open f1: %q %v", m, err)
	}
	if _, err := pc.Open(f1); !errors.Is(err, ErrReplay) {
		t.Fatalf("replay: want ErrReplay, got %v", err)
	}
	if _, err := pc.Open(f2); err != nil {
		t.Fatalf("open f2: %v", err)
	}

	// Skipped / reordered counters are rejected.
	f3, f4 := ph.Seal([]byte("3")), ph.Seal([]byte("4"))
	if _, err := pc.Open(f4); !errors.Is(err, ErrReplay) {
		t.Fatalf("skip: want ErrReplay, got %v", err)
	}
	if _, err := pc.Open(f3); err != nil {
		t.Fatal(err)
	}
	if _, err := pc.Open(f4); err != nil {
		t.Fatal(err)
	}

	// Tampering is detected.
	raw, _ := B64.DecodeString(ph.Seal([]byte("hello")))
	raw[len(raw)-1] ^= 1
	if _, err := pc.Open(B64.EncodeToString(raw)); !errors.Is(err, ErrBadFrame) {
		t.Fatalf("tamper: want ErrBadFrame, got %v", err)
	}

	// A frame sealed for the other direction doesn't open (reflection).
	back := pc.Seal([]byte("x"))
	if _, err := pc.Open(back); err == nil {
		t.Fatal("reflected frame accepted")
	}

	for _, junk := range []string{"", "!!!", B64.EncodeToString([]byte("short"))} {
		if _, err := pc.Open(junk); !errors.Is(err, ErrBadFrame) && !errors.Is(err, ErrReplay) {
			t.Fatalf("junk %q: %v", junk, err)
		}
	}
}

// ---- cross-language vectors -------------------------------------------------

type vecFrame struct {
	Plain string `json:"plain"`
	Frame string `json:"frame"`
}

type vecCase struct {
	Mode       string     `json:"mode"`
	KPhoneToPC string     `json:"k_phone_to_pc"`
	KPCToPhone string     `json:"k_pc_to_phone"`
	PCMAC      string     `json:"pc_mac"`
	PhoneMAC   string     `json:"phone_mac"`
	PhoneToPC  []vecFrame `json:"frames_phone_to_pc"`
	PCToPhone  []vecFrame `json:"frames_pc_to_phone"`
}

type vectors struct {
	Note          string    `json:"note"`
	PCStaticPriv  string    `json:"pc_static_priv"`
	PCStaticPub   string    `json:"pc_static_pub"`
	PCEphPriv     string    `json:"pc_eph_priv"`
	PCEphPub      string    `json:"pc_eph_pub"`
	PhoneStatPriv string    `json:"phone_static_priv"`
	PhoneStatPub  string    `json:"phone_static_pub"`
	PhoneEphPriv  string    `json:"phone_eph_priv"`
	PhoneEphPub   string    `json:"phone_eph_pub"`
	Code          string    `json:"code"`
	Cases         []vecCase `json:"cases"`
}

func buildVectors(t *testing.T) vectors {
	S, e, s, ep := fixedKey(t, 1), fixedKey(t, 2), fixedKey(t, 3), fixedKey(t, 4)
	v := vectors{
		Note:         "Generated by server/internal/secure (go test -run TestVectors -update). Checked by app/__tests__/crypto.test.ts.",
		PCStaticPriv: B64.EncodeToString(S.Private()), PCStaticPub: B64.EncodeToString(S.Public()),
		PCEphPriv: B64.EncodeToString(e.Private()), PCEphPub: B64.EncodeToString(e.Public()),
		PhoneStatPriv: B64.EncodeToString(s.Private()), PhoneStatPub: B64.EncodeToString(s.Public()),
		PhoneEphPriv: B64.EncodeToString(ep.Private()), PhoneEphPub: B64.EncodeToString(ep.Public()),
		Code: B64.EncodeToString(code),
	}
	for _, mode := range []string{ModePair, ModeAuth} {
		k, err := PCDerive(mode, code, S, e, ep.Public(), s.Public())
		if err != nil {
			t.Fatal(err)
		}
		c := vecCase{
			Mode:       mode,
			KPhoneToPC: B64.EncodeToString(k.PhoneToPC[:]), KPCToPhone: B64.EncodeToString(k.PCToPhone[:]),
			PCMAC: B64.EncodeToString(k.PCMAC()), PhoneMAC: B64.EncodeToString(k.PhoneMAC()),
		}
		ph, pc := k.PhoneChannel(), k.PCChannel()
		for _, m := range []string{`{"t":"m","dx":3.25,"dy":-1.5}`, `{"t":"ping","ts":1764400000000}`} {
			c.PhoneToPC = append(c.PhoneToPC, vecFrame{m, ph.Seal([]byte(m))})
		}
		for _, m := range []string{`{"t":"hello","name":"MY-PC ✓","w":1920,"h":1080}`, `{"t":"pong","ts":1}`} {
			c.PCToPhone = append(c.PCToPhone, vecFrame{m, pc.Seal([]byte(m))})
		}
		v.Cases = append(v.Cases, c)
	}
	return v
}

func TestVectors(t *testing.T) {
	path := filepath.Join("..", "..", "..", "protocol", "fixtures", "crypto.json")
	got, err := json.MarshalIndent(buildVectors(t), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	got = append(got, '\n')
	if *update {
		if err := os.WriteFile(path, got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (run: go test ./internal/secure -run TestVectors -update)", err)
	}
	if !bytes.Equal(bytes.ReplaceAll(want, []byte("\r\n"), []byte("\n")), got) {
		t.Fatal("crypto.json is stale; the protocol changed? rerun with -update and update app/lib/crypto.ts")
	}
}
