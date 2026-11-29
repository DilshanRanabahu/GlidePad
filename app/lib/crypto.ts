// Encrypted channel to the PC (design.md §10). Mirror of
// server/internal/secure; both are checked against protocol/fixtures/crypto.json.
//
// X25519 + HKDF-SHA512 handshake, then NaCl secretbox (XSalsa20-Poly1305)
// frames with strictly increasing counters.
import nacl from 'tweetnacl';

export const KEY_SIZE = 32;
export const CODE_SIZE = 16;
export const MAC_SIZE = 32;
const LABEL = 'GlidePad v1';
export type Mode = 'pair' | 'auth';

// ---- encoding ---------------------------------------------------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_INDEX = (() => {
  const m = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) m[B64.charCodeAt(i)] = i;
  return m;
})();

/** base64url without padding (Go's base64.RawURLEncoding). */
export function b64encode(b: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
    out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < b.length) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8);
    out += B64[n >> 18] + B64[(n >> 12) & 63];
    if (i + 1 < b.length) out += B64[(n >> 6) & 63];
  }
  return out;
}

/** Decodes base64url without padding. Throws on invalid input. */
export function b64decode(s: string): Uint8Array {
  if (s.length % 4 === 1) throw new Error('bad base64');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const v = c < 128 ? B64_INDEX[c] : -1;
    if (v < 0) throw new Error('bad base64');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, o);
}

export function utf8encode(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    let c = ch.codePointAt(0)!;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else {
      out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
  }
  return Uint8Array.from(out);
}

export function utf8decode(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; ) {
    const c = b[i];
    let cp: number;
    if (c < 0x80) {
      cp = c;
      i += 1;
    } else if (c >> 5 === 6) {
      cp = ((c & 31) << 6) | (b[i + 1] & 63);
      i += 2;
    } else if (c >> 4 === 14) {
      cp = ((c & 15) << 12) | ((b[i + 1] & 63) << 6) | (b[i + 2] & 63);
      i += 3;
    } else {
      cp = ((c & 7) << 18) | ((b[i + 1] & 63) << 12) | ((b[i + 2] & 63) << 6) | (b[i + 3] & 63);
      i += 4;
    }
    s += String.fromCodePoint(cp);
  }
  return s;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---- primitives ---------------------------------------------------------------

const BLOCK = 128; // SHA-512 block size

export function hmacSha512(key: Uint8Array, msg: Uint8Array): Uint8Array {
  const k = key.length > BLOCK ? nacl.hash(key) : key;
  const padded = new Uint8Array(BLOCK);
  padded.set(k);
  const ipad = padded.map((x) => x ^ 0x36);
  const opad = padded.map((x) => x ^ 0x5c);
  return nacl.hash(concat(opad, nacl.hash(concat(ipad, msg))));
}

/** HKDF-SHA512 (RFC 5869). Empty salt ≡ 64 zero bytes, like Go's crypto/hkdf. */
export function hkdfSha512(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  const prk = hmacSha512(salt, ikm);
  const out = new Uint8Array(length);
  let prev = new Uint8Array(0);
  for (let i = 1, o = 0; o < length; i++) {
    prev = hmacSha512(prk, concat(prev, info, Uint8Array.of(i))) as Uint8Array<ArrayBuffer>;
    out.set(prev.subarray(0, Math.min(prev.length, length - o)), o);
    o += prev.length;
  }
  return out;
}

export type KeyPair = { publicKey: Uint8Array; secretKey: Uint8Array };

export function keyPairFromSecret(secretKey: Uint8Array): KeyPair {
  if (secretKey.length !== KEY_SIZE) throw new Error('bad secret key');
  return { secretKey, publicKey: nacl.scalarMult.base(secretKey) };
}

/** Needs a PRNG: see lib/random.ts (expo-crypto) or nacl.setPRNG in tests. */
export function newKeyPair(): KeyPair {
  return keyPairFromSecret(nacl.randomBytes(KEY_SIZE));
}

function dh(secret: Uint8Array, peer: Uint8Array): Uint8Array {
  if (peer.length !== KEY_SIZE) throw new Error('bad public key');
  const out = nacl.scalarMult(secret, peer);
  // Low-order peer points give an all-zero result; Go rejects them too.
  if (out.every((b) => b === 0)) throw new Error('bad public key');
  return out;
}

// ---- handshake ------------------------------------------------------------

