"""Checks Tuya for new lock events, battery and online status, stores them and notifies admins.

Run every minute (see README). Events from the last 15 minutes are looked at;
duplicates are ignored by a unique index, so overlapping runs never notify twice.
"""
import logging
import time
from datetime import datetime, timedelta, timezone

from django.conf import settings

from . import tuya
from .models import ActivityLog, EntryLog, Guest, Property, SmartLock
from .notify import Notice, send_notices
from .tuya import TuyaApiError, encode_id

logger = logging.getLogger(__name__)

BATTERY_CODES = ("residual_electricity", "battery_percentage", "battery_state")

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


def _alarm_text(code, value):
    v = str(value if value is not None else "").lower()
    c = code.lower()
    if "hijack" in c or "hijack" in v:
        return "Duress code used"
    if "doorbell" in c:
        return "Doorbell pressed"
    if "tamper" in c or "tamper" in v:
        return "Tamper alert"
    if "wrong_password" in v or "wrong_pass" in v:
        return "Wrong PIN entered several times"
    if "wrong_finger" in v:
        return "Wrong fingerprint used several times"
    if "wrong_card" in v:
        return "Unknown card used several times"
    if "battery" in v or "battery" in c:
        return "Lock battery is low"
    if "unclosed" in v or "unclosed" in c:
        return "Door was left unlocked"
    return f"Lock alert: {code}" + (f" ({value})" if value is not None else "")


def _fetch_logs(label, paths, token, errors):
    for path in paths:
        try:
            return _pick_list(tuya.request("GET", path, token).get("result"))
        except Exception as error:
            errors.append({"api": label, **_err(error)})
    return []


