jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

import { DEFAULT_SETTINGS, _clampSettings, migrateV1 } from '../lib/settings';

describe('settings from storage', () => {
  test('keeps valid orientation', () => {
    expect(_clampSettings({ orientation: 'landscape' }).orientation).toBe('landscape');
  });
  test('rejects unknown orientation', () => {
    expect(_clampSettings({ orientation: 'sideways' as never }).orientation).toBe('auto');
  });
  test('old saved settings without orientation get the default', () => {
    expect(_clampSettings({ sensitivity: 2 })).toEqual({ ...DEFAULT_SETTINGS, sensitivity: 2 });
  });
  test('clamps numbers into range', () => {
    expect(_clampSettings({ sensitivity: 99, scrollSpeed: -1 })).toMatchObject({ sensitivity: 3, scrollSpeed: 0.2 });
  });
  test('v1 settings keep choices but drop old pointer numbers', () => {
    const s = migrateV1({ sensitivity: 1.6, acceleration: 1.2, naturalScroll: false, orientation: 'landscape' });
    expect(s).toMatchObject({ sensitivity: 1, acceleration: 1, naturalScroll: false, orientation: 'landscape' });
  });
});
