"""PIN management through Tuya temporary passwords."""
import logging
import os
import secrets
import time
from datetime import datetime, timedelta, timezone

from django.conf import settings
from django.db import transaction
from Crypto.Cipher import AES
from Crypto.Util.Padding import pad, unpad

from . import tuya
from .errors import ApiError
from .models import ActivityLog, LockPasscode
from .notify import Notice, send_notices
from .tuya import TuyaApiError, encode_id

logger = logging.getLogger(__name__)

PIN_ACTIONS = ["pin_create", "pin_modify", "pin_revoke", "pin_regenerate", "pin_reset_all", "pin_offline_create",
               "pin_offline_clear", "pin_offline_cleared"]

# Wi-Fi lock phases: 0 deleted, 1 to be sent, 2 sent, 3 to be deleted.
# (Zigbee uses 4 = deleted and 5 = failed, so those count as gone too.)
PHASE_GONE = (0, 4, 5)
PHASE_PENDING_DELETE = 3


def pin_length():
    try:
        n = int(os.environ.get("TUYA_PIN_LENGTH", "6"))
    except ValueError:
        return 6
    return n if 6 <= n <= 8 else 6


def generate_pin():
    for _ in range(20):
        pin = "".join(str(secrets.randbelow(10)) for _ in range(pin_length()))
        digits = [int(c) for c in pin]
        same = len(set(digits)) == 1
        ascending = all(digits[i] == digits[i - 1] + 1 for i in range(1, len(digits)))
        descending = all(digits[i] == digits[i - 1] - 1 for i in range(1, len(digits)))
        if not (same or ascending or descending):
            return pin
    raise RuntimeError("Could not generate a PIN.")


def encrypt_pin(pin, ticket_key_hex):
    """Decrypt Tuya's ticket key with the access secret, then AES-ECB encrypt the PIN with it."""
    secret = settings.TUYA_ACCESS_SECRET.encode("utf-8")
    raw_key = unpad(AES.new(secret, AES.MODE_ECB).decrypt(bytes.fromhex(ticket_key_hex)), 16)
    encrypted = AES.new(raw_key, AES.MODE_ECB).encrypt(pad(pin.encode("utf-8"), 16))
    return encrypted.hex().upper()


def get_ticket(device_id, token):
    i = encode_id(device_id)
    data = tuya.try_attempts(
        [
            ("door-lock-password-ticket", "POST", f"/v1.0/devices/{i}/door-lock/password-ticket", {}),
            ("smart-lock-password-ticket", "POST", f"/v1.0/smart-lock/devices/{i}/password-ticket", {}),
        ],
        token,
        remember=f"tuya-api:ticket:{device_id}",
    )
    result = data.get("result") or {}
    if not isinstance(result.get("ticket_id"), str) or not isinstance(result.get("ticket_key"), str):
        raise RuntimeError("Tuya did not return a password ticket.")
    return result["ticket_id"], result["ticket_key"]


def create_tuya_pin(device_id, token, pin, name, effective, invalid):
    ticket_id, ticket_key = get_ticket(device_id, token)
    data = tuya.request(
        "POST",
        f"/v1.0/devices/{encode_id(device_id)}/door-lock/temp-password",
        token,
        {
            "name": name[:settings.PIN_NAME_MAX_LENGTH],
            "password": encrypt_pin(pin, ticket_key),
            "password_type": "ticket",
            "ticket_id": ticket_id,
            "effective_time": effective,
            "invalid_time": invalid,
        },
    )
    result = data.get("result") or {}
    password_id = result.get("id", result.get("pwd_id"))
    if password_id is None:
        raise RuntimeError("Tuya did not return a password ID.")
    return str(password_id)


def _hour_floor(seconds):
    return int(seconds) - int(seconds) % 3600


def _hour_ceil(seconds):
    seconds = int(seconds)
    return seconds if seconds % 3600 == 0 else seconds - seconds % 3600 + 3600


