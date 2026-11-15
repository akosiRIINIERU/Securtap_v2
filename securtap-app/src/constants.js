// Everything here can be changed from environment variables (a .env file for
// local work, or `eas secret` / eas.json "env" for builds) without touching code.
// Expo only exposes variables that start with EXPO_PUBLIC_.
const env = process.env;

function toInt(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const APP_NAME = env.EXPO_PUBLIC_APP_NAME || 'SecurTap';

// Base URL of the Django API on Render, e.g. https://securtap-api.onrender.com
export const API_BASE_URL = (env.EXPO_PUBLIC_API_URL || '').replace(/\/+$/, '');

// Free Render servers can take about a minute to wake up.
export const REQUEST_TIMEOUT_MS = toInt(env.EXPO_PUBLIC_REQUEST_TIMEOUT_MS, 65000);

// How often open screens ask the server whether their data changed
// (replaces Supabase realtime). Lower = fresher, but more requests.
export const CHANGE_POLL_INTERVAL_MS = toInt(env.EXPO_PUBLIC_REFRESH_INTERVAL_MS, 5000);

// How often the Dashboard and Lock tab re-check live lock status while they
// are on screen. Each check uses Tuya API calls, which have a monthly quota on
// Tuya's free plan: raise this if you get close to the limit.
export const LOCK_POLL_INTERVAL_MS = toInt(env.EXPO_PUBLIC_LOCK_POLL_INTERVAL_MS, 5000);

function durationLabel(hours) {
  if (hours % 24 === 0) {
    const days = hours / 24;
    return days === 1 ? '24 hours' : `${days} days`;
  }
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

// Comma-separated hours, e.g. "1,24,168,720".
export const PIN_DURATIONS = (env.EXPO_PUBLIC_PIN_DURATION_HOURS || '1,24,168,720')
  .split(',')
  .map((h) => parseInt(h.trim(), 10))
  .filter((h) => Number.isFinite(h) && h > 0)
  .map((hours) => ({ label: durationLabel(hours), hours }));

export const DEFAULT_PIN_HOURS = PIN_DURATIONS.some((d) => d.hours === 24)
  ? 24
  : PIN_DURATIONS[0]?.hours || 24;

// Contact details shown in Settings > Contact Us and on the About Us page.
export const SUPPORT_PHONE = env.EXPO_PUBLIC_SUPPORT_PHONE || '099716891197';
export const SUPPORT_EMAIL = env.EXPO_PUBLIC_SUPPORT_EMAIL || 'securtap.capstone@gmail.com';
