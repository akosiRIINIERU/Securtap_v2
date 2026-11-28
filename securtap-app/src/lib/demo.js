// TEMPORARY DEMO for a client screenshot: a low-battery alert. Nothing is sent to the
// server and no data changes; it only shows a phone notification and a "Battery low"
// entry in the Dashboard's Recent Activities until the app restarts.
// To remove: set DEMO_ENABLED to false (or delete this file and its two uses in
// SettingsScreen.js and DashboardScreen.js).
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';

export const DEMO_ENABLED = true;

const listeners = new Set();
let lowBattery = null; // { lockName, level, at }

export function getDemoLowBattery() {
  return lowBattery;
}

export function onDemoChange(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

// Same wording as the real alert the server sends (locks/events.py).
export async function triggerLowBatteryDemo({ lockName = 'Front door', level = 15, delaySeconds = 5 } = {}) {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Lock activity',
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') {
    ({ status } = await Notifications.requestPermissionsAsync());
  }
  if (status !== 'granted') {
    throw new Error('Notifications are turned off for this app. Allow them in the phone settings, then try again.');
  }

  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'Battery low',
      body: `${lockName} battery is at ${level}%. Replace the batteries soon.`,
      sound: true,
      data: { type: 'low_battery', demo: true },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: Math.max(1, delaySeconds),
      channelId: 'default',
    },
  });

  lowBattery = { lockName, level, at: new Date(Date.now() + delaySeconds * 1000).toISOString() };
  listeners.forEach((cb) => {
    try {
      cb(lowBattery);
    } catch {
      // ignore
    }
  });
}

// The Dashboard activity row for the demo (shown at the top of Recent Activities).
export function demoActivity() {
  if (!lowBattery) return null;
  return {
    id: 'demo-low-battery',
    activity_type: 'low_battery',
    title: 'Battery low',
    description: `${lowBattery.lockName} battery is at ${lowBattery.level}%.`,
    status: `${lowBattery.level}%`,
    created_at: lowBattery.at,
  };
}
