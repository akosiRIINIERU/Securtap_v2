"""Tuya Cloud client: request signing, access token, device status/commands."""
import hashlib
import hmac
import json
import logging
import threading
import time
import uuid
from urllib.parse import quote

import requests
from django.conf import settings
from django.core.cache import cache

logger = logging.getLogger(__name__)

_token_lock = threading.Lock()
_token_cache = {"token": None, "expires_at": 0.0}


class TuyaApiError(Exception):
    def __init__(self, code, tuya_message, path, http_status=502):
        super().__init__(f"Tuya API request failed (code {code}).")
        self.code = code
        self.tuya_message = tuya_message
        self.path = path
        self.http_status = http_status
        self.attempts = []  # filled by try_attempts: every API tried for this request


def numeric_code(code):
    try:
        return int(code)
    except (TypeError, ValueError):
        return None


def describe_error(error):
    code = numeric_code(error.code)

    if code == 1114:
        return ("Tuya blocked this server IP. Disable the Cloud authorization IP allowlist on the "
                "Tuya cloud project, or allowlist this server's IP.")
    if code == 1106:
        return ("Tuya denied access to this lock. In Cloud > Development > your project > Devices, "
                "confirm the lock is listed, authorize IoT Core on this project, use the Tuya device_id "
                "(not the UUID), and match TUYA_API_BASE_URL to the lock's data center.")
    if code == 40001900:
        return ("Tuya IoT Core has no space permission for this lock. Transfer the lock into a space "
                "that belongs to this project, then retry.")
    if code == 2328:
        return "The lock is busy with an earlier operation. Wait about a minute, touch the lock to wake it, and try again."
    if code == 2010:
        return "Tuya could not find this device ID in the configured data center."
    if error.tuya_message:
        return f"Tuya rejected the lock request: {error.tuya_message}."
    return "Smart lock operation failed. Check the server logs."


def should_try_next(error):
    return isinstance(error, TuyaApiError) and numeric_code(error.code) in (1106, 2010, 28841105, 40001900)


def encode_id(device_id):
    return quote(device_id, safe="")


def canonical_url(path_and_query):
    """Tuya signs the URL with its query parameters sorted by name
    ("?b=2&a=1" must be signed as "?a=1&b=2"), otherwise it answers 1004
    "sign invalid". Values are kept exactly as written."""
    path, sep, query = path_and_query.partition("?")
    if not sep or not query:
        return path
    pairs = [p for p in query.split("&") if p]
    return path + "?" + "&".join(sorted(pairs, key=lambda p: p.split("=", 1)[0]))


def _usage_keys():
    now = time.gmtime()
    return f"tuya-calls:{time.strftime('%Y-%m-%d', now)}", f"tuya-calls:{time.strftime('%Y-%m', now)}"


def _count_call():
    """Count every request sent to Tuya (today and this month, UTC). The counter lives in
    the server's memory, so it starts again from 0 after a deploy or restart."""
    for key, ttl in zip(_usage_keys(), (2 * 86400, 32 * 86400)):
        try:
            cache.add(key, 0, ttl)
            cache.incr(key)
        except ValueError:
            cache.set(key, 1, ttl)


def usage():
    """Tuya calls this server has sent today and this month (since its last restart)."""
    day_key, month_key = _usage_keys()
    budget = settings.TUYA_DAILY_BUDGET
    today = cache.get(day_key) or 0
    return {
        "today": today, "thisMonth": cache.get(month_key) or 0,
        "dailyBudget": budget or None, "overBudget": bool(budget) and today >= budget,
    }


def over_budget():
    """True once today's calls reach TUYA_DAILY_BUDGET (0 = no limit). Background work
    (live status polls, scheduled checks) then pauses; PINs and lock/unlock still go through."""
    budget = settings.TUYA_DAILY_BUDGET
    return budget > 0 and (cache.get(_usage_keys()[0]) or 0) >= budget


