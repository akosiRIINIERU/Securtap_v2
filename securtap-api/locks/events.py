"""Checks Tuya for new lock events, battery and online status, stores them and notifies admins.

Run every minute (see README). Events from the last 15 minutes are looked at;
duplicates are ignored by a unique index, so overlapping runs never notify twice.
"""
import logging
import time
from datetime import datetime, timedelta, timezone

from django.conf import settings
from django.core.cache import cache

from . import tuya, workspace
from .models import ActivityLog, EntryLog, Guest, Property, SmartLock
from .notify import Notice, send_notices
from .tuya import TuyaApiError, encode_id

logger = logging.getLogger(__name__)


METHOD_LABELS = {
    "unlock_fingerprint": "fingerprint", "unlock_password": "PIN", "unlock_temporary": "temporary PIN",
    "unlock_dynamic": "dynamic PIN", "unlock_card": "NFC card", "unlock_face": "face recognition",
    "unlock_key": "mechanical key", "unlock_identity_card": "ID card", "unlock_emergency": "emergency code",
    "unlock_app": "the app", "unlock_phone_remote": "the app", "unlock_remote": "the app",
}


def _err(error):
    if isinstance(error, TuyaApiError):
        return {"code": error.code, "message": error.tuya_message, "path": error.path}
    return {"message": str(error)}


def _to_ms(value):
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    if n <= 0:
        return None
    return int(n if n > 1e12 else n * 1000)


def _item_time_ms(item):
    for key in ("update_time", "time", "create_time", "gmt_create", "event_time",
                "open_time", "unlock_time", "timestamp", "date"):
        ms = _to_ms(item.get(key))
        if ms:
            return ms
    return None


def _pick_list(result):
    if isinstance(result, dict):
        for key in ("logs", "records"):
            if isinstance(result.get(key), list):
                return result[key]
    if isinstance(result, list):
        return result
    return []


def _user_name(item):
    for key in ("nick_name", "user_name", "userName", "name"):
        value = item.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


# Tuya alarm values -> (activity_type, title, text). Checked in order.
ALARM_KINDS = [
    (("wrong_password", "wrong_pass", "wrong_pwd", "pwd_error", "password_error", "wrong_code", "code_error",
      "wrong_pin", "pin_error"),
     "failed_attempt", "Wrong PIN alarm", "A wrong PIN was entered on the keypad"),
    (("wrong_finger", "finger_error", "wrong_fingerprint", "fingerprint_error", "wrong_fp", "fp_error"),
     "failed_attempt", "Wrong fingerprint alarm", "An unregistered fingerprint was used"),
    (("wrong_card", "card_error", "wrong_nfc", "nfc_error", "wrong_rfid", "rfid_error", "wrong_ic", "ic_error",
      "wrong_tag"),
     "failed_attempt", "Wrong NFC / card alarm", "An unregistered NFC card or tag was used"),
    (("wrong_face", "face_error"), "failed_attempt", "Wrong face alarm", "An unrecognized face tried to unlock the door"),
    (("wrong_identity", "wrong_vein", "wrong_palm", "wrong", "verify_fail", "auth_fail"), "failed_attempt",
     "Failed unlock attempt", "Someone tried to unlock with an unknown credential"),
    (("hijack", "duress"), "duress_alarm", "Duress code used", "The duress (hijack) code was entered"),
    (("tamper", "pry", "shock", "anti_pry", "destroy"), "tamper_alert", "Tamper alert", "The lock was forced or tampered with"),
    (("doorbell",), "doorbell", "Doorbell pressed", "Someone pressed the doorbell"),
    (("unclosed", "not_closed", "door_open"), "door_left_open", "Door left open", "The door was left unlocked or open"),
    (("low_battery", "battery", "power_off"), "low_battery", "Battery low", "The lock reported a low battery"),
    (("key_in", "mechanical"), "key_used", "Mechanical key used", "A mechanical key was inserted"),
]


