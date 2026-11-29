// Main touchpad screen (design.md §3.2).
import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import {
  GestureDetector,
  GestureStateManager,
  useManualGesture,
  type GestureTouchEvent,
} from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusDot } from '../components/ui';
import { initialState, step, tick, type Output, type Point, type State } from '../gestures/recognizer';
import { useStore } from '../lib/store';
import { colors, font, radius, space } from '../theme';
import SettingsSheet from './SettingsSheet';

type Ripple = { id: number; x: number; y: number; anim: Animated.Value };

export default function TouchpadScreen() {
  const { state, conn, disconnect, setSettings } = useStore();
  const [showSettings, setShowSettings] = useState(false);
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  // One tap flips between portrait and landscape, and locks it there, so it
  // works even when the phone's auto-rotate is off.
  const rotate = () => setSettings({ ...state.settings, orientation: landscape ? 'portrait' : 'landscape' });
  const [ripples, setRipples] = useState<Ripple[]>([]);

  // Gesture state lives in refs: it changes on every touch event and must
  // not re-render the screen.
  const settingsRef = useRef(state.settings);
  settingsRef.current = state.settings;
  const touches = useRef(new Map<number, Point>());
  const rec = useRef<State>({ ...initialState });
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rippleId = useRef(0);

  const apply = (out: Output[]) => {
    for (const o of out) {
      switch (o.k) {
        case 'move':
          conn.moveBy(o.dx, o.dy);
          break;
        case 'scroll':
          conn.scrollBy(o.dx, o.dy);
          break;
        case 'click':
          conn.click(o.b);
          break;
        case 'dclick':
          conn.doubleClick('l');
          break;
        case 'button':
          conn.button('l', o.down);
          break;
      }
    }
  };

  const scheduleTapTimeout = () => {
    if (tapTimer.current) clearTimeout(tapTimer.current);
    tapTimer.current = null;
    const st = rec.current;
    if (st.mode !== 'tapPending') return;
    tapTimer.current = setTimeout(() => {
      tapTimer.current = null;
      const r = tick(rec.current, Date.now());
      rec.current = r.state;
      apply(r.out);
    }, Math.max(0, st.tapDeadline - Date.now()));
  };

  const run = (kind: 'down' | 'move' | 'up' | 'cancel') => {
    const r = step(rec.current, { kind, touches: [...touches.current.values()], now: Date.now() }, settingsRef.current);
    rec.current = r.state;
    apply(r.out);
  };

  const feed = (kind: 'down' | 'move' | 'up' | 'cancel', e: GestureTouchEvent) => {
    const map = touches.current;
    if (kind === 'cancel') {
      map.clear();
    } else if (kind === 'up') {
      // The lift event can carry movement since the last move event. Apply
      // it before removing the finger, or the end of a swipe is lost.
      let moved = false;
      for (const t of e.changedTouches) {
        const p = map.get(t.id);
        if (p && (p.x !== t.x || p.y !== t.y)) {
          map.set(t.id, { x: t.x, y: t.y });
          moved = true;
        }
      }
      if (moved) run('move');
      for (const t of e.changedTouches) map.delete(t.id);
    } else {
      for (const t of e.changedTouches) map.set(t.id, { x: t.x, y: t.y });
    }
    run(kind);
    scheduleTapTimeout();
  };

  const addRipple = (x: number, y: number) => {
    const id = ++rippleId.current;
    const anim = new Animated.Value(0);
    setRipples((rs) => [...rs.slice(-4), { id, x, y, anim }]);
    Animated.timing(anim, { toValue: 1, duration: 250, useNativeDriver: true }).start(() =>
      setRipples((rs) => rs.filter((r) => r.id !== id)),
    );
  };

  const gesture = useManualGesture({
    runOnJS: true,
    // Let the click buttons (RN Pressables) keep working while the pad is touched.
    cancelsJSResponder: false,
    onTouchesDown: (e) => {
      GestureStateManager.activate(e.handlerTag);
      for (const t of e.changedTouches) addRipple(t.x, t.y);
      feed('down', e);
    },
    onTouchesMove: (e) => feed('move', e),
    onTouchesUp: (e) => {
      feed('up', e);
      if (touches.current.size === 0) GestureStateManager.deactivate(e.handlerTag);
    },
    onTouchesCancel: (e) => feed('cancel', e),
  });

  // Reset when the connection drops, so a stale drag can't resume.
  useEffect(() => {
    if (state.status !== 'connected') {
      rec.current = { ...initialState };
      touches.current.clear();
    }
  }, [state.status]);

  // Rotating mid-gesture invalidates touch coordinates; end any drag cleanly.
  useEffect(() => {
    if (rec.current.mode === 'dragging') conn.button('l', false);
    rec.current = { ...initialState };
    touches.current.clear();
  }, [landscape, conn]);

  useEffect(
    () => () => {
      if (tapTimer.current) clearTimeout(tapTimer.current);
    },
    [],
  );

  const connected = state.status === 'connected';

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
      <View style={styles.topBar}>
        <StatusDot color={connected ? colors.success : colors.warning} />
        <Text style={styles.pcName} numberOfLines={1}>
          {state.pcName ?? 'PC'}
        </Text>
        <Text style={styles.latency}>{connected && state.latencyMs !== null ? `${state.latencyMs} ms` : ''}</Text>
        <IconButton
          label="⟲"
          big
          a11y={landscape ? 'Rotate to portrait' : 'Rotate to landscape'}
          onPress={rotate}
        />
        <IconButton label="⚙︎" a11y="Settings" onPress={() => setShowSettings(true)} />
        <IconButton label="✕" a11y="Disconnect" onPress={disconnect} />
      </View>

      <GestureDetector gesture={gesture}>
        <View style={styles.pad}>
          <DotGrid landscape={landscape} />
          {ripples.map((r) => (
            <Animated.View
              key={r.id}
              pointerEvents="none"
              style={[
                styles.ripple,
                {
                  left: r.x - 30,
                  top: r.y - 30,
                  opacity: r.anim.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] }),
                  transform: [{ scale: r.anim.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1.2] }) }],
                },
              ]}
            />
          ))}
          {!connected && (
            <View style={styles.overlay} pointerEvents="none">
              <Text style={styles.overlayText}>Reconnecting…</Text>
            </View>
          )}
        </View>
      </GestureDetector>

      {state.settings.showButtons && (
        <View style={[styles.buttons, landscape && styles.buttonsLandscape]}>
          <HoldButton label="LEFT" onChange={(down) => conn.button('l', down)} />
          <HoldButton label="RIGHT" onChange={(down) => conn.button('r', down)} />
        </View>
      )}

      <SettingsSheet visible={showSettings} onClose={() => setShowSettings(false)} />
    </SafeAreaView>
  );
}

