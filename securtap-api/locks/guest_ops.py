"""Guest automation: PINs for check-in day, check-out (manual, early or automatic) and PIN revocation.

- issue_guest_pin: one PIN, valid from check-in to check-out, put on every lock the guest uses.
- checkout_guest: marks the guest checked out, schedules data deletion, deletes their PINs from the locks.
- auto_checkout_overdue: checks out guests whose check-out time has passed (run by the event sync).
"""
import logging
from datetime import datetime, timedelta, timezone

from django.conf import settings
from django.db.models import Q

from . import pins, tuya, workspace
from .models import ActivityLog, AdminSettings, Guest, LockPasscode, Property, SmartLock
from .notify import Notice, send_notices

logger = logging.getLogger(__name__)

ACTIVE = ("reserved", "checked_in")


def _now():
    return datetime.now(timezone.utc)


def guest_name(guest):
    return f"{guest.first_name or ''} {guest.last_name or ''}".strip() or "Guest"


def guest_locks(guest):
    """Locks the guest needs: their unit's lock plus shared doors (locks without a unit).
    A property with a single lock always uses it. A guest without a property has no locks."""
    if not guest.property_id:
        return []
    locks = list(
        SmartLock.objects.filter(property_id=guest.property_id).exclude(device_id__isnull=True).exclude(device_id="")
    )
    if guest.unit_id:
        unit = str(guest.unit_id)
        chosen = [l for l in locks if l.unit_id is None or str(l.unit_id) == unit]
    else:
        chosen = [l for l in locks if l.unit_id is None]
    if not chosen and len(locks) == 1:
        chosen = locks
    return chosen


def retention_months(property_obj=None):
    """One shared workspace: the retention period most recently saved by any admin."""
    row = AdminSettings.objects.filter(guest_data_retention_months__isnull=False).order_by("-updated_at").first()
    months = row.guest_data_retention_months if row and row.guest_data_retention_months else None
    return max(1, months or settings.GUEST_RETENTION_MONTHS)


def _recipients(property_obj):
    return workspace.recipients(property_obj)


def _activity(property_obj, guest, kind, title, text, status=None):
    recipients = _recipients(property_obj)
    try:
        ActivityLog.objects.create(
            admin_id=recipients[0] if recipients else None, property_id=guest.property_id,
            unit_id=guest.unit_id, guest_id=guest.id, activity_type=kind, title=title,
            description=text, status=status,
        )
        send_notices([Notice(a, title, text, kind) for a in recipients])
    except Exception:
        logger.exception("Recording guest activity failed")


# ---------------------------------------------------------------------------
# PINs
# ---------------------------------------------------------------------------

def issue_guest_pin(guest, token):
    """Create one PIN on each of the guest's locks, valid from check-in to check-out.

    Returns {"pin", "locks": [names], "failed": [{"lock", "error"}], "validFrom", "validUntil"}.
    "pin" is None when no lock accepted it.
    """
    # The PIN works from the moment it is sent: a few minutes before check-in (so a guest
    # arriving slightly early is not stuck at the door), or right away after an early Check In.
    start = min(_now(), guest.check_in) if guest.check_in else _now()
    window = pins.resolve_window(start, guest.check_out)
    if not window:
        return {"pin": None, "locks": [], "failed": [{"lock": None, "error": "Check-out must be after check-in."}]}
    effective, invalid = window
    locks = guest_locks(guest)
    if not locks:
        return {"pin": None, "locks": [], "failed": [{"lock": None, "error": "No smart lock is set up for this property."}]}

    pin = pins.generate_pin()
    label = (f"{guest_name(guest)} {guest.booking_reference or ''}").strip()[:settings.PIN_LABEL_MAX_LENGTH]
    done, failed, offline = [], [], []

    for lock in locks:
        try:
            tuya_id = pins.create_tuya_pin(lock.device_id, token, pin, label, effective, invalid)
        except Exception as error:
            logger.exception("Creating guest PIN on %s failed", lock.lock_name)
            message = tuya.describe_error(error) if isinstance(error, tuya.TuyaApiError) else str(error)[:200]
            backup = _offline_pin_backup(lock, token, label, effective, invalid, guest)
            if backup:
                offline.append(backup)
            else:
                failed.append({"lock": lock.lock_name, "error": message})
            continue
        try:
            LockPasscode.objects.create(
                lock_id=lock.id, property_id=lock.property_id, guest_id=guest.id, label=label,
                passcode=pin, status="active", valid_from=pins._ts(effective), valid_until=pins._ts(invalid),
                tuya_password_id=tuya_id,
            )
            done.append(lock.lock_name or "Door")
        except Exception:
            logger.exception("Saving guest PIN failed; removing it from the lock")
            try:
                pins.delete_tuya_pin(lock.device_id, token, tuya_id)
            except Exception:
                logger.exception("Could not remove unsaved guest PIN")
            failed.append({"lock": lock.lock_name, "error": "Could not save the PIN."})

    return {
        "pin": pin if done else None,
        "locks": done,
        "failed": failed,
        # [{"lock", "pin", "validFrom", "validUntil"}]: doors that were offline and got an offline PIN.
        "offline": offline,
        "validFrom": pins._ts(effective).isoformat(),
        "validUntil": pins._ts(invalid).isoformat(),
    }


