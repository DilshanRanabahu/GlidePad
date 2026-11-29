// Touchpad gesture recognizer (design.md §5.2) as a pure state machine:
//   step(state, event, settings) → { state, out }
// The component keeps the current touches and calls step() on every touch
// event, plus tick() when a pending tap may have timed out.
import {
  accelerate,
  instantSpeed,
  smoothSpeed,
  toNotches,
  type AccelSettings,
  type ScrollSettings,
} from './acceleration';
import { DOUBLE_TAP_MS, MULTI_TAP_MS, SCROLL_START_DP, TAP_MAX_MS, TAP_SLOP_DP } from './constants';

export type Point = { x: number; y: number };

export type TouchEvent = {
  kind: 'down' | 'move' | 'up' | 'cancel';
  /** All fingers still on the pad after this event. */
  touches: Point[];
  now: number;
};

export type Output =
  | { k: 'move'; dx: number; dy: number }
  | { k: 'scroll'; dx: number; dy: number }
  | { k: 'click'; b: 'l' | 'r' | 'm' }
  | { k: 'dclick' }
  | { k: 'button'; down: boolean };

export type RecognizerSettings = AccelSettings & ScrollSettings & { fastTap: boolean };

type Mode =
  | 'idle'
  | 'one' // one finger down, not moved yet
  | 'moving'
  | 'tapPending' // tapped once; waiting to see if a second touch follows
  | 'dragReady' // second touch after a tap, not moved yet
  | 'dragging'
  | 'two' // two fingers, not moved yet
  | 'scrolling'
  | 'three'
  | 'done'; // gesture finished; ignore until all fingers lift

export type State = {
  mode: Mode;
  t0: number; // when the current gesture started
  start: Point; // centroid at gesture start
  last: Point; // centroid at the previous event
  lastT: number;
  count: number; // fingers at the previous event
  tapEligible: boolean; // multi-finger tap still possible
  tapDeadline: number;
  speed: number; // smoothed finger speed, mm/s (0 = unknown)
};

export const initialState: State = {
  mode: 'idle',
  t0: 0,
  start: { x: 0, y: 0 },
  last: { x: 0, y: 0 },
  lastT: 0,
  count: 0,
  tapEligible: false,
  tapDeadline: 0,
  speed: 0,
};

type Result = { state: State; out: Output[] };

function centroid(ts: Point[]): Point {
  let x = 0;
  let y = 0;
  for (const t of ts) {
    x += t.x;
    y += t.y;
  }
  return { x: x / ts.length, y: y / ts.length };
}

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Turns finger travel into a cursor move, updating the smoothed speed. */
function moveOut(st: State, dx: number, dy: number, dt: number, s: RecognizerSettings): Output[] {
  st.speed = smoothSpeed(st.speed, instantSpeed(Math.hypot(dx, dy), dt), dt);
  const [mx, my] = accelerate(dx, dy, st.speed, s);
  return mx === 0 && my === 0 ? [] : [{ k: 'move', dx: mx, dy: my }];
}

function scrollOut(dx: number, dy: number, s: RecognizerSettings): Output[] {
  const [sx, sy] = toNotches(dx, dy, s);
  return sx === 0 && sy === 0 ? [] : [{ k: 'scroll', dx: sx, dy: sy }];
}

/** Fires the pending single click once the double-tap window has passed. */
export function tick(state: State, now: number): Result {
  if (state.mode === 'tapPending' && now >= state.tapDeadline) {
    return { state: { ...state, mode: 'idle' }, out: [{ k: 'click', b: 'l' }] };
  }
  return { state, out: [] };
}

