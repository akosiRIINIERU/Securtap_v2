import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';

import { invokeTuyaLock } from './tuya';
import { isAppInBackground } from './api';
import { LOCK_POLL_INTERVAL_MS } from '../constants';

// While a lock shows "Unlocked", check this often so "Locked" appears soon after the
// lock relocks (instead of waiting for the normal interval).
const FAST_POLL_MS = 2000;

// Checks every lock's live status with Tuya while this screen is on screen and the app
// is open: every LOCK_POLL_INTERVAL_MS normally, every 2 s while a lock is unlocked.
// The server saves any change and also looks for new door events, so other screens
// update through the normal change check.
//
// Every check uses Tuya API calls (monthly quota on Tuya's free plan), which is why it
// never runs in the background.
export function useLiveLockStatus(locks, onResult) {
  const locksRef = useRef(locks);
  const onResultRef = useRef(onResult);

  useEffect(() => {
    locksRef.current = locks;
  }, [locks]);

  useEffect(() => {
    onResultRef.current = onResult;
  }, [onResult]);

  useFocusEffect(
    useCallback(() => {
      let stopped = false;
      let running = false;
      let timer = null;
      let anyUnlocked = false;

      const schedule = (ms) => {
        if (stopped) return;
        clearTimeout(timer);
        timer = setTimeout(check, ms);
      };

      async function check() {
        if (stopped) return;
        // Read live: in a built APK the first screen opens before Android reports "active".
        if (running || isAppInBackground()) {
          schedule(LOCK_POLL_INTERVAL_MS);
          return;
        }
        running = true;
        anyUnlocked = false;
        try {
          for (const lock of locksRef.current || []) {
            if (stopped) break;
            const deviceId = lock.device_id || lock.tuya_device_id;
            if (!deviceId) continue;
            try {
              const result = await invokeTuyaLock({ action: 'status', deviceId });
              if (stopped) break;
              if (result?.lock?.status === 'unlocked') anyUnlocked = true;
              onResultRef.current?.(lock.id, result);
            } catch (error) {
              console.warn('Live lock status check failed:', lock.id, error?.message);
            }
          }
        } finally {
          running = false;
          schedule(anyUnlocked ? FAST_POLL_MS : LOCK_POLL_INTERVAL_MS);
        }
      }

      schedule(500);
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') schedule(0);
      });

      return () => {
        stopped = true;
        clearTimeout(timer);
        sub.remove();
      };
    }, [])
  );
}
