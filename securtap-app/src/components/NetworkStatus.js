import React, { useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import { APP_NAME } from '../constants';
import { useTheme } from '../context/ThemeContext';

// true = online, false = offline, null = not known yet.
// `isInternetReachable` starts as null while NetInfo is still checking, so a
// null value is treated as "unknown" rather than offline (avoids a false alarm
// for a split second every time the app opens).
function toStatus(state) {
  if (state.isConnected === false) return false;
  if (state.isInternetReachable === false) return false;
  if (state.isConnected === true && state.isInternetReachable === true) return true;
  return null;
}

// Warns when there is no internet, including when the app is opened offline:
// - a popup once each time the connection is lost (or is missing at launch)
// - a banner under the status bar that stays until the connection is back
// - a "Connection Restored" popup, only if the user was warned first
export default function NetworkStatus() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [offline, setOffline] = useState(false);
  const [checking, setChecking] = useState(false);
  const warned = useRef(false);

  useEffect(() => {
    const handle = (state) => {
      const status = toStatus(state);
      if (status === null) return; // still checking

      if (status === false) {
        setOffline(true);
        if (!warned.current) {
          warned.current = true;
          Alert.alert(
            'No Internet Connection',
            `${APP_NAME} needs the internet to load your properties, locks and guests. ` +
              'Please turn on Wi-Fi or mobile data.'
          );
        }
        return;
      }

      setOffline(false);
      if (warned.current) {
        warned.current = false;
        Alert.alert('Connection Restored', 'You are back online.');
      }
    };

    // The listener also fires right away with the current state, which covers
    // opening the app while already offline.
    const unsubscribe = NetInfo.addEventListener(handle);
    return () => unsubscribe();
  }, []);

  const retry = async () => {
    setChecking(true);
    try {
      await NetInfo.refresh(); // result arrives through the listener above
    } finally {
      setChecking(false);
    }
  };

  if (!offline) return null;

  return (
    <View
      style={[styles.banner, { paddingTop: insets.top + 8, backgroundColor: colors.danger }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <Ionicons name="cloud-offline-outline" size={18} color="#fff" />
      <Text style={styles.text} numberOfLines={2}>
        No internet connection · data can't load
      </Text>
      <TouchableOpacity
        onPress={retry}
        disabled={checking}
        style={styles.retry}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        accessibilityRole="button"
        accessibilityLabel="Check connection again"
      >
        <Text style={styles.retryText}>{checking ? 'Checking…' : 'Retry'}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 10,
    zIndex: 9999,
    elevation: 9999,
  },
  text: {
    flex: 1,
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  retry: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.22)',
  },
  retryText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '800',
  },
});
