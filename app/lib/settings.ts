// User settings (design.md §8) and their persistence.
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { PcInfo } from './pairing';

/** auto = follow the phone's rotation (and its auto-rotate switch). */
export type OrientationSetting = 'auto' | 'portrait' | 'landscape';
export const ORIENTATIONS: readonly OrientationSetting[] = ['auto', 'portrait', 'landscape'];

export type Settings = {
  sensitivity: number;
  acceleration: number;
  scrollSpeed: number;
  naturalScroll: boolean;
  fastTap: boolean;
  showButtons: boolean;
  orientation: OrientationSetting;
};

export const DEFAULT_SETTINGS: Settings = {
  sensitivity: 1.0,
  acceleration: 1.0,
  scrollSpeed: 1.0,
  naturalScroll: true,
  fastTap: false,
  showButtons: true,
  orientation: 'auto',
};

/** Allowed ranges for the numeric settings: [min, max, step]. */
export const RANGES = {
  sensitivity: [0.3, 3, 0.1],
  acceleration: [0, 2, 0.1],
  scrollSpeed: [0.2, 3, 0.1],
} as const;

// v2: sensitivity/acceleration changed meaning (physical, touchpad-like curve).
const SETTINGS_KEY = 'pt.settings.v2';
const OLD_SETTINGS_KEY = 'pt.settings.v1';
// v2: PC identified by its public key; v1 (token-based) entries are ignored,
// so phones paired with the old version must scan a new QR once.
const LAST_PC_KEY = 'pt.lastPc.v2';

function clampSettings(s: Partial<Settings>): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const v = s[k];
    if (typeof v === typeof DEFAULT_SETTINGS[k]) (out as Record<string, unknown>)[k] = v;
  }
  for (const k of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
    const [min, max] = RANGES[k];
    out[k] = Math.min(max, Math.max(min, out[k]));
  }
  if (!ORIENTATIONS.includes(out.orientation)) out.orientation = DEFAULT_SETTINGS.orientation;
  return out;
}

/** Exported for tests. */
export const _clampSettings = clampSettings;

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    if (raw) return clampSettings(JSON.parse(raw));
    // Keep the user's other choices from v1, but not the old pointer numbers,
    // which would mean something different on the new curve.
    const old = await AsyncStorage.getItem(OLD_SETTINGS_KEY);
    if (old) return migrateV1(JSON.parse(old));
    return DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function migrateV1(v1: Partial<Settings>): Settings {
  const { sensitivity: _s, acceleration: _a, ...rest } = v1;
  return clampSettings(rest);
}

export async function saveSettings(s: Settings): Promise<void> {
  try {
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // Not fatal: settings just won't persist.
  }
}

export async function loadLastPc(): Promise<PcInfo | null> {
  try {
    const raw = await AsyncStorage.getItem(LAST_PC_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as PcInfo;
    if (typeof v.host !== 'string' || typeof v.pcKey !== 'string' || typeof v.port !== 'number') return null;
    return { host: v.host, port: v.port, name: String(v.name ?? v.host), pcKey: v.pcKey };
  } catch {
    return null;
  }
}

/** Saves the PC to reconnect to. The one-time pairing code is never stored. */
export async function saveLastPc(pc: PcInfo): Promise<void> {
  const { code: _never, ...safe } = pc;
  try {
    await AsyncStorage.setItem(LAST_PC_KEY, JSON.stringify(safe));
  } catch {
    // ignore
  }
}
