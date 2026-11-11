// Everything here can be changed from environment variables (a .env file for
// local work, or `eas secret` / eas.json "env" for builds) without touching code.
// Expo only exposes variables that start with EXPO_PUBLIC_.
const env = process.env;

function toInt(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const APP_NAME = env.EXPO_PUBLIC_APP_NAME || 'Random Client';

// Base URL of the Django API on Render, e.g. https://securtap-api.onrender.com
export const API_BASE_URL = (env.EXPO_PUBLIC_API_URL || '').replace(/\/+$/, '');

// Free Render servers can take about a minute to wake up.
export const REQUEST_TIMEOUT_MS = toInt(env.EXPO_PUBLIC_REQUEST_TIMEOUT_MS, 65000);

// How often the lock screen re-checks lock status.
export const LOCK_POLL_INTERVAL_MS = toInt(env.EXPO_PUBLIC_LOCK_POLL_INTERVAL_MS, 8000);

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

// Configure these redirect URLs in Supabase Authentication > URL Configuration.
const SCHEME = env.EXPO_PUBLIC_APP_SCHEME || 'securtapp';
export const AUTH_CONFIRM_URL = `${SCHEME}://auth/callback`;
export const AUTH_RESET_URL = `${SCHEME}://auth/reset-password`;
