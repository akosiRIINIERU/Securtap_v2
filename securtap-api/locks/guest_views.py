"""Guest check-out from the app, and check-in-day PINs for the Gmail script."""
import hmac
import logging
import uuid

from django.conf import settings
from django.db.models import Q
from django.utils import timezone
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from . import guest_ops, tuya
from .data import owned_property_ids
from .models import Guest, Property

logger = logging.getLogger(__name__)


def _owned_guest(request, body):
    try:
        guest_id = uuid.UUID(str(body.get("guestId")))
    except ValueError:
        return None, Response({"error": "Invalid guest."}, status=400)
    guest = Guest.objects.filter(
        Q(property_id__in=owned_property_ids(request.user)) | Q(created_by=request.user.id), id=guest_id
    ).first()
    if guest is None:
        return None, Response({"error": "Guest not found."}, status=404)
    return guest, None


def _guest_json(guest):
    guest.refresh_from_db()
    return {f.name: getattr(guest, f.name) for f in Guest._meta.concrete_fields}


class GuestRefreshView(APIView):
    """POST /api/guests/refresh/  (signed in)

    Runs the guest automation for this owner's properties right away: check in guests
    whose check-in time came, check out guests past check-out (which resets their door
    PINs). The every-minute server check does the same; this makes the Guests and Home
    screens correct even if that check is not running. At most once every 30 s per user."""

    def post(self, request):
        from django.core.cache import cache

        key = f"guest-refresh:{request.user.id}"
        if cache.get(key):
            return Response({"success": True, "skipped": True})
        cache.set(key, True, 30)
        props = list(owned_property_ids(request.user))
        checked_in = guest_ops.auto_checkin_due(props)
        checked_out = guest_ops.auto_checkout_overdue(props)
        return Response({"success": True, "checkedIn": checked_in, "checkedOut": checked_out})


class GuestCancelView(APIView):
    """POST /api/guests/cancel/  {"guestId": "...", "reason": "optional"}

    Cancels a reservation (guest not checked in yet): deletes any PIN already
    sent from the locks and schedules the record for deletion."""

    def post(self, request):
        body = request.data if isinstance(request.data, dict) else {}
        guest, error = _owned_guest(request, body)
        if error:
            return error
        if guest.status == "cancelled":
            return Response({"error": "This booking is already cancelled."}, status=400)
        if guest.status != "reserved":
            return Response({"error": "Only bookings that have not checked in can be cancelled. Use Check Out instead."},
                            status=400)
        result = guest_ops.cancel_booking(guest, reason=str(body.get("reason") or ""))
        return Response({"success": True, **result, "guest": _guest_json(guest)})


class GuestCheckoutView(APIView):
    """POST /api/guests/checkout/  {"guestId": "...", "early": true|false}

    Checks the guest out now, deletes their PINs from the locks and schedules
    their data for deletion after the retention period."""

    def post(self, request):
        body = request.data if isinstance(request.data, dict) else {}
        guest, error = _owned_guest(request, body)
        if error:
            return error
        if guest.status == "checked_out":
            return Response({"error": "This guest is already checked out."}, status=400)
        if guest.status == "cancelled":
            return Response({"error": "This booking was cancelled."}, status=400)

        result = guest_ops.checkout_guest(guest, mode="early" if body.get("early") else "manual")
        return Response({"success": True, **result, "guest": _guest_json(guest)})


class GuestPinsDueView(APIView):
    """POST /api/internal/guest-pins/  header X-Form-Secret, body {"minutesBefore": 0}

    Called every 5 minutes by the Google Forms script. For each guest whose check-in
    time has arrived (or who was checked in early), creates their PIN on the locks and
    returns it so the script can email it from the owner's Gmail. Each guest is handled
    only once (pin_sent_at)."""

    authentication_classes = []
    permission_classes = [AllowAny]

    def post(self, request):
        secret = settings.FORM_SECRET
        provided = request.headers.get("X-Form-Secret", "")
        if not secret or not hmac.compare_digest(provided.encode(), secret.encode()):
            return Response({"error": "Unauthorized."}, status=401)

        body = request.data if isinstance(request.data, dict) else {}
        try:
            minutes_before = min(24 * 60, max(0, int(body.get("minutesBefore", 0))))
        except (TypeError, ValueError):
            minutes_before = 0

        due = guest_ops.guests_due_for_pin(minutes_before)
        if not due:
            return Response({"success": True, "pins": [], "problems": []})

        try:
            token = tuya.get_access_token()
        except Exception as error:
            logger.exception("Tuya token for guest PINs failed")
            return Response({"error": f"Could not reach Tuya: {error}"}, status=502)

        properties = {p.id: p for p in Property.objects.filter(id__in={g.property_id for g in due})}
        sent, problems = [], []

        for guest in due:
            name = guest_ops.guest_name(guest)
            try:
                result = guest_ops.issue_guest_pin(guest, token)
            except Exception as error:
                logger.exception("Issuing PIN for guest %s failed", guest.id)
                result = {"pin": None, "locks": [], "failed": [{"lock": None, "error": str(error)[:200]}]}

            offline = result.get("offline") or []
            if not result["pin"] and not offline:
                problems.append({"guest": name, "email": guest.email, "errors": result["failed"]})
                continue

            guest.pin_sent_at = timezone.now()
            guest.save(update_fields=["pin_sent_at"])
            prop = properties.get(guest.property_id)
            place = (prop.name or prop.property_name) if prop else None
            if result["pin"]:
                guest_ops._activity(
                    prop, guest, "pin_created", "Check-in PIN sent",
                    f"A PIN for {name} was put on {', '.join(result['locks'])} and emailed to the guest.",
                    status="success",
                )
            if offline:
                doors = ", ".join(o["lock"] for o in offline)
                guest_ops._activity(
                    prop, guest, "pin_offline", "Offline PIN sent",
                    f"{doors} had no internet, so {name} was emailed an offline PIN for it. It works without "
                    "internet but cannot be deleted early: it stops at the booked check-out time (rounded up to "
                    "the hour).",
                    status="warning",
                )
            sent.append({
                "guestId": str(guest.id),
                "guestName": name,
                "firstName": guest.first_name,
                "email": guest.email,
                "pin": result["pin"],
                "locks": result["locks"],
                "propertyName": place,
                "bookingReference": guest.booking_reference,
                "validFrom": result["validFrom"],
                "validUntil": result["validUntil"],
                "partialFailures": result["failed"],
                "offlinePins": offline,
            })

        return Response({"success": True, "pins": sent, "problems": problems})
