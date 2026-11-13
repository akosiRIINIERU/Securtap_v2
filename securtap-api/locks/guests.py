"""Guest registration from a Google Form (via Apps Script)."""
import hmac
import logging
import re
import secrets
import string
import uuid
from datetime import datetime, timezone

from django.conf import settings
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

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


def _reference():
    now = datetime.now(timezone.utc)
    rnd = "".join(secrets.choice(string.ascii_uppercase + string.digits) for _ in range(4))
    return f"SEC-{now:%Y%m%d}-{rnd}"


class GuestRegistrationView(APIView):
    """POST /api/guest-registration/  header X-Form-Secret. Creates a 'reserved' guest."""

    authentication_classes = []
    permission_classes = [AllowAny]

    def post(self, request):
        secret = settings.FORM_SECRET
        provided = request.headers.get("X-Form-Secret", "")
        if not secret or not hmac.compare_digest(provided.encode(), secret.encode()):
            return Response({"error": "Unauthorized."}, status=401)

        body = request.data if isinstance(request.data, dict) else {}

        try:
            property_id = uuid.UUID(str(body.get("propertyId")))
        except ValueError:
            return Response({"error": "Invalid property."}, status=400)

        prop = Property.objects.filter(id=property_id).first()
        if prop is None:
            return Response({"error": "Property not found."}, status=404)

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

        owner = prop.created_by or prop.admin_id
        reference = _reference()
        now = datetime.now(timezone.utc)

        method = str(body.get("paymentMethod") or "").strip().lower()
        method = "gcash" if "gcash" in method else "cash" if method else None

        guest = Guest.objects.create(
            property_id=property_id, created_by=owner, first_name=first, last_name=last, email=email,
            phone=_text(body, "phone", 40), address=_text(body, "address", 200), booking_reference=reference,
            check_in=check_in, check_out=check_out, payment_status="pending", status="reserved",
            payment_method=method,
            notes=(_text(body, "notes", 500) or "") + ("\n" if body.get("notes") else "") + "Registered via Google Form.",
            check_in_date=check_in, check_out_date=check_out,
        )

        title, text = "New guest registration", f"{first} {last} registered for {prop.name or 'your property'}. Review and approve."
        recipients = list(dict.fromkeys(a for a in (prop.created_by, prop.admin_id) if a))
        try:
            ActivityLog.objects.create(
                admin_id=owner, property_id=property_id, activity_type="guest_registered",
                title=title, description=text, status="reserved", guest_id=guest.id,
            )
            send_notices([Notice(a, title, text, "guest_registered") for a in recipients])
        except Exception:
            logger.exception("Guest registration notification failed")

        return Response({"success": True, "bookingReference": reference, "paymentMethod": method}, status=201)
