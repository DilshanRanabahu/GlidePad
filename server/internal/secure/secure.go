// Package secure implements the encrypted phone ↔ PC channel (design.md §10).
//
// Handshake (Noise-IK-like, three X25519 DHs):
//
//	phone → PC   hs1 {mode, e, s, name}           e = phone ephemeral, s = phone static
//	PC → phone   hs2 {e, mac}                      e = PC ephemeral, proves PC static key (+ code)
//	phone → PC   hs3 {mac}                         proves phone static key (+ code)
//
//	ikm  = DH(eE) ‖ DH(eS_pc) ‖ DH(sS_pc)
//	salt = pairing code (pair mode) or empty (auth mode)
//	info = SHA-512("GlidePad v1" ‖ mode ‖ e_phone ‖ s_phone ‖ e_pc ‖ S_pc)
//	keys = HKDF-SHA512(ikm, salt, info, 96) → k_phone→pc ‖ k_pc→phone ‖ k_confirm
//
// After the handshake every message is a text frame:
//
//	base64url( counter[8, big endian] ‖ secretbox(json, nonce = 0[16] ‖ counter, key) )
//
// Counters start at 1 per direction and must increase by exactly 1, which
// rejects replayed, dropped-and-injected and reordered frames.
//
// Keep in sync with app/lib/crypto.ts and protocol/fixtures/crypto.json.
package secure

import (
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha512"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"

	"golang.org/x/crypto/nacl/secretbox"
)

const (
	KeySize  = 32
	CodeSize = 16
	MACSize  = 32
	label    = "GlidePad v1"
)

// Handshake modes.
const (
	ModePair = "pair" // first contact: needs the one-time pairing code
	ModeAuth = "auth" // known device: its static key must be on the PC's list
)

var (
	ErrBadKey   = errors.New("secure: bad public key")
	ErrBadMAC   = errors.New("secure: handshake confirmation failed")
	ErrBadFrame = errors.New("secure: bad frame")
	ErrReplay   = errors.New("secure: unexpected frame counter")
)

// B64 is the encoding used for keys, MACs and frames on the wire.
var B64 = base64.RawURLEncoding

// KeyPair is an X25519 key pair.
type KeyPair struct{ priv *ecdh.PrivateKey }

// NewKeyPair generates a random key pair.
func NewKeyPair(r io.Reader) (*KeyPair, error) {
	if r == nil {
		r = rand.Reader
	}
	var seed [KeySize]byte
	if _, err := io.ReadFull(r, seed[:]); err != nil {
		return nil, fmt.Errorf("secure: random: %w", err)
	}
	return KeyPairFromPrivate(seed[:])
}

// KeyPairFromPrivate loads a key pair from its 32-byte private key.
func KeyPairFromPrivate(b []byte) (*KeyPair, error) {
	p, err := ecdh.X25519().NewPrivateKey(b)
	if err != nil {
		return nil, fmt.Errorf("secure: private key: %w", err)
	}
	return &KeyPair{priv: p}, nil
}

func (k *KeyPair) Public() []byte  { return k.priv.PublicKey().Bytes() }
func (k *KeyPair) Private() []byte { return k.priv.Bytes() }

func (k *KeyPair) dh(peer []byte) ([]byte, error) {
	pub, err := ecdh.X25519().NewPublicKey(peer)
	if err != nil {
		return nil, ErrBadKey
	}
	out, err := k.priv.ECDH(pub) // rejects low-order points (all-zero output)
	if err != nil {
		return nil, ErrBadKey
	}
	return out, nil
}

// Keys are the session keys derived from a handshake.
type Keys struct {
	PhoneToPC [KeySize]byte
	PCToPhone [KeySize]byte
	confirm   []byte
}

func transcript(mode string, ePhone, sPhone, ePC, sPC []byte) string {
	h := sha512.New()
	h.Write([]byte(label))
	h.Write([]byte(mode))
	for _, b := range [][]byte{ePhone, sPhone, ePC, sPC} {
		h.Write(b)
	}
	return string(h.Sum(nil))
}

func derive(mode string, code []byte, dh1, dh2, dh3, ePhone, sPhone, ePC, sPC []byte) (*Keys, error) {
	if mode == ModePair && len(code) != CodeSize {
		return nil, errors.New("secure: pairing code required")
	}
	if mode == ModeAuth {
		code = nil
	}
	ikm := append(append(append([]byte{}, dh1...), dh2...), dh3...)
	okm, err := hkdf.Key(sha512.New, ikm, code, transcript(mode, ePhone, sPhone, ePC, sPC), 3*KeySize)
	if err != nil {
		return nil, err
	}
	k := &Keys{confirm: okm[2*KeySize:]}
	copy(k.PhoneToPC[:], okm[:KeySize])
	copy(k.PCToPhone[:], okm[KeySize:2*KeySize])
	return k, nil
}