def create_offline_pin(device_id, token, name, effective, invalid, kind="multiple"):
    """Tuya offline temporary password for a lock with no internet. kind "multiple" is a
    normal offline PIN; kind "clear" is a one-time CLEAR CODE: typed on the keypad, it erases
    every offline PIN on that lock (the only way to remove them early).

    The lock checks it with its own algorithm, so only this server needs internet.
    Tuya works in whole hours: the start is rounded down and the end rounded up to the
    hour. Tuya chooses the digits. Returns {"pin", "id", "effective", "invalid"} (seconds).
    """
    start, end = _hour_floor(effective), _hour_ceil(invalid)
    data = tuya.request(
        "POST",
        f"/v1.1/devices/{encode_id(device_id)}/door-lock/offline-temp-password",
        token,
        {"type": kind, "name": name[:settings.PIN_NAME_MAX_LENGTH],
         "effective_time": start, "invalid_time": end},
    )
    result = data.get("result") or {}
    pin = result.get("offline_temp_password")
    if not pin:
        raise RuntimeError("Tuya did not return an offline PIN.")
    return {
        "pin": str(pin),
        "id": str(result.get("offline_temp_password_id") or ""),
        "effective": int(result.get("effective_time") or start),
        "invalid": int(result.get("invalid_time") or end),
    }


def modify_tuya_pin(device_id, token, password_id, pin, name, effective, invalid):
    ticket_id, ticket_key = get_ticket(device_id, token)
    tuya.request(
        "PUT",
        f"/v1.0/devices/{encode_id(device_id)}/door-lock/temp-passwords/{encode_id(password_id)}/modify-password",
        token,
        {
            "name": name[:settings.PIN_NAME_MAX_LENGTH],
            "password": encrypt_pin(pin, ticket_key),
            "password_type": "ticket",
            "ticket_id": ticket_id,
            "effective_time": effective,
            "invalid_time": invalid,
        },
    )


def delete_tuya_pin(device_id, token, password_id):
    tuya.request("DELETE", f"/v1.0/devices/{encode_id(device_id)}/door-lock/temp-passwords/{encode_id(password_id)}", token)


def clear_tuya_pins(device_id, token):
    tuya.request("POST", f"/v1.0/devices/{encode_id(device_id)}/door-lock/temp-passwords/rest-password", token, {})


def list_tuya_pins(device_id, token):
    data = tuya.request("GET", f"/v1.0/devices/{encode_id(device_id)}/door-lock/temp-passwords", token)
    result = data.get("result")
    if isinstance(result, list):
        return result
    if isinstance(result, dict) and isinstance(result.get("records"), list):
        return result["records"]
    return []


def _phase(pin):
    try:
        return int(pin.get("phase"))
    except (TypeError, ValueError):
        return None


def resolve_window(valid_from, valid_until):
    now = int(time.time())
    effective = now

    parsed_from = _parse_iso(valid_from)
    if parsed_from is not None:
        effective = max(now, int(parsed_from.timestamp()))

    invalid = effective + settings.PIN_DEFAULT_HOURS * 3600
    if valid_until not in (None, ""):
        parsed_until = _parse_iso(valid_until)
        if parsed_until is None:
            return None
        invalid = int(parsed_until.timestamp())

    if invalid <= effective + settings.PIN_MIN_SECONDS or invalid - effective > settings.PIN_MAX_DAYS * 24 * 3600:
        return None
    return effective, invalid


def _parse_iso(value):
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def clean_label(value, fallback):
    if not isinstance(value, str):
        return fallback
    return value.strip()[:settings.PIN_LABEL_MAX_LENGTH] or fallback


def _uuid_or_none(value):
    import uuid
    try:
        return uuid.UUID(str(value)) if value else None
    except ValueError:
        return None


def _ts(seconds):
    return datetime.fromtimestamp(seconds, tz=timezone.utc)


def _expired(pin):
    """True when Tuya still lists the PIN but its end time has passed (it cannot open the door)."""
    try:
        end = int(pin.get("invalid_time") or pin.get("invalidTime") or 0)
    except (TypeError, ValueError):
        return False
    if end > 10**12:  # milliseconds
        end //= 1000
    return 0 < end <= int(time.time())