export function step(prev: State, ev: TouchEvent, s: RecognizerSettings): Result {
  // A late touch after the double-tap window first flushes the pending click.
  const flushed = tick(prev, ev.now);
  const out: Output[] = [...flushed.out];
  let st: State = { ...flushed.state };
  const n = ev.touches.length;

  if (ev.kind === 'cancel') {
    if (st.mode === 'dragging') out.push({ k: 'button', down: false });
    return { state: { ...initialState }, out };
  }

  if (n === 0) {
    return finish(st, ev.now, out, s);
  }

  const c = centroid(ev.touches);

  // Finger count changed: re-anchor so the centroid jump isn't read as motion.
  if (n !== st.count) {
    st = onCountChange(st, n, c, ev.now, out);
    st.count = n;
    st.last = c;
    st.lastT = ev.now;
    return { state: st, out };
  }

  if (ev.kind !== 'move') return { state: st, out };

  const dx = c.x - st.last.x;
  const dy = c.y - st.last.y;
  const dt = ev.now - st.lastT;
  st.last = c;
  st.lastT = ev.now;

  switch (st.mode) {
    case 'one':
      if (dist(c, st.start) > TAP_SLOP_DP) {
        st.mode = 'moving';
        st.speed = 0;
        out.push(...moveOut(st, c.x - st.start.x, c.y - st.start.y, ev.now - st.t0, s));
      }
      break;
    case 'moving':
    case 'dragging':
      out.push(...moveOut(st, dx, dy, dt, s));
      break;
    case 'dragReady':
      if (dist(c, st.start) > TAP_SLOP_DP) {
        st.mode = 'dragging';
        st.speed = 0;
        out.push({ k: 'button', down: true });
        out.push(...moveOut(st, c.x - st.start.x, c.y - st.start.y, ev.now - st.t0, s));
      }
      break;
    case 'two':
      if (dist(c, st.start) > SCROLL_START_DP) {
        st.mode = 'scrolling';
        st.tapEligible = false;
        out.push(...scrollOut(c.x - st.start.x, c.y - st.start.y, s));
      }
      break;
    case 'scrolling':
      out.push(...scrollOut(dx, dy, s));
      break;
    case 'three':
      if (dist(c, st.start) > TAP_SLOP_DP) st.tapEligible = false;
      break;
  }
  return { state: st, out };
}

function onCountChange(st: State, n: number, c: Point, now: number, out: Output[]): State {
  const added = n > st.count;
  if (!added) {
    // Some fingers lifted but not all.
    if (st.mode === 'two' || st.mode === 'three') {
      if (st.tapEligible && now - st.t0 <= MULTI_TAP_MS) {
        out.push({ k: 'click', b: st.mode === 'two' ? 'r' : 'm' });
      }
      return { ...st, mode: 'done', tapEligible: false };
    }
    if (st.mode === 'scrolling') return { ...st, mode: 'done' };
    return st; // e.g. a stray second finger lifted while dragging
  }

  switch (st.mode) {
    case 'idle':
      return { ...st, mode: n === 1 ? 'one' : n === 2 ? 'two' : 'three', t0: now, start: c, tapEligible: true };
    case 'tapPending':
      // Second touch within the window → maybe a drag, maybe a double click.
      return n === 1 ? { ...st, mode: 'dragReady', t0: now, start: c } : { ...st, mode: 'done' };
    case 'one':
    case 'moving':
      if (n === 2) {
        return { ...st, mode: 'two', start: c, tapEligible: st.mode === 'one' };
      }
      return { ...st, mode: 'three', start: c, tapEligible: false };
    case 'two':
    case 'scrolling':
      if (n >= 3) return { ...st, mode: 'three', start: c, tapEligible: st.mode === 'two' && st.tapEligible };
      return st;
    case 'three':
      return { ...st, mode: 'done', tapEligible: false };
    default:
      return st; // dragging/dragReady/done: extra fingers are ignored
  }
}

function finish(st: State, now: number, out: Output[], s: RecognizerSettings): Result {
  const idle: State = { ...initialState };
  switch (st.mode) {
    case 'one':
      if (now - st.t0 <= TAP_MAX_MS) {
        if (s.fastTap) {
          out.push({ k: 'click', b: 'l' });
        } else {
          return { state: { ...idle, mode: 'tapPending', tapDeadline: now + DOUBLE_TAP_MS }, out };
        }
      }
      break;
    case 'dragReady':
      out.push({ k: 'dclick' });
      break;
    case 'dragging':
      out.push({ k: 'button', down: false });
      break;
    case 'two':
    case 'three':
      if (st.tapEligible && now - st.t0 <= MULTI_TAP_MS) {
        out.push({ k: 'click', b: st.mode === 'two' ? 'r' : 'm' });
      }
      break;
  }
  return { state: idle, out };
}
