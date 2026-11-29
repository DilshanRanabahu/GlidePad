package main

import "testing"

// Must match fingerprint() in app/lib/crypto.ts.
func TestFingerprint(t *testing.T) {
	k := make([]byte, 32)
	copy(k, []byte{0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0x0f})
	if got := fingerprint(k); got != "A1B2-C3D4-E50F" {
		t.Fatalf("got %s", got)
	}
}

func TestPairingURLHasNoReusableSecret(t *testing.T) {
	u := pairingURL("192.168.1.2:8765", make([]byte, 32), make([]byte, 16), "MY PC")
	want := "ws://192.168.1.2:8765/?c=AAAAAAAAAAAAAAAAAAAAAA&k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&n=MY+PC"
	if u != want {
		t.Fatalf("got  %s\nwant %s", u, want)
	}
}