def _describe(pin, error=None):
    return {
        "id": str(pin.get("id")),
        "name": pin.get("name") or "",
        "phase": _phase(pin),
        "error": (getattr(error, "tuya_message", None) or str(error))[:200] if error else None,
    }


def purge_lock_pins(device_id, token, keep_tuya_id):
    """Delete every PIN on the lock except keep_tuya_id, then list again to verify."""
    try:
        pins = list_tuya_pins(device_id, token)
        list_failed = False
    except Exception as error:
        logger.error("Listing PINs on the lock failed: %s", getattr(error, "tuya_message", error))
        pins, list_failed = [], True

    # Safety: if the PIN to keep is not in the list, ids do not line up, so do not delete by list.
    if not list_failed and keep_tuya_id and not any(str(p.get("id")) == keep_tuya_id for p in pins):
        logger.warning("New PIN missing from lock list; not deleting by list.")
        list_failed = True

    if list_failed:
        return {"deleted": 0, "remaining_ids": [], "pending": 0, "pending_ids": [], "list_failed": True,
                "verify_failed": True}

    deleted, errors, seen = 0, {}, set()
    for pin in pins:
        pid, phase = str(pin.get("id")), _phase(pin)
        if pid in seen or pid == keep_tuya_id or phase in PHASE_GONE or phase == PHASE_PENDING_DELETE:
            continue
        seen.add(pid)
        try:
            delete_tuya_pin(device_id, token, pid)
            deleted += 1
        except Exception as error:
            errors[pid] = error
            logger.error("Could not delete PIN %s (phase %s, name %r) from lock: %s",
                         pid, phase, pin.get("name"), getattr(error, "tuya_message", error))

    remaining_ids, problems, expired, pending, verify_failed = [], [], 0, 0, False
    pending_ids = []
    try:
        after = list_tuya_pins(device_id, token)
        pending_ids = [str(p.get("id")) for p in after if _phase(p) == PHASE_PENDING_DELETE and not _expired(p)]
        pending = len(pending_ids)
        for p in after:
            pid = str(p.get("id"))
            if pid == keep_tuya_id or _phase(p) in PHASE_GONE or _phase(p) == PHASE_PENDING_DELETE:
                continue
            if _expired(p):
                expired += 1  # still listed by Tuya, but past its end time: it cannot open the door
                continue
            remaining_ids.append(pid)
            problems.append(_describe(p, errors.get(pid)))
        if problems:
            logger.warning("PINs still on the lock after reset: %s", problems)
    except Exception:
        verify_failed = True

    return {"deleted": deleted, "remaining_ids": remaining_ids, "pending": pending, "pending_ids": pending_ids,
            "expired": expired, "problems": problems, "list_failed": False, "verify_failed": verify_failed}


# ---------------------------------------------------------------------------
# Confirmed deletion
# ---------------------------------------------------------------------------
# Tuya deletes a temporary PIN asynchronously: DELETE only queues it ("phase 3, to be
# deleted"), and the lock drops the PIN the next time it talks to the cloud. A sleeping
# battery lock can therefore still accept the old PIN for a while. So every deletion is
# checked against the lock's PIN list, re-sent if Tuya lost it, and PINs that are still
# waiting are kept as status "revoking" until the lock confirms (confirm_pending_deletes).

GONE, PENDING, PRESENT = "gone", "pending", "present"


def pin_states(device_id, token, tuya_ids):
    """{tuya_id: "gone" | "pending" | "present"} from one read of the lock's PIN list.
    A PIN past its end time counts as gone (it cannot open the door any more)."""
    wanted = {str(t) for t in tuya_ids if t}
    listed = {str(p.get("id")): p for p in list_tuya_pins(device_id, token) if str(p.get("id")) in wanted}
    states = {}
    for tid in wanted:
        p = listed.get(tid)
        if p is None or _phase(p) in PHASE_GONE or _expired(p):
            states[tid] = GONE
        elif _phase(p) == PHASE_PENDING_DELETE:
            states[tid] = PENDING
        else:
            states[tid] = PRESENT
    return states


