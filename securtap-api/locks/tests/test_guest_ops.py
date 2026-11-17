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


def uuid_other():
    import uuid
    return uuid.uuid4()


@override_settings(TUYA_ACCESS_ID="id", TUYA_ACCESS_SECRET=SECRET, FORM_SECRET="form-secret", SYNC_SECRET="s")
class GuestAutomationTests(TransactionTestCase):
    def setUp(self):
        cache.clear()
        self.admin = User(email="owner@example.com", email_verified=True, role="owner")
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

    def due_pins(self, minutes=0):
        return self.client.post("/api/internal/guest-pins/", {"minutesBefore": minutes},
                                format="json", HTTP_X_FORM_SECRET="form-secret")

    # ---- check-in day PIN -------------------------------------------------
    def test_pin_is_created_once_on_check_in_day(self):
        now = datetime.now(PH)
        g = self.guest(now + timedelta(hours=1), now + timedelta(days=2))   # checks in within the hour

        self.assertEqual(self.due_pins().json()["pins"], [])                 # not yet: check-in is in an hour
        r = self.due_pins(minutes=90)
        self.assertEqual(r.status_code, 200, r.content)
        pins = r.json()["pins"]
        self.assertEqual(len(pins), 1)
        self.assertEqual(pins[0]["email"], "maria@example.com")
        self.assertEqual(pins[0]["locks"], ["Front door"])
        row = LockPasscode.objects.get(guest_id=g.id)
        self.assertEqual((row.status, row.passcode), ("active", pins[0]["pin"]))
        # Valid only from check-in to check-out.
        self.assertEqual(row.valid_until, g.check_out.astimezone(timezone.utc).replace(microsecond=0))

        self.assertEqual(self.due_pins(minutes=90).json()["pins"], [])       # never sent twice
        self.assertTrue(ActivityLog.objects.filter(title="Check-in PIN sent").exists())

    def test_pin_is_sent_at_check_in_time(self):
        now = datetime.now(PH)
        g = self.guest(now - timedelta(minutes=2), now + timedelta(days=1))   # check-in time just passed
        pins = self.due_pins().json()["pins"]
        self.assertEqual([p["guestId"] for p in pins], [str(g.id)])

    def test_pin_is_sent_minutes_before_check_in_and_works_on_arrival(self):
        now = datetime.now(PH)
        g = self.guest(now + timedelta(minutes=8), now + timedelta(days=1))
        self.assertEqual(self.due_pins(minutes=5).json()["pins"], [])       # 8 min away: too early for 5
        pins = self.due_pins(minutes=10).json()["pins"]                     # script asks 5 + 5 ahead
        self.assertEqual([p["guestId"] for p in pins], [str(g.id)])
        row = LockPasscode.objects.get(guest_id=g.id)
        self.assertLessEqual(row.valid_from, datetime.now(timezone.utc) + timedelta(seconds=5))

    def test_early_manual_check_in_gets_a_pin_that_works_now(self):
        now = datetime.now(PH)
        g = self.guest(now + timedelta(hours=5), now + timedelta(days=1), status="checked_in")
        pins = self.due_pins().json()["pins"]
        self.assertEqual(len(pins), 1)
        row = LockPasscode.objects.get(guest_id=g.id)
        self.assertLessEqual(row.valid_from, datetime.now(timezone.utc) + timedelta(minutes=1))

    def test_future_guests_wait_and_secret_is_required(self):
        now = datetime.now(PH)
        self.guest(now + timedelta(days=3), now + timedelta(days=5))
        self.assertEqual(self.due_pins().json()["pins"], [])
        self.assertEqual(self.client.post("/api/internal/guest-pins/", {}, format="json").status_code, 401)

    def test_no_lock_is_reported_not_crashed(self):
        self.lock.delete()
        now = datetime.now(PH)
        self.guest(now - timedelta(hours=1), now + timedelta(days=1))
        data = self.due_pins().json()
        self.assertEqual(data["pins"], [])
        self.assertIn("No smart lock", data["problems"][0]["errors"][0]["error"])

    # ---- check-out --------------------------------------------------------
    def test_early_checkout_revokes_pin_and_keeps_data_three_years(self):
        now = datetime.now(PH)
        g = self.guest(now - timedelta(hours=2), now + timedelta(days=2), status="checked_in")
        self.due_pins(minutes=1440)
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
        self.assertEqual(len(self.due_pins(minutes=90).json()["pins"]), 1)   # PIN already emailed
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
        self.assertEqual(self.due_pins(minutes=90).json()["pins"], [])        # never gets a PIN again

    def test_checked_in_guest_cannot_be_cancelled(self):
        now = datetime.now(PH)
        g = self.guest(now - timedelta(hours=1), now + timedelta(days=1), status="checked_in")
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.admin)}")
        r = self.client.post("/api/guests/cancel/", {"guestId": str(g.id)}, format="json")
        self.assertEqual(r.status_code, 400)
        g.refresh_from_db()
        self.assertEqual(g.status, "checked_in")

    def test_reserved_guests_check_in_automatically(self):
        now = datetime.now(PH)
        due = self.guest(now - timedelta(minutes=5), now + timedelta(days=1))
        later = self.guest(now + timedelta(days=1), now + timedelta(days=2), first_name="Ana")
        with mock.patch.object(events, "_sync_lock", return_value={}):
            events.sync_all()
        due.refresh_from_db()
        later.refresh_from_db()
        self.assertEqual((due.status, later.status), ("checked_in", "reserved"))
        self.assertTrue(ActivityLog.objects.filter(activity_type="guest_checked_in", guest_id=due.id).exists())

    def payment(self, **body):
        data = {"propertyId": str(self.prop.id), "bookingReference": "sec-1", "email": "Maria@example.com",
                "referenceNumber": "1234 567 890123", "proofUrl": "https://drive.google.com/file/d/x/view",
                "amount": "1500"}
        data.update(body)
        return self.client.post("/api/payment-proof/", data, format="json", HTTP_X_FORM_SECRET="form-secret")

    def test_gcash_payment_proof_marks_booking_paid(self):
        now = datetime.now(PH)
        g = self.guest(now + timedelta(days=1), now + timedelta(days=2), payment_status="pending",
                       payment_method="gcash")
        self.assertEqual(self.payment(email="someone@else.com").status_code, 404)   # email must match
        self.assertEqual(self.payment(referenceNumber="").status_code, 400)
        r = self.payment()
        self.assertEqual(r.status_code, 200, r.content)
        g.refresh_from_db()
        self.assertEqual((g.payment_status, g.payment_reference), ("paid", "1234 567 890123"))
        self.assertIn("drive.google.com", g.payment_proof_url)
        self.assertTrue(ActivityLog.objects.filter(activity_type="payment_received").exists())

    def test_registration_records_payment_method(self):
        body = {"propertyId": str(self.prop.id), "firstName": "Leo", "lastName": "Reyes", "email": "leo@example.com",
                "checkIn": "2030-01-01T14:00:00+08:00", "checkOut": "2030-01-02T11:00:00+08:00",
                "paymentMethod": "GCash"}
        r = self.client.post("/api/guest-registration/", body, format="json", HTTP_X_FORM_SECRET="form-secret")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(Guest.objects.get(first_name="Leo").payment_method, "gcash")

    def test_checkout_resets_every_pin_on_the_lock_but_keeps_other_guests(self):
        now = datetime.now(PH)
        leaving = self.guest(now - timedelta(days=1), now + timedelta(hours=1), status="checked_in")
        staying = self.guest(now - timedelta(days=1), now + timedelta(days=3), status="checked_in",
                             first_name="Ana", booking_reference="SEC-2")
        LockPasscode.objects.create(lock_id=self.lock.id, property_id=self.prop.id, guest_id=staying.id,
                                    passcode="111111", status="active", tuya_password_id="STAY")
        LockPasscode.objects.create(lock_id=self.lock.id, property_id=self.prop.id, guest_id=leaving.id,
                                    passcode="222222", status="active", tuya_password_id="LEAVE")
        # On the lock: both guests' PINs, an old manual PIN and one the app never knew about.
        self.tuya.on_lock.extend([{"id": "STAY", "phase": 2}, {"id": "LEAVE", "phase": 2},
                                  {"id": "OLD", "phase": 2}, {"id": "UNKNOWN", "phase": 1}, {"id": "GONE", "phase": 0}])

        result = guest_ops.checkout_guest(leaving, mode="manual")
        self.assertEqual(sorted(self.tuya.deleted_ids()), ["LEAVE", "OLD", "UNKNOWN"])
        self.assertEqual(result["resetLocks"], ["Front door"])
        self.assertEqual([p["id"] for p in self.tuya.on_lock], ["STAY", "GONE"])
        self.assertEqual(LockPasscode.objects.get(tuya_password_id="STAY").status, "active")
        self.assertEqual(LockPasscode.objects.get(tuya_password_id="LEAVE").status, "revoked")
        self.assertTrue(ActivityLog.objects.filter(description__contains="were reset").exists())

    def test_entry_logs_are_hidden_then_purged_and_never_re_added(self):
        from locks.models import EntryLog
        from locks import log_views
        now = datetime.now(timezone.utc)
        mine = [EntryLog.objects.create(admin_id=self.admin.id, lock_device_id=self.lock.id, event_type="unlock",
                                        result="success", event_time=now, tuya_record_id=f"open:{n}")
                for n in range(3)]
        other = EntryLog.objects.create(admin_id=uuid_other(), lock_device_id=self.lock.id, event_type="unlock",
                                        result="success", event_time=now, tuya_record_id="open:x")
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.admin)}")

        r = self.client.post("/api/entry-logs/delete/", {"ids": [str(mine[0].id), str(other.id)]}, format="json")
        self.assertEqual(r.json()["deleted"], 2)                       # shared: any admin's rows
        listed = self.client.get("/api/data/entry_logs/?select=id").json()
        self.assertEqual(len(listed), 2)                               # hidden from the app at once

        self.assertEqual(self.client.post("/api/entry-logs/delete/", {"all": True}, format="json").json()["deleted"], 2)
        self.assertEqual(self.client.get("/api/data/entry_logs/?select=id").json(), [])

        # The same Tuya event cannot be stored again while the hidden row exists.
        EntryLog.objects.bulk_create([EntryLog(admin_id=self.admin.id, lock_device_id=self.lock.id, event_type="unlock",
                                               result="success", event_time=now, tuya_record_id="open:0")],
                                     ignore_conflicts=True)
        self.assertEqual(EntryLog.objects.filter(admin_id=self.admin.id).count(), 3)

        EntryLog.objects.filter(admin_id=self.admin.id).update(deleted_at=now - timedelta(days=2))
        self.assertEqual(log_views.purge_deleted_entry_logs(), 3)
        self.assertTrue(EntryLog.objects.filter(id=other.id).exists())

    def test_opening_guests_screen_checks_out_overdue_guests(self):
        now = datetime.now(PH)
        late = self.guest(now - timedelta(days=2), now - timedelta(hours=3), status="checked_in")
        arrived = self.guest(now - timedelta(minutes=10), now + timedelta(days=1), first_name="Ana")
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.admin)}")
        r = self.client.post("/api/guests/refresh/", {}, format="json")
        self.assertEqual((r.json()["checkedIn"], r.json()["checkedOut"]), (1, 1))
        late.refresh_from_db()
        arrived.refresh_from_db()
        self.assertEqual((late.status, arrived.status), ("checked_out", "checked_in"))
        self.assertTrue(self.client.post("/api/guests/refresh/", {}, format="json").json()["skipped"])  # throttled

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
