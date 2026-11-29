// Messages between the phone and the PC app.
// Keep in sync with server/internal/protocol and protocol/fixtures/.

export type Button = 'l' | 'r' | 'm';

/** Phone → PC. */
export type ClientMessage =
  | { t: 'm'; dx: number; dy: number } // move, px (fractional ok)
  | { t: 'c'; b: Button } // click
  | { t: 'dc'; b: Button } // double click
  | { t: 'd'; b: Button; down: boolean } // button down/up (drag)
  | { t: 's'; dx: number; dy: number } // scroll, wheel notches; dy > 0 = up, dx > 0 = right
  | { t: 'ping'; ts: number };

/** PC → phone (encrypted, except a `bye` during the handshake). */
export type ServerMessage =
  | { t: 'hello'; name: string; w: number; h: number }
  | { t: 'pong'; ts: number }
  | { t: 'wait' } // new phone: waiting for the user to approve on the PC
  | { t: 'bye'; reason: string; by?: string };

/** PC's handshake reply (plaintext). */
export type HS2 = { t: 'hs2'; e: string; mac: string };

export function parseHS2(raw: string): HS2 | null {
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    return o.t === 'hs2' && isStr(o.e) && isStr(o.mac) ? { t: 'hs2', e: o.e, mac: o.mac } : null;
  } catch {
    return null;
  }
}

export const MAX_MOVE_DELTA = 10000;
export const MAX_SCROLL_DELTA = 100;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

/** Parses a message from the PC. Returns null for anything unexpected. */
export function parseServerMessage(raw: string): ServerMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  switch (o.t) {
    case 'hello':
      return isStr(o.name) && isNum(o.w) && isNum(o.h)
        ? { t: 'hello', name: o.name, w: o.w, h: o.h }
        : null;
    case 'pong':
      return isNum(o.ts) ? { t: 'pong', ts: o.ts } : null;
    case 'wait':
      return { t: 'wait' };
    case 'bye':
      if (!isStr(o.reason)) return null;
      return isStr(o.by) ? { t: 'bye', reason: o.reason, by: o.by.slice(0, 64) } : { t: 'bye', reason: o.reason };
  }
  return null;
}

/**
 * Checks a message before sending, mirroring the PC app's validation, so a
 * bug on the phone shows up here instead of as silently dropped input.
 */
export function isValidClientMessage(m: unknown): m is ClientMessage {
  if (typeof m !== 'object' || m === null) return false;
  const o = m as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(',');
  const btn = (b: unknown) => b === 'l' || b === 'r' || b === 'm';
  const delta = (lim: number) =>
    keys === 'dx,dy,t' && isNum(o.dx) && isNum(o.dy) && Math.abs(o.dx) <= lim && Math.abs(o.dy) <= lim;
  switch (o.t) {
    case 'm':
      return delta(MAX_MOVE_DELTA);
    case 's':
      return delta(MAX_SCROLL_DELTA);
    case 'c':
    case 'dc':
      return keys === 'b,t' && btn(o.b);
    case 'd':
      return keys === 'b,down,t' && btn(o.b) && typeof o.down === 'boolean';
    case 'ping':
      return keys === 't,ts' && isNum(o.ts);
  }
  return false;
}
