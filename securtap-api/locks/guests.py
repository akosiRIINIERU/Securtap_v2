"""Guest registration from a Google Form (via Apps Script).

The form has a "Which property" dropdown that the script fills with the property names
from the app (GET /api/form/properties/). The script sends the chosen name; a guest who
picks "Not sure" (or a name that no longer exists) is saved without a property, and an
admin assigns one in the app (Guests > guest > Assign property). Nothing is ever lost.
"""
import hmac
import logging
import re
import secrets
import string
import uuid
from datetime import datetime, timezone

from django.conf import settings
from django.db import transaction
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from . import bookings, workspace
from .models import ActivityLog, Guest, Property
from .notify import Notice, send_notices

logger = logging.getLogger(__name__)
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _parse(value):
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        d = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _text(body, key, limit):
    v = body.get(key)
    return v.strip()[:limit] if isinstance(v, str) and v.strip() else None


def _secret_ok(request):
    secret = settings.FORM_SECRET
    provided = request.headers.get("X-Form-Secret", "")
    return bool(secret) and hmac.compare_digest(provided.encode(), secret.encode())


def resolve_property(body):
    """The property a form response is for: by id (older scripts with PROPERTY_ID), else by
    the name chosen in the dropdown. None when not chosen or not found."""
    raw = body.get("propertyId")
    if raw:
        try:
            prop = Property.objects.filter(id=uuid.UUID(str(raw))).first()
        except ValueError:
            prop = None
        if prop:
            return prop
    return workspace.property_from_label(body.get("propertyName"))


class FormPropertiesView(APIView):
    """GET /api/form/properties/  header X-Form-Secret

    The property names for the forms' "Which property" dropdown, so a property added in the
    app shows up in the forms without editing the script."""

    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        if not _secret_ok(request):
            return Response({"error": "Unauthorized."}, status=401)
        labels = workspace.property_label_map()
        return Response({"properties": [{"id": str(pid), "label": label} for label, pid in labels.items()]})


def _log_rejected(prop, owner, first, last, check_in, check_out, other):
    """Tells the admins a form booking was refused because the dates were taken."""
    title = "Booking refused: dates taken"
    text = (f"{first} {last} tried to book {prop.name or prop.property_name or 'a property'} from "
            f"{bookings.local_time(check_in)} to {bookings.local_time(check_out)}. "
            + bookings.conflict_message(other, for_guest=False).replace("Double booking: ", "")
            + " The guest was emailed to choose other dates.")
    try:
        ActivityLog.objects.create(admin_id=owner, property_id=prop.id, activity_type="booking_conflict",
                                   title=title, description=text, status="warning", guest_id=other.id)
        send_notices([Notice(a, title, text, "booking_conflict") for a in workspace.recipients(prop)])
    except Exception:
        logger.exception("Booking conflict notification failed")


def _reference():
    now = datetime.now(timezone.utc)
    rnd = "".join(secrets.choice(string.ascii_uppercase + string.digits) for _ in range(4))
    return f"SEC-{now:%Y%m%d}-{rnd}"


class GuestRegistrationView(APIView):
    """POST /api/guest-registration/  header X-Form-Secret. Creates a 'reserved' guest."""

    authentication_classes = []
    permission_classes = [AllowAny]

    def post(self, request):
        if not _secret_ok(request):
            return Response({"error": "Unauthorized."}, status=401)

        body = request.data if isinstance(request.data, dict) else {}
        prop = resolve_property(body)
        property_id = prop.id if prop else None

        first = _text(body, "firstName", 80)
        last = _text(body, "lastName", 80)
        if not first or not last:
            return Response({"error": "First and last name are required."}, status=400)

        email = _text(body, "email", 120)
        if email and not EMAIL.match(email):
            return Response({"error": "Invalid email."}, status=400)

        check_in, check_out = _parse(body.get("checkIn")), _parse(body.get("checkOut"))
        if not check_in or not check_out or check_out <= check_in:
            return Response({"error": "Valid check-in and check-out dates are required."}, status=400)

        duplicate = Guest.objects.filter(
            property_id=property_id, first_name__iexact=first, last_name__iexact=last, check_in=check_in
        ).first()
        if duplicate:
            return Response({"success": True, "duplicate": True, "bookingReference": duplicate.booking_reference})

        owner = (prop.created_by or prop.admin_id) if prop else workspace.primary_admin_id()
        reference = _reference()

        with transaction.atomic():
            # Form bookings have no unit, so this only blocks whole-property bookings
            # (properties without units). Per-unit clashes are checked when an admin picks the unit.
            other = bookings.find_conflict(property_id, None, check_in, check_out)
            if other:
                _log_rejected(prop, owner, first, last, check_in, check_out, other)
                info = bookings.availability(property_id, None, check_in, check_out)
                return Response({
                    "error": bookings.conflict_message(other),
                    **bookings.conflict_details(other),
                    "availability": bookings.availability_json(info),
                    "availabilityText": bookings.availability_text(info, check_in, check_out),
                }, status=409)
            guest = Guest.objects.create(
                property_id=property_id, created_by=owner, first_name=first, last_name=last, email=email,
                phone=_text(body, "phone", 40), address=_text(body, "address", 200), booking_reference=reference,
                check_in=check_in, check_out=check_out, status="reserved",
                notes=(_text(body, "notes", 500) or "") + ("\n" if body.get("notes") else "") + "Registered via Google Form.",
                check_in_date=check_in, check_out_date=check_out,
            )

        place = (prop.name or prop.property_name or "a property") if prop else None
        if prop:
            title, text = "New guest registration", f"{first} {last} registered for {place}. Review and approve."
        else:
            chose = _text(body, "propertyName", 120)
            title = "New guest: assign a property"
            text = (f"{first} {last} registered" + (f" for \"{chose}\", which is not in SecurTap," if chose else
                    " without choosing a property") + ". Open Guests and tap Assign property.")
        recipients = workspace.recipients(prop)
        try:
            ActivityLog.objects.create(
                admin_id=owner, property_id=property_id, activity_type="guest_registered",
                title=title, description=text, status="reserved", guest_id=guest.id,
            )
            send_notices([Notice(a, title, text, "guest_registered") for a in recipients])
        except Exception:
            logger.exception("Guest registration notification failed")

        return Response({"success": True, "bookingReference": reference,
                         "propertyAssigned": prop is not None, "propertyName": place}, status=201)