def delete_and_confirm(device_id, token, tuya_ids):
    """Delete these PINs, then check the lock's list; a PIN Tuya still shows as active gets
    its delete sent once more. Returns {tuya_id: "gone" | "pending"}. A PIN that could not
    be checked counts as "pending", so it is followed up instead of being trusted."""
    ids = [str(t) for t in tuya_ids if t]
    if not ids:
        return {}
    refused = {}  # tuya_id -> the error Tuya gave (the PIN may already be gone: the check decides)
    for tid in ids:
        try:
            delete_tuya_pin(device_id, token, tid)
        except Exception as error:
            refused[tid] = error
            logger.warning("Deleting PIN %s returned an error: %s", tid, getattr(error, "tuya_message", error))
    states = {}
    for attempt in range(2):
        if settings.PIN_DELETE_CONFIRM_DELAY:
            time.sleep(settings.PIN_DELETE_CONFIRM_DELAY)
        try:
            states = pin_states(device_id, token, ids)
        except Exception:
            logger.exception("Could not check the lock's PIN list after deleting")
            return {tid: PENDING for tid in ids}
        still = [tid for tid, s in states.items() if s == PRESENT]
        if not still or attempt == 1:
            break
        for tid in still:  # Tuya did not register the delete: send it again
            try:
                delete_tuya_pin(device_id, token, tid)
                refused.pop(tid, None)
            except Exception as error:
                refused[tid] = error
                logger.exception("Re-sending the delete for PIN %s failed", tid)
    # Tuya refused every delete and the PIN is still active on the lock: that is a failure the
    # admin must see now (the PIN stays active in SecurTap), not something to wait for.
    for tid, s in states.items():
        if s == PRESENT and tid in refused:
            raise refused[tid]
    return {tid: (GONE if s == GONE else PENDING) for tid, s in states.items()}


def record_removal(rows, states):
    """Updates PIN rows after delete_and_confirm: gone -> revoked; otherwise -> revoking.
    Returns the number still waiting for the lock."""
    now = datetime.now(timezone.utc)
    waiting = 0
    for row in rows:
        if not row.tuya_password_id or states.get(str(row.tuya_password_id)) == GONE:
            row.status, row.delete_requested_at = "revoked", None
        else:
            row.status, row.delete_requested_at = "revoking", row.delete_requested_at or now
            waiting += 1
        row.updated_at = now
        row.save(update_fields=["status", "delete_requested_at", "updated_at"])
    return waiting