def request(method, path_and_query, access_token=None, body=None):
    path_and_query = canonical_url(path_and_query)  # the signed URL and the sent URL must match
    _count_call()
    timestamp = str(int(time.time() * 1000))
    nonce = str(uuid.uuid4())

    # Sign exactly the body string that is sent.
    body_text = "" if body is None else json.dumps(body, separators=(",", ":"), ensure_ascii=False)
    content_hash = hashlib.sha256(body_text.encode("utf-8")).hexdigest()
    string_to_sign = "\n".join([method, content_hash, "", path_and_query])

    sign_content = (
        settings.TUYA_ACCESS_ID + (access_token or "") + timestamp + nonce + string_to_sign
    )
    sign = hmac.new(
        settings.TUYA_ACCESS_SECRET.encode("utf-8"), sign_content.encode("utf-8"), hashlib.sha256
    ).hexdigest().upper()

    headers = {
        "client_id": settings.TUYA_ACCESS_ID,
        "sign": sign,
        "sign_method": "HMAC-SHA256",
        "t": timestamp,
        "nonce": nonce,
    }
    if access_token:
        headers["access_token"] = access_token
    if body is not None:
        headers["Content-Type"] = "application/json"

    response = requests.request(
        method,
        f"{settings.TUYA_API_BASE_URL}{path_and_query}",
        headers=headers,
        data=body_text.encode("utf-8") if body is not None else None,
        timeout=settings.HTTP_TIMEOUT_TUYA,
    )

    try:
        data = response.json()
    except ValueError:
        logger.error("Tuya returned a non-JSON response (HTTP %s) for %s", response.status_code, path_and_query)
        raise RuntimeError("Tuya returned an invalid response.")

    if not response.ok or data.get("success") is False:
        logger.error(
            "Tuya API request failed: http=%s path=%s code=%s message=%s",
            response.status_code, path_and_query, data.get("code"), data.get("msg") or data.get("message"),
        )
        raise TuyaApiError(data.get("code"), data.get("msg") or data.get("message"), path_and_query, response.status_code)

    return data


def get_access_token():
    """Tuya tokens last about 2 hours, so reuse one instead of asking every time."""
    with _token_lock:
        now = time.time()
        if _token_cache["token"] and now < _token_cache["expires_at"]:
            return _token_cache["token"]

        data = request("GET", "/v1.0/token?grant_type=1")
        result = data.get("result") or {}
        token = result.get("access_token")

        if not isinstance(token, str) or not token:
            raise RuntimeError("Tuya did not return an access token.")

        lifetime = float(result.get("expire_time") or settings.TUYA_TOKEN_DEFAULT_LIFETIME)
        _token_cache["token"] = token
        _token_cache["expires_at"] = now + max(60.0, lifetime - 120.0)
        return token


def try_attempts(attempts, access_token, remember=None):
    """Try each (name, method, path, body) in turn while the error means 'wrong API for this device'.

    With `remember` (a cache key), the API that worked last time is tried first, so a lock
    that only answers on a fallback API does not cost a failed call on every request."""
    last_error = None
    tried = []

    order = list(range(len(attempts)))
    known = cache.get(remember) if remember else None
    if known in order:
        order.remove(known)
        order.insert(0, known)

    for idx in order:
        name, method, path, body = attempts[idx]
        try:
            result = request(method, path, access_token, body)
            logger.info("Tuya device API succeeded: %s", name)
            if remember and known != idx:
                cache.set(remember, idx, 24 * 3600)
            return result
        except TuyaApiError as error:
            tried.append({"api": name, "path": path.split("?")[0], "code": error.code, "message": error.tuya_message})
            error.attempts = list(tried)
            last_error = error
            if not should_try_next(error):
                raise
            logger.warning("Tuya device API failed (%s); trying fallback. code=%s", name, error.code)

    raise last_error


def normalize_status(data):
    result = data.get("result")

    if isinstance(result, list):
        if result and isinstance(result[0], dict) and isinstance(result[0].get("status"), list):
            return result[0]["status"]
        return result

    if isinstance(result, dict) and isinstance(result.get("properties"), list):
        return [{"code": item.get("code"), "value": item.get("value")} for item in result["properties"]]

    return result


def get_device_status(device_id, access_token):
    i = encode_id(device_id)
    data = try_attempts(
        [
            ("smart-home-status", "GET", f"/v1.0/devices/{i}/status", None),
            ("iot-03-status", "GET", f"/v1.0/iot-03/devices/{i}/status", None),
            ("iot-03-multi-status", "GET", f"/v1.0/iot-03/devices/status?device_ids={i}", None),
            ("iot-core-v2-properties", "GET", f"/v2.0/cloud/thing/{i}/shadow/properties", None),
        ],
        access_token,
        remember=f"tuya-api:status:{device_id}",
    )
    return normalize_status(data)


