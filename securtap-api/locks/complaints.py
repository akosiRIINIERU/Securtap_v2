"""Guest complaints from a Google Form (via Apps Script)."""
import hmac
import logging
import re
import secrets
import string
import uuid
from datetime import date, datetime, timezone

from django.conf import settings
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import ActivityLog, Complaint, Guest, Property
from .notify import Notice, send_notices

logger = logging.getLogger(__name__)
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

CATEGORIES = {
    "noise": "Noise",
    "cleanliness": "Cleanliness",
    "maintenance": "Maintenance or repair",
    "access": "Door lock or access",
    "utilities": "Wi-Fi or utilities",
    "safety": "Safety or security",
    "staff": "Staff or service",
    "other": "Other",
}
URGENCIES = ("low", "medium", "high")


def _text(body, key, limit):
    v = body.get(key)
    return v.strip()[:limit] if isinstance(v, str) and v.strip() else None


def _category(value):
    """Accepts a key ("noise") or the form's label ("Noise", "Door lock or access")."""
    if not isinstance(value, str):
        return "other"
    v = value.strip().lower()
    for key, label in CATEGORIES.items():
        if v == key or v == label.lower():
            return key
    return "other"


def _urgency(value):
    v = value.strip().lower() if isinstance(value, str) else ""
    for u in URGENCIES:
        if v.startswith(u):  # the form label is e.g. "High - needs attention now"
            return u
    return "medium"


def _date(value):
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return date.fromisoformat(value.strip()[:10])
    except ValueError:
        return None


def _reference():
    now = datetime.now(timezone.utc)
    rnd = "".join(secrets.choice(string.ascii_uppercase + string.digits) for _ in range(4))
    return f"CMP-{now:%Y%m%d}-{rnd}"


def _find_guest(property_id, booking_reference, email):
    guests = Guest.objects.filter(property_id=property_id)
    if booking_reference:
        guest = guests.filter(booking_reference__iexact=booking_reference).first()
        if guest:
            return guest
    if email:
        return guests.filter(email__iexact=email).order_by("-created_at").first()
    return None


class ComplaintView(APIView):
    """POST /api/complaint/  header X-Form-Secret. Creates an "open" complaint and notifies admins."""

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

        name = _text(body, "fullName", 120)
        description = _text(body, "description", 3000)
        if not name or not description:
            return Response({"error": "Name and a description of the problem are required."}, status=400)

        email = _text(body, "email", 120)
        if email and not EMAIL.match(email):
            return Response({"error": "Invalid email."}, status=400)

        booking_reference = _text(body, "bookingReference", 40)
        guest = _find_guest(property_id, booking_reference, email)
        category = _category(body.get("category"))
        urgency = _urgency(body.get("urgency"))

        complaint = Complaint.objects.create(
            property_id=property_id, guest_id=guest.id if guest else None, reference=_reference(),
            full_name=name, email=email, phone=_text(body, "phone", 40), booking_reference=booking_reference,
            room=_text(body, "room", 60), category=category, urgency=urgency, description=description,
            incident_date=_date(body.get("incidentDate")),
        )

        place = prop.name or prop.property_name or "your property"
        label = CATEGORIES[category]
        title = "Urgent complaint" if urgency == "high" else "New complaint"
        room = f" (room {complaint.room})" if complaint.room else ""
        text = f"{name}{room} at {place}: {label}. {description[:140]}"
        recipients = list(dict.fromkeys(a for a in (prop.created_by, prop.admin_id) if a))
        try:
            ActivityLog.objects.create(
                admin_id=recipients[0] if recipients else None, property_id=property_id,
                guest_id=complaint.guest_id, activity_type="complaint_received", title=title,
                description=text, status=urgency,
            )
            send_notices([Notice(a, title, text, "complaint") for a in recipients])
        except Exception:
            logger.exception("Complaint notification failed")

        return Response({"success": True, "reference": complaint.reference}, status=201)