def confirm_pending_deletes():
    """Run by the scheduled sync: re-checks every PIN still "revoking", re-sends deletes
    Tuya lost, marks the confirmed ones revoked, and warns the admins once if a lock has
    not removed an old PIN within PIN_DELETE_WARN_MINUTES. Returns a short report."""
    from django.core.cache import cache
    from .models import SmartLock
    from . import workspace

    rows = list(LockPasscode.objects.filter(status="revoking"))
    if not rows:
        return {"waiting": 0}
    if tuya.over_budget():
        return {"waiting": len(rows), "skipped": "daily Tuya budget used up"}
    now = datetime.now(timezone.utc)
    locks = {l.id: l for l in SmartLock.objects.filter(id__in={r.lock_id for r in rows})}
    token = tuya.get_access_token()
    confirmed = waiting = 0
    by_lock = {}
    for row in rows:
        by_lock.setdefault(row.lock_id, []).append(row)
    for lock_id, lock_rows in by_lock.items():
        lock = locks.get(lock_id)
        if lock is None or not lock.device_id:
            for row in lock_rows:  # the lock was removed from SecurTap
                row.status, row.delete_requested_at = "revoked", None
                row.save(update_fields=["status", "delete_requested_at"])
            continue
        try:
            states = pin_states(lock.device_id, token, [r.tuya_password_id for r in lock_rows])
        except Exception:
            logger.exception("Checking pending PIN deletes on %s failed", lock.lock_name)
            waiting += len(lock_rows)
            continue
        resent = False
        for tid, state in states.items():
            if state == PRESENT:  # Tuya lost the delete: send it again
                try:
                    delete_tuya_pin(lock.device_id, token, tid)
                    resent = True
                except Exception:
                    logger.exception("Re-sending the delete for PIN %s failed", tid)
        if resent:
            try:
                states = pin_states(lock.device_id, token, [r.tuya_password_id for r in lock_rows])
            except Exception:
                logger.exception("Re-checking %s after re-sending deletes failed", lock.lock_name)
        waiting_rows = []
        for row in lock_rows:
            expired = row.valid_until is not None and row.valid_until <= now
            if states.get(str(row.tuya_password_id)) == GONE or expired:
                row.status, row.delete_requested_at, row.updated_at = "revoked", None, now
                row.save(update_fields=["status", "delete_requested_at", "updated_at"])
                confirmed += 1
            else:
                waiting_rows.append(row)
        waiting += len(waiting_rows)
        late = [r for r in waiting_rows if r.delete_requested_at
                and (now - r.delete_requested_at).total_seconds() >= settings.PIN_DELETE_WARN_MINUTES * 60]
        for row in late:
            key = f"pin-delete-warned:{row.id}"
            if cache.get(key):
                continue
            cache.set(key, True, 7 * 24 * 3600)
            name = lock.lock_name or "the lock"
            title = "Old PIN still on the lock"
            text = (f"\"{row.label}\" was deleted, but {name} has not confirmed it yet, so that PIN may still "
                    "open the door. Touch the keypad to wake the lock and check its Wi-Fi. If it stays, use "
                    "Reset all PINs on this lock.")
            try:
                from .models import Property
                prop = Property.objects.filter(id=lock.property_id).first()
                recipients = workspace.recipients(prop) if prop else []
                ActivityLog.objects.create(admin_id=recipients[0] if recipients else None, property_id=lock.property_id,
                                           lock_id=lock.id, activity_type="pin_delete_pending", title=title,
                                           description=text, status="warning")
                send_notices([Notice(admin_id=a, type="pin_delete_pending", title=title, body=text) for a in recipients])
            except Exception:
                logger.exception("Warning about a pending PIN delete failed")
    return {"waiting": waiting, "confirmed": confirmed}


def _mark_revoked(lock_id, ids=None, except_tuya_ids=None, pending_tuya_ids=()):
    # Offline PINs keep working until they expire, so they are never shown as revoked.
    # PINs the lock has not dropped yet (pending_tuya_ids) become "revoking" and are followed up.
    now = datetime.now(timezone.utc)
    qs = LockPasscode.objects.filter(lock_id=lock_id, status="active").exclude(kind="offline")
    if ids is not None:
        qs = qs.filter(id__in=ids)
    if except_tuya_ids:
        qs = qs.exclude(tuya_password_id__in=except_tuya_ids)
    pending = [str(p) for p in pending_tuya_ids if p]
    if pending:
        qs.filter(tuya_password_id__in=pending).update(status="revoking", delete_requested_at=now, updated_at=now)
        qs = qs.exclude(tuya_password_id__in=pending)
    qs.update(status="revoked", updated_at=now)


def _create_pin_flow(lock, device_id, token, label, guest_id, window):
    effective, invalid = window
    pin = generate_pin()
    tuya_password_id = create_tuya_pin(device_id, token, pin, label, effective, invalid)

    try:
        row = LockPasscode.objects.create(
            lock_id=lock.id, property_id=lock.property_id, guest_id=guest_id, label=label,
            passcode=pin, status="active", valid_from=_ts(effective), valid_until=_ts(invalid),
            tuya_password_id=tuya_password_id,
        )
    except Exception as error:
        logger.exception("Saving PIN record failed")
        # Do not leave an unknown working PIN on the lock.
        try:
            delete_tuya_pin(device_id, token, tuya_password_id)
        except Exception:
            logger.exception("Could not remove unsaved PIN from lock")
        raise ApiError("The PIN could not be saved, so it was removed from the lock. Check the lock_passcodes table.", 500) from error

    return {
        "pin": pin,
        "tuyaPasswordId": tuya_password_id,
        "passcodeId": str(row.id),
        "validFrom": _ts(effective).isoformat().replace("+00:00", "Z"),
        "validUntil": _ts(invalid).isoformat().replace("+00:00", "Z"),
    }