def _alarm_text(item):
    """Every code/value/message in a Tuya alarm record, as one lowercase string. Locks
    differ: the value may sit at the top level, in a "status" object, or in a "status" list."""
    parts = []
    for key in ("dp_code", "code", "value", "dp_value", "alarm_message", "alarm_type", "message", "event",
                "description", "type"):
        v = item.get(key)
        if v not in (None, "", [], {}):
            parts.append(str(v))
    status = item.get("status")
    for entry in (status if isinstance(status, list) else [status] if isinstance(status, dict) else []):
        if isinstance(entry, dict):
            parts.extend(str(entry.get(k)) for k in ("code", "value") if entry.get(k) not in (None, ""))
    return " ".join(parts).lower()


def _alarm_kind(code, value, extra=""):
    """Return (activity_type, title, text) for a Tuya alarm record."""
    haystack = f"{code} {value if value is not None else ''} {extra}".lower()
    for needles, kind, title, text in ALARM_KINDS:
        if any(n in haystack for n in needles):
            return kind, title, text
    return "lock_alert", "Lock alert", f"Lock alert: {code}" + (f" ({value})" if value is not None else "")


def _failed_streak(lock, until_ms):
    """Failed attempts on this lock since its last successful unlock, up to the given time."""
    until = datetime.fromtimestamp(until_ms / 1000, tz=timezone.utc)
    last_ok = (EntryLog.objects.filter(lock_device_id=lock.id, result="success", event_time__lte=until)
               .order_by("-event_time").values_list("event_time", flat=True).first())
    failed = EntryLog.objects.filter(lock_device_id=lock.id, result="failed", event_time__lte=until)
    if last_ok:
        failed = failed.filter(event_time__gt=last_ok)
    return failed.count()


def _activity(lock, admin_id, kind, title, text, method=None, status=None, when=None):
    """Write a Recent Activities row; never let a logging failure stop the sync."""
    try:
        ActivityLog.objects.create(
            admin_id=admin_id, property_id=lock.property_id, unit_id=lock.unit_id, lock_id=lock.id,
            activity_type=kind, title=title, description=text, authentication_method=method, status=status,
            **({"created_at": when} if when else {}),
        )
    except Exception:
        logger.exception("Saving activity failed")


def _log_variants(kind, i, since, now_ms, size):
    """Ways to ask Tuya for recent unlock / alarm records. Locks and API versions
    differ: some want the time window in milliseconds, some in seconds, some ignore
    it and return their whole history (oldest or newest first)."""
    q = f"page_no=1&page_size={size}"
    return [
        f"/v1.1/devices/{i}/door-lock/{kind}?{q}&start_time={since}&end_time={now_ms}",
        f"/v1.0/devices/{i}/door-lock/{kind}?{q}&start_time={since}&end_time={now_ms}",
        f"/v1.0/devices/{i}/door-lock/{kind}?{q}&start_time={since // 1000}&end_time={now_ms // 1000}",
        f"/v1.1/devices/{i}/door-lock/{kind}?{q}",
        f"/v1.0/devices/{i}/door-lock/{kind}?{q}",
    ]


LOG_ORDER_KEY = "log-order:{}:{}"     # "newest" (newest records on page 1) or "oldest"
LOG_TOTAL_KEY = "log-total:{}:{}"     # record count seen last time (to jump straight to the last page)
LOG_MEMORY_SECONDS = 7 * 24 * 3600


def _total_of(result):
    try:
        return int(result.get("total")) if isinstance(result, dict) else 0
    except (TypeError, ValueError):
        return 0


def _newest_ms(items):
    times = [_item_time_ms(x) or 0 for x in items if isinstance(x, dict)]
    return max(times) if times else 0


def _oldest_ms(items):
    times = [t for t in (_item_time_ms(x) for x in items if isinstance(x, dict)) if t]
    return min(times) if times else 0


