// Gesture thresholds (design.md §5.1) and acceleration params (§6).
// Distances are in dp (React Native layout units), times in ms.

export const TAP_MAX_MS = 180;
export const TAP_SLOP_DP = 10;
export const DOUBLE_TAP_MS = 250;
export const MULTI_TAP_MS = 250;
export const SCROLL_START_DP = 8;

/** Android dp are 1/160 inch. */
export const MM_PER_DP = 25.4 / 160;

/**
 * Pointer curve (design.md §6), tuned to feel like a Windows Precision
 * Touchpad at default speed. Gain ramps smoothly from SLOW to SLOW × RATIO
 * between the two finger speeds.
 */
export const GAIN_SLOW_PX_PER_MM = 10;
// 60 px/mm in theory; measured on the phone, real fast swipes land ~45 px/mm
// because a swipe speeds up and slows down rather than moving at peak speed.
export const GAIN_FAST_RATIO = 6;
export const ACCEL_SLOW_MM_S = 20;
export const ACCEL_FAST_MM_S = 300;
/** Speed smoothing time constant, and the smallest dt trusted for speed. */
export const SPEED_SMOOTHING_MS = 20; // 40 lagged too much on quick swipes
export const SPEED_MIN_DT_MS = 8;
/** Finger travel (dp) for one wheel notch at scroll speed 1.0. */
export const SCROLL_DP_PER_NOTCH = 30;

/** How often the phone pings the PC, and when it gives up. */
export const PING_INTERVAL_MS = 2000;
export const PING_TIMEOUT_MS = 6000;
export const RECONNECT_DELAYS_MS = [500, 1000, 2000, 5000];
