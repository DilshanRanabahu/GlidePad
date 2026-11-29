import { accelerate, gainPxPerMm, instantSpeed, smoothSpeed, toNotches } from '../gestures/acceleration';
import { connectUrl, isPrivateIPv4, parsePairingUrl } from '../lib/pairing';
import { isValidClientMessage, parseServerMessage } from '../lib/protocol';

type Fixture = { name: string; raw: string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const valid: Fixture[] = require('../../protocol/fixtures/valid.json');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const invalid: Fixture[] = require('../../protocol/fixtures/invalid.json');

function parseClient(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

describe('protocol fixtures (shared with the Go PC app)', () => {
  test.each(valid.map((f) => [f.name, f.raw]))('valid: %s', (_name, raw) => {
    expect(isValidClientMessage(parseClient(raw))).toBe(true);
  });
  test.each(invalid.map((f) => [f.name, f.raw]))('invalid: %s', (_name, raw) => {
    expect(isValidClientMessage(parseClient(raw))).toBe(false);
  });
});

describe('server messages', () => {
  test('hello', () => {
    expect(parseServerMessage('{"t":"hello","name":"PC","w":1920,"h":1080}')).toEqual({
      t: 'hello', name: 'PC', w: 1920, h: 1080,
    });
  });
  test('rejects junk', () => {
    expect(parseServerMessage('nope')).toBeNull();
    expect(parseServerMessage('{"t":"hello"}')).toBeNull();
    expect(parseServerMessage('{"t":"exec"}')).toBeNull();
  });
});

describe('pairing QR', () => {
  const k = 'pOCSkrZRwni5dyxWn1-puxPZBrRqtoyd-dwrRAn4ogk'; // 32 bytes
  const c = 'CQkJCQkJCQkJCQkJCQkJCQ'; // 16 bytes
  test('parses the PC app URL', () => {
    expect(parsePairingUrl(`ws://192.168.1.20:8765/?c=${c}&k=${k}&n=MY+DESKTOP`)).toEqual({
      ok: true,
      pc: { host: '192.168.1.20', port: 8765, pcKey: k, code: c, name: 'MY DESKTOP' },
    });
  });
  test('rejects other QR codes', () => {
    for (const bad of [
      'https://example.com',
      'ws://192.168.1.20:8765/?n=x',
      `ws://192.168.1.20:8765/?c=${c}&k=AAAA`, // short key
      `ws://192.168.1.20:8765/?c=AAAA&k=${k}`, // short code
      `ws://999.1.1.1:8765/?c=${c}&k=${k}`,
      `ws://evil.example:8765/?c=${c}&k=${k}`,
    ]) {
      expect(parsePairingUrl(bad).ok).toBe(false);
    }
  });
  test('refuses internet addresses (L4)', () => {
    const r = parsePairingUrl(`ws://8.8.8.8:8765/?c=${c}&k=${k}`);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/outside your local network/) });
  });
  test('explains old-version QR codes', () => {
    const r = parsePairingUrl('ws://192.168.1.20:8765/?name=x&token=AbCdEfGhIjKlMnOpQrStUv');
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/older PC app/) });
  });
  test('private ranges', () => {
    for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.100', '100.64.0.1', '169.254.1.1']) {
      expect(isPrivateIPv4(ip)).toBe(true);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '100.128.0.1', '1.2.3']) {
      expect(isPrivateIPv4(ip)).toBe(false);
    }
  });
  test('connect URL carries no secrets', () => {
    expect(connectUrl({ host: '10.0.0.5', port: 8765, pcKey: k, code: c, name: 'PC' })).toBe('ws://10.0.0.5:8765/');
  });
});

describe('acceleration (touchpad-like curve)', () => {
  const s = { sensitivity: 1, acceleration: 1 };
  test('slow movement: precise 10 px/mm', () => {
    expect(gainPxPerMm(10, s)).toBeCloseTo(10);
  });
  test('fast swipe: 60 px/mm peak', () => {
    expect(gainPxPerMm(300, s)).toBeCloseTo(60);
    expect(gainPxPerMm(2000, s)).toBeCloseTo(60); // capped
  });
  test('gain rises smoothly with speed', () => {
    let prev = 0;
    for (let v = 0; v <= 400; v += 20) {
      const g = gainPxPerMm(v, s);
      expect(g).toBeGreaterThanOrEqual(prev);
      prev = g;
    }
  });
  test('acceleration 0 = constant speed; sensitivity scales everything', () => {
    expect(gainPxPerMm(300, { sensitivity: 1, acceleration: 0 })).toBeCloseTo(10);
    expect(gainPxPerMm(300, { sensitivity: 2, acceleration: 1 })).toBeCloseTo(120);
  });
  test('accelerate converts dp to px with the gain', () => {
    const [x, y] = accelerate(160, 0, 10, s); // 160 dp = 25.4 mm
    expect(x).toBeCloseTo(254);
    expect(y).toBe(0);
    expect(accelerate(0, 0, 100, s)).toEqual([0, 0]);
  });
  test('speed ignores tiny dt and is smoothed', () => {
    expect(instantSpeed(6.3, 0)).toBeCloseTo(instantSpeed(6.3, 8)); // dt clamped
    const sm = smoothSpeed(100, 1000, 8); // one spike
    expect(sm).toBeGreaterThan(100);
    expect(sm).toBeLessThan(400);
  });
  test('scroll notches', () => {
    expect(toNotches(0, 30, { scrollSpeed: 1, naturalScroll: true })).toEqual([0, 1]);
    expect(toNotches(60, 0, { scrollSpeed: 1, naturalScroll: false })).toEqual([2, 0]);
  });
});
