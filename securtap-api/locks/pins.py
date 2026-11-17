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

PIN_ACTIONS = ["pin_create", "pin_modify", "pin_revoke", "pin_regenerate", "pin_reset_all"]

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


def create_offline_pin(device_id, token, name, effective, invalid):
    """Tuya offline temporary password ("multiple" use) for a lock with no internet.

    The lock checks it with its own algorithm, so only this server needs internet.
    Tuya works in whole hours: the start is rounded down and the end rounded up to the
    hour. Tuya chooses the digits. Returns {"pin", "id", "effective", "invalid"} (seconds).
    """
    start, end = _hour_floor(effective), _hour_ceil(invalid)
    data = tuya.request(
        "POST",
        f"/v1.1/devices/{encode_id(device_id)}/door-lock/offline-temp-password",
        token,
        {"type": "multiple", "name": name[:settings.PIN_NAME_MAX_LENGTH],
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
        return {"deleted": 0, "remaining_ids": [], "pending": 0, "list_failed": True, "verify_failed": True}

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
    try:
        after = list_tuya_pins(device_id, token)
        pending = sum(1 for p in after if _phase(p) == PHASE_PENDING_DELETE)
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

    return {"deleted": deleted, "remaining_ids": remaining_ids, "pending": pending, "expired": expired,
            "problems": problems, "list_failed": False, "verify_failed": verify_failed}


def _mark_revoked(lock_id, ids=None, except_tuya_ids=None):
    # Offline PINs keep working until they expire, so they are never shown as revoked.
    qs = LockPasscode.objects.filter(lock_id=lock_id, status="active").exclude(kind="offline")
    if ids is not None:
        qs = qs.filter(id__in=ids)
    if except_tuya_ids:
        qs = qs.exclude(tuya_password_id__in=except_tuya_ids)
    qs.update(status="revoked", updated_at=datetime.now(timezone.utc))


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
        _mark_revoked(lock.id, ids=ids)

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
        if row.tuya_password_id:
            delete_tuya_pin(device_id, token, row.tuya_password_id)
        _mark_revoked(lock.id, ids=[row.id])
        return {"success": True, "action": action, "deviceId": device_id}

    if action == "pin_regenerate":
        row = _load_active_pin(lock, body.get("passcodeId"))
        window = resolve_window(None, row.valid_until)
        if not window:
            raise ApiError("This PIN is about to expire or has expired. Create a new PIN instead.", 400)

        # Create the replacement first so the guest is never left without access.
        created = _create_pin_flow(lock, device_id, token, row.label or "Guest PIN", row.guest_id, window)
        cleanup = _revoke_other_pins(lock, device_id, token, created["passcodeId"], created["tuyaPasswordId"])
        return {"success": True, "action": action, "deviceId": device_id, **created, **cleanup}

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
            _mark_revoked(lock.id, except_tuya_ids=remaining)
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
