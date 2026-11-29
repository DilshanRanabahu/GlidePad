// Package store persists the PC's identity key and the list of paired
// phones in %APPDATA%\GlidePad (pc-app.md §7).
package store

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"

	"glidepad/internal/secure"
)

const (
	identityFile = "identity.json"
	devicesFile  = "devices.json"
	maxDevices   = 32
)

// Device is a paired phone, identified by its static public key.
type Device struct {
	Key      string    `json:"key"` // base64url X25519 public key
	Name     string    `json:"name"`
	Added    time.Time `json:"added"`
	LastSeen time.Time `json:"lastSeen"`
}

// Store is safe for concurrent use.
type Store struct {
	dir     string
	mu      sync.Mutex
	devices []Device
}

// DefaultDir is %APPDATA%\GlidePad. Data from before the rename
// (%APPDATA%\PhoneTouchpad) is moved there once, so the PC keeps its
// identity and paired phones.
func DefaultDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("store: config dir: %w", err)
	}
	dir := filepath.Join(base, "GlidePad")
	migrate(filepath.Join(base, "PhoneTouchpad"), dir)
	return dir, nil
}

// migrate renames old to dir if old exists and dir doesn't. Best effort.
func migrate(old, dir string) {
	if _, err := os.Stat(dir); err == nil {
		return
	}
	if fi, err := os.Stat(old); err == nil && fi.IsDir() {
		_ = os.Rename(old, dir)
	}
}

// Open loads (or creates) the store in dir.
func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("store: %w", err)
	}
	s := &Store{dir: dir}
	data, err := os.ReadFile(filepath.Join(dir, devicesFile))
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return nil, fmt.Errorf("store: read devices: %w", err)
	default:
		if err := json.Unmarshal(data, &s.devices); err != nil {
			return nil, fmt.Errorf("store: devices.json is corrupt (delete it to unpair all phones): %w", err)
		}
	}
	return s, nil
}

// Identity loads the PC's static key pair, creating it on first run.
func (s *Store) Identity() (*secure.KeyPair, error) {
	path := filepath.Join(s.dir, identityFile)
	var f struct {
		Private string `json:"private"`
	}
	data, err := os.ReadFile(path)
	if err == nil {
		if err := json.Unmarshal(data, &f); err != nil {
			return nil, fmt.Errorf("store: identity.json is corrupt: %w", err)
		}
		raw, err := secure.B64.DecodeString(f.Private)
		if err != nil {
			return nil, fmt.Errorf("store: identity.json is corrupt: %w", err)
		}
		return secure.KeyPairFromPrivate(raw)
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("store: read identity: %w", err)
	}
	kp, err := secure.NewKeyPair(nil)
	if err != nil {
		return nil, err
	}
	f.Private = secure.B64.EncodeToString(kp.Private())
	if err := writeJSON(path, f); err != nil {
		return nil, err
	}
	return kp, nil
}

// Known reports whether a phone key is paired, returning its record.
func (s *Store) Known(key []byte) (Device, bool) {
	enc := secure.B64.EncodeToString(key)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, d := range s.devices {
		if subtle.ConstantTimeCompare([]byte(d.Key), []byte(enc)) == 1 {
			return d, true
		}
	}
	return Device{}, false
}

// Add pairs a phone (or refreshes its name if already paired).
func (s *Store) Add(key []byte, name string, now time.Time) error {
	enc := secure.B64.EncodeToString(key)
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.devices {
		if s.devices[i].Key == enc {
			s.devices[i].Name, s.devices[i].LastSeen = name, now
			return s.saveLocked()
		}
	}
	if len(s.devices) >= maxDevices {
		return fmt.Errorf("store: too many paired phones (%d); run with --forget-phones", maxDevices)
	}
	s.devices = append(s.devices, Device{Key: enc, Name: name, Added: now, LastSeen: now})
	return s.saveLocked()
}

// Seen updates a known phone's last-seen time. Errors are not fatal.
func (s *Store) Seen(key []byte, now time.Time) {
	enc := secure.B64.EncodeToString(key)
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.devices {
		if s.devices[i].Key == enc {
			s.devices[i].LastSeen = now
			_ = s.saveLocked()
			return
		}
	}
}

// Devices returns a copy of the paired phones.
func (s *Store) Devices() []Device {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Device(nil), s.devices...)
}

// ForgetAll unpairs every phone.
func (s *Store) ForgetAll() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.devices = nil
	return s.saveLocked()
}

func (s *Store) saveLocked() error {
	return writeJSON(filepath.Join(s.dir, devicesFile), s.devices)
}

// writeJSON writes atomically (temp file + rename) so a crash can't leave a
// half-written key or device list.
func writeJSON(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return fmt.Errorf("store: write: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		return fmt.Errorf("store: write: %w", err)
	}
	return nil
}