def _offline_pin_backup(lock, token, label, effective, invalid, guest):
    """When the normal PIN could not reach an offline lock, try a Tuya offline PIN.
    Returns {"lock", "pin", "validFrom", "validUntil"} or None."""
    if not settings.OFFLINE_PIN_FALLBACK:
        return None
    # Only for a lock that is really offline: an online lock that refused the PIN has
    # a different problem (permissions, busy) that an offline PIN would not fix.
    if tuya.get_device_online(lock.device_id, token) is True:
        return None
    try:
        made = pins.create_offline_pin(lock.device_id, token, label, effective, invalid)
    except Exception:
        logger.exception("Offline PIN for %s failed too", lock.lock_name)
        return None
    try:
        LockPasscode.objects.create(
            lock_id=lock.id, property_id=lock.property_id, guest_id=guest.id, label=label,
            passcode=made["pin"], status="active", kind="offline",
            valid_from=pins._ts(made["effective"]), valid_until=pins._ts(made["invalid"]),
            tuya_password_id=None,  # offline PINs are not in the lock's online PIN list
        )
    except Exception:
        # The offline PIN works anyway; it just will not be listed in the app.
        logger.exception("Saving the offline PIN record for %s failed", lock.lock_name)
    return {
        "lock": lock.lock_name or "Door",
        "pin": made["pin"],
        "validFrom": pins._ts(made["effective"]).isoformat(),
        "validUntil": pins._ts(made["invalid"]).isoformat(),
    }


def revoke_guest_pins(guest, token=None):
    """Delete the guest's active PINs from the locks. Returns (revoked, failed)."""
    rows = list(LockPasscode.objects.filter(guest_id=guest.id, status="active"))
    if not rows:
        return 0, 0
    locks = {l.id: l for l in SmartLock.objects.filter(id__in={r.lock_id for r in rows})}
    revoked, failed = 0, 0
    by_lock = {}
    for row in rows:
        if row.kind == "offline":
            failed += 1  # cannot be removed; stays active until it expires
            continue
        by_lock.setdefault(row.lock_id, []).append(row)
    for lock_id, lock_rows in by_lock.items():
        lock = locks.get(lock_id)
        try:
            states = {}
            if lock and lock.device_id and any(r.tuya_password_id for r in lock_rows):
                token = token or tuya.get_access_token()
                # Confirmed against the lock; ones it has not dropped yet stay "revoking".
                states = pins.delete_and_confirm(lock.device_id, token, [r.tuya_password_id for r in lock_rows])
            pins.record_removal(lock_rows, states)
            revoked += len(lock_rows)
        except Exception:
            failed += len(lock_rows)
            logger.exception("Could not revoke PINs on lock %s for guest %s", lock_id, guest.id)
    return revoked, failed


