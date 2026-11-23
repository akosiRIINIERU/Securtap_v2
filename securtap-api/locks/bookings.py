"""Double-booking protection: two active bookings may not use the same room at the same time.

"The same room" means:
- a property WITHOUT units is booked as a whole, so any two bookings there clash;
- a property WITH units is booked per unit, so only bookings for the same unit clash. A
  booking with no unit yet (e.g. from the Google Form) clashes with nothing until an admin
  picks its unit, and that save is checked.

A booking occupies the room from its check-in (or the moment it was checked in early,
whichever is earlier) until its check-out. Back-to-back stays are fine: a guest may check in
at 12:00 when the previous one checks out at 12:00.
"""
from datetime import timedelta, timezone

from django.conf import settings
from django.db import transaction
from django.db.models import Case, F, When
from django.db.models.functions import Coalesce, Least

from .models import Guest, Property, PropertyUnit

ACTIVE = ("reserved", "checked_in")


def occupied_from(guest):
    """When this booking starts holding the room."""
    if guest.status == "checked_in" and guest.check_in_date and guest.check_in:
        return min(guest.check_in, guest.check_in_date)
    return guest.check_in


def _room_bookings(property_id, unit_id):
    """Active bookings that share the room, annotated with held_from (see occupied_from),
    or None when nothing can clash (a unit not chosen yet at a property with units)."""
    qs = (
        Guest.objects.filter(property_id=property_id, status__in=ACTIVE, check_out__isnull=False)
        .annotate(held_from=Case(
            When(status="checked_in", then=Least(F("check_in"), Coalesce(F("check_in_date"), F("check_in")))),
            default=F("check_in"),
        ))
    )
    if PropertyUnit.objects.filter(property_id=property_id).exists():
        if not unit_id:
            return None
        qs = qs.filter(unit_id=unit_id)
    return qs


def find_conflict(property_id, unit_id, start, end, exclude_id=None):
    """The first active booking that holds the same room at some point between start and
    end, or None."""
    if not property_id or not start or not end or end <= start:
        return None
    if transaction.get_connection().in_atomic_block:
        # Two bookings saved at the same moment for the same property wait for each other,
        # so they cannot both pass the check.
        Property.objects.select_for_update().filter(id=property_id).first()
    qs = _room_bookings(property_id, unit_id)
    if qs is None:
        return None
    qs = qs.filter(held_from__lt=end, check_out__gt=start)
    if exclude_id:
        qs = qs.exclude(id=exclude_id)
    return qs.order_by("check_in").first()


def busy_periods(property_id, unit_id, start, end, exclude_id=None):
    """[(from, until)] the room is taken between start and end, sorted, touching or
    overlapping stays merged into one period."""
    qs = _room_bookings(property_id, unit_id)
    if qs is None:
        return []
    qs = qs.filter(held_from__lt=end, check_out__gt=start)
    if exclude_id:
        qs = qs.exclude(id=exclude_id)
    merged = []
    for b_from, b_until in sorted(qs.values_list("held_from", "check_out")):
        if merged and b_from <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b_until))
        else:
            merged.append((b_from, b_until))
    return merged


def availability(property_id, unit_id, start, end, exclude_id=None, horizon_days=60):
    """What is free around a refused booking [start, end):
    {"freeUntil": when the room stops being free after `start` (None if taken at `start`),
     "nextFree": (from, until) earliest stay of the same length starting at or after `start`
                  (None if nothing fits within horizon_days),
     "booked": [(from, until)] taken periods from a day before `start` to two weeks after `end`}"""
    length = end - start
    horizon = start + timedelta(days=horizon_days)
    periods = busy_periods(property_id, unit_id, start, horizon + length, exclude_id)

    free_until = None
    if periods and periods[0][0] > start:
        free_until = periods[0][0]

    t, next_free = start, None
    for b_from, b_until in periods:
        if b_from >= t + length:
            break
        t = max(t, b_until)
    if t <= horizon:
        next_free = (t, t + length)

    nearby = busy_periods(property_id, unit_id, start - timedelta(days=1), end + timedelta(days=14), exclude_id)
    return {"freeUntil": free_until, "nextFree": next_free, "booked": nearby[:8]}


def _length_text(delta):
    hours = round(delta.total_seconds() / 3600)
    if hours >= 24:
        days = round(hours / 24)
        return f"{days} day{'s' if days != 1 else ''}"
    return f"{hours} hour{'s' if hours != 1 else ''}"


def availability_text(info, start, end):
    """Plain-text lines for the guest email / admin message."""
    lines = []
    if info["booked"]:
        lines.append("Already booked:")
        lines += [f"  - {local_time(a)} to {local_time(b)}" for a, b in info["booked"]]
    if info["nextFree"]:
        a, b = info["nextFree"]
        lines.append(f"Earliest free check-in for a stay as long as yours ({_length_text(end - start)}): "
                     f"{local_time(a)} (check-out {local_time(b)}).")
    else:
        lines.append("There is no free time for a stay that long in the next 60 days.")
    if info["freeUntil"]:
        lines.append(f"Or a shorter stay: free from your check-in until {local_time(info['freeUntil'])}.")
    return "\n".join(lines)


def availability_json(info):
    pair = lambda p: {"from": p[0].isoformat(), "until": p[1].isoformat()} if p else None  # noqa: E731
    return {
        "freeUntil": info["freeUntil"].isoformat() if info["freeUntil"] else None,
        "nextFree": pair(info["nextFree"]),
        "booked": [pair(p) for p in info["booked"]],
    }


def local_time(value):
    """"Nov 23, 4:30 PM" in the property's local time (LOCAL_UTC_OFFSET, default +08:00)."""
    raw = getattr(settings, "LOCAL_UTC_OFFSET", "+08:00") or "+08:00"
    try:
        sign = -1 if raw.strip().startswith("-") else 1
        hours, minutes = raw.strip().lstrip("+-").split(":")
        tz = timezone(sign * timedelta(hours=int(hours), minutes=int(minutes)))
    except ValueError:
        tz = timezone.utc
    local = value.astimezone(tz)
    hour = local.hour % 12 or 12
    return f"{local:%b} {local.day}, {hour}:{local:%M} {'AM' if local.hour < 12 else 'PM'}"


def conflict_message(other, for_guest=True):
    """Explains the clash. for_guest=False words it for an admin (names the other guest)."""
    start, end = local_time(occupied_from(other)), local_time(other.check_out)
    if for_guest:
        return (f"Sorry, that property is already booked from {start} to {end}. "
                "Please choose a check-in after the other stay ends, or other dates.")
    name = f"{other.first_name or ''} {other.last_name or ''}".strip() or "Another guest"
    ref = f" ({other.booking_reference})" if other.booking_reference else ""
    return (f"Double booking: {name}{ref} already has this room from {start} to {end}. "
            "Choose times that do not overlap, or pick another unit.")


def conflict_details(other):
    return {
        "code": "booking_conflict",
        "conflict": {
            "guestId": str(other.id),
            "from": occupied_from(other).isoformat(),
            "until": other.check_out.isoformat(),
        },
    }

