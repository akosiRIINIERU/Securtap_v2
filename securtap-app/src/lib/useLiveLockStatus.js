import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';

import { invokeTuyaLock } from './tuya';
import { LOCK_POLL_INTERVAL_MS } from '../constants';

// Checks every lock's live status with Tuya every LOCK_POLL_INTERVAL_MS,
// only while this screen is on screen and the app is open. The server saves
// any change and also looks for new door events, so other screens update
// through the normal change check.
//
// Every check uses Tuya API calls (monthly quota on Tuya's free plan), which
// is why it never runs in the background.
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

      const check = async () => {
        if (running || stopped || AppState.currentState !== 'active') return;
        running = true;
        try {
          for (const lock of locksRef.current || []) {
            if (stopped) break;
            const deviceId = lock.device_id || lock.tuya_device_id;
            if (!deviceId) continue;
            try {
              const result = await invokeTuyaLock({ action: 'status', deviceId });
              if (!stopped) onResultRef.current?.(lock.id, result);
            } catch (error) {
              console.warn('Live lock status check failed:', lock.id, error?.message);
            }
          }
        } finally {
          running = false;
        }
      };

      const first = setTimeout(check, 1000);
      const timer = setInterval(check, LOCK_POLL_INTERVAL_MS);
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') check();
      });

      return () => {
        stopped = true;
        clearTimeout(first);
        clearInterval(timer);
        sub.remove();
      };
    }, [])
  );
}
