// Applies the orientation setting to the whole app.
import * as ScreenOrientation from 'expo-screen-orientation';
import { useEffect } from 'react';
import type { OrientationSetting } from './settings';

const LOCKS: Record<Exclude<OrientationSetting, 'auto'>, ScreenOrientation.OrientationLock> = {
  portrait: ScreenOrientation.OrientationLock.PORTRAIT_UP,
  // Either landscape side, so the user can hold the phone whichever way.
  landscape: ScreenOrientation.OrientationLock.LANDSCAPE,
};

export function useOrientationSetting(o: OrientationSetting) {
  useEffect(() => {
    const p = o === 'auto' ? ScreenOrientation.unlockAsync() : ScreenOrientation.lockAsync(LOCKS[o]);
    p.catch(() => {
      // Unsupported on this device: keep whatever orientation we have.
    });
  }, [o]);
}
