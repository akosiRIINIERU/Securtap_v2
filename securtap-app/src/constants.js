// Everything here can be changed from environment variables (a .env file for
// local work, or eas.json "env" for builds) without touching code.
// Expo only exposes variables that start with EXPO_PUBLIC_.
//
// IMPORTANT: always write `process.env.EXPO_PUBLIC_NAME` in full. Expo copies the
// values into the app when it is built only for that exact form. Reading through a
// shortcut (e.g. `const env = process.env; env.EXPO_PUBLIC_NAME`) works in Expo Go
// but is empty in a built APK.

function toInt(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const APP_NAME = process.env.EXPO_PUBLIC_APP_NAME || 'SecurTap';

// Base URL of the Django API on Render. Falls back to the live server so a build can
// never ship without one.
export const API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_URL || 'https://securtap-api.onrender.com'
).replace(/\/+$/, '');

// Free Render servers can take about a minute to wake up.
export const REQUEST_TIMEOUT_MS = toInt(process.env.EXPO_PUBLIC_REQUEST_TIMEOUT_MS, 65000);

// How often open screens ask the server whether their data changed
// (replaces Supabase realtime). Lower = fresher, but more requests.
export const CHANGE_POLL_INTERVAL_MS = toInt(process.env.EXPO_PUBLIC_REFRESH_INTERVAL_MS, 5000);

// How often the Dashboard and Lock tab re-check live lock status while they
// are on screen. Each check uses Tuya API calls, which have a monthly quota on
// Tuya's free plan: raise this if you get close to the limit. (The server also
// shares one Tuya read between all phones for TUYA_STATUS_CACHE_SECONDS.)
export const LOCK_POLL_INTERVAL_MS = toInt(process.env.EXPO_PUBLIC_LOCK_POLL_INTERVAL_MS, 30000);

// While a lock shows "Unlocked", check this often so "Locked" appears soon after it relocks.
export const LOCK_FAST_POLL_MS = toInt(process.env.EXPO_PUBLIC_LOCK_FAST_POLL_MS, 5000);

function durationLabel(hours) {
  if (hours % 24 === 0) {
    const days = hours / 24;
    return days === 1 ? '24 hours' : `${days} days`;
  }
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

// Comma-separated hours, e.g. "1,24,168,720".
export const PIN_DURATIONS = (process.env.EXPO_PUBLIC_PIN_DURATION_HOURS || '1,24,168,720')
  .split(',')
  .map((h) => parseInt(h.trim(), 10))
  .filter((h) => Number.isFinite(h) && h > 0)
  .map((hours) => ({ label: durationLabel(hours), hours }));

export const DEFAULT_PIN_HOURS = PIN_DURATIONS.some((d) => d.hours === 24)
  ? 24
  : PIN_DURATIONS[0]?.hours || 24;

// Contact details shown in Settings > Contact Us and on the About Us page.
export const SUPPORT_PHONE = process.env.EXPO_PUBLIC_SUPPORT_PHONE || '09971681197';
export const SUPPORT_EMAIL = process.env.EXPO_PUBLIC_SUPPORT_EMAIL || 'securtap.capstone@gmail.com';

// SecurTap is run for this organization only: one shared workspace for all admin accounts.
export const ORGANIZATION_NAME = process.env.EXPO_PUBLIC_ORGANIZATION_NAME || 'Mesa Verde';