# Different lock models report battery under different status codes.
BATTERY_CODES = (
    "residual_electricity", "battery_percentage", "battery_value", "va_battery",
    "battery_level", "battery", "battery_percent", "electricity_left", "residual_power",
    "battery_power", "battery_state",
)


def _status_map(status):
    items = status if isinstance(status, list) else []
    return {it.get("code"): it.get("value") for it in items if isinstance(it, dict) and it.get("code")}


def battery_level(status):
    """Battery percent from a status list. Locks that only report low/middle/high get an estimate."""
    values = _status_map(status)
    raw = next((values[c] for c in BATTERY_CODES if c in values), None)
    if raw is None:
        # Unknown model: any status code that looks like a battery level.
        for code, value in values.items():
            name = str(code).lower()
            if any(w in name for w in ("battery", "electric", "power_left", "residual")):
                raw = value
                break
    if isinstance(raw, str) and raw.strip().isdigit():
        raw = int(raw.strip())  # some locks send the percentage as text
    if isinstance(raw, (int, float)) and not isinstance(raw, bool) and 0 <= raw <= 100:
        return round(raw)
    # Locks that report a bar level instead of a percentage (shown as bars in Smart Life).
    # Different models use different words for the same level.
    if isinstance(raw, str):
        word = raw.strip().lower().replace("-", "_").replace(" ", "_")
        if word in BATTERY_WORDS_HIGH:
            return settings.BATTERY_LEVEL_HIGH
        if word in BATTERY_WORDS_MIDDLE:
            return settings.BATTERY_LEVEL_MIDDLE
        if word in BATTERY_WORDS_LOW:
            return settings.BATTERY_LEVEL_LOW
        if word in BATTERY_WORDS_EMPTY:
            return 0
    return None


BATTERY_WORDS_HIGH = {"high", "full", "sufficient", "normal", "good", "highest"}
BATTERY_WORDS_MIDDLE = {"middle", "medium", "mid", "moderate", "half"}
BATTERY_WORDS_LOW = {"low", "lower", "weak"}
BATTERY_WORDS_EMPTY = {"poweroff", "power_off", "empty", "exhausted", "critical", "lowest"}


def lock_state(status, online):
    """'offline', 'locked', 'unlocked' or 'online' (reachable but no lock sensor value)."""
    if online is False:
        return "offline"
    values = _status_map(status)
    closed = values.get("closed_opened")
    if closed in (0, "closed"):
        return "locked"
    if closed in (1, "open"):
        return "unlocked"
    motor = values.get("lock_motor_state")
    if isinstance(motor, bool):
        # Most locks report true = locked; some models are the other way round
        # (set TUYA_MOTOR_TRUE_IS_LOCKED=false on Render for those).
        return "locked" if motor == settings.TUYA_MOTOR_TRUE_IS_LOCKED else "unlocked"
    return "online"


def get_device_online(device_id, access_token):
    """True/False from Tuya's device record, or None if Tuya won't say.

    The status endpoints return the last known values even while the lock is
    unreachable, so online state has to come from the device record.
    """
    cache_key = f"tuya-online:{device_id}"
    cached = cache.get(cache_key)
    if cached is not None:
        return _fresh_online(cached, device_id)

    i = encode_id(device_id)
    try:
        data = try_attempts(
            [
                ("smart-home-device", "GET", f"/v1.0/devices/{i}", None),
                ("iot-core-v2-device", "GET", f"/v2.0/cloud/thing/{i}", None),
            ],
            access_token,
            remember=f"tuya-api:device:{device_id}",
        )
    except Exception as error:
        logger.warning("Could not read online state for device: %s", error)
        return None
    result = data.get("result")
    online = None
    if isinstance(result, dict) and isinstance(result.get("online"), bool):
        online = result["online"]
    elif isinstance(result, dict) and isinstance(result.get("is_online"), bool):
        online = result["is_online"]
    record_status = result.get("status") if isinstance(result, dict) and isinstance(result.get("status"), list) else []
    reported_at = _seconds(result.get("update_time")) if isinstance(result, dict) else None
    entry = {"online": online, "status": record_status, "reported_at": reported_at}
    # Online state changes slowly; reusing it saves Tuya API quota on fast polls.
    cache.set(cache_key, entry, settings.TUYA_ONLINE_CACHE_SECONDS)
    cache.set(f"tuya-reported:{device_id}", reported_at, 24 * 3600)
    return _fresh_online(entry, device_id)


