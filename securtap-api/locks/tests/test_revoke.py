"""Revoking and regenerating PINs: the old PIN must really leave the lock.

Tuya deletes a PIN asynchronously; a sleeping lock keeps accepting it until it connects.
SecurTap now confirms every delete, keeps unconfirmed ones as "revoking", re-sends deletes
Tuya lost, and only marks a PIN revoked once the lock no longer has it."""
from datetime import datetime, timedelta, timezone
from unittest import mock

from django.test import TransactionTestCase, override_settings

from locks import pins
from locks.models import ActivityLog, LockPasscode

from . import test_api
from .test_api import SECRET


@override_settings(TUYA_ACCESS_ID="id", TUYA_ACCESS_SECRET=SECRET, SYNC_SECRET="sync-secret")
class RevokeTests(TransactionTestCase):
    # Same fake Tuya and sign-in as ApiTests, without running its tests a second time.
    setUp = test_api.ApiTests.setUp
    call = test_api.ApiTests.call

    def pin(self, tuya_id, label="Guest", **kw):
        self.tuya.on_lock.append({"id": tuya_id, "phase": 2})
        return LockPasscode.objects.create(lock_id=self.lock.id, label=label, passcode="4826153", status="active",
                                           tuya_password_id=tuya_id, valid_until=datetime.now(timezone.utc) + timedelta(days=1),
                                           **kw)

    def revoke(self, row):
        return self.call({"action": "pin_revoke", "deviceId": "dev123", "passcodeId": str(row.id)})

    def test_revoke_confirmed_when_the_lock_drops_it(self):
        row = self.pin("P1")
        r = self.revoke(row)
        self.assertEqual((r.status_code, r.json()["pending"], r.json()["confirmed"]), (200, 0, True))
        row.refresh_from_db()
        self.assertEqual(row.status, "revoked")

    def test_sleeping_lock_keeps_the_pin_as_revoking_until_it_connects(self):
        self.tuya.delete_queues = True
        row = self.pin("P1")
        r = self.revoke(row)
        self.assertEqual(r.json()["pending"], 1)
        row.refresh_from_db()
        self.assertEqual(row.status, "revoking")              # NOT shown as gone: it can still open the door
        self.assertIsNotNone(row.delete_requested_at)

        self.assertEqual(pins.confirm_pending_deletes()["waiting"], 1)   # lock still asleep
        self.tuya.lock_wakes_up()
        self.assertEqual(pins.confirm_pending_deletes()["confirmed"], 1)
        row.refresh_from_db()
        self.assertEqual((row.status, row.delete_requested_at), ("revoked", None))

    def test_lost_delete_is_sent_again(self):
        row = self.pin("P1")
        self.tuya.lose_deletes = True                         # Tuya says OK but forgets it
        self.revoke(row)
        row.refresh_from_db()
        self.assertEqual(row.status, "revoking")
        self.assertGreaterEqual(self.tuya.deleted_ids().count("P1"), 2)   # re-sent at once
        self.tuya.lose_deletes = False
        pins.confirm_pending_deletes()                        # background: sends it again
        row.refresh_from_db()
        self.assertEqual(row.status, "revoked")

    def test_admins_are_warned_when_the_lock_never_confirms(self):
        self.tuya.delete_queues = True
        row = self.pin("P1", label="Room 2")
        self.revoke(row)
        LockPasscode.objects.filter(id=row.id).update(delete_requested_at=datetime.now(timezone.utc) - timedelta(hours=2))
        pins.confirm_pending_deletes()
        pins.confirm_pending_deletes()                        # warned once only
        warnings = ActivityLog.objects.filter(activity_type="pin_delete_pending")
        self.assertEqual(warnings.count(), 1)
        self.assertIn("Room 2", warnings.first().description)

    def test_regenerate_replaces_only_that_pin(self):
        mine = self.pin("P1", label="Ana")
        other = self.pin("P2", label="Ben")                   # another guest on the same door
        r = self.call({"action": "pin_regenerate", "deviceId": "dev123", "passcodeId": str(mine.id)})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.tuya.deleted_ids(), ["P1"])
        mine.refresh_from_db()
        other.refresh_from_db()
        self.assertEqual((mine.status, other.status), ("revoked", "active"))
        self.assertTrue(LockPasscode.objects.filter(tuya_password_id="NEW1", status="active").exists())

    def test_regenerate_waits_for_a_sleeping_lock_too(self):
        self.tuya.delete_queues = True
        mine = self.pin("P1")
        r = self.call({"action": "pin_regenerate", "deviceId": "dev123", "passcodeId": str(mine.id)})
        self.assertEqual(r.json()["pending"], 1)
        mine.refresh_from_db()
        self.assertEqual(mine.status, "revoking")

    def test_offline_pin_cannot_be_regenerated(self):
        row = LockPasscode.objects.create(lock_id=self.lock.id, label="x", passcode="8271940356", status="active",
                                          kind="offline", valid_until=datetime.now(timezone.utc) + timedelta(hours=5))
        r = self.call({"action": "pin_regenerate", "deviceId": "dev123", "passcodeId": str(row.id)})
        self.assertEqual(r.status_code, 400)
        self.assertIn("offline PIN", r.json()["error"])
        self.assertEqual(self.tuya.deleted_ids(), [])

    def test_reset_all_marks_unconfirmed_pins_as_revoking(self):
        self.tuya.delete_queues = True
        a, b = self.pin("A"), self.pin("B")
        r = self.call({"action": "pin_reset_all", "deviceId": "dev123"})
        self.assertEqual(r.status_code, 200, r.content)
        a.refresh_from_db()
        b.refresh_from_db()
        self.assertEqual((a.status, b.status), ("revoking", "revoking"))
        self.tuya.lock_wakes_up()
        pins.confirm_pending_deletes()
        a.refresh_from_db()
        self.assertEqual(a.status, "revoked")

    def test_expired_pin_stops_waiting(self):
        self.tuya.delete_queues = True
        row = self.pin("P1")
        self.revoke(row)
        LockPasscode.objects.filter(id=row.id).update(valid_until=datetime.now(timezone.utc) - timedelta(minutes=1))
        pins.confirm_pending_deletes()
        row.refresh_from_db()
        self.assertEqual(row.status, "revoked")               # past its end time, it cannot open the door

    def test_budget_used_up_skips_the_check(self):
        self.tuya.delete_queues = True
        self.revoke(self.pin("P1"))
        with mock.patch.object(pins.tuya, "over_budget", return_value=True):
            self.assertIn("skipped", pins.confirm_pending_deletes())