def reset_lock_pins(lock, token, keep_tuya_ids=()):
    """Delete every temporary PIN on the lock (the ones Tuya lists, including PINs made
    outside the app) except keep_tuya_ids. The lock's own admin/master code is not a
    temporary PIN and is not touched. Returns (deleted, failed)."""
    keep = {str(k) for k in keep_tuya_ids if k}
    try:
        on_lock = pins.list_tuya_pins(lock.device_id, token)
    except Exception:
        logger.exception("Listing PINs on %s failed; deleting the PINs the app knows about", lock.lock_name)
        on_lock = None

    deleted, failed_ids = 0, set()
    if on_lock is None:
        rows = LockPasscode.objects.filter(lock_id=lock.id, status="active").exclude(tuya_password_id__isnull=True)
        targets = {r.tuya_password_id for r in rows} - keep
    else:
        targets = {
            str(p.get("id")) for p in on_lock
            if p.get("id") is not None and not pins._expired(p)
            and pins._phase(p) not in pins.PHASE_GONE and pins._phase(p) != pins.PHASE_PENDING_DELETE
        } - keep

    for tuya_id in targets:
        try:
            pins.delete_tuya_pin(lock.device_id, token, tuya_id)
            deleted += 1
        except Exception:
            failed_ids.add(tuya_id)
            logger.exception("Could not delete PIN %s from %s", tuya_id, lock.lock_name)

    # Check which deletes the lock has not applied yet: those PINs can still open the door,
    # so they become "revoking" and the scheduled sync keeps checking until they are gone.
    pending = set()
    sent = targets - failed_ids
    if sent:
        try:
            states = pins.pin_states(lock.device_id, token, sent)
            pending = {tid for tid, s in states.items() if s != pins.GONE}
        except Exception:
            pending = set(sent)
            logger.exception("Could not check the PIN list on %s after the reset", lock.lock_name)

    rows = LockPasscode.objects.filter(lock_id=lock.id, status="active").exclude(kind="offline").exclude(
        tuya_password_id__in=keep | failed_ids
    )
    now = _now()
    rows.filter(tuya_password_id__in=pending).update(status="revoking", delete_requested_at=now, updated_at=now)
    rows.exclude(tuya_password_id__in=pending).update(status="revoked", updated_at=now)
    return deleted, len(failed_ids)


def reset_pins_after_checkout(guest, token=None):
    """At check-out: wipe all PINs on the guest's door(s), so no old PIN keeps working.
    PINs of other guests who are still staying (e.g. on a shared front door) are kept.
    Returns (deleted, failed, locks_reset)."""
    lock_ids = {l.id for l in guest_locks(guest)}
    lock_ids |= set(LockPasscode.objects.filter(guest_id=guest.id, status="active").values_list("lock_id", flat=True))
    locks = [l for l in SmartLock.objects.filter(id__in=lock_ids) if l.device_id]
    if not locks:
        return 0, 0, []

    staying = Guest.objects.filter(status__in=ACTIVE, check_out__gt=_now()).exclude(id=guest.id).values_list("id", flat=True)
    deleted = failed = 0
    names = []
    for lock in locks:
        keep = LockPasscode.objects.filter(
            lock_id=lock.id, status="active", guest_id__in=list(staying)
        ).values_list("tuya_password_id", flat=True)
        token = token or tuya.get_access_token()
        d, f = reset_lock_pins(lock, token, keep)
        deleted, failed = deleted + d, failed + f
        names.append(lock.lock_name or "Door")
    return deleted, failed, names


# ---------------------------------------------------------------------------
# Check-out
# ---------------------------------------------------------------------------