def _seconds(value):
    try:
        n = int(float(value))
    except (TypeError, ValueError):
        return None
    if n <= 0:
        return None
    return n // 1000 if n > 10**12 else n


def note_activity(device_id, seconds):
    """Something the lock did (a door event) at this time: proof it is reachable."""
    key = f"tuya-activity:{device_id}"
    if seconds and seconds > (cache.get(key) or 0):
        cache.set(key, int(seconds), 7 * 24 * 3600)


def _fresh_online(entry, device_id=None):
    """Tuya's online flag, corrected for sleeping battery locks: Tuya often keeps such a
    lock "online" long after it lost power or Wi-Fi. If the lock has not reported anything
    (nor had a door event) for LOCK_STALE_HOURS, it counts as offline (not responding)."""
    online = entry.get("online")
    reported = max(entry.get("reported_at") or 0, cache.get(f"tuya-activity:{device_id}") or 0 if device_id else 0)
    hours = settings.LOCK_STALE_HOURS
    if online is True and reported and hours > 0 and time.time() - reported > hours * 3600:
        return False
    return online


def reported_at(device_id):
    """When the lock last reported anything to Tuya or had a door event (epoch seconds)."""
    values = [cache.get(f"tuya-reported:{device_id}") or 0, cache.get(f"tuya-activity:{device_id}") or 0]
    return max(values) or None


def is_stale(device_id):
    """True when Tuya says online but the lock has been silent for LOCK_STALE_HOURS."""
    entry = cache.get(f"tuya-online:{device_id}") or {}
    return entry.get("online") is True and _fresh_online(entry, device_id) is False


def get_device_record_status(device_id, access_token):
    """The status list inside Tuya's device record. Some locks put values there (often the
    battery) that the status endpoint leaves out. Uses the cache filled by get_device_online."""
    cached = cache.get(f"tuya-online:{device_id}")
    if cached is None:
        get_device_online(device_id, access_token)
        cached = cache.get(f"tuya-online:{device_id}") or {}
    return cached.get("status") or []


def merge_status(primary, extra):
    """primary plus any codes from extra that primary does not have."""
    primary = primary if isinstance(primary, list) else []
    have = {it.get("code") for it in primary if isinstance(it, dict)}
    return primary + [it for it in (extra or []) if isinstance(it, dict) and it.get("code") not in have]


def _snapshot_key(device_id):
    return f"tuya-snapshot:{device_id}"


def cached_snapshot(device_id):
    """(status, online, age_seconds) from the last live read of this lock, or None.
    Shared by every phone, every screen and the scheduled check."""
    snap = cache.get(_snapshot_key(device_id))
    if not snap:
        return None
    return snap["status"], snap["online"], time.time() - snap["at"]


def fetch_snapshot(device_id, access_token):
    """Read the lock's live status and online state from Tuya and keep it for others."""
    status = get_device_status(device_id, access_token)
    online = get_device_online(device_id, access_token)
    if battery_level(status) is None:
        # Some locks only report the battery in the device record.
        status = merge_status(status, get_device_record_status(device_id, access_token))
    # Kept for an hour so it can stand in (marked as old) while the daily budget is used up.
    cache.set(_snapshot_key(device_id), {"status": status, "online": online, "at": time.time()}, 3600)
    return status, online


def forget_snapshot(device_id):
    """After lock/unlock from the app, the next status check must read the lock again."""
    cache.delete(_snapshot_key(device_id))


def send_device_command(device_id, access_token, code, value):
    i = encode_id(device_id)
    commands = {"commands": [{"code": code, "value": value}]}
    data = try_attempts(
        [
            ("smart-home-commands", "POST", f"/v1.0/devices/{i}/commands", commands),
            ("iot-03-commands", "POST", f"/v1.0/iot-03/devices/{i}/commands", commands),
            (
                "iot-core-v2-issue",
                "POST",
                f"/v2.0/cloud/thing/{i}/shadow/properties/issue",
                {"properties": json.dumps({code: value})},
            ),
        ],
        access_token,
        remember=f"tuya-api:command:{device_id}",
    )
    return data.get("result")
