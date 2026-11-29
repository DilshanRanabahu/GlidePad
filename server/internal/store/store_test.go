package store

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestIdentityIsCreatedOnceAndReloaded(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.Identity()
	if err != nil {
		t.Fatal(err)
	}
	s2, _ := Open(dir)
	b, err := s2.Identity()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(a.Public(), b.Public()) {
		t.Fatal("identity changed between runs")
	}
}

func TestDevices(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	key := bytes.Repeat([]byte{7}, 32)
	if _, ok := s.Known(key); ok {
		t.Fatal("unknown key reported as known")
	}
	now := time.Unix(1764400000, 0).UTC()
	if err := s.Add(key, "Phone A", now); err != nil {
		t.Fatal(err)
	}
	if err := s.Add(key, "Phone A2", now); err != nil { // re-pair: no duplicate
		t.Fatal(err)
	}
	s2, _ := Open(dir)
	d, ok := s2.Known(key)
	if !ok || d.Name != "Phone A2" || len(s2.Devices()) != 1 {
		t.Fatalf("reload: %+v %v %d", d, ok, len(s2.Devices()))
	}
	if err := s2.ForgetAll(); err != nil {
		t.Fatal(err)
	}
	s3, _ := Open(dir)
	if len(s3.Devices()) != 0 {
		t.Fatal("ForgetAll didn't persist")
	}
}

func TestCorruptDevicesFileIsAnError(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, devicesFile), []byte("{nope"), 0o600)
	if _, err := Open(dir); err == nil {
		t.Fatal("corrupt file accepted silently")
	}
}

func TestMigrateOldDataDir(t *testing.T) {
	base := t.TempDir()
	old, dir := filepath.Join(base, "PhoneTouchpad"), filepath.Join(base, "GlidePad")
	_ = os.MkdirAll(old, 0o700)
	_ = os.WriteFile(filepath.Join(old, identityFile), []byte(`{"private":"x"}`), 0o600)
	migrate(old, dir)
	if _, err := os.Stat(filepath.Join(dir, identityFile)); err != nil {
		t.Fatal("identity not moved")
	}
	// Existing new dir is never overwritten.
	_ = os.MkdirAll(old, 0o700)
	migrate(old, dir)
	if _, err := os.Stat(old); err != nil {
		t.Fatal("old dir touched although new dir exists")
	}
}

func TestDeviceLimit(t *testing.T) {
	s, _ := Open(t.TempDir())
	for i := range maxDevices {
		if err := s.Add([]byte{byte(i), 1, 2, 3}, "p", time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Add([]byte{0xff, 1}, "p", time.Now()); err == nil {
		t.Fatal("limit not enforced")
	}
}