func (k *Keys) mac(who string) []byte {
	m := hmac.New(sha512.New, k.confirm)
	m.Write([]byte(who))
	return m.Sum(nil)[:MACSize]
}

// PCMAC proves the PC holds its static key (and the code, when pairing).
func (k *Keys) PCMAC() []byte { return k.mac("pc-confirm") }

// PhoneMAC proves the phone holds its static key (and the code, when pairing).
func (k *Keys) PhoneMAC() []byte { return k.mac("phone-confirm") }

// VerifyPhoneMAC checks the phone's confirmation in constant time.
func (k *Keys) VerifyPhoneMAC(m []byte) bool {
	return subtle.ConstantTimeCompare(m, k.PhoneMAC()) == 1
}

// VerifyPCMAC checks the PC's confirmation in constant time.
func (k *Keys) VerifyPCMAC(m []byte) bool {
	return subtle.ConstantTimeCompare(m, k.PCMAC()) == 1
}

// PCDerive runs the PC side: static key S, fresh ephemeral e.
func PCDerive(mode string, code []byte, S, e *KeyPair, ePhone, sPhone []byte) (*Keys, error) {
	dh1, err := e.dh(ePhone)
	if err != nil {
		return nil, err
	}
	dh2, err := S.dh(ePhone)
	if err != nil {
		return nil, err
	}
	dh3, err := S.dh(sPhone)
	if err != nil {
		return nil, err
	}
	return derive(mode, code, dh1, dh2, dh3, ePhone, sPhone, e.Public(), S.Public())
}

// PhoneDerive runs the phone side (used by tests and the reference vectors;
// the real phone implementation is app/lib/crypto.ts).
func PhoneDerive(mode string, code []byte, s, e *KeyPair, ePC, sPC []byte) (*Keys, error) {
	dh1, err := e.dh(ePC)
	if err != nil {
		return nil, err
	}
	dh2, err := e.dh(sPC)
	if err != nil {
		return nil, err
	}
	dh3, err := s.dh(sPC)
	if err != nil {
		return nil, err
	}
	return derive(mode, code, dh1, dh2, dh3, e.Public(), s.Public(), ePC, sPC)
}

// Channel seals outgoing and opens incoming frames for one direction pair.
// Seal and Open are not safe for concurrent use; callers serialise each.
type Channel struct {
	sendKey, recvKey [KeySize]byte
	sendN, recvN     uint64
}

// PCChannel returns the PC's view of the channel.
func (k *Keys) PCChannel() *Channel { return &Channel{sendKey: k.PCToPhone, recvKey: k.PhoneToPC} }

// PhoneChannel returns the phone's view of the channel.
func (k *Keys) PhoneChannel() *Channel { return &Channel{sendKey: k.PhoneToPC, recvKey: k.PCToPhone} }

func nonce(n uint64) *[24]byte {
	var b [24]byte
	binary.BigEndian.PutUint64(b[16:], n)
	return &b
}

// Seal encrypts one message into a text frame.
func (c *Channel) Seal(msg []byte) string {
	c.sendN++
	out := make([]byte, 8, 8+len(msg)+secretbox.Overhead)
	binary.BigEndian.PutUint64(out, c.sendN)
	out = secretbox.Seal(out, msg, nonce(c.sendN), &c.sendKey)
	return B64.EncodeToString(out)
}

// Open decrypts one text frame. The counter must be exactly the next one.
func (c *Channel) Open(frame string) ([]byte, error) {
	raw, err := B64.DecodeString(frame)
	if err != nil || len(raw) < 8+secretbox.Overhead {
		return nil, ErrBadFrame
	}
	n := binary.BigEndian.Uint64(raw[:8])
	if n != c.recvN+1 {
		return nil, ErrReplay
	}
	msg, ok := secretbox.Open(nil, raw[8:], nonce(n), &c.recvKey)
	if !ok {
		return nil, ErrBadFrame
	}
	c.recvN = n
	return msg, nil
}

// NewCode returns a random one-time pairing code.
func NewCode() ([]byte, error) {
	c := make([]byte, CodeSize)
	if _, err := rand.Read(c); err != nil {
		return nil, fmt.Errorf("secure: random: %w", err)
	}
	return c, nil
}
