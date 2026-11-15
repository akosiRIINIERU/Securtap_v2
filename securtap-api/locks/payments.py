"""GCash payment proof from the Google Form (via Apps Script).

POST /api/payment-proof/  header X-Form-Secret
  {"propertyId", "bookingReference", "email", "referenceNumber", "proofUrl", "amount", "note",
   "receipt": {"contentType": "image/jpeg", "name": "gcash.jpg", "data": "<base64>"}}   (receipt optional)

GET /api/guests/<guest id>/receipt/   (signed-in owner) -> the screenshot itself

Finds the booking by reference (and the guest's email), records the GCash reference
number and receipt screenshot, marks the booking paid and notifies the host, who can
still mark it unpaid in the app if the receipt turns out to be wrong.
"""
import base64
import binascii
import hmac
import logging
import re
import uuid
from datetime import datetime, timezone

from django.conf import settings
from django.db.models import Q
from django.http import HttpResponse
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from . import guest_ops
from .guests import _text
from .data import owned_property_ids
from .models import Guest, PaymentReceipt, Property

logger = logging.getLogger(__name__)
REFERENCE = re.compile(r"^[A-Za-z0-9 \-]{4,40}$")
# Formats the app can show. Other files (PDF, HEIC) keep only the Google Drive link.
RECEIPT_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}


def _decode_receipt(value):
    """Returns (content_type, name, bytes) or None when missing, unsupported or too big."""
    if not isinstance(value, dict):
        return None
    content_type = str(value.get("contentType") or "").lower().split(";")[0].strip()
    if content_type == "image/jpg":
        content_type = "image/jpeg"
    if content_type not in RECEIPT_TYPES or not isinstance(value.get("data"), str):
        return None
    try:
        raw = base64.b64decode(value["data"], validate=True)
    except (binascii.Error, ValueError):
        return None
    if not raw or len(raw) > settings.RECEIPT_MAX_BYTES:
        return None
    return content_type, str(value.get("name") or "")[:200] or None, raw


def delete_receipts(guest_ids):
    PaymentReceipt.objects.filter(guest_id__in=list(guest_ids)).delete()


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

        receipt = _decode_receipt(body.get("receipt"))
        if body.get("receipt") and not receipt:
            logger.warning("Receipt for %s not stored (unsupported type, too big or invalid)", booking)

        guest.payment_method = "gcash"
        guest.payment_reference = number
        guest.payment_proof_url = proof or guest.payment_proof_url
        guest.payment_submitted_at = now
        guest.payment_status = "paid"
        guest.updated_at = now
        line = f"GCash payment {now:%Y-%m-%d}: ref {number}" + (f", amount {amount}" if amount else "") + (f". {note}" if note else "")
        guest.notes = f"{guest.notes}\n{line}" if guest.notes else line
        fields = ["payment_method", "payment_reference", "payment_proof_url",
                  "payment_submitted_at", "payment_status", "updated_at", "notes"]
        if receipt:
            content_type, name, raw = receipt
            PaymentReceipt.objects.update_or_create(
                guest_id=guest.id,
                defaults={"content_type": content_type, "file_name": name, "size": len(raw),
                          "data": raw, "created_at": now},
            )
            guest.payment_receipt_type = content_type
            fields.append("payment_receipt_type")
        guest.save(update_fields=fields)

        prop = Property.objects.filter(id=property_id).first()
        name = guest_ops.guest_name(guest)
        guest_ops._activity(
            prop, guest, "payment_received", "GCash payment received",
            f"{name} ({guest.booking_reference}) paid via GCash. Ref {number}"
            + (f", amount {amount}" if amount else "") + (". Receipt screenshot attached." if (proof or receipt) else "."),
            status="paid",
        )
        return Response({"success": True, "guestName": name, "firstName": guest.first_name,
                         "bookingReference": guest.booking_reference})


class GuestReceiptView(APIView):
    """The receipt screenshot, for the owner of the guest's property only."""

    permission_classes = [IsAuthenticated]

    def get(self, request, guest_id):
        guest = Guest.objects.filter(
            Q(property_id__in=owned_property_ids(request.user)) | Q(created_by=request.user.id), id=guest_id
        ).first()
        receipt = PaymentReceipt.objects.filter(guest_id=guest.id).first() if guest else None
        if receipt is None:
            return Response({"error": "No receipt screenshot for this guest."}, status=404)
        response = HttpResponse(bytes(receipt.data), content_type=receipt.content_type)
        response["Cache-Control"] = "private, max-age=3600"
        response["X-Content-Type-Options"] = "nosniff"
        return response