def _read_log_pages(path, size, token, errors, kind, lock_id=None, since=0):
    """The newest records, whichever order the lock lists its history in.

    Tuya API calls are limited, so the order is learned once per lock and remembered:
    - newest first: page 1 is enough (1 call);
    - oldest first: only the last page, found from the record count seen last time
      (1 call, 2 when the history grew onto a new page or the window spans two pages).
    While the order is unknown, page 1 and the last two pages are read once to learn it."""
    base, rest = path.split("page_no=1", 1)
    order_key = LOG_ORDER_KEY.format(kind, lock_id) if lock_id else None
    total_key = LOG_TOTAL_KEY.format(kind, lock_id) if lock_id else None
    order = cache.get(order_key) if order_key else None

    def page(n):
        try:
            result = tuya.request("GET", f"{base}page_no={n}{rest}", token).get("result")
        except Exception as error:
            if n == 1:
                raise
            errors.append({"api": f"{kind}-page", **_err(error)})
            return [], 0
        return _pick_list(result), _total_of(result)

    def last_of(total):
        return max(1, (total + size - 1) // size)

    if order == "oldest" and cache.get(total_key):
        guess = last_of(cache.get(total_key))
        items, total = page(guess)
        fetched = {guess: items}
        if total and last_of(total) != guess:              # history grew (or shrank) past that page
            guess = last_of(total)
            items, total = page(guess)
            fetched[guess] = items
        if guess > 1 and items and _oldest_ms(items) >= since:
            # The time window may start on the page before (often already read above).
            before = fetched.get(guess - 1)
            items = (before if before is not None else page(guess - 1)[0]) + items
        if total:
            cache.set(total_key, total, LOG_MEMORY_SECONDS)
        return items

    items, total = page(1)
    if total > size and order != "newest":
        last_page = last_of(total)
        tail = []
        for n in sorted({last_page - 1, last_page} - {1}):
            if n >= 2:
                tail += page(n)[0]
        if order_key and tail:
            learned = "oldest" if _newest_ms(tail) > _newest_ms(items) else "newest"
            cache.set(order_key, learned, LOG_MEMORY_SECONDS)
        items = items + tail
    elif order_key and total > size:
        cache.touch(order_key, LOG_MEMORY_SECONDS)
    if total_key and total:
        cache.set(total_key, total, LOG_MEMORY_SECONDS)
    return items


def _fetch_recent(kind, lock_id, i, since, now_ms, size, token, errors, probe=None):
    """Recent records of `kind` ("open-logs" = unlocks, "alarm-logs" = wrong PIN /
    fingerprint / card, tamper...). The request style that worked last time for
    this lock is tried first; otherwise each style is tried until one returns
    records. With `probe` (debug), every style is tried and reported."""
    variants = _log_variants(kind, i, since, now_ms, size)
    key = f"log-variant:{kind}:{lock_id}"
    order = list(range(len(variants)))
    cached = cache.get(key)
    if probe is None and cached in order:
        order.remove(cached)
        order.insert(0, cached)

    best = []
    for idx in order:
        try:
            items = _read_log_pages(variants[idx], size, token, errors, kind, lock_id=lock_id, since=since)
            if probe is None and idx == cached:
                # This style returned records before, so an empty answer just means nothing
                # new happened. Trying the other styles would cost up to 4 more calls each time.
                cache.touch(key, LOG_MEMORY_SECONDS)
                return items
        except Exception as error:
            errors.append({"api": kind, **_err(error)})
            if probe is not None:
                probe.append({"style": idx, "path": variants[idx].split("/door-lock/")[0][:5] + " " + variants[idx].split("?", 1)[1],
                              "error": _err(error)})
            continue
        recent = [x for x in items if isinstance(x, dict) and (_item_time_ms(x) or 0) >= since]
        if probe is not None:
            probe.append({"style": idx, "path": variants[idx].split("/door-lock/")[0][:5] + " " + variants[idx].split("?", 1)[1],
                          "records": len(items), "recent": len(recent), "sample": items[:1]})
            if len(recent) > len([x for x in best if (_item_time_ms(x) or 0) >= since]) or (not best and items):
                best = items
            continue
        if items:
            cache.set(key, idx, LOG_MEMORY_SECONDS)  # a lock keeps answering the same way
            return items
    return best


# Set by the app's Unlock button (views.py): who unlocked this lock from the app just now.
APP_UNLOCK_KEY = "app-unlock-by:{}"
APP_METHODS = {"unlock_app", "unlock_phone_remote", "unlock_remote", "remote_no_dp_key", "unlock_remote_no_pwd"}


def last_unlock(lock):
    """The most recent unlock event saved for this lock: {at, method, guest} or None."""
    row = (EntryLog.objects.filter(lock_device_id=lock.id, event_type="unlock")
           .order_by("-event_time").values("event_time", "access_method", "guest_name").first())
    if not row:
        return None
    code = row["access_method"] or "unlock"
    return {
        "at": row["event_time"],
        "method": METHOD_LABELS.get(code, code.removeprefix("unlock_").replace("_", " ")),
        "guest": row["guest_name"],
    }


def display_state(status, online, unlock):
    """What the app shows. Many Tuya locks only report a door sensor and relock
    on their own, so a fresh unlock event is the reliable "Unlocked" signal."""
    state = tuya.lock_state(status, online)
    if state == "offline" or not unlock:
        return state
    age = (datetime.now(timezone.utc) - unlock["at"]).total_seconds()
    return "unlocked" if age <= settings.UNLOCKED_DISPLAY_SECONDS else state


class _Skip(Exception):
    """Used to skip the device checks when only door events are wanted."""


def check_events_now(lock, token):
    """Look for new door events on one lock right away (used by the app's live status check)."""
    prop = Property.objects.filter(id=lock.property_id).first()
    recipients = workspace.recipients(prop) if prop else []
    if not recipients:
        return None
    return _sync_lock(lock, recipients, token, debug=False, device_checks=False)


LIVE_EVENTS_KEY = "live-events:{}"


def _sync_lock(lock, recipients, token, debug, device_checks=True, check_door_events=True):
    i = encode_id(lock.device_id)
    name = lock.lock_name or "Your lock"
    notices, errors, updates = [], [], {}
    report = {"lock": name}
    now_ms = int(time.time() * 1000)
    now = datetime.now(timezone.utc)

    # Online state and battery come from the shared snapshot (also filled by the app's live
    # status checks) and are read from Tuya at most every SYNC_DEVICE_CHECK_SECONDS.
    online = None
    status = None
    if device_checks:
        snap = tuya.cached_snapshot(lock.device_id)
        try:
            if snap and (snap[2] < settings.SYNC_DEVICE_CHECK_SECONDS or tuya.over_budget()):
                status, online = snap[0], snap[1]
                report["deviceCheck"] = "reused"
            elif tuya.over_budget():
                device_checks = False
                report["deviceCheck"] = "skipped (daily Tuya budget used up)"
            else:
                status, online = tuya.fetch_snapshot(lock.device_id, token)
                report["deviceCheck"] = "read"
        except Exception as error:
            errors.append({"api": "device", **_err(error)})
            device_checks = False

    # ---- online / offline ----
    try:
        if not device_checks:
            raise _Skip()
        report["online"] = online
        if online is False and not lock.offline_notified:
            updates["offline_notified"] = True
            notices += [Notice(a, "Lock offline", f"{name} lost its connection.", "lock_offline") for a in recipients]
            _activity(lock, recipients[0], "lock_offline", "Lock offline", f"{name} lost its connection.", status="offline")
        elif online is True:
            updates["last_seen_at"] = now
            if lock.offline_notified:
                updates["offline_notified"] = False
                notices += [Notice(a, "Lock back online", f"{name} is connected again.", "lock_online") for a in recipients]
                _activity(lock, recipients[0], "lock_online", "Lock back online", f"{name} is connected again.",
                          status="online")
    except _Skip:
        pass
    except Exception as error:
        errors.append({"api": "device-info", **_err(error)})

    # ---- battery ----
    try:
        if not device_checks:
            raise _Skip()
        level = tuya.battery_level(status)  # the snapshot already includes the device record's battery
        report["batteryRaw"] = level

        if level is not None:
            if level != lock.battery_level:
                updates["battery_level"] = level
            last = lock.low_battery_notified_at
            critical = level <= settings.BATTERY_CRITICAL_PERCENT
            cooldown = timedelta(hours=settings.BATTERY_COOLDOWN_CRITICAL_HOURS if critical else settings.BATTERY_COOLDOWN_LOW_HOURS)
            if level <= settings.BATTERY_LOW_PERCENT and (last is None or now - last > cooldown):
                updates["low_battery_notified_at"] = now
                title = "Battery critically low" if critical else "Battery low"
                notices += [Notice(a, title, f"{name} battery is at {level}%. Replace the batteries soon.", "low_battery") for a in recipients]
                _activity(lock, recipients[0], "low_battery", title, f"{name} battery is at {level}%.", status=f"{level}%")
            elif level > settings.BATTERY_RESET_PERCENT and last is not None:
                updates["low_battery_notified_at"] = None
    except _Skip:
        pass
    except Exception as error:
        errors.append({"api": "status", **_err(error)})

    # ---- door events ----
    since = now_ms - settings.EVENT_LOOKBACK_MINUTES * 60 * 1000
    size = settings.EVENT_PAGE_SIZE
    open_probe = [] if debug else None
    alarm_probe = [] if debug else None
    if check_door_events:
        open_logs = _fetch_recent("open-logs", lock.id, i, since, now_ms, size, token, errors, open_probe)
        alarm_logs = _fetch_recent("alarm-logs", lock.id, i, since, now_ms, size, token, errors, alarm_probe)
        # The app's live check skips its own door-event read for a while after this one.
        cache.set(LIVE_EVENTS_KEY.format(lock.id), True, settings.LIVE_EVENT_CHECK_SECONDS)
    else:
        open_logs, alarm_logs = [], []
        report["doorEvents"] = "skipped (checked moments ago or daily Tuya budget used up)"

    if debug:
        report["openLogsSample"] = open_logs[:2]
        report["alarmLogsSample"] = alarm_logs[:2]
        report["openLogsProbe"] = open_probe
        report["alarmLogsProbe"] = alarm_probe
        # What the lock itself reports (door sensor, motor, battery...), to see why it shows locked/unlocked.
        report["statusRaw"] = status
        report["stateFromLock"] = tuya.lock_state(status, online) if status is not None else None

    events = []
    for item in open_logs:
        if not isinstance(item, dict):
            continue
        t = _item_time_ms(item)
        if not t or t < since:
            continue
        status_obj = item.get("status") if isinstance(item.get("status"), dict) else {}
        if not status_obj and isinstance(item.get("status"), list):
            # Some locks send a list of statuses; use the unlock one.
            entries = [e for e in item["status"] if isinstance(e, dict)]
            status_obj = next((e for e in entries if str(e.get("code", "")).startswith("unlock")),
                              entries[0] if entries else {})
        code = str(status_obj.get("code") or item.get("code") or item.get("dp_code") or item.get("unlock_type") or "unlock")
        value = status_obj.get("value", item.get("value", ""))
        label = METHOD_LABELS.get(code, code.removeprefix("unlock_").replace("_", " "))
        guest = _user_name(item)
        if not guest and (code in APP_METHODS or "remote" in code or code.endswith("_app")):
            who = cache.get(APP_UNLOCK_KEY.format(lock.id))
            guest = f"by {who}" if who else None
        rid = item.get("log_id") or item.get("id") or item.get("record_id") or f"{code}|{value}|{t}"
        events.append({
            "record_id": f"open:{rid}", "time_ms": t, "type": "unlock", "method": code, "result": "success",
            "guest": guest, "title": "Door unlocked",
            "body": f"{name} was unlocked with {label}" + (f" ({guest})" if guest else "") + ".",
            "notif": "unlock", "kind": "door_unlocked", "raw": item,
        })

    for item in alarm_logs:
        if not isinstance(item, dict):
            continue
        t = _item_time_ms(item) or now_ms
        if t < since:
            continue
        status_obj = item.get("status") if isinstance(item.get("status"), dict) else {}
        code = str(item.get("dp_code") or item.get("code") or status_obj.get("code") or "alarm")
        value = item.get("value", item.get("dp_value", status_obj.get("value")))
        rid = item.get("log_id") or item.get("id") or item.get("record_id") or f"{code}|{value}|{t}"
        kind, kind_title, kind_text = _alarm_kind(code, value, _alarm_text(item))
        if kind == "lock_alert":
            logger.warning("Unrecognised alarm from %s: %s", name, item)  # shows the lock's real codes
        events.append({
            "record_id": f"alarm:{rid}", "time_ms": t, "type": "alert", "method": None, "result": "alert",
            "guest": None, "title": kind_title, "body": f"{name}: {kind_text}.",
            "notif": kind, "kind": kind, "raw": item,
        })

    report["eventsInWindow"] = len(events)
    if events:
        # A door event proves the lock is alive, even if Tuya's own "last report" time is old.
        tuya.note_activity(lock.device_id, max(ev["time_ms"] for ev in events) // 1000)

    # One shared workspace: each door event is stored once and every admin is notified.
    seen = set(EntryLog.objects.filter(
        lock_device_id=lock.id, tuya_record_id__in=[ev["record_id"] for ev in events]
    ).values_list("tuya_record_id", flat=True)) if events else set()
    events.sort(key=lambda e: e["time_ms"])  # oldest first, so the failed-attempt streak counts in order
    for ev in events:
        if ev["record_id"] in seen:
            continue
        rows = [
            EntryLog(
                admin_id=a, lock_device_id=lock.id, property_id=lock.property_id, guest_name=ev["guest"],
                event_type=ev["type"], access_method=ev["method"],
                result="failed" if ev["kind"] == "failed_attempt" else ev["result"],
                event_time=datetime.fromtimestamp(ev["time_ms"] / 1000, tz=timezone.utc),
                tuya_record_id=ev["record_id"], raw_event=ev["raw"],
            )
            for a in recipients[:1]
        ]
        try:
            # Rows that already exist are skipped (unique index), so only new events are notified.
            EntryLog.objects.bulk_create(rows, ignore_conflicts=True)
            inserted = list(EntryLog.objects.filter(id__in=[r.id for r in rows]).values("id", "admin_id"))
        except Exception as error:
            logger.exception("Saving entry_logs failed")
            errors.append({"api": "entry_logs", "message": str(error)})
            continue

        if not inserted:
            continue

        if ev["kind"] == "failed_attempt":
            # A single mistyped PIN / fingerprint / card is not worth a notification. Notify when
            # the 5th failed attempt in a row happens (the lock's cooldown), and again every 5 after.
            streak = _failed_streak(lock, ev["time_ms"])
            threshold = max(1, settings.FAILED_ATTEMPT_ALERT_THRESHOLD)
            if streak % threshold == 0:
                notices += [
                    Notice(a, "Door locked after failed attempts",
                           f"{name}: {streak} failed unlock attempts in a row. The lock is in its cooldown.",
                           ev["notif"], r["id"])
                    for r in inserted for a in recipients
                ]
        else:
            notices += [Notice(a, ev["title"], ev["body"], ev["notif"], r["id"]) for r in inserted for a in recipients]

        _activity(
            lock, recipients[0], ev["kind"], ev["title"], ev["body"], method=ev["method"], status=ev["result"],
            # When it actually happened at the door, not when the sync noticed it.
            when=datetime.fromtimestamp(ev["time_ms"] / 1000, tz=timezone.utc),
        )

    if device_checks and status is not None:
        # After saving events, so a fresh unlock shows as "Unlocked".
        state = display_state(status, online, last_unlock(lock))
        if state != lock.status:
            updates["status"] = state

    if updates:
        # updated_at lets the app's change check notice a new state/battery. A
        # last_seen_at refresh alone is not a visible change, so it does not bump it.
        visible = set(updates) - {"last_seen_at", "low_battery_notified_at", "offline_notified"}
        stamp = {"updated_at": datetime.now(timezone.utc)} if visible else {}
        SmartLock.objects.filter(id=lock.id).update(**updates, **stamp)

    send_notices(notices)
    report["notificationsSent"] = len(notices)
    if errors:
        report["errors"] = errors
    return report


def sync_all(debug=False):
    # Guest housekeeping first, so it still runs if Tuya is unreachable.
    try:
        from .guest_ops import auto_checkin_due
        auto_checkin_due()
    except Exception:
        logger.exception("Auto check-in failed")
    try:
        from .guest_ops import auto_checkout_overdue
        checked_out = auto_checkout_overdue()
    except Exception:
        logger.exception("Auto check-out failed")
        checked_out = 0
    purged = purge_expired_guests()
    try:
        from .log_views import purge_deleted_entry_logs
        purge_deleted_entry_logs()
    except Exception:
        logger.exception("Purging deleted entry logs failed")
    try:
        # Old PINs whose delete the lock has not applied yet: check again, re-send if lost.
        from .pins import confirm_pending_deletes
        confirm_pending_deletes()
    except Exception:
        logger.exception("Checking pending PIN deletes failed")

    locks = list(SmartLock.objects.exclude(device_id__isnull=True).exclude(device_id=""))

    property_ids = {l.property_id for l in locks if l.property_id}
    admins = workspace.admin_ids()
    recipients_by_property = {pid: admins for pid in Property.objects.filter(id__in=property_ids).values_list("id", flat=True)}

    reports = []
    token = tuya.get_access_token() if locks else None

    for lock in locks:
        recipients = recipients_by_property.get(lock.property_id, [])
        if not recipients:
            continue
        # Skip the door-event read if the app's live check just did it (or the budget is used up).
        door_events = debug or not (cache.get(LIVE_EVENTS_KEY.format(lock.id)) or tuya.over_budget())
        try:
            reports.append(_sync_lock(lock, recipients, token, debug, check_door_events=door_events))
        except Exception as error:
            logger.exception("Lock sync failed for %s", lock.id)
            reports.append({"lock": lock.lock_name, "error": _err(error).get("message")})

    # After the lock loop, so offline states are fresh.
    try:
        from .guest_ops import warn_offline_checkins
        offline_warnings = warn_offline_checkins()
    except Exception:
        logger.exception("Offline check-in warnings failed")
        offline_warnings = 0

    return {"success": True, "locks": len(reports), "guestsPurged": purged, "guestsCheckedOut": checked_out,
            "offlineWarnings": offline_warnings, "tuyaCalls": tuya.usage(),
            **({"reports": reports} if debug else {})}


def purge_expired_guests():
    """Delete checked-out guest records whose retention period has ended."""
    try:
        expired = Guest.objects.filter(deletion_scheduled_at__isnull=False,
                                       deletion_scheduled_at__lte=datetime.now(timezone.utc))
        deleted, _ = expired.delete()
        return deleted
    except Exception:
        logger.exception("Purging expired guests failed")
        return 0