@override_settings(TUYA_ACCESS_ID="id", TUYA_ACCESS_SECRET=SECRET, SYNC_SECRET="sync-secret", OFFLINE_PIN_MAX_HOURS=168)
class OfflinePinOnDemandTests(TransactionTestCase):
    """Settings > Offline PINs: an admin makes an offline PIN for a lock with no internet."""
    setUp = test_api.ApiTests.setUp
    call = test_api.ApiTests.call

    def test_creates_and_lists_an_offline_pin(self):
        r = self.call({"action": "pin_offline_create", "deviceId": "dev123", "hours": 24, "label": "Cleaner"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["pin"], "8271940356")
        row = LockPasscode.objects.get(id=r.json()["passcodeId"])
        self.assertEqual((row.kind, row.status, row.label, row.passcode), ("offline", "active", "Cleaner", "8271940356"))
        body = self.tuya.offline_requests[0]
        self.assertEqual(body["invalid_time"] - body["effective_time"] >= 24 * 3600, True)
        self.assertTrue(ActivityLog.objects.filter(activity_type="pin_offline").exists())

    def test_duration_limits(self):
        for hours in (0, 169, "x", None):
            r = self.call({"action": "pin_offline_create", "deviceId": "dev123", "hours": hours})
            self.assertEqual(r.status_code, 400, hours)
        self.assertEqual(self.tuya.offline_requests, [])

    def test_offline_pin_cannot_be_revoked_or_regenerated(self):
        r = self.call({"action": "pin_offline_create", "deviceId": "dev123", "hours": 2})
        pid = r.json()["passcodeId"]
        for action in ("pin_revoke", "pin_regenerate"):
            self.assertEqual(self.call({"action": action, "deviceId": "dev123", "passcodeId": pid}).status_code, 400)


@override_settings(TUYA_ACCESS_ID="id", TUYA_ACCESS_SECRET=SECRET, SYNC_SECRET="sync-secret", LOCK_STALE_HOURS=24)
class NotRespondingTests(TransactionTestCase):
    """A sleeping battery lock that lost power or Wi-Fi: Tuya still says "online"."""
    setUp = test_api.ApiTests.setUp
    call = test_api.ApiTests.call

    def status(self):
        return self.call({"action": "status", "deviceId": "dev123", "fresh": True}).json()

    def test_silent_for_two_days_shows_offline(self):
        import time
        self.tuya.device_online = True
        self.tuya.update_time = int(time.time()) - 2 * 24 * 3600
        r = self.status()
        self.assertEqual((r["online"], r["notResponding"]), (False, True))
        self.assertEqual(r["lock"]["status"], "offline")
        self.assertIsNotNone(r["reportedAt"])

    def test_recent_report_stays_online(self):
        import time
        self.tuya.device_online = True
        self.tuya.update_time = int(time.time()) - 600
        r = self.status()
        self.assertEqual((r["online"], r["notResponding"]), (True, False))

    def test_a_recent_door_event_counts_as_alive(self):
        import time
        from locks import tuya
        self.tuya.device_online = True
        self.tuya.update_time = int(time.time()) - 3 * 24 * 3600
        tuya.note_activity("dev123", int(time.time()) - 300)
        self.assertEqual(self.status()["online"], True)

    def test_no_report_time_trusts_tuya(self):
        self.tuya.device_online = True
        self.assertEqual(self.status()["online"], True)

    @override_settings(LOCK_STALE_HOURS=0)
    def test_can_be_switched_off(self):
        import time
        self.tuya.device_online = True
        self.tuya.update_time = int(time.time()) - 9 * 24 * 3600
        self.assertEqual(self.status()["online"], True)


@override_settings(TUYA_ACCESS_ID="id", TUYA_ACCESS_SECRET=SECRET, SYNC_SECRET="sync-secret")
class OfflinePinClearTests(TransactionTestCase):
    """Removing offline PINs: a one-time clear code typed on the keypad."""
    setUp = test_api.ApiTests.setUp
    call = test_api.ApiTests.call

    def test_clear_code_then_confirm(self):
        made = self.call({"action": "pin_offline_create", "deviceId": "dev123", "hours": 24}).json()
        r = self.call({"action": "pin_offline_clear", "deviceId": "dev123"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(r.json()["clearCode"])
        self.assertEqual(self.tuya.offline_requests[-1]["type"], "clear")
        # Not removed until the admin says the code was typed at the door.
        self.assertEqual(LockPasscode.objects.get(id=made["passcodeId"]).status, "active")
        r = self.call({"action": "pin_offline_cleared", "deviceId": "dev123"})
        self.assertEqual(r.json()["cleared"], 1)
        self.assertEqual(LockPasscode.objects.get(id=made["passcodeId"]).status, "revoked")
        self.assertTrue(ActivityLog.objects.filter(activity_type="pin_offline_cleared").exists())
