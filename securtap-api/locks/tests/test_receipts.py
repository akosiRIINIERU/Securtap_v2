"""GCash receipt screenshots: stored from the payment form, viewable by the owner only."""
import base64
from datetime import datetime, timedelta, timezone

from django.test import TransactionTestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from accounts.tokens import make_access_token
from locks import events
from locks.models import Guest, PaymentReceipt, Property

PH = timezone(timedelta(hours=8))
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def make_user(email, role="owner"):
    user = User(email=email, email_verified=True, role=role)
    user.set_password("password123")
    user.save()
    return user


@override_settings(FORM_SECRET="form-secret")
class ReceiptTests(TransactionTestCase):
    def setUp(self):
        self.admin = make_user("owner@example.com")
        self.other = make_user("other@example.com")
        self.prop = Property.objects.create(name="Villa", created_by=self.admin.id)
        now = datetime.now(PH)
        self.guest = Guest.objects.create(
            property_id=self.prop.id, created_by=self.admin.id, first_name="Maria", last_name="Cruz",
            email="maria@example.com", status="reserved", check_in=now + timedelta(days=1),
            check_out=now + timedelta(days=2), booking_reference="SEC-1", payment_method="gcash",
            payment_status="pending")
        self.client = APIClient()

    def payment(self, receipt=None):
        body = {"propertyId": str(self.prop.id), "bookingReference": "SEC-1", "email": "maria@example.com",
                "referenceNumber": "1234 567 890123", "proofUrl": "https://drive.google.com/file/d/x/view"}
        if receipt is not None:
            body["receipt"] = receipt
        return self.client.post("/api/payment-proof/", body, format="json", HTTP_X_FORM_SECRET="form-secret")

    def view(self, user):
        client = APIClient()
        if user:
            client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(user)}")
        return client.get(f"/api/guests/{self.guest.id}/receipt/")

    def png(self, data=PNG, content_type="image/png"):
        return {"contentType": content_type, "name": "gcash.png", "data": base64.b64encode(data).decode()}

    def test_screenshot_is_stored_and_only_the_owner_can_view_it(self):
        r = self.payment(self.png())
        self.assertEqual(r.status_code, 200, r.content)
        self.guest.refresh_from_db()
        self.assertEqual((self.guest.payment_status, self.guest.payment_receipt_type), ("paid", "image/png"))

        r = self.view(self.admin)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r["Content-Type"], "image/png")
        self.assertEqual(r.content, PNG)
        self.assertIn("private", r["Cache-Control"])

        self.assertEqual(self.view(self.other).status_code, 200)    # every admin (shared workspace)
        self.assertEqual(self.view(None).status_code, 401)          # not signed in

    def test_receipt_is_never_listed_through_the_data_api(self):
        self.payment(self.png())
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.admin)}")
        self.assertEqual(self.client.get("/api/data/payment_receipts/").status_code, 404)
        row = self.client.get("/api/data/guests/?select=*").json()[0]
        self.assertEqual(row["payment_receipt_type"], "image/png")
        self.assertNotIn("data", row)

    def test_unsupported_or_too_big_files_keep_only_the_drive_link(self):
        r = self.payment(self.png(b"%PDF-1.4", "application/pdf"))
        self.assertEqual(r.status_code, 200)                        # payment still recorded
        self.assertFalse(PaymentReceipt.objects.exists())
        with override_settings(RECEIPT_MAX_BYTES=10):
            self.payment(self.png())
        self.assertFalse(PaymentReceipt.objects.exists())
        self.payment({"contentType": "image/png", "data": "not base64!!"})
        self.assertFalse(PaymentReceipt.objects.exists())
        self.guest.refresh_from_db()
        self.assertIsNone(self.guest.payment_receipt_type)
        self.assertIn("drive.google.com", self.guest.payment_proof_url)
        self.assertEqual(self.view(self.admin).status_code, 404)

    def test_a_new_screenshot_replaces_the_old_one(self):
        self.payment(self.png())
        self.payment(self.png(b"\xff\xd8\xff" + b"1" * 20, "image/jpg"))
        self.assertEqual(PaymentReceipt.objects.count(), 1)
        self.assertEqual(self.view(self.admin)["Content-Type"], "image/jpeg")

    def test_receipt_is_deleted_with_the_guest(self):
        self.payment(self.png())
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.admin)}")
        r = self.client.delete(f"/api/data/guests/?id=eq.{self.guest.id}")
        self.assertIn(r.status_code, (200, 204), r.content)
        self.assertFalse(PaymentReceipt.objects.exists())

    def test_receipt_is_deleted_when_the_guest_record_expires(self):
        self.payment(self.png())
        Guest.objects.filter(id=self.guest.id).update(deletion_scheduled_at=datetime.now(PH) - timedelta(days=1))
        self.assertEqual(events.purge_expired_guests(), 1)
        self.assertFalse(PaymentReceipt.objects.exists())


class PropertyDeleteTests(TransactionTestCase):
    def setUp(self):
        from locks.models import LockPasscode, PropertyUnit, SmartLock
        self.admin = make_user("owner2@example.com")
        self.other = make_user("other2@example.com")
        self.prop = Property.objects.create(name="Villa", created_by=self.admin.id, admin_id=self.admin.id)
        PropertyUnit.objects.create(property_id=self.prop.id, unit_name="Room 1")
        self.lock = SmartLock.objects.create(property_id=self.prop.id, lock_name="Front door", device_id="dev123")
        LockPasscode.objects.create(lock_id=self.lock.id, label="x", passcode="123456", status="active")

    def delete(self, user):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(user)}")
        return client.delete(f"/api/data/properties/?id=eq.{self.prop.id}")

    def test_owner_can_remove_a_property_with_its_rooms_and_locks(self):
        from locks.models import LockPasscode, PropertyUnit, SmartLock
        now = datetime.now(PH)
        past = Guest.objects.create(property_id=self.prop.id, created_by=self.admin.id, first_name="A", last_name="B",
                                    status="checked_out", check_in=now - timedelta(days=3), check_out=now - timedelta(days=1))
        self.other.is_active = False                                       # a removed admin
        self.other.save()
        self.assertEqual(self.delete(self.other).status_code, 401)
        r = self.delete(self.admin)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(Property.objects.filter(id=self.prop.id).exists())
        self.assertFalse(SmartLock.objects.exists())
        self.assertFalse(LockPasscode.objects.exists())
        self.assertFalse(PropertyUnit.objects.filter(property_id=self.prop.id).exists())
        self.assertTrue(Guest.objects.filter(id=past.id).exists())       # past records kept until retention

    def test_property_with_current_guests_cannot_be_removed(self):
        now = datetime.now(PH)
        Guest.objects.create(property_id=self.prop.id, created_by=self.admin.id, first_name="A", last_name="B",
                             status="checked_in", check_in=now - timedelta(days=1), check_out=now + timedelta(days=1))
        r = self.delete(self.admin)
        self.assertEqual(r.status_code, 400)
        self.assertIn("current guest", r.json()["error"])
        self.assertTrue(Property.objects.filter(id=self.prop.id).exists())
