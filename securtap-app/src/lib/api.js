// Client for the SecurTap Django API on Render.
//
// It keeps the small part of the supabase-js interface the screens used, so
// screen code reads the same:
//   api.auth.signInWithPassword / signUp / verifyOtp / resend / getSession /
//     getUser / updateUser / resetPasswordForEmail / signOut / onAuthStateChange
//   api.from('table').select().eq().order().limit().single() / insert / update / upsert / delete
//   api.channel(name).on('postgres_changes', { table }, cb).subscribe()
//     -> polls /api/data/changes/ and calls cb when that table changes
// Every call resolves to { data, error } like supabase-js.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { AppState } from 'react-native';
import { API_BASE_URL, REQUEST_TIMEOUT_MS, CHANGE_POLL_INTERVAL_MS } from '../constants';

const SESSION_KEY = '@securtap_session'; // old, unencrypted location (read once to migrate)
const SECURE_SESSION_KEY = 'securtap_session';
const REFRESH_MARGIN_SECONDS = 60;

export class ApiError extends Error {
  constructor(message, { code = null, status = null, retryAfter = null, attemptsLeft = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter; // seconds to wait (sign-in lock)
    this.attemptsLeft = attemptsLeft; // wrong passwords left before the sign-in lock
  }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function request(path, { method = 'GET', body, token } = {}) {
  if (!API_BASE_URL) {
    throw new ApiError(
      'EXPO_PUBLIC_API_URL is not set. Add it to your .env file and restart Expo with: npx expo start -c',
      { code: 'config' }
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;

  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new ApiError(
        'The server took too long to answer. It may be waking up. Try again in a minute.',
        { code: 'timeout' }
      );
    }
    throw new ApiError('Could not reach the SecurTap server. Check your internet connection.', {
      code: 'network',
    });
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Not JSON (for example an HTML error page while the server starts).
  }

  if (!response.ok) {
    throw new ApiError(data?.error || `Request failed (HTTP ${response.status}).`, {
      code: data?.code || null,
      status: response.status,
      retryAfter: Number.isFinite(data?.retry_after) ? data.retry_after : null,
      attemptsLeft: Number.isFinite(data?.attempts_left) ? data.attempts_left : null,
    });
  }

  return data;
}

// ---------------------------------------------------------------------------
// Session storage and refresh
// ---------------------------------------------------------------------------

let session = null;
let sessionLoaded = null;
let refreshing = null;
const listeners = new Set();

// The session (sign-in tokens) lives in the phone's encrypted keystore (expo-secure-store),
// not in plain AsyncStorage, so a backup or a rooted phone cannot simply copy it.
// Sessions saved by older versions in AsyncStorage are moved over once, then deleted.
async function readStoredSession() {
  const secure = await SecureStore.getItemAsync(SECURE_SESSION_KEY);
  if (secure) return secure;
  const legacy = await AsyncStorage.getItem(SESSION_KEY);
  if (legacy) {
    await SecureStore.setItemAsync(SECURE_SESSION_KEY, legacy);
    await AsyncStorage.removeItem(SESSION_KEY);
  }
  return legacy;
}

function loadSession() {
  if (!sessionLoaded) {
    sessionLoaded = readStoredSession()
      .then((raw) => {
        session = raw ? JSON.parse(raw) : null;
      })
      .catch(() => {
        session = null;
      });
  }
  return sessionLoaded;
}

async function saveSession(next, event) {
  session = next;
  try {
    if (next) {
      await SecureStore.setItemAsync(SECURE_SESSION_KEY, JSON.stringify(next));
    } else {
      await SecureStore.deleteItemAsync(SECURE_SESSION_KEY);
      await SecureStore.deleteItemAsync('securtap_offline_pins'); // the phone copy of offline PINs
      await AsyncStorage.removeItem(SESSION_KEY);
    }
  } catch (error) {
    console.warn('Saving session failed:', error?.message);
  }
  if (event) {
    listeners.forEach((cb) => {
      try {
        cb(event, next);
      } catch (error) {
        console.error('Auth listener error:', error);
      }
    });
  }
}

async function refreshSession() {
  if (!session?.refresh_token) {
    return null;
  }
  if (!refreshing) {
    const refreshToken = session.refresh_token;
    refreshing = request('/api/auth/refresh/', {
      method: 'POST',
      body: { refresh_token: refreshToken },
    })
      .then(async (result) => {
        await saveSession(result.session, 'TOKEN_REFRESHED');
        return result.session;
      })
      .catch(async (error) => {
        if (error.status === 401) {
          // The refresh token is no longer valid: sign out locally.
          await saveSession(null, 'SIGNED_OUT');
          return null;
        }
        // Offline or server waking up: keep the session and try again later.
        return session;
      })
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

async function currentSession() {
  await loadSession();
  if (!session) {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  if (!session.expires_at || session.expires_at - REFRESH_MARGIN_SECONDS <= now) {
    return refreshSession();
  }
  return session;
}

// Signed-in request: adds the token and retries once after a refresh on 401.
async function authed(path, options = {}) {
  const active = await currentSession();
  if (!active?.access_token) {
    throw new ApiError('Your session has expired. Please log in again.', { code: 'no_session', status: 401 });
  }
  try {
    return await request(path, { ...options, token: active.access_token });
  } catch (error) {
    if (error.status !== 401) {
      throw error;
    }
    const renewed = await refreshSession();
    if (!renewed?.access_token || renewed.access_token === active.access_token) {
      throw error;
    }
    return request(path, { ...options, token: renewed.access_token });
  }
}

// Wraps a promise into supabase-style { data, error }.
async function wrap(fn) {
  try {
    return { data: await fn(), error: null };
  } catch (error) {
    return { data: null, error: error instanceof Error ? error : new ApiError(String(error)) };
  }
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

const auth = {
  // Returns the saved session right away (no network wait at app start, which
  // matters while a free Render instance wakes up). An expired access token is
  // refreshed in the background and on the next API call.
  async getSession() {
    return wrap(async () => {
      await loadSession();
      const now = Math.floor(Date.now() / 1000);
      if (session && (!session.expires_at || session.expires_at - REFRESH_MARGIN_SECONDS <= now)) {
        refreshSession();
      }
      return { session };
    });
  },

  async getUser() {
    return wrap(async () => {
      const active = await currentSession();
      return { user: active?.user ?? null };
    });
  },

  onAuthStateChange(callback) {
    listeners.add(callback);
    loadSession().then(() => {
      if (listeners.has(callback)) callback('INITIAL_SESSION', session);
    });
    return {
      data: {
        subscription: { unsubscribe: () => listeners.delete(callback) },
      },
    };
  },

  async signInWithPassword({ email, password }) {
    return wrap(async () => {
      const result = await request('/api/auth/login/', { method: 'POST', body: { email, password } });
      await saveSession(result.session, 'SIGNED_IN');
      return { user: result.user, session: result.session };
    });
  },

  async signUp({ email, password, options = {} }) {
    return wrap(async () => {
      const result = await request('/api/auth/signup/', {
        method: 'POST',
        body: { email, password, full_name: options?.data?.full_name || '' },
      });
      return { user: result.user, session: null };
    });
  },

  // type: 'signup' (confirm a new account) or 'recovery' (forgot password).
  // inApp: true when a signed-in user resets their password from Settings, so
  // App.js keeps showing the app instead of switching to the reset screen.
  async verifyOtp({ email, token, type = 'signup', inApp = false }) {
    return wrap(async () => {
      const result = await request('/api/auth/verify/', {
        method: 'POST',
        body: { email, token, type },
      });
      let event = 'SIGNED_IN';
      if (type === 'recovery') event = inApp ? 'TOKEN_REFRESHED' : 'PASSWORD_RECOVERY';
      await saveSession(result.session, event);
      return { user: result.user, session: result.session };
    });
  },

  async resend({ type = 'signup', email }) {
    return wrap(() => request('/api/auth/resend/', { method: 'POST', body: { type, email } }));
  },

  async resetPasswordForEmail(email) {
    return wrap(() => request('/api/auth/recover/', { method: 'POST', body: { email } }));
  },

  // A password change needs currentPassword, unless it comes right after a reset code
  // (the server remembers that the code was just verified).
  async updateUser({ password, currentPassword, data } = {}) {
    return wrap(async () => {
      const body = {};
      if (password !== undefined) body.password = password;
      if (currentPassword !== undefined) body.current_password = currentPassword;
      if (data !== undefined) body.data = data;
      const result = await authed('/api/auth/user/', { method: 'PATCH', body });
      // A password change returns a fresh session (other devices are signed out).
      const next = result.session || { ...session, user: result.user };
      await saveSession(next, 'USER_UPDATED');
      return { user: result.user };
    });
  },

  async signOut() {
    await loadSession();
    const refreshToken = session?.refresh_token;
    await saveSession(null, 'SIGNED_OUT');
    if (refreshToken) {
      try {
        await request('/api/auth/logout/', { method: 'POST', body: { refresh_token: refreshToken } });
      } catch {
        // Already signed out locally; the server token expires on its own.
      }
    }
    return { error: null };
  },
};

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

function formatValue(value) {
  if (value === null || value === undefined) return 'null';
  return String(value);
}

class Query {
  constructor(table) {
    this.table = table;
    this.method = 'GET';
    this.body = undefined;
    this.columns = null;
    this.filters = [];
    this.orders = [];
    this.limitCount = null;
    this.onConflict = null;
    this.mode = null; // 'single' | 'maybe'
  }

  select(columns = '*') {
    const list = Array.isArray(columns) ? columns.join(',') : String(columns);
    this.columns = list.replace(/\s+/g, '');
    return this;
  }

  insert(values) {
    this.method = 'POST';
    this.body = values;
    return this;
  }

  upsert(values, { onConflict } = {}) {
    this.method = 'POST';
    this.body = values;
    this.onConflict = onConflict || null;
    return this;
  }

  update(values) {
    this.method = 'PATCH';
    this.body = values;
    return this;
  }

  delete() {
    this.method = 'DELETE';
    return this;
  }

  eq(column, value) {
    this.filters.push([column, `eq.${formatValue(value)}`]);
    return this;
  }

  neq(column, value) {
    this.filters.push([column, `neq.${formatValue(value)}`]);
    return this;
  }

  gt(column, value) {
    this.filters.push([column, `gt.${formatValue(value)}`]);
    return this;
  }

  gte(column, value) {
    this.filters.push([column, `gte.${formatValue(value)}`]);
    return this;
  }

  lt(column, value) {
    this.filters.push([column, `lt.${formatValue(value)}`]);
    return this;
  }

  lte(column, value) {
    this.filters.push([column, `lte.${formatValue(value)}`]);
    return this;
  }

  in(column, values) {
    this.filters.push([column, `in.(${(values || []).map(formatValue).join(',')})`]);
    return this;
  }

  is(column, value) {
    if (value === null) this.filters.push([column, 'is.null']);
    return this;
  }

  order(column, { ascending = true } = {}) {
    this.orders.push(`${column}.${ascending ? 'asc' : 'desc'}`);
    return this;
  }

  limit(count) {
    this.limitCount = count;
    return this;
  }

  single() {
    this.mode = 'single';
    return this;
  }

  maybeSingle() {
    this.mode = 'maybe';
    return this;
  }

  buildPath() {
    const parts = [];
    const add = (key, value) => parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
    if (this.columns) add('select', this.columns);
    this.filters.forEach(([key, value]) => add(key, value));
    if (this.orders.length) add('order', this.orders.join(','));
    if (this.limitCount != null) add('limit', this.limitCount);
    if (this.onConflict) add('on_conflict', this.onConflict);
    return `/api/data/${encodeURIComponent(this.table)}/${parts.length ? `?${parts.join('&')}` : ''}`;
  }

  async execute() {
    const result = await wrap(() =>
      authed(this.buildPath(), { method: this.method, body: this.body })
    );
    if (result.error) return result;

    let data = result.data;
    if (this.method === 'DELETE') {
      return { data: null, error: null, count: data?.deleted ?? 0 };
    }

    if (this.mode) {
      const rows = Array.isArray(data) ? data : [];
      if (rows.length > 1 || (this.mode === 'single' && rows.length === 0)) {
        return {
          data: null,
          error: new ApiError(
            rows.length === 0 ? 'The record was not found or you do not have access to it.' : 'More than one record matched.',
            { code: 'PGRST116' }
          ),
        };
      }
      data = rows[0] ?? null;
    }

    return { data, error: null };
  }

  then(resolve, reject) {
    return this.execute().then(resolve, reject);
  }
}

// ---------------------------------------------------------------------------
// Live updates (polling)
// ---------------------------------------------------------------------------

// Only skip work when the app is really in the background. At launch Android can report
// "unknown" / "uninitialized" for a moment; that must not count as background.
export function isAppInBackground() {
  const state = AppState.currentState;
  return state === 'background' || state === 'inactive';
}

// One shared change check for every open screen. The tab screens stay mounted, so with
// a timer per screen the app sent ~6 requests every few seconds; now it sends one, for
// all the tables any screen is watching, and each screen hears about its own tables.
const changeHub = {
  channels: new Set(),
  timer: null,
  appStateSub: null,
  inFlight: false,
  again: false,

  add(channel) {
    this.channels.add(channel);
    if (!this.timer) {
      this.timer = setInterval(() => this.check(), CHANGE_POLL_INTERVAL_MS);
      this.appStateSub = AppState.addEventListener('change', (state) => {
        if (state === 'active') this.check();
      });
    }
    this.check(); // a newly opened screen records where things stand right away
  },

  remove(channel) {
    this.channels.delete(channel);
    if (!this.channels.size && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.appStateSub?.remove();
      this.appStateSub = null;
    }
  },

  async check() {
    // Read the app state live: in a built APK the first screen opens before Android
    // reports "active", so a value saved at that moment would stop all updates.
    if (isAppInBackground() || !this.channels.size) return;
    if (this.inFlight) {
      this.again = true; // a screen opened meanwhile: check once more right after
      return;
    }
    const tables = [...new Set([...this.channels].flatMap((c) => c.tables()))];
    if (!tables.length) return;
    this.inFlight = true;
    this.again = false;
    try {
      const stamps = await authed(`/api/data/changes/?tables=${encodeURIComponent(tables.join(','))}`);
      [...this.channels].forEach((channel) => channel.receive(stamps));
    } catch {
      // Offline or signed out; try again on the next tick.
    } finally {
      this.inFlight = false;
    }
    if (this.again) this.check();
  },
};

class Channel {
  constructor(name) {
    this.name = name;
    this.handlers = [];
    this.stamps = null;
    this.subscribed = false;
  }

  on(_type, filter, callback) {
    if (filter?.table) {
      this.handlers.push({ table: filter.table, callback });
    }
    return this;
  }

  tables() {
    return [...new Set(this.handlers.map((h) => h.table))];
  }

  // Compares only the tables this reply actually covers: a screen opened while a check was
  // running gets a reply without its tables, which must not count as "changed" later.
  // The first stamp seen for a table only records where things stand.
  receive(allStamps) {
    if (!this.stamps) this.stamps = {};
    const changed = new Set();
    this.tables().forEach((t) => {
      if (!allStamps || !Object.prototype.hasOwnProperty.call(allStamps, t)) return;
      const known = Object.prototype.hasOwnProperty.call(this.stamps, t);
      if (known && this.stamps[t] !== allStamps[t]) changed.add(t);
      this.stamps[t] = allStamps[t];
    });
    if (!changed.size) return;
    const called = new Set();
    this.handlers.forEach(({ table, callback }) => {
      if (changed.has(table) && !called.has(callback)) {
        called.add(callback);
        try {
          callback({ table, eventType: '*' });
        } catch (error) {
          console.error(`Live update handler failed (${this.name}):`, error);
        }
      }
    });
  }

  subscribe(statusCallback) {
    if (this.subscribed) return this;
    this.subscribed = true;
    changeHub.add(this);
    if (typeof statusCallback === 'function') statusCallback('SUBSCRIBED');
    return this;
  }

  unsubscribe() {
    if (!this.subscribed) return;
    this.subscribed = false;
    changeHub.remove(this);
  }
}

export const api = {
  auth,
  // Signed-in POST to a server action, e.g. api.post('/api/guests/checkout/', {...}).
  post: (path, body) => wrap(() => authed(path, { method: 'POST', body: body ?? {} })),
  get: (path) => wrap(() => authed(path)),
  del: (path, body) => wrap(() => authed(path, { method: 'DELETE', body: body ?? {} })),
  patch: (path, body) => wrap(() => authed(path, { method: 'PATCH', body: body ?? {} })),
  from: (table) => new Query(table),
  channel: (name) => new Channel(name),
  removeChannel: (channel) => channel?.unsubscribe?.(),
};

// Returns the access token for direct API calls (used by the lock client).
export async function getAccessToken() {
  const active = await currentSession();
  return active?.access_token || null;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export function getErrorMessage(error) {
  if (!error) {
    return 'An unknown error occurred.';
  }

  console.error('API error details:', {
    code: error.code,
    status: error.status,
    message: error.message,
  });

  switch (error.code) {
    case 'invalid_credentials':
      return 'The email or password is incorrect.';
    case 'email_not_confirmed':
      return error.message || 'Please verify your email before logging in.';
    case 'no_session':
    case 'refresh_token_not_found':
      return 'Your session has expired. Please log in again.';
    default:
      break;
  }

  if (error.status === 403) {
    return error.message || 'You do not have permission to access this data.';
  }

  return error.message || 'Something went wrong. Please try again.';
}
