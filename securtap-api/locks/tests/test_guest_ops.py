from datetime import datetime, timedelta, timezone
from unittest import mock

from django.core.cache import cache
from django.test import TransactionTestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from accounts.tokens import make_access_token
from locks import events, guest_ops, notify, tuya
from locks.models import ActivityLog, AdminSettings, Guest, LockPasscode, Property, SmartLock
from locks.tests.test_api import SECRET, FakeTuya

PH = timezone(timedelta(hours=8))


@override_settings(TUYA_ACCESS_ID="id", TUYA_ACCESS_SECRET=SECRET, FORM_SECRET="form-secret", SYNC_SECRET="s")
class GuestAutomationTests(TransactionTestCase):
    def setUp(self):
        cache.clear()
        self.admin = User(email="owner@example.com", email_verified=True)
        self.admin.set_password("password123")
        self.admin.save()
        self.prop = Property.objects.create(name="Villa", created_by=self.admin.id)
        self.lock = SmartLock.objects.create(property_id=self.prop.id, lock_name="Front door", device_id="dev123")
        self.tuya = FakeTuya()
        for target, value in ((tuya, "request"),):
            patcher = mock.patch.object(target, value, self.tuya)
            patcher.start()
            self.addCleanup(patcher.stop)
        tuya._token_cache.update(token=None, expires_at=0.0)
        sender = mock.patch.object(notify, "requests")
        sender.start()
        self.addCleanup(sender.stop)
        self.client = APIClient()

    def guest(self, check_in, check_out, **kw):
        fields = dict(property_id=self.prop.id, created_by=self.admin.id, first_name="Maria", last_name="Cruz",
                      email="maria@example.com", status="reserved", check_in=check_in, check_out=check_out,
                      booking_reference="SEC-1")
        fields.update(kw)
        return Guest.objects.create(**fields)

    def due_pins(self, hour=8):
        return self.client.post("/api/internal/guest-pins/", {"sendFromHour": hour, "timezoneOffset": "+08:00"},
                                format="json", HTTP_X_FORM_SECRET="form-secret")

    # ---- check-in day PIN -------------------------------------------------
    def test_pin_is_created_once_on_check_in_day(self):
        now = datetime.now(PH)
        g = self.guest(now + timedelta(hours=1), now + timedelta(days=2))   # checks in within the hour

        r = self.due_pins(hour=0)
        self.assertEqual(r.status_code, 200, r.content)
        pins = r.json()["pins"]
        self.assertEqual(len(pins), 1)
        self.assertEqual(pins[0]["email"], "maria@example.com")
        self.assertEqual(pins[0]["locks"], ["Front door"])
        row = LockPasscode.objects.get(guest_id=g.id)
        self.assertEqual((row.status, row.passcode), ("active", pins[0]["pin"]))
        # Valid only from check-in to check-out.
        self.assertEqual(row.valid_until, g.check_out.astimezone(timezone.utc).replace(microsecond=0))

        self.assertEqual(self.due_pins(hour=0).json()["pins"], [])           # never sent twice
        self.assertTrue(ActivityLog.objects.filter(title="Check-in PIN sent").exists())

    def test_future_guests_wait_and_secret_is_required(self):
        now = datetime.now(PH)
        self.guest(now + timedelta(days=3), now + timedelta(days=5))
        self.assertEqual(self.due_pins().json()["pins"], [])
        self.assertEqual(self.client.post("/api/internal/guest-pins/", {}, format="json").status_code, 401)

    def test_no_lock_is_reported_not_crashed(self):
        self.lock.delete()
        now = datetime.now(PH)
        self.guest(now - timedelta(hours=1), now + timedelta(days=1))
        data = self.due_pins(hour=0).json()
        self.assertEqual(data["pins"], [])
        self.assertIn("No smart lock", data["problems"][0]["errors"][0]["error"])

    # ---- check-out --------------------------------------------------------
    def test_early_checkout_revokes_pin_and_keeps_data_three_years(self):
        now = datetime.now(PH)
        g = self.guest(now - timedelta(hours=2), now + timedelta(days=2), status="checked_in")
        self.due_pins(hour=0)
        row = LockPasscode.objects.get(guest_id=g.id)
        self.tuya.on_lock.append({"id": row.tuya_password_id, "phase": 2})

        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.admin)}")
        r = self.client.post("/api/guests/checkout/", {"guestId": str(g.id), "early": True}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()["revoked"], r.json()["retentionMonths"]), (1, 36))

        g.refresh_from_db()
        row.refresh_from_db()
        self.assertEqual((g.status, row.status), ("checked_out", "revoked"))
        self.assertIn(row.tuya_password_id, self.tuya.deleted_ids())
        days = (g.deletion_scheduled_at - g.check_out_date).days
        self.assertTrue(1090 <= days <= 1100, days)                         # about 3 years
        self.assertTrue(ActivityLog.objects.filter(title="Early check-out").exists())

        again = self.client.post("/api/guests/checkout/", {"guestId": str(g.id)}, format="json")
        self.assertEqual(again.status_code, 400)

    def test_cancel_booking_revokes_sent_pin(self):
        now = datetime.now(PH)
        g = self.guest(now + timedelta(hours=1), now + timedelta(days=2))
        self.assertEqual(len(self.due_pins(hour=0).json()["pins"]), 1)       # PIN already emailed
        row = LockPasscode.objects.get(guest_id=g.id)
        self.tuya.on_lock.append({"id": row.tuya_password_id, "phase": 2})

        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.admin)}")
        r = self.client.post("/api/guests/cancel/", {"guestId": str(g.id), "reason": "Flight cancelled"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["revoked"], 1)
        g.refresh_from_db()
        row.refresh_from_db()
        self.assertEqual((g.status, row.status), ("cancelled", "revoked"))
        self.assertIn("Flight cancelled", g.notes)
        self.assertIsNotNone(g.deletion_scheduled_at)
        self.assertTrue(ActivityLog.objects.filter(activity_type="booking_cancelled").exists())

        self.assertEqual(self.client.post("/api/guests/cancel/", {"guestId": str(g.id)}, format="json").status_code, 400)
        self.assertEqual(self.due_pins(hour=0).json()["pins"], [])            # never gets a PIN again

    def test_checked_in_guest_cannot_be_cancelled(self):
        now = datetime.now(PH)
        g = self.guest(now - timedelta(hours=1), now + timedelta(days=1), status="checked_in")
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.admin)}")
        r = self.client.post("/api/guests/cancel/", {"guestId": str(g.id)}, format="json")
        self.assertEqual(r.status_code, 400)
        g.refresh_from_db()
        self.assertEqual(g.status, "checked_in")

    def test_retention_follows_admin_setting(self):
        AdminSettings.objects.create(admin_id=self.admin.id, guest_data_retention_months=12)
        now = datetime.now(PH)
        g = self.guest(now - timedelta(days=1), now + timedelta(days=1))
        result = guest_ops.checkout_guest(g)
        self.assertEqual(result["retentionMonths"], 12)

    def test_overdue_guests_are_checked_out_by_the_sync(self):
        now = datetime.now(PH)
        late = self.guest(now - timedelta(days=3), now - timedelta(hours=2), status="checked_in")
        stays = self.guest(now - timedelta(days=1), now + timedelta(days=1), status="checked_in")
        with mock.patch.object(events, "_sync_lock", return_value={}):
            report = events.sync_all()
        self.assertEqual(report["guestsCheckedOut"], 1)
        late.refresh_from_db()
        stays.refresh_from_db()
        self.assertEqual((late.status, stays.status), ("checked_out", "checked_in"))
        self.assertTrue(ActivityLog.objects.filter(title="Guest checked out automatically").exists())

    def test_unit_locks_and_shared_doors(self):
        unit = SmartLock.objects.create(property_id=self.prop.id, lock_name="Room 2", device_id="dev2",
                                        unit_id="00000000-0000-0000-0000-000000000002")
        g = Guest(property_id=self.prop.id, unit_id=unit.unit_id)
        self.assertCountEqual([l.lock_name for l in guest_ops.guest_locks(g)], ["Front door", "Room 2"])
        self.assertEqual([l.lock_name for l in guest_ops.guest_locks(Guest(property_id=self.prop.id))], ["Front door"])
