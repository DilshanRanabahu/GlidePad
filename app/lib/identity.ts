// The phone's long-term key pair, kept in the Android Keystore-backed
// SecureStore (security-audit.md L5). Its public half is what the PC
// remembers when the phone is paired.
import { getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import nacl from 'tweetnacl';
import { b64decode, b64encode, keyPairFromSecret, newKeyPair, type KeyPair } from './crypto';

// tweetnacl needs a CSPRNG; React Native has none built in.
nacl.setPRNG((x, n) => {
  x.set(getRandomBytes(n));
});

const KEY = 'pt.deviceKey.v1';
let cached: Promise<KeyPair> | null = null;

export function deviceKeyPair(): Promise<KeyPair> {
  cached ??= (async () => {
    const stored = await SecureStore.getItemAsync(KEY);
    if (stored) {
      try {
        return keyPairFromSecret(b64decode(stored));
      } catch {
        // corrupt: fall through and make a new one (the phone must re-pair)
      }
    }
    const kp = newKeyPair();
    await SecureStore.setItemAsync(KEY, b64encode(kp.secretKey));
    return kp;
  })();
  return cached;
}

/** A fresh one-off key pair for a single handshake. */
export function ephemeralKeyPair(): KeyPair {
  return newKeyPair();
}