def checkout_guest(guest, mode="manual", token=None):
    """mode: "manual", "early" or "auto". Revokes PINs and schedules deletion of the guest's data."""
    now = _now()
    prop = Property.objects.filter(id=guest.property_id).first()
    months = retention_months(prop)

    guest.status = "checked_out"
    guest.check_out_date = now
    guest.archived_at = now
    guest.deletion_scheduled_at = now + timedelta(days=round(months * 30.44))
    guest.updated_at = now
    guest.save(update_fields=["status", "check_out_date", "archived_at", "deletion_scheduled_at", "updated_at"])

    reset_names = []
    try:
        if settings.RESET_PINS_ON_CHECKOUT:
            revoked, failed, reset_names = reset_pins_after_checkout(guest, token)
            # Anything of this guest's that was not on a reachable lock.
            r2, f2 = revoke_guest_pins(guest, token)
            revoked, failed = revoked + r2, failed + f2
        else:
            revoked, failed = revoke_guest_pins(guest, token)
    except Exception:
        logger.exception("Removing PINs at check-out failed")
        revoked, failed = 0, 1

    name = guest_name(guest)
    title = {"early": "Early check-out", "auto": "Guest checked out automatically"}.get(mode, "Guest checked out")
    if reset_names:
        pin_text = f" All PINs on {', '.join(reset_names)} were reset ({revoked} deleted)."
    else:
        pin_text = f" {revoked} PIN(s) revoked." if revoked else ""
    if failed:
        pin_text += f" {failed} PIN(s) could not be removed from the lock; they expire at the booked check-out time."
    _activity(prop, guest, "guest_checked_out", title, f"{name} checked out.{pin_text}", status=mode)

    return {"revoked": revoked, "failed": failed, "retentionMonths": months, "resetLocks": reset_names,
            "deletionScheduledAt": guest.deletion_scheduled_at.isoformat()}


def cancel_booking(guest, reason="", token=None):
    """Cancel a booking that has not checked in yet. Deletes any PIN already sent
    and schedules the record for deletion like a checked-out guest."""
    now = _now()
    prop = Property.objects.filter(id=guest.property_id).first()
    months = retention_months(prop)

    guest.status = "cancelled"
    guest.archived_at = now
    guest.deletion_scheduled_at = now + timedelta(days=round(months * 30.44))
    guest.updated_at = now
    fields = ["status", "archived_at", "deletion_scheduled_at", "updated_at"]
    reason = (reason or "").strip()[:500]
    if reason:
        stamp = now.strftime("%Y-%m-%d")
        guest.notes = f"{guest.notes}\n\n" if guest.notes else ""
        guest.notes += f"Booking cancelled {stamp}: {reason}"
        fields.append("notes")
    guest.save(update_fields=fields)

    try:
        revoked, failed = revoke_guest_pins(guest, token)
    except Exception:
        logger.exception("Revoking PINs at cancellation failed")
        revoked, failed = 0, 1

    pin_text = f" {revoked} PIN(s) revoked." if revoked else ""
    if failed:
        pin_text += f" {failed} PIN(s) could not be removed from the lock; they expire at the booked check-out time."
    reason_text = f" Reason: {reason}" if reason else ""
    _activity(prop, guest, "booking_cancelled", "Booking cancelled",
              f"{guest_name(guest)} ({guest.booking_reference or 'no ref.'}) cancelled.{reason_text}{pin_text}",
              status="cancelled")

    return {"revoked": revoked, "failed": failed, "retentionMonths": months,
            "deletionScheduledAt": guest.deletion_scheduled_at.isoformat()}


def auto_checkin_due(property_ids=None):
    """Move reserved guests to checked in once their check-in time arrives (run by the sync).
    The Check In button in the app still works for early arrivals."""
    now = _now()
    # Guests from the form who are not assigned to a property yet wait for the owner.
    qs = Guest.objects.filter(status="reserved", check_in__isnull=False, check_in__lte=now, check_out__gt=now,
                              property_id__isnull=False)
    if property_ids is not None:
        qs = qs.filter(property_id__in=property_ids)
    due = list(qs[:50])
    for guest in due:
        try:
            guest.status = "checked_in"
            guest.check_in_date = now
            guest.updated_at = now
            guest.save(update_fields=["status", "check_in_date", "updated_at"])
            prop = Property.objects.filter(id=guest.property_id).first()
            _activity(prop, guest, "guest_checked_in", "Guest checked in",
                      f"{guest_name(guest)} was checked in automatically at their check-in time.", status="auto")
        except Exception:
            logger.exception("Auto check-in failed for guest %s", guest.id)
    return len(due)


