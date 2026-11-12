
import { getAccessToken } from './api';
import { API_BASE_URL, REQUEST_TIMEOUT_MS } from '../constants';

function formatTuyaFunctionError(parsed, fallbackError, httpStatus) {
  const errorText = parsed?.error || '';
  const tuyaMessage = parsed?.tuyaMessage || '';
  const parts = [
    errorText,
    tuyaMessage && !errorText.includes(tuyaMessage) ? tuyaMessage : null,
    parsed?.tuyaCode != null ? `Tuya error ${parsed.tuyaCode}` : null,
    !errorText && httpStatus
      ? `Smart Lock request failed (HTTP ${httpStatus}).`
      : null,
  ].filter(Boolean);

  if (parts.length > 0) {
    return parts.join(' — ');
  }

  return (
    fallbackError?.message ||
    'The Smart Lock request failed. Check the server logs on Render.'
  );
}


export async function invokeTuyaLock({
  action = 'status',
  deviceId,
  ...params
} = {}) {
  try {
    if (!API_BASE_URL) {
      throw new Error('EXPO_PUBLIC_API_URL is not set. Add it to your .env file and restart Expo.');
    }

    // 1. Get the signed-in admin's token (refreshed automatically when needed).
    const accessToken = await getAccessToken();

    if (!accessToken) {
      throw new Error('Please log in again.');
    }

    // 2. Call the Django API.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let response;

    try {
      response = await fetch(`${API_BASE_URL}/api/tuya-lock/`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          ...params,
          action,
          ...(deviceId ? { deviceId } : {}),
        }),
        signal: controller.signal,
      });
    } catch (networkError) {
      if (networkError?.name === 'AbortError') {
        throw new Error(
          'The server took too long to answer. It may be waking up. Try again in a minute.'
        );
      }

      throw new Error(
        'Could not reach the SecurTap server. Check your internet connection.'
      );
    } finally {
      clearTimeout(timer);
    }

    // 3. Read the response.
    let data = null;

    try {
      data = await response.json();
    } catch {
      // The response may not be JSON.
    }

    if (!response.ok || data?.error) {
      console.error('Smart Lock backend error:', {
        status: response.status,
        message: data?.error ?? null,
        tuyaCode: data?.tuyaCode ?? null,
        action: data?.action ?? action,
        tuyaPath: data?.tuyaPath ?? null,
        tuyaAttempts: data?.tuyaAttempts ?? null,
      });

      throw new Error(formatTuyaFunctionError(data, null, response.status));
    }

    if (!data) {
      throw new Error('The Smart Lock server returned no data.');
    }

    console.log('Smart Lock request succeeded:', {
      action,
      success: data.success,
      deviceId: data.deviceId ?? null,
    });

    return data;
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'An unexpected Smart Lock error occurred.';

    console.error('Tuya lock operation error:', message);

    throw error instanceof Error ? error : new Error(message);
  }
}

export function summarizeLockStatus(statusItems = []) {
  const map = {};

  (Array.isArray(statusItems) ? statusItems : []).forEach((item) => {
    if (item?.code) {
      map[item.code] = item.value;
    }
  });

  let locked = null;

  if (map.closed_opened === 0 || map.closed_opened === 'closed') {
    locked = true;
  } else if (
    map.closed_opened === 1 ||
    map.closed_opened === 'open'
  ) {
    locked = false;
  } else if (typeof map.lock_motor_state === 'boolean') {
    locked = map.lock_motor_state;
  }

  const battery =
    map.residual_electricity ??
    map.battery_percentage ??
    map.battery_state ??
    null;

  return {
    map,
    locked,
    battery,
    online: map.online,
  };
}
