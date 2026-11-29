// Parses the pairing QR shown by the PC app:
//   ws://192.168.1.20:8765/?c=<one-time code>&k=<PC public key>&n=<PC name>
// Nothing in it is a reusable secret: the code works once, for 5 minutes.
import { CODE_SIZE, KEY_SIZE, b64decode } from './crypto';

export type PcInfo = {
  host: string; // private IPv4
  port: number;
  name: string;
  pcKey: string; // base64url X25519 public key: the PC's identity
  code?: string; // base64url one-time pairing code; only while pairing
};

const URL_RE = /^ws:\/\/(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})\/\?(.+)$/;

function decode(s: string): string {
  // Go's url.Values.Encode writes spaces as '+'.
  return decodeURIComponent(s.replace(/\+/g, ' '));
}

function parseQuery(q: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of q.split('&')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try {
      out[decode(part.slice(0, i))] = decode(part.slice(i + 1));
    } catch {
      // ignore malformed escapes
    }
  }
  return out;
}

function isLen(b64: string | undefined, n: number): b64 is string {
  if (!b64) return false;
  try {
    return b64decode(b64).length === n;
  } catch {
    return false;
  }
}

/**
 * Only local-network addresses (security-audit.md L4): a QR pointing at an
 * internet server is not a GlidePad PC.
 */
export function isPrivateIPv4(host: string): boolean {
  const o = host.split('.').map(Number);
  if (o.length !== 4 || o.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return false;
  const [a, b] = o;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT / phone hotspots
    (a === 169 && b === 254) // link-local
  );
}

export type ParseResult = { ok: true; pc: PcInfo } | { ok: false; error: string };

export function parsePairingUrl(text: string): ParseResult {
  const m = URL_RE.exec(text.trim());
  if (!m) return { ok: false, error: "That's not a GlidePad code." };
  const [, host, portStr, query] = m;
  const q = parseQuery(query);
  if (q.token && !q.k) {
    return { ok: false, error: 'This QR is from an older PC app version. Update the PC app and scan again.' };
  }
  if (!isPrivateIPv4(host)) return { ok: false, error: 'That code points outside your local network. Not connecting.' };
  const port = Number(portStr);
  if (port < 1 || port > 65535) return { ok: false, error: "That's not a GlidePad code." };
  if (!isLen(q.k, KEY_SIZE) || !isLen(q.c, CODE_SIZE)) {
    return { ok: false, error: "That's not a GlidePad code." };
  }
  const name = (q.n ?? '').slice(0, 64) || host;
  return { ok: true, pc: { host, port, name, pcKey: q.k, code: q.c } };
}

/** WebSocket URL. No secrets: authentication happens in the handshake. */
export function connectUrl(pc: PcInfo): string {
  return `ws://${pc.host}:${pc.port}/`;
}