def auto_checkout_overdue(property_ids=None):
    """Check out guests whose check-out time passed (plus a grace period). Run every minute by the sync."""
    cutoff = _now() - timedelta(minutes=settings.AUTO_CHECKOUT_GRACE_MINUTES)
    qs = Guest.objects.filter(status__in=ACTIVE, check_out__isnull=False, check_out__lt=cutoff)
    if property_ids is not None:
        qs = qs.filter(property_id__in=property_ids)
    overdue = list(qs[:50])
    token = None
    for guest in overdue:
        try:
            if token is None and LockPasscode.objects.filter(guest_id=guest.id, status="active").exists():
                token = tuya.get_access_token()
            checkout_guest(guest, mode="auto", token=token)
        except Exception:
            logger.exception("Auto check-out failed for guest %s", guest.id)
    return len(overdue)


# ---------------------------------------------------------------------------
# Which guests get their PIN emailed now
# ---------------------------------------------------------------------------

def parse_offset(value):
    """"+08:00" -> timezone(+8h). Falls back to UTC."""
    try:
        sign = -1 if value.strip().startswith("-") else 1
        hours, minutes = value.strip().lstrip("+-").split(":")
        return timezone(sign * timedelta(hours=int(hours), minutes=int(minutes)))
    except Exception:
        return timezone.utc


def guests_due_for_pin(minutes_before=0):
    """Guests with an email and no PIN yet whose check-in time has arrived (or is within
    `minutes_before` minutes), plus guests already checked in early with the Check In button."""
    now = _now()
    return list(
        Guest.objects.filter(
            Q(status="checked_in") | Q(status="reserved", check_in__lte=now + timedelta(minutes=minutes_before)),
            pin_sent_at__isnull=True, check_in__isnull=False, check_out__gt=now, property_id__isnull=False,
        ).exclude(email__isnull=True).exclude(email="")[:200]
    )


# ---------------------------------------------------------------------------
# Offline lock before check-in
# ---------------------------------------------------------------------------

def _lock_is_offline(lock):
    return lock.status == "offline" or bool(lock.offline_notified)


def warn_offline_checkins():
    """Warn the owner (push + Recent Activities) when a guest who has not got their PIN
    yet checks in within OFFLINE_CHECKIN_WARN_HOURS and one of their locks is offline.
    Each guest is warned once. Run by the event sync, after lock states are refreshed.
    Returns the number of guests warned."""
    hours = settings.OFFLINE_CHECKIN_WARN_HOURS
    if hours <= 0:
        return 0
    now = _now()
    upcoming = Guest.objects.filter(
        status="reserved", pin_sent_at__isnull=True, offline_warning_sent_at__isnull=True,
        check_in__gt=now, check_in__lte=now + timedelta(hours=hours), property_id__isnull=False,
    )[:200]

    warned = 0
    for guest in upcoming:
        down = [l for l in guest_locks(guest) if _lock_is_offline(l)]
        if not down:
            continue
        prop = Property.objects.filter(id=guest.property_id).first()
        doors = ", ".join(l.lock_name or "Door" for l in down)
        minutes = max(1, int((guest.check_in - now).total_seconds() // 60))
        when = f"{minutes // 60} h {minutes % 60} min" if minutes >= 60 else f"{minutes} min"
        backup = (" If it is still offline at PIN time, SecurTap emails the guest an offline PIN instead "
                  "(if the lock supports it).") if settings.OFFLINE_PIN_FALLBACK else ""
        _activity(
            prop, guest, "lock_offline_checkin", "Lock offline before check-in",
            f"{doors} {'is' if len(down) == 1 else 'are'} offline and {guest_name(guest)} checks in in {when}. "
            f"Check the Wi-Fi router / gateway power and touch the keypad.{backup}",
            status="warning",
        )
        guest.offline_warning_sent_at = now
        guest.save(update_fields=["offline_warning_sent_at"])
        warned += 1
    return warned