def _sync_lock(lock, recipients, token, debug):
    i = encode_id(lock.device_id)
    name = lock.lock_name or "Your lock"
    notices, errors, updates = [], [], {}
    report = {"lock": name}
    now_ms = int(time.time() * 1000)
    now = datetime.now(timezone.utc)

    # ---- online / offline ----
    try:
        online = (tuya.request("GET", f"/v1.0/devices/{i}", token).get("result") or {}).get("online")
        report["online"] = online
        if online is False and not lock.offline_notified:
            updates["offline_notified"] = True
            notices += [Notice(a, "Lock offline", f"{name} lost its connection.", "lock_offline") for a in recipients]
        elif online is True:
            updates["last_seen_at"] = now
            if lock.offline_notified:
                updates["offline_notified"] = False
                notices += [Notice(a, "Lock back online", f"{name} is connected again.", "lock_online") for a in recipients]
    except Exception as error:
        errors.append({"api": "device-info", **_err(error)})

    # ---- battery ----
    try:
        status = tuya.request("GET", f"/v1.0/devices/{i}/status", token).get("result")
        items = status if isinstance(status, list) else []
        entry = next((it for it in items if isinstance(it, dict) and it.get("code") in BATTERY_CODES), None)
        raw = entry.get("value") if entry else None
        report["batteryRaw"] = raw

        level = None
        if isinstance(raw, (int, float)) and not isinstance(raw, bool) and 0 <= raw <= 100:
            level = round(raw)
        elif raw == "low":
            level = settings.BATTERY_LEVEL_LOW
        elif raw == "middle":
            level = settings.BATTERY_LEVEL_MIDDLE
        elif raw == "high":
            level = settings.BATTERY_LEVEL_HIGH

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
            elif level > settings.BATTERY_RESET_PERCENT and last is not None:
                updates["low_battery_notified_at"] = None
    except Exception as error:
        errors.append({"api": "status", **_err(error)})

    # ---- door events ----
    since = now_ms - settings.EVENT_LOOKBACK_MINUTES * 60 * 1000
    size = settings.EVENT_PAGE_SIZE
    open_logs = _fetch_logs("open-logs", [
        f"/v1.1/devices/{i}/door-lock/open-logs?page_no=1&page_size={size}&start_time={since}&end_time={now_ms}",
        f"/v1.0/devices/{i}/door-lock/open-logs?page_no=1&page_size={size}&start_time={since // 1000}&end_time={now_ms // 1000}",
    ], token, errors)
    alarm_logs = _fetch_logs("alarm-logs", [
        f"/v1.1/devices/{i}/door-lock/alarm-logs?page_no=1&page_size={size}",
        f"/v1.0/devices/{i}/door-lock/alarm-logs?page_no=1&page_size={size}",
    ], token, errors)

    if debug:
        report["openLogsSample"] = open_logs[:2]
        report["alarmLogsSample"] = alarm_logs[:2]

    events = []
    for item in open_logs:
        if not isinstance(item, dict):
            continue
        t = _item_time_ms(item)
        if not t or t < since:
            continue
        status_obj = item.get("status") if isinstance(item.get("status"), dict) else {}
        code = str(status_obj.get("code") or item.get("code") or item.get("dp_code") or item.get("unlock_type") or "unlock")
        value = status_obj.get("value", item.get("value", ""))
        label = METHOD_LABELS.get(code, code.removeprefix("unlock_").replace("_", " "))
        guest = _user_name(item)
        rid = item.get("log_id") or item.get("id") or item.get("record_id") or f"{code}|{value}|{t}"
        events.append({
            "record_id": f"open:{rid}", "time_ms": t, "type": "unlock", "method": code, "result": "success",
            "guest": guest, "title": "Door unlocked",
            "body": f"{name} was unlocked with {label}" + (f" ({guest})" if guest else "") + ".",
            "notif": "unlock", "raw": item,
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
        events.append({
            "record_id": f"alarm:{rid}", "time_ms": t, "type": "alert", "method": None, "result": "alert",
            "guest": None, "title": "Lock alert", "body": f"{name}: {_alarm_text(code, value)}.",
            "notif": "alert", "raw": item,
        })

    report["eventsInWindow"] = len(events)

    for ev in events:
        rows = [
            EntryLog(
                admin_id=a, lock_device_id=lock.id, property_id=lock.property_id, guest_name=ev["guest"],
                event_type=ev["type"], access_method=ev["method"], result=ev["result"],
                event_time=datetime.fromtimestamp(ev["time_ms"] / 1000, tz=timezone.utc),
                tuya_record_id=ev["record_id"], raw_event=ev["raw"],
            )
            for a in recipients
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

        notices += [Notice(r["admin_id"], ev["title"], ev["body"], ev["notif"], r["id"]) for r in inserted]

        try:
            ActivityLog.objects.create(
                admin_id=recipients[0], property_id=lock.property_id, unit_id=lock.unit_id, lock_id=lock.id,
                activity_type="door_unlocked" if ev["type"] == "unlock" else "lock_alert",
                title=ev["title"], description=ev["body"], authentication_method=ev["method"], status=ev["result"],
            )
        except Exception as error:
            errors.append({"api": "activity_logs", "message": str(error)})

    if updates:
        # updated_at lets the app's change check notice the new battery/online state.
        SmartLock.objects.filter(id=lock.id).update(**updates, updated_at=datetime.now(timezone.utc))

    send_notices(notices)
    report["notificationsSent"] = len(notices)
    if errors:
        report["errors"] = errors
    return report


def sync_all(debug=False):
    locks = list(SmartLock.objects.exclude(device_id__isnull=True).exclude(device_id=""))

    property_ids = {l.property_id for l in locks if l.property_id}
    recipients_by_property = {}
    for prop in Property.objects.filter(id__in=property_ids):
        recipients_by_property[prop.id] = list(dict.fromkeys(a for a in (prop.created_by, prop.admin_id) if a))

    token = tuya.get_access_token()
    reports = []

    for lock in locks:
        recipients = recipients_by_property.get(lock.property_id, [])
        if not recipients:
            continue
        try:
            reports.append(_sync_lock(lock, recipients, token, debug))
        except Exception as error:
            logger.exception("Lock sync failed for %s", lock.id)
            reports.append({"lock": lock.lock_name, "error": _err(error).get("message")})

    purged = purge_expired_guests()

    return {"success": True, "locks": len(reports), "guestsPurged": purged, **({"reports": reports} if debug else {})}


def purge_expired_guests():
    """Delete checked-out guest records whose retention period has ended."""
    try:
        deleted, _ = Guest.objects.filter(deletion_scheduled_at__isnull=False,
                                          deletion_scheduled_at__lte=datetime.now(timezone.utc)).delete()
        return deleted
    except Exception:
        logger.exception("Purging expired guests failed")
        return 0
