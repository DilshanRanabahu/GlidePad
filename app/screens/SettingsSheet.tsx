// Settings bottom sheet (design.md §8, Phase 1 subset).
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '../components/ui';
import { DEFAULT_SETTINGS, ORIENTATIONS, RANGES, type OrientationSetting, type Settings } from '../lib/settings';
import { useStore } from '../lib/store';
import { colors, font, radius, space } from '../theme';

const ORIENTATION_LABELS: Record<OrientationSetting, string> = {
  auto: 'Auto',
  portrait: 'Portrait',
  landscape: 'Landscape',
};

type NumKey = keyof typeof RANGES;
type BoolKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

export default function SettingsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { state, setSettings } = useStore();
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const s = state.settings;
  const set = (patch: Partial<Settings>) => setSettings({ ...s, ...patch });

  const stepper = (key: NumKey, label: string) => {
    const [min, max, inc] = RANGES[key];
    const change = (dir: 1 | -1) => {
      const v = Math.round((s[key] + dir * inc) * 10) / 10;
      set({ [key]: Math.min(max, Math.max(min, v)) });
    };
    return (
      <View style={styles.row} key={key}>
        <Text style={styles.label}>{label}</Text>
        <View style={styles.stepper}>
          <StepButton label="−" onPress={() => change(-1)} disabled={s[key] <= min} />
          <Text style={styles.value}>{s[key].toFixed(1)}</Text>
          <StepButton label="+" onPress={() => change(1)} disabled={s[key] >= max} />
        </View>
      </View>
    );
  };

  const toggle = (key: BoolKey, label: string, hint?: string) => (
    <View style={styles.row} key={key}>
      <View style={{ flex: 1 }}>
        <Text style={styles.label}>{label}</Text>
        {hint && <Text style={styles.hint}>{hint}</Text>}
      </View>
      <Switch
        value={s[key]}
        onValueChange={(v) => set({ [key]: v })}
        trackColor={{ true: colors.accent, false: colors.border }}
        thumbColor={colors.text}
      />
    </View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      supportedOrientations={['portrait', 'landscape']}
    >
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close settings" />
      <SafeAreaView edges={['bottom']} style={[styles.sheet, landscape && styles.sheetLandscape]}>
        <View style={styles.handle} />
        <Text style={styles.title}>Settings</Text>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingBottom: space.md }}>
          <Text style={styles.section}>Pointer</Text>
          {stepper('sensitivity', 'Sensitivity')}
          {stepper('acceleration', 'Acceleration')}
          {toggle('fastTap', 'Fast tap', 'Click instantly on tap. Disables tap-and-drag.')}

          <Text style={styles.section}>Scrolling</Text>
          {stepper('scrollSpeed', 'Scroll speed')}
          {toggle('naturalScroll', 'Natural scrolling', 'Content follows your fingers.')}

          <Text style={styles.section}>Layout</Text>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>Orientation</Text>
              <Text style={styles.hint}>Landscape gives a wider pad, like a laptop.</Text>
            </View>
          </View>
          <View style={styles.segment} accessibilityRole="radiogroup">
            {ORIENTATIONS.map((o) => {
              const active = s.orientation === o;
              return (
                <Pressable
                  key={o}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  onPress={() => set({ orientation: o })}
                  style={[styles.segmentItem, active && styles.segmentActive]}
                >
                  <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{ORIENTATION_LABELS[o]}</Text>
                </Pressable>
              );
            })}
          </View>
          {toggle('showButtons', 'Click buttons', 'Show LEFT / RIGHT buttons under the pad.')}

          <Button
            label="Reset to defaults"
            variant="ghost"
            onPress={() => setSettings(DEFAULT_SETTINGS)}
            style={{ marginTop: space.md }}
          />
        </ScrollView>
        <Button label="Done" onPress={onClose} />
      </SafeAreaView>
    </Modal>
  );
}

function StepButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      style={({ pressed }) => [
        styles.stepButton,
        { opacity: disabled ? 0.35 : 1 },
        pressed && { backgroundColor: colors.surfacePressed },
      ]}
    >
      <Text style={styles.stepText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: colors.overlay },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius * 1.5,
    borderTopRightRadius: radius * 1.5,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    maxHeight: '80%',
  },
  // Little height, lots of width: use almost all the height, cap the width.
  sheetLandscape: { maxHeight: '94%', width: '100%', maxWidth: 640, alignSelf: 'center' },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
    marginVertical: space.sm,
  },
  title: { color: colors.text, fontSize: font.lg, fontWeight: '700', marginBottom: space.sm },
  section: {
    color: colors.muted,
    fontSize: font.xs,
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginTop: space.lg,
    marginBottom: space.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 52,
    gap: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  label: { color: colors.text, fontSize: font.md },
  hint: { color: colors.muted, fontSize: font.xs, marginTop: 2 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  value: { color: colors.text, fontSize: font.md, minWidth: 36, textAlign: 'center', fontVariant: ['tabular-nums'] },
  stepButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: { color: colors.text, fontSize: font.lg },
  segment: {
    flexDirection: 'row',
    backgroundColor: colors.bg,
    borderRadius: radius,
    padding: space.xs,
    gap: space.xs,
    marginVertical: space.sm,
  },
  segmentItem: {
    flex: 1,
    minHeight: 40,
    borderRadius: radius - 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentActive: { backgroundColor: colors.accent },
  segmentText: { color: colors.muted, fontSize: font.sm, fontWeight: '600' },
  segmentTextActive: { color: colors.text },
});