def _revoke_known_others(lock, device_id, token, keep_id):
    """Fallback when the lock's PIN list can not be read: delete the PINs this app knows about."""
    rows = list(LockPasscode.objects.filter(lock_id=lock.id, status="active").exclude(id=keep_id))
    removed, failed = [], 0
    for row in rows:
        try:
            if row.tuya_password_id:
                delete_tuya_pin(device_id, token, row.tuya_password_id)
            removed.append(row.id)
        except Exception:
            failed += 1
            logger.exception("Could not delete older PIN from lock")
    if removed:
        _mark_revoked(lock.id, ids=removed)
    return {"replaced": len(removed), "failed": failed, "pending": 0, "lookupFailed": False}


def _revoke_other_pins(lock, device_id, token, keep_id, keep_tuya_id):
    purge = purge_lock_pins(device_id, token, keep_tuya_id)

    if purge["list_failed"]:
        return _revoke_known_others(lock, device_id, token, keep_id)

    rows = LockPasscode.objects.filter(lock_id=lock.id, status="active").exclude(id=keep_id)
    ids = [r.id for r in rows if not r.tuya_password_id or r.tuya_password_id not in purge["remaining_ids"]]
    if ids:
        _mark_revoked(lock.id, ids=ids, pending_tuya_ids=purge["pending_ids"])

    return {"replaced": purge["deleted"], "failed": len(purge["remaining_ids"]),
            "pending": purge["pending"], "lookupFailed": False}


def _load_active_pin(lock, passcode_id):
    pid = _uuid_or_none(passcode_id)
    if pid is None:
        raise ApiError("Invalid PIN ID.", 400)
    row = LockPasscode.objects.filter(id=pid, lock_id=lock.id).first()
    if row is None:
        raise ApiError("PIN not found for this lock.", 404)
    if row.status != "active":
        raise ApiError("This PIN is no longer active.", 400)
    return row


def _refuse_offline(row):
    if getattr(row, "kind", "online") == "offline":
        raise ApiError(
            "This is an offline PIN, made while the lock had no internet. The lock checks it by itself, so "
            "SecurTap cannot change or delete it early: it stops working automatically at the end time shown "
            "on the PIN.", 400)


