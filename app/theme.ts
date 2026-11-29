// Design tokens (design.md §4). Components use these, never raw colors.
export const colors = {
  bg: '#0E0F12',
  pad: '#16181D',
  surface: '#1F222A',
  surfacePressed: '#2A2E38',
  border: '#2A2E38',
  text: '#E8EAF0',
  muted: '#8A90A0',
  accent: '#4F8CFF',
  success: '#3DDC97',
  danger: '#FF5C6C',
  warning: '#F5B544',
  black: '#000000', // camera background, text shadow over camera
  overlay: 'rgba(14, 15, 18, 0.85)', // bg at 85%, for modal scrims
} as const;

export const font = { xs: 12, sm: 14, md: 17, lg: 22, xl: 28 } as const;
export const radius = 14;
export const space = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 } as const;
