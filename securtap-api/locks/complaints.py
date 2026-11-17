"""Guest complaints from a Google Form (via Apps Script)."""
import logging
import re
import secrets
import string
from datetime import date, datetime, timezone

from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from . import workspace
from .guests import _secret_ok, resolve_property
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
    guests = Guest.objects.filter(property_id=property_id) if property_id else Guest.objects.all()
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
        if not _secret_ok(request):
            return Response({"error": "Unauthorized."}, status=401)

        body = request.data if isinstance(request.data, dict) else {}
        prop = resolve_property(body)

        name = _text(body, "fullName", 120)
        description = _text(body, "description", 3000)
        if not name or not description:
            return Response({"error": "Name and a description of the problem are required."}, status=400)

        email = _text(body, "email", 120)
        if email and not EMAIL.match(email):
            return Response({"error": "Invalid email."}, status=400)

        booking_reference = _text(body, "bookingReference", 40)
        if prop is None and not booking_reference and not email:
            guest = None
        else:
            guest = _find_guest(prop.id if prop else None, booking_reference, email)
        if prop is None and guest is not None and guest.property_id:
            # No property chosen: use the property of the guest's booking.
            prop = Property.objects.filter(id=guest.property_id).first()
        property_id = prop.id if prop else None
        category = _category(body.get("category"))
        urgency = _urgency(body.get("urgency"))

        complaint = Complaint.objects.create(
            property_id=property_id, guest_id=guest.id if guest else None, reference=_reference(),
            full_name=name, email=email, phone=_text(body, "phone", 40), booking_reference=booking_reference,
            room=_text(body, "room", 60), category=category, urgency=urgency, description=description,
            incident_date=_date(body.get("incidentDate")),
        )

        place = (prop.name or prop.property_name or "your property") if prop else "an unknown property"
        label = CATEGORIES[category]
        title = "Urgent complaint" if urgency == "high" else "New complaint"
        room = f" (room {complaint.room})" if complaint.room else ""
        text = f"{name}{room} at {place}: {label}. {description[:140]}"
        recipients = workspace.recipients(prop)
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