export type SessionKeys = {
  phoneToPC: Uint8Array;
  pcToPhone: Uint8Array;
  pcMac: Uint8Array;
  phoneMac: Uint8Array;
};

function derive(
  mode: Mode,
  code: Uint8Array | null,
  ikm: Uint8Array,
  ePhone: Uint8Array,
  sPhone: Uint8Array,
  ePC: Uint8Array,
  sPC: Uint8Array,
): SessionKeys {
  if (mode === 'pair' && (!code || code.length !== CODE_SIZE)) throw new Error('pairing code required');
  const info = nacl.hash(concat(utf8encode(LABEL), utf8encode(mode), ePhone, sPhone, ePC, sPC));
  const okm = hkdfSha512(ikm, mode === 'pair' ? code! : new Uint8Array(0), info, 3 * KEY_SIZE);
  const confirm = okm.subarray(2 * KEY_SIZE);
  return {
    phoneToPC: okm.slice(0, KEY_SIZE),
    pcToPhone: okm.slice(KEY_SIZE, 2 * KEY_SIZE),
    pcMac: hmacSha512(confirm, utf8encode('pc-confirm')).slice(0, MAC_SIZE),
    phoneMac: hmacSha512(confirm, utf8encode('phone-confirm')).slice(0, MAC_SIZE),
  };
}

/** Phone side of the handshake (static key s, ephemeral e). */
export function phoneDerive(
  mode: Mode,
  code: Uint8Array | null,
  s: KeyPair,
  e: KeyPair,
  ePC: Uint8Array,
  sPC: Uint8Array,
): SessionKeys {
  const ikm = concat(dh(e.secretKey, ePC), dh(e.secretKey, sPC), dh(s.secretKey, sPC));
  return derive(mode, code, ikm, e.publicKey, s.publicKey, ePC, sPC);
}

/** Constant-time comparison of the PC's confirmation MAC. */
export function macEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && nacl.verify(a, b);
}

// ---- framed channel -------------------------------------------------------

function nonce(n: number): Uint8Array {
  const b = new Uint8Array(24);
  writeCounter(b, 16, n);
  return b;
}

function writeCounter(b: Uint8Array, off: number, n: number) {
  const hi = Math.floor(n / 2 ** 32);
  const lo = n >>> 0;
  b[off] = hi >>> 24;
  b[off + 1] = (hi >>> 16) & 255;
  b[off + 2] = (hi >>> 8) & 255;
  b[off + 3] = hi & 255;
  b[off + 4] = lo >>> 24;
  b[off + 5] = (lo >>> 16) & 255;
  b[off + 6] = (lo >>> 8) & 255;
  b[off + 7] = lo & 255;
}

function readCounter(b: Uint8Array): number {
  const hi = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  const lo = ((b[4] << 24) | (b[5] << 16) | (b[6] << 8) | b[7]) >>> 0;
  return hi * 2 ** 32 + lo;
}

export class Channel {
  private sendN = 0;
  private recvN = 0;
  constructor(
    private sendKey: Uint8Array,
    private recvKey: Uint8Array,
  ) {}

  static phone(k: SessionKeys): Channel {
    return new Channel(k.phoneToPC, k.pcToPhone);
  }

  /** For tests: the PC's view. */
  static pc(k: SessionKeys): Channel {
    return new Channel(k.pcToPhone, k.phoneToPC);
  }

  seal(msg: string): string {
    this.sendN++;
    const head = new Uint8Array(8);
    writeCounter(head, 0, this.sendN);
    return b64encode(concat(head, nacl.secretbox(utf8encode(msg), nonce(this.sendN), this.sendKey)));
  }

  /** Decrypts a frame. Throws on tampering, replay or reordering. */
  open(frame: string): string {
    const raw = b64decode(frame);
    if (raw.length < 8 + nacl.secretbox.overheadLength) throw new Error('bad frame');
    const n = readCounter(raw);
    if (n !== this.recvN + 1) throw new Error('unexpected frame counter');
    const msg = nacl.secretbox.open(raw.subarray(8), nonce(n), this.recvKey);
    if (!msg) throw new Error('bad frame');
    this.recvN = n;
    return utf8decode(msg);
  }
}

/** Short readable PC key, same as the PC app shows: "A1B2-C3D4-E5F6". */
export function fingerprint(pcKey: Uint8Array): string {
  const s = Array.from(pcKey.subarray(0, 6), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
