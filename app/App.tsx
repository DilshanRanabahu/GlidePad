import { StatusBar } from 'expo-status-bar';
import { StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useOrientationSetting } from './lib/orientation';
import { StoreProvider, useStore } from './lib/store';
import ConnectScreen from './screens/ConnectScreen';
import TouchpadScreen from './screens/TouchpadScreen';
import { colors } from './theme';

function Router() {
  const { state } = useStore();
  useOrientationSetting(state.settings.orientation);
  if (!state.loaded) return <View style={styles.fill} />;
  // Stay on the pad while reconnecting, so a WiFi hiccup doesn't throw the
  // user back to the connect screen.
  const onPad = state.status === 'connected' || state.status === 'reconnecting';
  return onPad ? <TouchpadScreen /> : <ConnectScreen />;
}

export default function App() {
  return (
    <GestureHandlerRootView style={styles.fill}>
      <SafeAreaProvider>
        <StoreProvider>
          <StatusBar style="light" />
          <Router />
        </StoreProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.bg },
});
