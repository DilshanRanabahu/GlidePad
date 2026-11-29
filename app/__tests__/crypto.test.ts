import { randomFillSync } from 'crypto';
import nacl from 'tweetnacl';
import {
  Channel,
  b64decode,
  b64encode,
  fingerprint,
  hkdfSha512,
  hmacSha512,
  keyPairFromSecret,
  macEqual,
  newKeyPair,
  phoneDerive,
  utf8decode,
  utf8encode,
  type Mode,
} from '../lib/crypto';

nacl.setPRNG((x, n) => {
  const b = new Uint8Array(n);
  randomFillSync(b);
  x.set(b);
});

type Frame = { plain: string; frame: string };
type Case = {
  mode: Mode;
  k_phone_to_pc: string;
  k_pc_to_phone: string;
  pc_mac: string;
  phone_mac: string;
  frames_phone_to_pc: Frame[];
  frames_pc_to_phone: Frame[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const V: Record<string, string> & { cases: Case[] } = require('../../protocol/fixtures/crypto.json');

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

describe('encoding', () => {
  test('base64url round trip matches Node', () => {
    for (let n = 0; n < 40; n++) {
      const b = nacl.randomBytes(n);
      const s = b64encode(b);
      expect(s).toBe(Buffer.from(b).toString('base64url'));
      expect(hex(b64decode(s))).toBe(hex(b));
    }
    expect(() => b64decode('a')).toThrow();
    expect(() => b64decode('ab+/')).toThrow();
  });
  test('utf8 matches Node', () => {
    for (const s of ['', 'abc', 'MY-PC ✓', 'සිංහල', '😀 x']) {
      expect(hex(utf8encode(s))).toBe(Buffer.from(s, 'utf8').toString('hex'));
      expect(utf8decode(utf8encode(s))).toBe(s);
    }
  });
});

describe('HMAC / HKDF match Node crypto', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeCrypto = require('crypto') as typeof import('crypto');
  test('hmac-sha512', () => {
    for (const keyLen of [0, 16, 64, 128, 200]) {
      const key = nacl.randomBytes(keyLen);
      const msg = nacl.randomBytes(77);
      const want = nodeCrypto.createHmac('sha512', key).update(msg).digest('hex');
      expect(hex(hmacSha512(key, msg))).toBe(want);
    }
  });
  test('hkdf-sha512', () => {
    const ikm = nacl.randomBytes(96);
    const info = nacl.randomBytes(64);
    for (const salt of [new Uint8Array(0), nacl.randomBytes(16)]) {
      const want = Buffer.from(nodeCrypto.hkdfSync('sha512', ikm, salt, info, 96)).toString('hex');
      expect(hex(hkdfSha512(ikm, salt, info, 96))).toBe(want);
    }
  });
});

describe('Go test vectors (protocol/fixtures/crypto.json)', () => {
  const s = keyPairFromSecret(b64decode(V.phone_static_priv));
  const e = keyPairFromSecret(b64decode(V.phone_eph_priv));
  const ePC = b64decode(V.pc_eph_pub);
  const sPC = b64decode(V.pc_static_pub);

  test('public keys derive the same', () => {
    expect(b64encode(s.publicKey)).toBe(V.phone_static_pub);
    expect(b64encode(e.publicKey)).toBe(V.phone_eph_pub);
    expect(b64encode(keyPairFromSecret(b64decode(V.pc_static_priv)).publicKey)).toBe(V.pc_static_pub);
  });

  test.each(V.cases.map((c) => [c.mode, c]))('%s mode: keys, MACs and frames match Go', (_m, c) => {
    const code = c.mode === 'pair' ? b64decode(V.code) : null;
    const k = phoneDerive(c.mode, code, s, e, ePC, sPC);
    expect(b64encode(k.phoneToPC)).toBe(c.k_phone_to_pc);
    expect(b64encode(k.pcToPhone)).toBe(c.k_pc_to_phone);
    expect(b64encode(k.pcMac)).toBe(c.pc_mac);
    expect(b64encode(k.phoneMac)).toBe(c.phone_mac);

    // Our sealing produces exactly Go's frames…
    const out = Channel.phone(k);
    for (const f of c.frames_phone_to_pc) expect(out.seal(f.plain)).toBe(f.frame);
    // …and we open Go's frames.
    const inn = Channel.phone(k);
    for (const f of c.frames_pc_to_phone) expect(inn.open(f.frame)).toBe(f.plain);
  });
});

describe('channel security', () => {
  const s = newKeyPair();
  const e = newKeyPair();
  const S = newKeyPair();
  const E = newKeyPair();
  const k = phoneDerive('auth', null, s, e, E.publicKey, S.publicKey);

  test('replay, reorder and tampering are rejected', () => {
    const phone = Channel.phone(k);
    const pc = Channel.pc(k);
    const f1 = phone.seal('one');
    const f2 = phone.seal('two');
    expect(pc.open(f1)).toBe('one');
    expect(() => pc.open(f1)).toThrow(/counter/);
    const raw = b64decode(f2);
    raw[raw.length - 1] ^= 1;
    expect(() => pc.open(b64encode(raw))).toThrow(/bad frame/);
    expect(pc.open(f2)).toBe('two');
    const f4 = (phone.seal('three'), phone.seal('four'));
    expect(() => pc.open(f4)).toThrow(/counter/);
  });

  test('wrong pairing code → different keys', () => {
    const a = phoneDerive('pair', new Uint8Array(16).fill(1), s, e, E.publicKey, S.publicKey);
    const b = phoneDerive('pair', new Uint8Array(16).fill(2), s, e, E.publicKey, S.publicKey);
    expect(macEqual(a.pcMac, b.pcMac)).toBe(false);
  });

  test('low-order PC key is rejected', () => {
    expect(() => phoneDerive('auth', null, s, e, new Uint8Array(32), S.publicKey)).toThrow(/public key/);
  });

  test('pair mode needs a code', () => {
    expect(() => phoneDerive('pair', null, s, e, E.publicKey, S.publicKey)).toThrow(/code/);
  });

  test('fingerprint: hex of the first 6 bytes, like the PC app', () => {
    const k = Uint8Array.from([0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0x0f, ...new Array(26).fill(0)]);
    expect(fingerprint(k)).toBe('A1B2-C3D4-E50F');
  });
});
