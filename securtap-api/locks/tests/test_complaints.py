import uuid
from unittest import mock

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from accounts.tokens import make_access_token
from locks import notify
from locks.models import ActivityLog, AppNotification, Complaint, Guest, Property


@override_settings(FORM_SECRET="form-secret")
class ComplaintFormTests(TestCase):
    def setUp(self):
        self.admin = User(email="admin@example.com", email_verified=True)
        self.admin.set_password("password123")
        self.admin.save()
        self.prop = Property.objects.create(name="Villa", created_by=self.admin.id)
        self.guest = Guest.objects.create(property_id=self.prop.id, first_name="Maria", last_name="Cruz",
                                          email="m@x.com", booking_reference="SEC-20261201-AB12")
        self.client = APIClient()
        patcher = mock.patch.object(notify, "requests")  # never hit Expo
        patcher.start()
        self.addCleanup(patcher.stop)

    def post(self, body, secret="form-secret"):
        return self.client.post("/api/complaint/", body, format="json", HTTP_X_FORM_SECRET=secret)

    def good(self, **kw):
        d = {"propertyId": str(self.prop.id), "fullName": "Maria Cruz", "email": "m@x.com",
             "bookingReference": "sec-20261201-ab12", "room": "2B", "category": "Door lock or access",
             "urgency": "High - needs attention now", "description": "My PIN does not open the door.",
             "incidentDate": "2026-12-02"}
        d.update(kw)
        return d

    def test_requires_secret(self):
        self.assertEqual(self.post(self.good(), secret="bad").status_code, 401)

    def test_creates_complaint_links_guest_and_notifies(self):
        r = self.post(self.good())
        self.assertEqual(r.status_code, 201, r.content)
        self.assertTrue(r.json()["reference"].startswith("CMP-"))
        c = Complaint.objects.get()
        self.assertEqual((c.category, c.urgency, c.status, c.guest_id), ("access", "high", "open", self.guest.id))
        self.assertEqual(str(c.incident_date), "2026-12-02")
        activity = ActivityLog.objects.get(activity_type="complaint_received")
        self.assertEqual(activity.title, "Urgent complaint")
        self.assertIn("room 2B", activity.description)
        self.assertEqual(AppNotification.objects.count(), 1)

    def test_validation_and_defaults(self):
        self.assertEqual(self.post(self.good(description="")).status_code, 400)
        self.assertEqual(self.post(self.good(email="nope")).status_code, 400)
        r = self.post(self.good(category="Something odd", urgency="", bookingReference="", email=""))
        self.assertEqual(r.status_code, 201)
        c = Complaint.objects.get()
        self.assertEqual((c.category, c.urgency, c.guest_id), ("other", "medium", None))

    def test_property_comes_from_the_dropdown_or_the_booking(self):
        # Unknown property id: the booking reference tells which property it is.
        r = self.post(self.good(propertyId=str(uuid.uuid4())))
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(Complaint.objects.get().property_id, self.prop.id)
        Complaint.objects.all().delete()
        # The name chosen in the form's dropdown.
        r = self.post(self.good(propertyId=None, propertyName="villa", bookingReference="", email=""))
        self.assertEqual(Complaint.objects.get().property_id, self.prop.id)
        Complaint.objects.all().delete()
        # Nothing to go on: saved anyway, without a property.
        r = self.post(self.good(propertyId=None, propertyName="Not sure", bookingReference="", email=""))
        self.assertEqual(r.status_code, 201, r.content)
        self.assertIsNone(Complaint.objects.get().property_id)

    def test_every_admin_can_list_and_resolve_complaints(self):
        self.post(self.good())
        other = Property.objects.create(name="Elsewhere", created_by=uuid.uuid4())
        Complaint.objects.create(property_id=other.id, reference="CMP-X", full_name="X", category="other",
                                 description="not yours")
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.admin)}")

        rows = api.get("/api/data/complaints/?order=created_at.desc").json()
        self.assertEqual(sorted(r["full_name"] for r in rows), ["Maria Cruz", "X"])   # one shared workspace

        cid = next(r["id"] for r in rows if r["full_name"] == "Maria Cruz")
        r = api.patch(f"/api/data/complaints/?id=eq.{cid}",
                      {"status": "resolved", "admin_notes": "New PIN sent", "description": "edited"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        c = Complaint.objects.get(id=cid)
        self.assertEqual((c.status, c.admin_notes), ("resolved", "New PIN sent"))
        self.assertEqual(c.description, "My PIN does not open the door.")   # guest's text cannot be edited

        bad = api.patch(f"/api/data/complaints/?id=eq.{cid}", {"status": "closed"}, format="json")
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(api.post("/api/data/complaints/", {}, format="json").status_code, 403)
