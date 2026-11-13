"""Guest automation: PINs for check-in day, check-out (manual, early or automatic) and PIN revocation.

- issue_guest_pin: one PIN, valid from check-in to check-out, put on every lock the guest uses.
- checkout_guest: marks the guest checked out, schedules data deletion, deletes their PINs from the locks.
- auto_checkout_overdue: checks out guests whose check-out time has passed (run by the event sync).
"""
import logging
from datetime import datetime, timedelta, timezone

from django.conf import settings
from django.db.models import Q

from . import pins, tuya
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
    A property with a single lock always uses it."""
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


def retention_months(property_obj):
    owner = (property_obj.created_by or property_obj.admin_id) if property_obj else None
    row = AdminSettings.objects.filter(admin_id=owner).first() if owner else None
    months = row.guest_data_retention_months if row and row.guest_data_retention_months else None
    return max(1, months or settings.GUEST_RETENTION_MONTHS)


def _recipients(property_obj):
    if not property_obj:
        return []
    return list(dict.fromkeys(a for a in (property_obj.created_by, property_obj.admin_id) if a))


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
    window = pins.resolve_window(guest.check_in, guest.check_out)
    if not window:
        return {"pin": None, "locks": [], "failed": [{"lock": None, "error": "Check-out must be after check-in."}]}
    effective, invalid = window
    locks = guest_locks(guest)
    if not locks:
        return {"pin": None, "locks": [], "failed": [{"lock": None, "error": "No smart lock is set up for this property."}]}

    pin = pins.generate_pin()
    label = (f"{guest_name(guest)} {guest.booking_reference or ''}").strip()[:settings.PIN_LABEL_MAX_LENGTH]
    done, failed = [], []

    for lock in locks:
        try:
            tuya_id = pins.create_tuya_pin(lock.device_id, token, pin, label, effective, invalid)
        except Exception as error:
            logger.exception("Creating guest PIN on %s failed", lock.lock_name)
            failed.append({"lock": lock.lock_name, "error": tuya.describe_error(error) if isinstance(error, tuya.TuyaApiError) else str(error)[:200]})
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
        "validFrom": pins._ts(effective).isoformat(),
        "validUntil": pins._ts(invalid).isoformat(),
    }


def revoke_guest_pins(guest, token=None):
    """Delete the guest's active PINs from the locks. Returns (revoked, failed)."""
    rows = list(LockPasscode.objects.filter(guest_id=guest.id, status="active"))
    if not rows:
        return 0, 0
    locks = {l.id: l for l in SmartLock.objects.filter(id__in={r.lock_id for r in rows})}
    revoked, failed = [], 0
    for row in rows:
        lock = locks.get(row.lock_id)
        try:
            if row.tuya_password_id and lock and lock.device_id:
                token = token or tuya.get_access_token()
                pins.delete_tuya_pin(lock.device_id, token, row.tuya_password_id)
            revoked.append(row.id)
        except Exception:
            failed += 1
            logger.exception("Could not revoke PIN %s for guest %s", row.id, guest.id)
    if revoked:
        LockPasscode.objects.filter(id__in=revoked).update(status="revoked", updated_at=_now())
    return len(revoked), failed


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

    try:
        revoked, failed = revoke_guest_pins(guest, token)
    except Exception:
        logger.exception("Revoking PINs at check-out failed")
        revoked, failed = 0, 1

    name = guest_name(guest)
    title = {"early": "Early check-out", "auto": "Guest checked out automatically"}.get(mode, "Guest checked out")
    pin_text = f" {revoked} PIN(s) revoked." if revoked else ""
    if failed:
        pin_text += f" {failed} PIN(s) could not be removed from the lock; they expire at the booked check-out time."
    _activity(prop, guest, "guest_checked_out", title, f"{name} checked out.{pin_text}", status=mode)

    return {"revoked": revoked, "failed": failed, "retentionMonths": months,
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


def auto_checkin_due():
    """Move reserved guests to checked in once their check-in time arrives (run by the sync).
    The Check In button in the app still works for early arrivals."""
    now = _now()
    due = list(Guest.objects.filter(status="reserved", check_in__isnull=False, check_in__lte=now,
                                    check_out__gt=now)[:50])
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


def auto_checkout_overdue():
    """Check out guests whose check-out time passed (plus a grace period). Run every minute by the sync."""
    cutoff = _now() - timedelta(minutes=settings.AUTO_CHECKOUT_GRACE_MINUTES)
    overdue = list(Guest.objects.filter(status__in=ACTIVE, check_out__isnull=False, check_out__lt=cutoff)[:50])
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


def guests_due_for_pin(tz, send_hour):
    """Active guests with an email whose check-in day has reached send_hour (local time),
    or who check in within the next few hours, and who have not been sent a PIN yet."""
    now = _now()
    local_now = now.astimezone(tz)
    candidates = Guest.objects.filter(
        Q(status__in=ACTIVE), pin_sent_at__isnull=True, check_in__isnull=False, check_out__gt=now,
    ).exclude(email__isnull=True).exclude(email="")

    due = []
    for guest in candidates[:200]:
        local_in = guest.check_in.astimezone(tz)
        if (local_in.date() < local_now.date()
                or (local_in.date() == local_now.date() and local_now.hour >= send_hour)
                or guest.check_in - now <= timedelta(hours=settings.PIN_SEND_HOURS_BEFORE)):
            due.append(guest)
    return due
