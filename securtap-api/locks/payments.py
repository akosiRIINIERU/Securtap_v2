"""GCash payment proof from the Google Form (via Apps Script).

POST /api/payment-proof/  header X-Form-Secret
  {"propertyId", "bookingReference", "email", "referenceNumber", "proofUrl", "amount", "note"}

Finds the booking by reference (and the guest's email), records the GCash reference
number and receipt screenshot, marks the booking paid and notifies the host, who can
still mark it unpaid in the app if the receipt turns out to be wrong.
"""
import hmac
import logging
import re
import uuid
from datetime import datetime, timezone

from django.conf import settings
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from . import guest_ops
from .guests import _text
from .models import Guest, Property

logger = logging.getLogger(__name__)
REFERENCE = re.compile(r"^[A-Za-z0-9 \-]{4,40}$")


class PaymentProofView(APIView):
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

        booking = _text(body, "bookingReference", 40)
        number = _text(body, "referenceNumber", 40)
        if not booking:
            return Response({"error": "Booking reference is required."}, status=400)
        if not number or not REFERENCE.match(number):
            return Response({"error": "A valid GCash reference number is required."}, status=400)

        guest = Guest.objects.filter(property_id=property_id, booking_reference__iexact=booking.strip()).first()
        email = (_text(body, "email", 120) or "").lower()
        # The email must match too, so a guessed booking reference is not enough.
        if guest is None or (guest.email and guest.email.strip().lower() != email):
            return Response({"error": "Booking not found. Check the booking reference and email."}, status=404)
        if guest.status == "cancelled":
            return Response({"error": "This booking was cancelled."}, status=400)

        now = datetime.now(timezone.utc)
        amount = _text(body, "amount", 30)
        note = _text(body, "note", 300)
        proof = _text(body, "proofUrl", 500)

        guest.payment_method = "gcash"
        guest.payment_reference = number
        guest.payment_proof_url = proof or guest.payment_proof_url
        guest.payment_submitted_at = now
        guest.payment_status = "paid"
        guest.updated_at = now
        line = f"GCash payment {now:%Y-%m-%d}: ref {number}" + (f", amount {amount}" if amount else "") + (f". {note}" if note else "")
        guest.notes = f"{guest.notes}\n{line}" if guest.notes else line
        guest.save(update_fields=["payment_method", "payment_reference", "payment_proof_url",
                                  "payment_submitted_at", "payment_status", "updated_at", "notes"])

        prop = Property.objects.filter(id=property_id).first()
        name = guest_ops.guest_name(guest)
        guest_ops._activity(
            prop, guest, "payment_received", "GCash payment received",
            f"{name} ({guest.booking_reference}) paid via GCash. Ref {number}"
            + (f", amount {amount}" if amount else "") + (". Receipt screenshot attached." if proof else "."),
            status="paid",
        )
        return Response({"success": True, "guestName": name, "firstName": guest.first_name,
                         "bookingReference": guest.booking_reference})
