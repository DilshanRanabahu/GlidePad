// Pointer acceleration (design.md §6), modelled on a laptop touchpad.
//
// Everything is in physical units so it feels the same on any phone:
// finger travel in mm, finger speed in mm/s, cursor gain in px per mm.
// Slow movement is precise; fast swipes cover the screen, like Windows
// Precision Touchpads. Runs on the phone because it has exact touch timing;
// the PC app only applies whole pixels.
import {
  ACCEL_FAST_MM_S,
  ACCEL_SLOW_MM_S,
  GAIN_FAST_RATIO,
  GAIN_SLOW_PX_PER_MM,
  MM_PER_DP,
  SCROLL_DP_PER_NOTCH,
  SPEED_MIN_DT_MS,
  SPEED_SMOOTHING_MS,
} from './constants';

export type AccelSettings = {
  /** Overall multiplier. 1.0 ≈ Windows touchpad at default speed. */
  sensitivity: number;
  /** 0 = constant speed, 1 = touchpad-like, 2 = extra strong. */
  acceleration: number;
};

/** Instant finger speed in mm/s for a move of distDp over dtMs. */
export function instantSpeed(distDp: number, dtMs: number): number {
  // Touch events can arrive bunched up; a tiny dt would look like a huge speed.
  return ((distDp * MM_PER_DP) / Math.max(dtMs, SPEED_MIN_DT_MS)) * 1000;
}

/** Exponential smoothing of speed, so one jittery event can't spike the cursor. */
export function smoothSpeed(prev: number, instant: number, dtMs: number): number {
  if (prev <= 0) return instant;
  const a = 1 - Math.exp(-Math.max(dtMs, 1) / SPEED_SMOOTHING_MS);
  return prev + a * (instant - prev);
}

/** Cursor pixels per mm of finger travel at a given finger speed. */
export function gainPxPerMm(speedMmS: number, s: AccelSettings): number {
  const t0 = (speedMmS - ACCEL_SLOW_MM_S) / (ACCEL_FAST_MM_S - ACCEL_SLOW_MM_S);
  const t = Math.min(1, Math.max(0, t0));
  const eased = t * t * (3 - 2 * t); // smoothstep: no sudden change in feel
  const ratio = 1 + (GAIN_FAST_RATIO - 1) * s.acceleration * eased;
  return GAIN_SLOW_PX_PER_MM * s.sensitivity * ratio;
}

/** Converts a finger movement (dp) at a finger speed (mm/s) into cursor pixels. */
export function accelerate(dx: number, dy: number, speedMmS: number, s: AccelSettings): [number, number] {
  if (dx === 0 && dy === 0) return [0, 0];
  const k = gainPxPerMm(speedMmS, s) * MM_PER_DP;
  return [dx * k, dy * k];
}

export type ScrollSettings = { scrollSpeed: number; naturalScroll: boolean };

/**
 * Converts two-finger travel (dp) into wheel notches. Protocol sign: dy > 0
 * scrolls up, dx > 0 scrolls right. With natural scrolling the content
 * follows the fingers, so fingers moving down scroll up.
 */
export function toNotches(dx: number, dy: number, s: ScrollSettings): [number, number] {
  const k = s.scrollSpeed / SCROLL_DP_PER_NOTCH;
  const sign = s.naturalScroll ? 1 : -1;
  // `|| 0` turns -0 into 0 so "no scroll" is always plain zero.
  return [-dx * k * sign || 0, dy * k * sign || 0];
}