function IconButton({ label, a11y, onPress, big }: { label: string; a11y: string; onPress: () => void; big?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [styles.iconButton, pressed && { backgroundColor: colors.surfacePressed }]}
    >
      <Text style={[styles.iconText, big && styles.iconTextBig]}>{label}</Text>
    </Pressable>
  );
}

/** Press-and-hold mouse button: down on press, up on release (allows drag). */
function HoldButton({ label, onChange }: { label: string; onChange: (down: boolean) => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label.toLowerCase()} mouse button`}
      onPressIn={() => onChange(true)}
      onPressOut={() => onChange(false)}
      style={({ pressed }) => [styles.holdButton, pressed && { backgroundColor: colors.surfacePressed }]}
    >
      <Text style={styles.holdText}>{label}</Text>
    </Pressable>
  );
}

/** Subtle dot grid so the pad reads as a surface. Fewer rows when wide. */
function DotGrid({ landscape }: { landscape: boolean }) {
  const rows = landscape ? 6 : 12;
  const cols = landscape ? 14 : 8;
  const dots = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      dots.push(
        <View
          key={`${r}-${c}`}
          style={[styles.gridDot, { top: `${((r + 0.5) * 100) / rows}%`, left: `${((c + 0.5) * 100) / cols}%` }]}
        />,
      );
    }
  }
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {dots}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    height: 44,
  },
  pcName: { color: colors.text, fontSize: font.sm, fontWeight: '600', flexShrink: 1 },
  latency: { color: colors.muted, fontSize: font.xs, flex: 1 },
  iconButton: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  iconText: { color: colors.muted, fontSize: font.lg },
  // Some arrow glyphs render small in the system font.
  iconTextBig: { fontSize: font.xl },
  pad: {
    flex: 1,
    marginHorizontal: space.sm,
    borderRadius: radius,
    backgroundColor: colors.pad,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  gridDot: { position: 'absolute', width: 2, height: 2, borderRadius: 1, backgroundColor: colors.border },
  ripple: {
    position: 'absolute',
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.accent,
  },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlayText: { color: colors.warning, fontSize: font.md, fontWeight: '600' },
  buttons: { flexDirection: 'row', gap: space.sm, padding: space.sm, height: 84 },
  // Landscape has little height: keep the buttons slim so the pad stays big.
  buttonsLandscape: { height: 60 },
  holdButton: {
    flex: 1,
    borderRadius: radius,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  holdText: { color: colors.muted, fontSize: font.sm, fontWeight: '600', letterSpacing: 1 },
});