def handle_pin_action(action, body, lock, device_id, token):
    """Returns the JSON-able response dict. Raises ApiError / TuyaApiError on failure."""
    bad_window = ApiError("Choose a valid time window (at least 1 minute, at most 1 year).", 400)

    if action == "pin_create":
        window = resolve_window(body.get("validFrom"), body.get("validUntil"))
        if not window:
            raise bad_window

        created = _create_pin_flow(
            lock, device_id, token, clean_label(body.get("label"), "Guest PIN"),
            _uuid_or_none(body.get("guestId")), window,
        )
        cleanup = (
            _revoke_other_pins(lock, device_id, token, created["passcodeId"], created["tuyaPasswordId"])
            if body.get("replaceOthers") is True
            else {"replaced": 0, "failed": 0, "pending": 0, "lookupFailed": False}
        )
        return {"success": True, "action": action, "deviceId": device_id, **created, **cleanup}

    if action == "pin_modify":
        row = _load_active_pin(lock, body.get("passcodeId"))
        _refuse_offline(row)
        if not row.tuya_password_id:
            raise ApiError("This PIN was never sent to the lock. Revoke it and create a new one.", 400)

        window = resolve_window(body.get("validFrom") or row.valid_from, body.get("validUntil") or row.valid_until)
        if not window:
            raise bad_window

        label = clean_label(body.get("label"), row.label or "Guest PIN")
        modify_tuya_pin(device_id, token, row.tuya_password_id, row.passcode, label, *window)

        row.label = label
        row.valid_from = _ts(window[0])
        row.valid_until = _ts(window[1])
        row.updated_at = datetime.now(timezone.utc)
        row.save(update_fields=["label", "valid_from", "valid_until", "updated_at"])
        return {"success": True, "action": action, "deviceId": device_id}

    if action == "pin_revoke":
        row = _load_active_pin(lock, body.get("passcodeId"))
        _refuse_offline(row)
        states = delete_and_confirm(device_id, token, [row.tuya_password_id])
        waiting = record_removal([row], states)
        return {"success": True, "action": action, "deviceId": device_id, "pending": waiting,
                "confirmed": waiting == 0}

    if action == "pin_regenerate":
        row = _load_active_pin(lock, body.get("passcodeId"))
        if getattr(row, "kind", "online") == "offline":
            raise ApiError(
                "This is an offline PIN. The lock checks it by itself, so it cannot be replaced or cancelled early: "
                "it keeps working until its end time. Create a new PIN instead if the guest needs a different one.",
                400)
        window = resolve_window(None, row.valid_until)
        if not window:
            raise ApiError("This PIN is about to expire or has expired. Create a new PIN instead.", 400)

        # Create the replacement first so the guest is never left without access, then
        # remove ONLY the old PIN (other guests' PINs on a shared door stay).
        created = _create_pin_flow(lock, device_id, token, row.label or "Guest PIN", row.guest_id, window)
        states = delete_and_confirm(device_id, token, [row.tuya_password_id])
        waiting = record_removal([row], states)
        return {"success": True, "action": action, "deviceId": device_id, **created,
                "replaced": 1, "failed": 0, "pending": waiting, "lookupFailed": False}

    if action == "pin_offline_create":
        # An offline PIN on demand (Settings > Offline PINs): for a lock with no internet.
        # Tuya computes it on the server side and the lock checks it by itself, so only the
        # phone needs internet. It cannot be deleted early, so keep it short.
        try:
            hours = int(body.get("hours"))
        except (TypeError, ValueError):
            raise ApiError("Choose how long the offline PIN should work.", 400)
        if not 1 <= hours <= settings.OFFLINE_PIN_MAX_HOURS:
            raise ApiError(f"An offline PIN can work from 1 to {settings.OFFLINE_PIN_MAX_HOURS} hours.", 400)
        label = clean_label(body.get("label"), "Offline PIN")
        now = int(time.time())
        made = create_offline_pin(device_id, token, label, now, now + hours * 3600)
        row = LockPasscode.objects.create(
            lock_id=lock.id, property_id=lock.property_id, guest_id=_uuid_or_none(body.get("guestId")),
            label=label, passcode=made["pin"], status="active", kind="offline",
            valid_from=_ts(made["effective"]), valid_until=_ts(made["invalid"]), tuya_password_id=None,
        )
        return {"success": True, "action": action, "deviceId": device_id, "pin": made["pin"],
                "passcodeId": str(row.id), "label": label,
                "validFrom": _ts(made["effective"]).isoformat().replace("+00:00", "Z"),
                "validUntil": _ts(made["invalid"]).isoformat().replace("+00:00", "Z")}

    if action == "pin_offline_clear":
        # Offline PINs live only in the lock, so they cannot be deleted over the internet.
        # Tuya can give a one-time clear code instead: typed on the keypad, it erases every
        # offline PIN on this lock. It works for one hour.
        now = int(time.time())
        made = create_offline_pin(device_id, token, "Clear offline PINs", now, now + 3600, kind="clear")
        return {"success": True, "action": action, "deviceId": device_id, "clearCode": made["pin"],
                "validUntil": _ts(made["invalid"]).isoformat().replace("+00:00", "Z")}

    if action == "pin_offline_cleared":
        # The admin typed the clear code at the door: every offline PIN on this lock is gone.
        now = datetime.now(timezone.utc)
        cleared = LockPasscode.objects.filter(lock_id=lock.id, kind="offline", status="active").update(
            status="revoked", updated_at=now)
        return {"success": True, "action": action, "deviceId": device_id, "cleared": cleared}

    if action == "pin_reset_all":
        clear_error = None
        try:
            clear_tuya_pins(device_id, token)
        except Exception as error:
            clear_error = error

        # "Clear all" is not always reliable, so list what is really on the lock,
        # delete each remaining PIN, then check again.
        purge = purge_lock_pins(device_id, token, None)

        if not purge["list_failed"]:
            remaining = purge["remaining_ids"]
            _mark_revoked(lock.id, except_tuya_ids=remaining, pending_tuya_ids=purge["pending_ids"])
            return {"success": True, "action": action, "deviceId": device_id, "deleted": purge["deleted"],
                    "remaining": len(remaining), "pending": purge["pending"], "expired": purge["expired"],
                    "problems": purge["problems"], "verified": not purge["verify_failed"]}

        if clear_error is None:
            _mark_revoked(lock.id)
            return {"success": True, "action": action, "deviceId": device_id, "deleted": 0,
                    "remaining": 0, "pending": 0, "verified": False}

        # Both the list and clear-all failed: delete each PIN the app knows about.
        rows = list(LockPasscode.objects.filter(lock_id=lock.id, status="active").exclude(tuya_password_id__isnull=True))
        removed, failed = [], 0
        for row in rows:
            try:
                delete_tuya_pin(device_id, token, row.tuya_password_id)
                removed.append(row.id)
            except Exception:
                failed += 1
        if removed:
            _mark_revoked(lock.id, ids=removed)
        if not removed or failed:
            raise clear_error
        return {"success": True, "action": action, "deviceId": device_id, "deleted": len(removed),
                "remaining": 0, "pending": 0, "verified": False}

    raise ApiError("Unsupported action.", 400)


