import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as LocalAuthentication from 'expo-local-authentication';
import { useTheme } from '../context/ThemeContext';
import { APP_NAME } from '../constants';
import { LogoMark } from './BrandLogo';

export const APP_LOCK_KEY = '@securtap_biometricLogin';
const RELOCK_AFTER_MS = 30 * 1000; // ask again after 30 s in the background

// Settings > App Lock: when on, SecurTap asks for the phone's fingerprint / face
// (or screen PIN) when it opens and when it comes back from the background.
export default function AppLock({ children }) {
  const { colors } = useTheme();
  const [locked, setLocked] = useState(null); // null = checking
  const [busy, setBusy] = useState(false);
  const backgroundAt = useRef(null);

  const enabled = useCallback(async () => {
    try {
      if ((await AsyncStorage.getItem(APP_LOCK_KEY)) !== 'true') return false;
      // If biometrics were removed from the phone, do not lock the owner out.
      return (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
    } catch {
      return false;
    }
  }, []);

  const unlock = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: `Unlock ${APP_NAME}`,
        cancelLabel: 'Cancel',
        disableDeviceFallback: false, // allow the phone's screen PIN as a backup
      });
      if (result.success) setLocked(false);
    } finally {
      setBusy(false);
    }
  }, [busy]);

  useEffect(() => {
    (async () => {
      const on = await enabled();
      setLocked(on);
    })();
  }, [enabled]);

  // Ask as soon as the lock screen appears.
  useEffect(() => {
    if (locked) unlock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', async (state) => {
      if (state === 'background') {
        backgroundAt.current = Date.now();
      } else if (state === 'active' && backgroundAt.current) {
        const away = Date.now() - backgroundAt.current;
        backgroundAt.current = null;
        if (away > RELOCK_AFTER_MS && (await enabled())) setLocked(true);
      }
    });
    return () => sub.remove();
  }, [enabled]);

  if (locked === null) return <View style={{ flex: 1, backgroundColor: colors.background }} />;
  if (!locked) return children;

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <View style={[styles.badge, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <LogoMark size={56} />
      </View>
      <Text style={[styles.title, { color: colors.text }]}>{APP_NAME} is locked</Text>
      <Text style={[styles.text, { color: colors.secondaryText }]}>
        Use your fingerprint, face or phone PIN to continue.
      </Text>
      <TouchableOpacity
        style={[styles.button, { backgroundColor: colors.primary }]}
        onPress={unlock}
        disabled={busy}
        accessibilityRole="button"
      >
        <Ionicons name="finger-print" size={20} color={colors.onPrimary} />
        <Text style={[styles.buttonText, { color: colors.onPrimary }]}>Unlock</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  badge: {
    width: 88, height: 88, borderRadius: 28, borderWidth: 1,
    alignItems: 'center', justifyContent: 'center', marginBottom: 22,
  },
  title: { fontSize: 22, fontWeight: '800' },
  text: { fontSize: 15, textAlign: 'center', marginTop: 8, lineHeight: 21 },
  button: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 28,
    paddingHorizontal: 28, height: 52, borderRadius: 14,
  },
  buttonText: { fontSize: 16, fontWeight: '800' },
});
