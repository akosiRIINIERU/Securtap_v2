"""Offline locks: offline-PIN backup at check-in time, and the owner warning before check-in."""
from datetime import datetime, timedelta, timezone
from unittest import mock

from django.core.cache import cache
from django.test import TransactionTestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from accounts.tokens import make_access_token
from locks import events, guest_ops, notify, tuya
from locks.models import ActivityLog, Guest, LockPasscode, Property, SmartLock
from locks.tests.test_api import SECRET, FakeTuya

PH = timezone(timedelta(hours=8))


@override_settings(TUYA_ACCESS_ID="id", TUYA_ACCESS_SECRET=SECRET, FORM_SECRET="form-secret", SYNC_SECRET="s",
                   OFFLINE_PIN_FALLBACK=True, OFFLINE_CHECKIN_WARN_HOURS=3)
class OfflineLockTests(TransactionTestCase):
    def setUp(self):
        cache.clear()
        self.admin = User(email="owner@example.com", email_verified=True)
        self.admin.set_password("password123")
        self.admin.save()
        self.prop = Property.objects.create(name="Villa", created_by=self.admin.id)
        self.lock = SmartLock.objects.create(property_id=self.prop.id, lock_name="Front door", device_id="dev123")
        self.tuya = FakeTuya()
        patcher = mock.patch.object(tuya, "request", self.tuya)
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

    # ---- offline PIN backup ---------------------------------------------------
    def test_offline_lock_gets_an_offline_pin_instead(self):
        self.tuya.fail_temp_password = True    # Tuya cannot reach the lock
        self.tuya.device_online = False
        now = datetime.now(PH)
        check_out = (now + timedelta(days=2)).replace(minute=20, second=0, microsecond=0)
        g = self.guest(now - timedelta(minutes=1), check_out)

        data = self.due_pins().json()
        self.assertEqual(data["problems"], [])
        sent = data["pins"][0]
        self.assertIsNone(sent["pin"])                         # no normal PIN reached the lock
        self.assertEqual(sent["locks"], [])
        offline = sent["offlinePins"]
        self.assertEqual([(o["lock"], o["pin"]) for o in offline], [("Front door", "8271940356")])

        # Tuya works in whole hours: start rounded down, end rounded up.
        body = self.tuya.offline_requests[0]
        self.assertEqual(body["type"], "multiple")
        self.assertEqual(body["effective_time"] % 3600, 0)
        self.assertEqual(body["invalid_time"] % 3600, 0)
        self.assertGreaterEqual(body["invalid_time"], int(check_out.timestamp()))
        self.assertLess(body["invalid_time"] - int(check_out.timestamp()), 3600)

        row = LockPasscode.objects.get(guest_id=g.id)
        self.assertEqual((row.kind, row.status, row.passcode, row.tuya_password_id),
                         ("offline", "active", "8271940356", None))
        g.refresh_from_db()
        self.assertIsNotNone(g.pin_sent_at)                    # handled: not retried every 5 minutes
        self.assertTrue(ActivityLog.objects.filter(title="Offline PIN sent").exists())
        self.assertFalse(ActivityLog.objects.filter(title="Check-in PIN sent").exists())

    def test_online_lock_that_refuses_the_pin_gets_no_offline_pin(self):
        self.tuya.fail_temp_password = True
        self.tuya.device_online = True         # reachable, so it is a different problem
        now = datetime.now(PH)
        g = self.guest(now - timedelta(minutes=1), now + timedelta(days=1))
        data = self.due_pins().json()
        self.assertEqual(data["pins"], [])
        self.assertEqual(len(data["problems"]), 1)
        self.assertEqual(self.tuya.offline_requests, [])
        g.refresh_from_db()
        self.assertIsNone(g.pin_sent_at)                       # the script tries again later

    @override_settings(OFFLINE_PIN_FALLBACK=False)
    def test_offline_backup_can_be_turned_off(self):
        self.tuya.fail_temp_password = True
        now = datetime.now(PH)
        self.guest(now - timedelta(minutes=1), now + timedelta(days=1))
        data = self.due_pins().json()
        self.assertEqual((data["pins"], len(data["problems"])), ([], 1))
        self.assertEqual(self.tuya.offline_requests, [])

    def test_normal_pin_still_used_when_the_lock_is_online(self):
        now = datetime.now(PH)
        g = self.guest(now - timedelta(minutes=1), now + timedelta(days=1))
        sent = self.due_pins().json()["pins"][0]
        self.assertIsNotNone(sent["pin"])
        self.assertEqual(sent["offlinePins"], [])
        self.assertEqual(LockPasscode.objects.get(guest_id=g.id).kind, "online")

    def test_offline_pin_cannot_be_revoked_and_is_never_shown_as_revoked(self):
        self.tuya.fail_temp_password = True
        now = datetime.now(PH)
        g = self.guest(now - timedelta(minutes=1), now + timedelta(days=1))
        self.due_pins()
        row = LockPasscode.objects.get(guest_id=g.id)

        token = make_access_token(self.admin)
        r = self.client.post("/api/tuya-lock/", {"action": "pin_revoke", "deviceId": "dev123", "passcodeId": str(row.id)},
                             format="json", HTTP_AUTHORIZATION=f"Bearer {token}")
        self.assertEqual(r.status_code, 400)
        self.assertIn("offline PIN", r.json()["error"])

        # Cancelling the booking says the PIN keeps working instead of pretending it was removed.
        result = guest_ops.cancel_booking(g, "Plans changed")
        self.assertEqual((result["revoked"], result["failed"]), (0, 1))
        row.refresh_from_db()
        self.assertEqual(row.status, "active")
        self.assertIn("could not be removed", ActivityLog.objects.get(title="Booking cancelled").description)

    # ---- warning before check-in ----------------------------------------------
    def test_owner_is_warned_once_when_the_lock_is_offline_before_check_in(self):
        self.lock.status, self.lock.offline_notified = "offline", True
        self.lock.save()
        now = datetime.now(PH)
        soon = self.guest(now + timedelta(hours=2), now + timedelta(days=1))
        later = self.guest(now + timedelta(hours=8), now + timedelta(days=2), first_name="Ana")  # outside 3 h
        self.guest(now + timedelta(hours=1), now + timedelta(days=1), first_name="Ben", status="cancelled")

        self.assertEqual(guest_ops.warn_offline_checkins(), 1)
        activity = ActivityLog.objects.get(activity_type="lock_offline_checkin")
        self.assertIn("Front door is offline and Maria Cruz checks in in", activity.description)
        self.assertEqual(activity.guest_id, soon.id)
        soon.refresh_from_db()
        later.refresh_from_db()
        self.assertIsNotNone(soon.offline_warning_sent_at)
        self.assertIsNone(later.offline_warning_sent_at)

        self.assertEqual(guest_ops.warn_offline_checkins(), 0)   # never twice for the same guest

    def test_no_warning_when_the_lock_is_online_or_pin_already_sent(self):
        self.lock.status, self.lock.offline_notified = "locked", False
        self.lock.save()
        now = datetime.now(PH)
        self.guest(now + timedelta(hours=1), now + timedelta(days=1))
        self.assertEqual(guest_ops.warn_offline_checkins(), 0)

        self.lock.status = "offline"
        self.lock.save()
        Guest.objects.update(pin_sent_at=now)
        self.assertEqual(guest_ops.warn_offline_checkins(), 0)

    @override_settings(OFFLINE_CHECKIN_WARN_HOURS=0)
    def test_warning_can_be_turned_off(self):
        self.lock.status = "offline"
        self.lock.save()
        now = datetime.now(PH)
        self.guest(now + timedelta(hours=1), now + timedelta(days=1))
        self.assertEqual(guest_ops.warn_offline_checkins(), 0)

    def test_sync_marks_the_lock_offline_then_warns(self):
        now = datetime.now(PH)
        self.guest(now + timedelta(hours=2), now + timedelta(days=1))
        self.tuya.device_online = False
        report = events.sync_all()
        self.assertEqual(report["offlineWarnings"], 1)
        self.assertTrue(ActivityLog.objects.filter(title="Lock offline before check-in").exists())

    # ---- online state -----------------------------------------------------------
    def status(self):
        token = make_access_token(self.admin)
        return self.client.post("/api/tuya-lock/", {"action": "status", "deviceId": "dev123"},
                                format="json", HTTP_AUTHORIZATION=f"Bearer {token}").json()

    def test_unknown_online_state_never_counts_as_seen(self):
        self.tuya.device_online = None          # Tuya does not say whether the lock is online
        data = self.status()
        self.assertIsNone(data["online"])
        self.lock.refresh_from_db()
        self.assertIsNone(self.lock.last_seen_at)

        cache.clear()
        self.tuya.device_online = False
        self.assertEqual(self.status()["lock"]["status"], "offline")
        self.lock.refresh_from_db()
        self.assertIsNone(self.lock.last_seen_at)

        cache.clear()
        self.tuya.device_online = True
        self.status()
        self.lock.refresh_from_db()
        self.assertIsNotNone(self.lock.last_seen_at)

    # ---- battery and lock state ---------------------------------------------------
    def test_battery_from_an_unusual_code(self):
        from locks import tuya as t
        self.assertEqual(t.battery_level([{"code": "battery_percentage_x", "value": 77}]), 77)
        self.assertEqual(t.battery_level([{"code": "residual_electricity", "value": "55"}]), 55)
        self.assertEqual(t.battery_level([{"code": "battery_state", "value": "low"}]), 15)
        # Bar levels: every common word for the same level, any capitals.
        self.assertEqual(t.battery_level([{"code": "battery_state", "value": "medium"}]), 50)
        self.assertEqual(t.battery_level([{"code": "battery_state", "value": "Middle"}]), 50)
        self.assertEqual(t.battery_level([{"code": "battery_state", "value": "HIGH"}]), 90)
        self.assertEqual(t.battery_level([{"code": "battery_state", "value": "full"}]), 90)
        self.assertEqual(t.battery_level([{"code": "battery_state", "value": "poweroff"}]), 0)
        self.assertIsNone(t.battery_level([{"code": "battery_state", "value": "banana"}]))
        self.assertIsNone(t.battery_level([{"code": "closed_opened", "value": "closed"}]))

    def test_battery_falls_back_to_the_device_record(self):
        self.tuya.device_online = True
        self.tuya.status_list = [{"code": "closed_opened", "value": "closed"}]   # no battery here
        self.tuya.record_status = [{"code": "residual_electricity", "value": 42}]
        data = self.status()
        self.assertEqual(data["lock"]["battery_level"], 42)
        self.lock.refresh_from_db()
        self.assertEqual(self.lock.battery_level, 42)

    def test_unlocked_is_shown_only_briefly_after_an_unlock(self):
        from django.conf import settings
        self.assertLessEqual(settings.UNLOCKED_DISPLAY_SECONDS, 10)

