// Connect screen (design.md §3.1): reconnect to the last PC or scan a QR.
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card } from '../components/ui';
import { b64decode, fingerprint } from '../lib/crypto';
import { parsePairingUrl } from '../lib/pairing';
import { useStore } from '../lib/store';
import { colors, font, radius, space } from '../theme';

export default function ConnectScreen() {
  const { state, connect, clearError } = useStore();
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const connecting = state.status === 'connecting';

  if (scanning) {
    return (
      <Scanner
        onCancel={() => setScanning(false)}
        onScanned={(text) => {
          const r = parsePairingUrl(text);
          setScanning(false);
          if (!r.ok) {
            setScanError(r.error);
            return;
          }
          setScanError(null);
          connect(r.pc);
        }}
      />
    );
  }

  const pairing = !!state.target?.code && (connecting || state.status === 'waiting');
  if (pairing && state.target) {
    return <PairingWait pcName={state.target.name} pcKey={state.target.pcKey} waiting={state.status === 'waiting'} />;
  }

  const error = scanError ?? state.error;

  return (
    <SafeAreaView style={styles.screen}>
      {/* Scrolls so everything stays reachable in landscape. */}
      <ScrollView contentContainerStyle={styles.scroll}>
      <View style={styles.header}>
        <Image source={LOGO} style={styles.logoImage} accessibilityLabel="GlidePad logo" />
        <Text style={styles.title}>GlidePad</Text>
        <Text style={styles.subtitle}>Use your phone as a touchpad for your PC.</Text>
      </View>

      <View style={styles.body}>
        {state.lastPc && (
          <Card>
            <Text style={styles.label}>Last PC</Text>
            <Text style={styles.pcName} numberOfLines={1}>
              {state.lastPc.name}
            </Text>
            <Text style={styles.muted}>
              {state.lastPc.host}:{state.lastPc.port} · key {pcFingerprint(state.lastPc.pcKey)}
            </Text>
            <Button
              label={connecting ? 'Connecting…' : 'Reconnect'}
              busy={connecting}
              onPress={() => {
                setScanError(null);
                if (state.lastPc) connect(state.lastPc);
              }}
              style={{ marginTop: space.md }}
            />
          </Card>
        )}

        {error && (
          <View style={styles.error}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        <Button
          label="📷  Scan QR code"
          variant={state.lastPc ? 'secondary' : 'primary'}
          disabled={connecting}
          onPress={() => {
            setScanError(null);
            clearError();
            setScanning(true);
          }}
        />
        <Text style={styles.hint}>
          On your PC, run the GlidePad app. It shows a QR code. Both devices must be on the same WiFi.
        </Text>
      </View>
      </ScrollView>
    </SafeAreaView>
  );
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const LOGO = require('../assets/logo.png');

function pcFingerprint(pcKey: string): string {
  try {
    return fingerprint(b64decode(pcKey));
  } catch {
    return '?';
  }
}

/** Shown while pairing: the user approves on the PC and compares the key. */
function PairingWait({ pcName, pcKey, waiting }: { pcName: string; pcKey: string; waiting: boolean }) {
  const { disconnect } = useStore();
  return (
    <SafeAreaView style={[styles.screen, styles.center]}>
      <ScrollView contentContainerStyle={[styles.scroll, styles.center]}>
        <Text style={styles.logo}>{waiting ? '🖥️' : '🔐'}</Text>
        <Text style={styles.title}>{waiting ? 'Approve on your PC' : 'Pairing…'}</Text>
        <Text style={[styles.subtitle, { marginBottom: space.lg }]}>
          {waiting
            ? `On "${pcName}", type y and press Enter to let this phone control it.`
            : `Setting up a secure connection to "${pcName}".`}
        </Text>
        <Card>
          <Text style={styles.label}>PC key</Text>
          <Text style={styles.fingerprint}>{pcFingerprint(pcKey)}</Text>
          <Text style={styles.muted}>This should match "PC key" in the PC app window.</Text>
        </Card>
        <Button label="Cancel" variant="ghost" onPress={disconnect} style={{ marginTop: space.md }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function Scanner({ onScanned, onCancel }: { onScanned: (text: string) => void; onCancel: () => void }) {
  const [permission, requestPermission] = useCameraPermissions();
  const done = useRef(false);

  if (!permission) return <View style={styles.screen} />;

  if (!permission.granted) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <Text style={styles.title}>Camera access</Text>
        <Text style={[styles.subtitle, { marginBottom: space.lg }]}>
          The camera is used only to scan the QR code shown by the PC app.
        </Text>
        <Button label="Allow camera" onPress={requestPermission} />
        <Button label="Cancel" variant="ghost" onPress={onCancel} style={{ marginTop: space.sm }} />
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.scanner}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={(r) => {
          // The callback fires repeatedly while the code is in view.
          if (done.current) return;
          done.current = true;
          onScanned(r.data);
        }}
      />
      <SafeAreaView style={styles.scanOverlay}>
        <Text style={styles.scanTitle}>Point at the QR code on your PC</Text>
        <View style={styles.frame} />
        <Button label="Cancel" variant="secondary" onPress={onCancel} />
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, padding: space.lg },
  scroll: { flexGrow: 1, width: '100%', maxWidth: 560, alignSelf: 'center', paddingBottom: space.lg },
  center: { justifyContent: 'center' },
  header: { alignItems: 'center', marginTop: space.xl, marginBottom: space.xl },
  logo: { fontSize: 40, marginBottom: space.md },
  logoImage: { width: 112, height: 112, borderRadius: radius * 1.5, marginBottom: space.md },
  title: { color: colors.text, fontSize: font.xl, fontWeight: '700', textAlign: 'center' },
  subtitle: { color: colors.muted, fontSize: font.sm, textAlign: 'center', marginTop: space.sm },
  body: { gap: space.md },
  label: { color: colors.muted, fontSize: font.xs, textTransform: 'uppercase', letterSpacing: 1 },
  pcName: { color: colors.text, fontSize: font.lg, fontWeight: '600', marginTop: space.xs },
  muted: { color: colors.muted, fontSize: font.sm },
  fingerprint: {
    color: colors.text,
    fontSize: font.xl,
    fontWeight: '700',
    letterSpacing: 2,
    fontVariant: ['tabular-nums'],
    marginVertical: space.sm,
  },
  hint: { color: colors.muted, fontSize: font.xs, textAlign: 'center', lineHeight: 18, marginTop: space.sm },
  error: {
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.danger,
    padding: space.md,
  },
  errorText: { color: colors.danger, fontSize: font.sm, lineHeight: 20 },
  scanner: { flex: 1, backgroundColor: colors.black },
  scanOverlay: { flex: 1, justifyContent: 'space-between', alignItems: 'center', padding: space.lg },
  scanTitle: {
    color: colors.text,
    fontSize: font.md,
    fontWeight: '600',
    marginTop: space.lg,
    textShadowColor: colors.black,
    textShadowRadius: 6,
  },
  frame: {
    width: 240,
    height: 240,
    borderRadius: radius * 1.5,
    borderWidth: 3,
    borderColor: colors.accent,
  },
});