# ---------------------------------------------------------------------------
# Dashboard + notification for PIN actions (the PIN itself is never included)
# ---------------------------------------------------------------------------

def record_pin_activity(action, body, lock, actor_id, recipients):
    lock_name = lock.lock_name or "Your lock"
    label = body.get("label").strip()[:settings.PIN_LABEL_MAX_LENGTH] if isinstance(body.get("label"), str) and body.get("label").strip() else ""
    label_text = f' "{label}"' if label else ""

    texts = {
        "pin_create": ("pin_created", "PIN created", f"A new PIN{label_text} was added to {lock_name}."),
        "pin_modify": ("pin_updated", "PIN updated", f"A PIN on {lock_name} was changed."),
        "pin_revoke": ("pin_revoked", "PIN revoked", f"A PIN was deleted from {lock_name}."),
        "pin_regenerate": ("pin_regenerated", "PIN regenerated", f"A PIN on {lock_name} was replaced with a new one."),
        "pin_reset_all": ("pin_reset", "All PINs reset", f"Every PIN on {lock_name} was deleted."),
        "pin_offline_clear": ("pin_offline_clear", "Offline PIN clear code made",
                              f"A clear code for {lock_name} was made. Typed on the keypad, it removes every "
                              "offline PIN on that lock."),
        "pin_offline_cleared": ("pin_offline_cleared", "Offline PINs removed",
                                f"Every offline PIN on {lock_name} was cleared with a clear code at the door."),
        "pin_offline_create": ("pin_offline", "Offline PIN created",
                               f"An offline PIN{label_text} was made for {lock_name}. It works without internet "
                               "and cannot be deleted early."),
    }
    entry = texts.get(action)
    if not entry:
        return

    kind, title, text = entry

    ActivityLog.objects.create(
        admin_id=actor_id, property_id=lock.property_id, unit_id=lock.unit_id, lock_id=lock.id,
        activity_type=kind, title=title, description=text, authentication_method="pin", status="success",
    )
    send_notices([Notice(admin_id=a, type=kind, title=title, body=text) for a in recipients])
