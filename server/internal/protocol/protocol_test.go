package protocol

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

type fixture struct {
	Name string `json:"name"`
	Raw  string `json:"raw"`
}

func loadFixtures(t *testing.T, file string) []fixture {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "protocol", "fixtures", file))
	if err != nil {
		t.Fatalf("read fixtures: %v", err)
	}
	var fs []fixture
	if err := json.Unmarshal(data, &fs); err != nil {
		t.Fatalf("parse fixtures: %v", err)
	}
	if len(fs) == 0 {
		t.Fatalf("no fixtures in %s", file)
	}
	return fs
}

func TestValidFixtures(t *testing.T) {
	for _, f := range loadFixtures(t, "valid.json") {
		t.Run(f.Name, func(t *testing.T) {
			if _, err := Parse([]byte(f.Raw)); err != nil {
				t.Errorf("Parse(%s) = %v, want ok", f.Raw, err)
			}
		})
	}
}

func TestInvalidFixtures(t *testing.T) {
	for _, f := range loadFixtures(t, "invalid.json") {
		t.Run(f.Name, func(t *testing.T) {
			_, err := Parse([]byte(f.Raw))
			if !errors.Is(err, ErrInvalid) {
				t.Errorf("Parse(%s) = %v, want ErrInvalid", f.Raw, err)
			}
		})
	}
}

func TestParseValues(t *testing.T) {
	m, err := Parse([]byte(`{"t":"d","b":"r","down":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if m.T != TypeButton || m.Button != ButtonRight || !m.Down {
		t.Errorf("got %+v", m)
	}

	m, err = Parse([]byte(`{"t":"m","dx":3.25,"dy":-1.5}`))
	if err != nil {
		t.Fatal(err)
	}
	if m.DX != 3.25 || m.DY != -1.5 {
		t.Errorf("got %+v", m)
	}
}

func b64(s string) ([]byte, error) { return base64.RawURLEncoding.DecodeString(s) }

func TestParseHS1(t *testing.T) {
	k := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	ok := `{"t":"hs1","v":1,"mode":"pair","e":"` + k + `","s":"` + k + `","name":"Pixel"}`
	h, err := ParseHS1([]byte(ok), b64)
	if err != nil || h.Mode != "pair" || h.Name != "Pixel" || len(h.E) != 32 {
		t.Fatalf("got %+v %v", h, err)
	}
	bad := []string{
		`{"t":"hs1","v":2,"mode":"pair","e":"` + k + `","s":"` + k + `","name":"x"}`,             // version
		`{"t":"hs1","v":1,"mode":"root","e":"` + k + `","s":"` + k + `","name":"x"}`,             // mode
		`{"t":"hs1","v":1,"mode":"auth","e":"AAAA","s":"` + k + `","name":"x"}`,                  // short key
		`{"t":"hs1","v":1,"mode":"auth","e":"` + k + `","s":"` + k + `"}`,                        // no name
		`{"t":"hs1","v":1,"mode":"auth","e":"` + k + `","s":"` + k + `","name":"x","token":"y"}`, // extra
		`{"t":"m","dx":1,"dy":1}`,
	}
	for _, b := range bad {
		if _, err := ParseHS1([]byte(b), b64); !errors.Is(err, ErrInvalid) {
			t.Errorf("accepted %s", b)
		}
	}
}

func TestParseHS3(t *testing.T) {
	mac := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	if _, err := ParseHS3([]byte(`{"t":"hs3","mac":"`+mac+`"}`), b64); err != nil {
		t.Fatal(err)
	}
	if _, err := ParseHS3([]byte(`{"t":"hs3","mac":"AAAA"}`), b64); err == nil {
		t.Fatal("short mac accepted")
	}
}

func TestPayloadTooLarge(t *testing.T) {
	big := make([]byte, MaxPayloadBytes+1)
	if _, err := Parse(big); !errors.Is(err, ErrInvalid) {
		t.Errorf("want ErrInvalid, got %v", err)
	}
}
