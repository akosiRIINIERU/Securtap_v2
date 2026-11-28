import uuid
from datetime import datetime, timezone
from unittest import mock

from Crypto.Cipher import AES
from Crypto.Util.Padding import pad, unpad
from django.core.cache import cache
from django.test import TransactionTestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from accounts.tokens import make_access_token
from locks import events, notify, pins, tuya
from locks.models import ActivityLog, AppNotification, EntryLog, LockPasscode, Property, SmartLock

SECRET = "s" * 32  # 32-char Tuya access secret
RAW_KEY = b"0123456789abcdef"  # the key Tuya's ticket hands out
ADMIN = uuid.uuid4()
OTHER = uuid.uuid4()


def make_user(user_id, email, role="owner"):
    user = User(id=user_id, email=email, email_verified=True, role=role)
    user.set_password("password123")
    user.save()
    return user


class FakeTuya:
    """Stands in for tuya.request and records every call."""

    def __init__(self, on_lock=None):
        self.calls = []
        self.on_lock = on_lock if on_lock is not None else []  # [{"id": "...", "phase": 2}]
        self.created_password = None
        self.device_online = False          # what GET /v1.0/devices/dev123 reports
        self.fail_temp_password = False     # simulate Tuya refusing a normal PIN (e.g. lock offline)
        self.offline_requests = []          # bodies sent to the offline-PIN API
        self.record_status = []             # status list inside the device record
        self.status_list = None             # override GET .../status (None = default)
        self.delete_queues = False          # like a sleeping lock: DELETE only queues it (phase 3)
        self.lose_deletes = False           # Tuya accepts the DELETE but forgets it
        self.update_time = None             # device record: when the lock last reported (seconds)

    def __call__(self, method, path, access_token=None, body=None):
        self.calls.append((method, path, body))

        if path.startswith("/v1.0/token"):
            return {"result": {"access_token": "tok", "expire_time": 7200}}
        if path.endswith("/password-ticket"):
            enc = AES.new(SECRET.encode(), AES.MODE_ECB).encrypt(pad(RAW_KEY, 16)).hex().upper()
            return {"result": {"ticket_id": "t1", "ticket_key": enc}}
        if method == "POST" and path.endswith("/door-lock/offline-temp-password"):
            self.offline_requests.append(body)
            return {"result": {"offline_temp_password": "8271940356", "offline_temp_password_id": "OFF1",
                               "effective_time": body["effective_time"], "invalid_time": body["invalid_time"]}}
        if method == "POST" and path.endswith("/door-lock/temp-password"):
            if self.fail_temp_password:
                raise tuya.TuyaApiError(2001, "device is offline", path)
            self.created_password = body["password"]
            self.on_lock.append({"id": "NEW1", "phase": 1})
            return {"result": {"id": "NEW1"}}
        if method == "GET" and path.endswith("/door-lock/temp-passwords"):
            return {"result": [dict(p) for p in self.on_lock]}
        if method == "DELETE" and "/temp-passwords/" in path:
            pid = path.rsplit("/", 1)[1]
            if self.lose_deletes:
                return {"result": True}
            if self.delete_queues:
                for p in self.on_lock:
                    if p["id"] == pid:
                        p["phase"] = 3
                return {"result": True}
            self.on_lock[:] = [p for p in self.on_lock if p["id"] != pid]
            return {"result": True}
        if path.endswith("/temp-passwords/rest-password"):
            return {"result": True}
        if path.endswith("/status"):
            if self.status_list is not None:
                return {"result": self.status_list}
            return {"result": [{"code": "residual_electricity", "value": 64}, {"code": "closed_opened", "value": "closed"}]}
        if method == "GET" and path == "/v1.0/devices/dev123":
            rec = {"id": "dev123", "online": self.device_online, "status": self.record_status}
            if self.update_time is not None:
                rec["update_time"] = self.update_time
            return {"result": rec}
        raise AssertionError(f"Unexpected Tuya call: {method} {path}")

    def lock_wakes_up(self):
        """The lock connects and applies the queued deletes."""
        self.on_lock[:] = [p for p in self.on_lock if p.get("phase") != 3]

    def deleted_ids(self):
        return [p.rsplit("/", 1)[1] for m, p, _ in self.calls if m == "DELETE"]


@override_settings(TUYA_ACCESS_ID="id", TUYA_ACCESS_SECRET=SECRET, SYNC_SECRET="sync-secret")
class ApiTests(TransactionTestCase):
    def setUp(self):
        cache.clear()
        self.users = {ADMIN: make_user(ADMIN, "admin@example.com"), OTHER: make_user(OTHER, "other@example.com")}
        self.prop = Property.objects.create(name="Villa", created_by=ADMIN, admin_id=None)
        self.lock = SmartLock.objects.create(property_id=self.prop.id, lock_name="Front door", device_id="dev123")
        self.client = APIClient()
        self.tuya = FakeTuya()
        patcher = mock.patch.object(tuya, "request", self.tuya)
        patcher.start()
        self.addCleanup(patcher.stop)
        tuya._token_cache.update(token=None, expires_at=0.0)
        self.sent = []
        sender = mock.patch.object(notify, "requests")  # never hit Expo
        sender.start()
        self.addCleanup(sender.stop)

    def call(self, body, user=ADMIN):
        token = make_access_token(self.users[user])
        return self.client.post("/api/tuya-lock/", body, format="json", HTTP_AUTHORIZATION=f"Bearer {token}")

    # ---- auth and ownership -------------------------------------------------
    def test_requires_login(self):
        response = self.client.post("/api/tuya-lock/", {"deviceId": "dev123"}, format="json")
        self.assertEqual(response.status_code, 401)
        self.assertIn("error", response.json())

    def test_rejects_bad_token(self):
        response = self.client.post("/api/tuya-lock/", {"deviceId": "dev123"}, format="json", HTTP_AUTHORIZATION="Bearer nope")
        self.assertEqual(response.status_code, 401)

    def test_every_admin_can_use_every_lock_but_a_removed_admin_cannot(self):
        self.assertEqual(self.call({"action": "status", "deviceId": "dev123"}, user=OTHER).status_code, 200)
        self.users[OTHER].is_active = False
        self.users[OTHER].save()
        self.assertEqual(self.call({"action": "status", "deviceId": "dev123"}, user=OTHER).status_code, 401)

    def test_lock_without_a_property_is_refused(self):
        SmartLock.objects.create(property_id=None, lock_name="Loose", device_id="loose1")
        self.assertEqual(self.call({"action": "status", "deviceId": "loose1"}).status_code, 403)

    def test_unknown_device_404_and_bad_action_400(self):
        self.assertEqual(self.call({"action": "status", "deviceId": "nope"}).status_code, 404)
        self.assertEqual(self.call({"action": "explode", "deviceId": "dev123"}).status_code, 400)
        self.assertEqual(self.call({"action": "status"}).status_code, 400)

    # ---- status and errors --------------------------------------------------
    def test_status(self):
        response = self.call({"action": "status", "deviceId": "dev123"})
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data["success"])
        self.assertEqual(data["deviceId"], "dev123")
        self.assertEqual(data["status"][0]["code"], "residual_electricity")
        self.assertIs(data["online"], False)   # from the device record, not the cached status

    def test_status_saves_state_only_when_it_changes(self):
        data = self.call({"action": "status", "deviceId": "dev123"}).json()
        self.assertEqual(data["lock"]["status"], "offline")      # device record says offline
        self.assertEqual(data["lock"]["battery_level"], 64)
        self.lock.refresh_from_db()
        self.assertEqual((self.lock.status, self.lock.battery_level), ("offline", 64))
        first_update = self.lock.updated_at

        self.call({"action": "status", "deviceId": "dev123"})
        self.lock.refresh_from_db()
        self.assertEqual(self.lock.updated_at, first_update)     # nothing changed -> no reload trigger

    # ---- Tuya quota savers ----------------------------------------------------
    def _status_reads(self):
        return sum(1 for m, p, _ in self.tuya.calls if p.endswith("/status"))

    def test_one_status_read_is_shared_by_every_phone(self):
        self.call({"action": "status", "deviceId": "dev123"})
        data = self.call({"action": "status", "deviceId": "dev123"}, user=OTHER).json()
        self.assertEqual(self._status_reads(), 1)
        self.assertEqual(data["lock"]["battery_level"], 64)
        self.assertIs(data["online"], False)

    @override_settings(TUYA_REFRESH_MIN_SECONDS=0)
    def test_refresh_button_reads_the_lock_again(self):
        self.call({"action": "status", "deviceId": "dev123"})
        self.call({"action": "status", "deviceId": "dev123", "fresh": True})
        self.assertEqual(self._status_reads(), 2)

    @override_settings(TUYA_DAILY_BUDGET=5)
    def test_used_up_budget_shows_saved_state_without_calling_tuya(self):
        SmartLock.objects.filter(id=self.lock.id).update(status="locked", battery_level=55)
        cache.set(tuya._usage_keys()[0], 5)
        data = self.call({"action": "status", "deviceId": "dev123"}).json()
        self.assertTrue(data["budgetLimited"])
        self.assertEqual((data["lock"]["status"], data["lock"]["battery_level"]), ("locked", 55))
        self.assertEqual([p for _, p, _ in self.tuya.calls if not p.startswith("/v1.0/token")], [])
        self.assertTrue(tuya.usage()["overBudget"])

    def test_usage_counter(self):
        tuya._count_call()
        tuya._count_call()
        self.assertEqual(tuya.usage()["today"], 2)
        token = make_access_token(self.users[ADMIN])
        response = self.client.get("/api/tuya-usage/", HTTP_AUTHORIZATION=f"Bearer {token}")
        self.assertEqual(response.json()["today"], 2)

    def test_known_log_style_is_trusted_when_nothing_new(self):
        cache.set(f"log-variant:open-logs:{self.lock.id}", 1)
        asked = []

        def empty(method, path, token=None, body=None):
            asked.append(path)
            return {"result": {"logs": []}}

        with mock.patch.object(tuya, "request", empty):
            events._fetch_recent("open-logs", self.lock.id, "dev123", 0, 1, 20, "tok", [])
        self.assertEqual(len(asked), 1)   # not all five request styles
        self.assertTrue(asked[0].startswith("/v1.0/"))

    def test_scheduled_check_reuses_the_apps_recent_read(self):
        self.call({"action": "status", "deviceId": "dev123"})
        before = len(self.tuya.calls)
        with mock.patch.object(events, "send_notices", lambda n: None):
            events.sync_all()
        new = [p for _, p, _ in self.tuya.calls[before:] if not p.startswith("/v1.0/token")]
        self.assertEqual(new, [])   # snapshot reused, door events checked moments ago

    def test_status_check_picks_up_door_events_quickly(self):
        now_s = int(datetime.now(timezone.utc).timestamp())
        original = self.tuya.__call__

        def with_logs(method, path, token=None, body=None):
            if "open-logs" in path:
                return {"result": {"logs": [{"log_id": "Q1", "update_time": now_s,
                                             "status": {"code": "unlock_fingerprint", "value": 1}}]}}
            if "alarm-logs" in path:
                return {"result": {"records": []}}
            return original(method, path, token, body)

        with mock.patch.object(tuya, "request", with_logs):
            self.call({"action": "status", "deviceId": "dev123"})
            self.call({"action": "status", "deviceId": "dev123"})   # throttled: no second log check

        self.assertEqual(ActivityLog.objects.filter(activity_type="door_unlocked").count(), 1)
        self.assertEqual(sum(1 for m, p, _ in self.tuya.calls if "open-logs" in p), 0)  # went through with_logs
        self.assertEqual(EntryLog.objects.count(), 1)

    def test_recent_unlock_shows_unlocked_then_relocks(self):
        now_s = int(datetime.now(timezone.utc).timestamp())
        original = self.tuya.__call__

        def with_unlock(method, path, token=None, body=None):
            if path == "/v1.0/devices/dev123":
                return {"result": {"online": True}}
            if "open-logs" in path:
                return {"result": {"logs": [{"log_id": "U1", "update_time": now_s, "nick_name": "Maria",
                                             "status": {"code": "unlock_fingerprint", "value": 3}}]}}
            if "alarm-logs" in path:
                return {"result": {"records": []}}
            return original(method, path, token, body)

        with mock.patch.object(tuya, "request", with_unlock):
            data = self.call({"action": "status", "deviceId": "dev123"}).json()
        self.assertEqual(data["lock"]["status"], "unlocked")       # door sensor says closed, but it was just opened
        self.assertEqual(data["lock"]["last_unlock"]["method"], "fingerprint")
        self.assertEqual(data["lock"]["last_unlock"]["guest"], "Maria")

        with mock.patch.object(tuya, "request", with_unlock), override_settings(UNLOCKED_DISPLAY_SECONDS=0):
            cache.clear()
            data = self.call({"action": "status", "deviceId": "dev123"}).json()
        self.assertEqual(data["lock"]["status"], "locked")         # relocked after the display window

    def test_lock_state_and_battery_parsing(self):
        self.assertEqual(tuya.lock_state([{"code": "closed_opened", "value": "closed"}], True), "locked")
        self.assertEqual(tuya.lock_state([{"code": "lock_motor_state", "value": False}], None), "unlocked")
        self.assertEqual(tuya.lock_state([], True), "online")
        self.assertEqual(tuya.battery_level([{"code": "battery_state", "value": "low"}]), 15)
        self.assertEqual(tuya.battery_level([{"code": "residual_electricity", "value": 87}]), 87)
        self.assertIsNone(tuya.battery_level([]))

    def test_tuya_error_is_mapped(self):
        def boom(*args, **kwargs):
            if args[1].startswith("/v1.0/token"):
                return {"result": {"access_token": "tok", "expire_time": 7200}}
            raise tuya.TuyaApiError(2009, "not support this device", args[1])

        with mock.patch.object(tuya, "request", boom):
            response = self.call({"action": "pin_create", "deviceId": "dev123"})
        self.assertEqual(response.status_code, 502)
        data = response.json()
        self.assertEqual(data["tuyaCode"], 2009)
        self.assertIn("not support this device", data["error"])
        self.assertEqual(data["action"], "pin_create")
        self.assertEqual(data["tuyaPath"], "/v1.0/devices/dev123/door-lock/password-ticket")
        self.assertEqual(data["tuyaAttempts"][0]["api"], "door-lock-password-ticket")

    # ---- PINs ---------------------------------------------------------------
    @mock.patch.dict("os.environ", {"TUYA_PIN_LENGTH": "7"})
    def test_create_pin_replaces_older_ones(self):
        old = LockPasscode.objects.create(lock_id=self.lock.id, label="old", passcode="1357924", status="active", tuya_password_id="OLD1")
        self.tuya.on_lock.append({"id": "OLD1", "phase": 2})
        self.tuya.on_lock.append({"id": "UNTRACKED", "phase": 2})   # made outside the app

        response = self.call({"action": "pin_create", "deviceId": "dev123", "label": "Maria", "replaceOthers": True})
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()

        self.assertEqual(len(data["pin"]), 7)
        self.assertTrue(data["pin"].isdigit())
        # The PIN sent to Tuya decrypts back to the PIN the app received.
        plain = unpad(AES.new(RAW_KEY, AES.MODE_ECB).decrypt(bytes.fromhex(self.tuya.created_password)), 16)
        self.assertEqual(plain.decode(), data["pin"])

        self.assertCountEqual(self.tuya.deleted_ids(), ["OLD1", "UNTRACKED"])
        self.assertNotIn("NEW1", self.tuya.deleted_ids())
        self.assertEqual(data["failed"], 0)
        old.refresh_from_db()
        self.assertEqual(old.status, "revoked")
        new = LockPasscode.objects.get(id=data["passcodeId"])
        self.assertEqual((new.status, new.label, new.tuya_password_id), ("active", "Maria", "NEW1"))
        # Dashboard activity written, and the PIN itself never appears in it.
        activity = ActivityLog.objects.get(activity_type="pin_created")
        self.assertNotIn(data["pin"], activity.description)

    def test_create_pin_rejects_bad_window(self):
        response = self.call({"action": "pin_create", "deviceId": "dev123", "validUntil": "2000-01-01T00:00:00Z"})
        self.assertEqual(response.status_code, 400)

    def test_revoke_deletes_on_lock_then_marks_revoked(self):
        row = LockPasscode.objects.create(lock_id=self.lock.id, label="x", passcode="1357924", status="active", tuya_password_id="P9")
        self.tuya.on_lock.append({"id": "P9", "phase": 2})
        response = self.call({"action": "pin_revoke", "deviceId": "dev123", "passcodeId": str(row.id)})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.tuya.deleted_ids(), ["P9"])
        row.refresh_from_db()
        self.assertEqual(row.status, "revoked")

    def test_failed_delete_keeps_pin_active(self):
        row = LockPasscode.objects.create(lock_id=self.lock.id, label="x", passcode="1357924", status="active", tuya_password_id="P9")
        self.tuya.on_lock.append({"id": "P9", "phase": 2})   # still on the lock
        original = self.tuya.__call__

        def failing(method, path, token=None, body=None):
            if method == "DELETE":
                raise tuya.TuyaApiError(2328, "operation in progress", path)
            return original(method, path, token, body)

        with mock.patch.object(tuya, "request", failing):
            response = self.call({"action": "pin_revoke", "deviceId": "dev123", "passcodeId": str(row.id)})
        self.assertEqual(response.status_code, 502)
        row.refresh_from_db()
        self.assertEqual(row.status, "active")

    def test_reset_all(self):
        a = LockPasscode.objects.create(lock_id=self.lock.id, label="a", passcode="1357924", status="active", tuya_password_id="A")
        self.tuya.on_lock += [{"id": "A", "phase": 2}, {"id": "B", "phase": 1}, {"id": "GONE", "phase": 0}]
        response = self.call({"action": "pin_reset_all", "deviceId": "dev123"})
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual((data["remaining"], data["verified"]), (0, True))
        self.assertCountEqual(self.tuya.deleted_ids(), ["A", "B"])
        a.refresh_from_db()
        self.assertEqual(a.status, "revoked")

    def test_reset_all_reports_pins_that_would_not_delete(self):
        a = LockPasscode.objects.create(lock_id=self.lock.id, label="a", passcode="1357924", status="active", tuya_password_id="A")
        self.tuya.on_lock.append({"id": "A", "phase": 2})
        original = self.tuya.__call__

        def stubborn(method, path, token=None, body=None):
            if method == "DELETE":
                raise tuya.TuyaApiError(1, "lock offline", path)
            return original(method, path, token, body)

        with mock.patch.object(tuya, "request", stubborn):
            response = self.call({"action": "pin_reset_all", "deviceId": "dev123"})
        data = response.json()
        self.assertEqual(data["remaining"], 1)
        self.assertEqual(data["problems"][0]["id"], "A")
        self.assertEqual(data["problems"][0]["error"], "lock offline")   # Tuya's reason reaches the app
        a.refresh_from_db()
        self.assertEqual(a.status, "active")   # not marked revoked while still on the lock

    def test_reset_all_ignores_expired_pins_tuya_still_lists(self):
        past = int(datetime.now(timezone.utc).timestamp()) - 3600
        self.tuya.on_lock.append({"id": "OLD", "phase": 2, "invalid_time": past})
        original = self.tuya.__call__

        def stubborn(method, path, token=None, body=None):
            if method == "DELETE":
                raise tuya.TuyaApiError(1, "password expired", path)
            return original(method, path, token, body)

        with mock.patch.object(tuya, "request", stubborn):
            data = self.call({"action": "pin_reset_all", "deviceId": "dev123"}).json()
        self.assertEqual((data["remaining"], data["expired"]), (0, 1))

    # ---- unlock from the app: who did it ---------------------------------------
    def test_app_unlock_records_who_and_names_them_on_the_entry_log(self):
        self.users[OTHER].full_name = "Juan"
        self.users[OTHER].save()
        now_s = int(datetime.now(timezone.utc).timestamp())

        def fake(method, path, token=None, body=None):
            if path.startswith("/v1.0/token"):
                return {"result": {"access_token": "tok", "expire_time": 7200}}
            if method == "POST" and path.endswith("/commands"):
                return {"result": True}
            if path.endswith("/dev123"):
                return {"result": {"online": True}}
            if path.endswith("/status"):
                return {"result": [{"code": "residual_electricity", "value": 80}]}
            if "open-logs" in path:
                return {"result": {"logs": [{"log_id": "A1", "update_time": now_s,
                                             "status": {"code": "unlock_app", "value": 1}}]}}
            if "alarm-logs" in path:
                return {"result": {"records": []}}
            raise AssertionError(path)

        with mock.patch.dict("os.environ", {"TUYA_UNLOCK_COMMAND_CODE": "remote_unlock",
                                            "TUYA_UNLOCK_COMMAND_VALUE": "true"}), \
             mock.patch.object(tuya, "request", fake):
            r = self.call({"action": "unlock", "deviceId": "dev123"}, user=OTHER)
            self.assertEqual(r.status_code, 200, r.content)
            events.sync_all()

        a = ActivityLog.objects.get(activity_type="app_unlock")
        self.assertEqual((a.title, a.actor_name), ("Unlocked from the app", "Juan"))
        self.assertEqual(EntryLog.objects.get().guest_name, "by Juan")

    # ---- events -------------------------------------------------------------
    def test_event_sync_dedupes_and_notifies_once(self):
        now_s = int(datetime.now(timezone.utc).timestamp())

        def fake(method, path, token=None, body=None):
            if path.startswith("/v1.0/token"):
                return {"result": {"access_token": "tok", "expire_time": 7200}}
            if path.endswith("/dev123"):
                return {"result": {"online": True}}
            if path.endswith("/status"):
                return {"result": [{"code": "residual_electricity", "value": 8}]}
            if "open-logs" in path:
                return {"result": {"logs": [{"log_id": "L1", "update_time": now_s, "status": {"code": "unlock_password", "value": 3}}]}}
            if "alarm-logs" in path:
                return {"result": {"records": []}}
            raise AssertionError(path)

        captured = []
        with mock.patch.object(tuya, "request", fake), \
             mock.patch.object(events, "send_notices", lambda n: captured.append(list(n))):
            first = events.sync_all()
            second = events.sync_all()

        self.assertTrue(first["success"])
        self.assertEqual(EntryLog.objects.count(), 1)
        entry = EntryLog.objects.get()
        self.assertEqual((entry.event_type, entry.access_method, entry.result), ("unlock", "unlock_password", "success"))
        self.assertEqual(ActivityLog.objects.filter(activity_type="door_unlocked").count(), 1)
        unlocks = [n for batch in captured for n in batch if n.title == "Door unlocked"]
        # Every admin is told once (shared workspace); not repeated on the second run.
        self.assertEqual(sorted(str(n.admin_id) for n in unlocks), sorted([str(ADMIN), str(OTHER)]))
        self.assertTrue(all(n.entry_log_id == entry.id for n in unlocks))
        lows = [n for batch in captured for n in batch if n.title == "Battery critically low"]
        self.assertEqual(len(lows), 2)                               # 8% -> one alert each, then cooldown
        self.lock.refresh_from_db()
        self.assertEqual(self.lock.battery_level, 8)

    def test_unlock_found_when_v11_fails_and_lock_wants_milliseconds(self):
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        asked = []

        def fake(method, path, token=None, body=None):
            if path.startswith("/v1.0/token"):
                return {"result": {"access_token": "tok", "expire_time": 7200}}
            if path.endswith("/dev123"):
                return {"result": {"online": True}}
            if path.endswith("/status"):
                return {"result": [{"code": "residual_electricity", "value": 80}]}
            if "open-logs" in path:
                asked.append(path)
                if path.startswith("/v1.1"):
                    raise tuya.TuyaApiError(1108, "uri path invalid", path)
                start = int(path.split("start_time=")[1].split("&")[0]) if "start_time=" in path else None
                if start is not None and start < 10**12:      # seconds: this lock finds nothing
                    return {"result": {"logs": []}}
                return {"result": {"logs": [{"log_id": "U1", "update_time": now_ms,
                                             "status": [{"code": "unlock_password", "value": 7}]}]}}
            if "alarm-logs" in path:
                return {"result": {"records": []}}
            raise AssertionError(path)

        with mock.patch.object(tuya, "request", fake), mock.patch.object(events, "send_notices", lambda n: None):
            events.sync_all()
            events.sync_all()   # second run reuses the working request style first

        self.assertEqual(EntryLog.objects.filter(event_type="unlock").count(), 1)
        self.assertEqual(EntryLog.objects.get(event_type="unlock").access_method, "unlock_password")
        self.assertTrue(ActivityLog.objects.filter(activity_type="door_unlocked").exists())
        v10_ms = [p for p in asked if p.startswith("/v1.0") and f"start_time={now_ms // 1000}" not in p]
        self.assertTrue(asked[-1] in v10_ms)

    def test_new_alarm_on_last_page_is_found(self):
        """Lock returns its alarm history oldest first, 45 records: the new one is on page 3."""
        now_s = int(datetime.now(timezone.utc).timestamp())
        old = [{"log_id": f"OLD{n}", "update_time": now_s - 86400, "dp_code": "alarm_lock", "value": "wrong_password"}
               for n in range(44)]
        history = old + [{"log_id": "NEW", "update_time": now_s, "dp_code": "alarm_lock", "value": "wrong_card"}]
        asked = []

        def fake(method, path, token=None, body=None):
            if path.startswith("/v1.0/token"):
                return {"result": {"access_token": "tok", "expire_time": 7200}}
            if path.endswith("/dev123"):
                return {"result": {"online": True}}
            if path.endswith("/status"):
                return {"result": [{"code": "residual_electricity", "value": 80}]}
            if "open-logs" in path:
                return {"result": {"logs": []}}
            if "alarm-logs" in path:
                asked.append(path)
                page = int(path.split("page_no=")[1].split("&")[0])
                return {"result": {"total": len(history), "records": history[(page - 1) * 20:page * 20]}}
            raise AssertionError(path)

        with mock.patch.object(tuya, "request", fake), mock.patch.object(events, "send_notices", lambda n: None):
            events.sync_all()

        self.assertTrue(any("page_no=3" in p for p in asked))
        titles = list(ActivityLog.objects.values_list("title", flat=True))
        self.assertEqual(titles, ["Wrong NFC / card alarm"])   # only the new one (old ones are outside the window)

    def test_event_sync_records_failed_attempts_and_alerts(self):
        now_s = int(datetime.now(timezone.utc).timestamp())

        def fake(method, path, token=None, body=None):
            if path.startswith("/v1.0/token"):
                return {"result": {"access_token": "tok", "expire_time": 7200}}
            if path.endswith("/dev123"):
                return {"result": {"online": True}}
            if path.endswith("/status"):
                return {"result": [{"code": "residual_electricity", "value": 80}, {"code": "closed_opened", "value": "closed"}]}
            if "open-logs" in path:
                return {"result": {"logs": []}}
            if "alarm-logs" in path:
                return {"result": {"records": [
                    {"log_id": "A1", "update_time": now_s, "dp_code": "alarm_lock", "value": "wrong_finger"},
                    {"log_id": "A2", "update_time": now_s, "dp_code": "alarm_lock", "value": "pry"},
                ]}}
            raise AssertionError(path)

        with mock.patch.object(tuya, "request", fake), mock.patch.object(events, "send_notices", lambda n: None):
            events.sync_all()

        kinds = dict(ActivityLog.objects.values_list("activity_type", "title"))
        self.assertEqual(kinds["failed_attempt"], "Wrong fingerprint alarm")
        self.assertEqual(kinds["tamper_alert"], "Tamper alert")
        self.assertEqual(EntryLog.objects.filter(result="failed").count(), 1)
        self.lock.refresh_from_db()
        self.assertEqual((self.lock.status, self.lock.battery_level), ("locked", 80))   # saved by the sync

    def test_alarm_classification(self):
        self.assertEqual(events._alarm_kind("alarm_lock", "wrong_password")[0], "failed_attempt")
        self.assertEqual(events._alarm_kind("alarm_lock", "wrong_card")[1], "Wrong NFC / card alarm")
        self.assertEqual(events._alarm_kind("hijack", True)[0], "duress_alarm")
        self.assertEqual(events._alarm_kind("doorbell", True)[0], "doorbell")
        self.assertEqual(events._alarm_kind("something_new", 1)[0], "lock_alert")
        self.assertEqual(events._alarm_kind("alarm_lock", "wrong_card")[1], "Wrong NFC / card alarm")
        self.assertEqual(events._alarm_kind("alarm_lock", "wrong_finger")[1], "Wrong fingerprint alarm")
        self.assertEqual(events._alarm_kind("alarm_lock", "wrong_password")[1], "Wrong PIN alarm")
        # Value only inside a "status" list (some locks): still recognised.
        item = {"status": [{"code": "alarm_lock", "value": "wrong_card"}], "update_time": 1}
        self.assertEqual(events._alarm_kind("alarm", None, events._alarm_text(item))[1], "Wrong NFC / card alarm")

    def test_sync_endpoint_needs_secret(self):
        self.assertEqual(self.client.post("/api/internal/sync-events/", {}, format="json").status_code, 401)
        self.assertEqual(self.client.post("/api/internal/sync-events/", {}, format="json", HTTP_X_SYNC_SECRET="wrong").status_code, 401)
        with mock.patch.object(events, "sync_all", return_value={"success": True, "locks": 0}):
            ok = self.client.post("/api/internal/sync-events/", {}, format="json", HTTP_X_SYNC_SECRET="sync-secret")
            # cron-job.org style: "{}" sent as text/plain, or no body at all.
            plain = self.client.post("/api/internal/sync-events/", "{}", content_type="text/plain",
                                     HTTP_X_SYNC_SECRET="sync-secret")
            empty = self.client.generic("POST", "/api/internal/sync-events/", HTTP_X_SYNC_SECRET="sync-secret")
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(plain.status_code, 200, plain.content)
        self.assertEqual(empty.status_code, 200, empty.content)


from locks.models import Guest  # noqa: E402


@override_settings(FORM_SECRET="form-secret")
class GuestFormTests(TransactionTestCase):
    def setUp(self):
        make_user(ADMIN, "admin@example.com")
        self.prop = Property.objects.create(name="Villa", created_by=ADMIN)
        self.client = APIClient()
        patcher = mock.patch.object(notify, "requests")
        patcher.start()
        self.addCleanup(patcher.stop)

    def post(self, body, secret="form-secret"):
        return self.client.post("/api/guest-registration/", body, format="json", HTTP_X_FORM_SECRET=secret)

    def good(self, **kw):
        d = {"propertyId": str(self.prop.id), "firstName": "Maria", "lastName": "Cruz", "email": "m@x.com",
             "checkIn": "2026-12-01T14:00:00Z", "checkOut": "2026-12-03T11:00:00Z"}
        d.update(kw)
        return d

    def test_requires_secret(self):
        self.assertEqual(self.post(self.good(), secret="bad").status_code, 401)

    def test_creates_reserved_guest_once(self):
        r = self.post(self.good())
        self.assertEqual(r.status_code, 201, r.content)
        g = Guest.objects.get()
        self.assertEqual((g.status, g.created_by), ("reserved", ADMIN))
        self.assertTrue(g.booking_reference.startswith("SEC-"))
        self.assertEqual(AppNotification.objects.count(), 1)
        self.assertTrue(self.post(self.good()).json()["duplicate"])
        self.assertEqual(Guest.objects.count(), 1)

    def test_validation(self):
        self.assertEqual(self.post(self.good(checkOut="2026-11-01T00:00:00Z")).status_code, 400)
        self.assertEqual(self.post(self.good(email="nope")).status_code, 400)

    def test_property_chosen_by_name_in_the_form(self):
        r = self.post(self.good(propertyId=None, propertyName="  villa "))
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual((r.json()["propertyAssigned"], r.json()["propertyName"]), (True, "Villa"))
        self.assertEqual(Guest.objects.get().property_id, self.prop.id)

    def test_a_booking_must_name_an_existing_property(self):
        for i, extra in enumerate([{"propertyId": str(uuid.uuid4())},
                                   {"propertyId": None, "propertyName": None},
                                   {"propertyId": None, "propertyName": "Not sure yet (the host will assign it)"}]):
            r = self.post(self.good(firstName=f"Guest{i}", **extra))
            self.assertEqual(r.status_code, 400, r.content)
            self.assertEqual(r.json()["code"], "property_required")
        self.assertIn("is not one of our properties", r.json()["error"])
        self.assertEqual(Guest.objects.count(), 0)

    def test_form_property_list(self):
        Property.objects.create(name="Villa", address="Lot 2", created_by=ADMIN)   # same name
        Property.objects.create(name="Casa", created_by=ADMIN)
        r = self.client.get("/api/form/properties/", HTTP_X_FORM_SECRET="form-secret")
        self.assertEqual(r.status_code, 200, r.content)
        labels = [p["label"] for p in r.json()["properties"]]
        self.assertEqual(sorted(labels), ["Casa", "Villa", "Villa - Lot 2"])
        self.assertEqual(self.client.get("/api/form/properties/", HTTP_X_FORM_SECRET="bad").status_code, 401)
        # Every label maps back to its property.
        self.post(self.good(propertyId=None, propertyName="Villa - Lot 2"))
        self.assertEqual(Property.objects.get(id=Guest.objects.get().property_id).address, "Lot 2")

    def test_unassigned_guest_waits_for_the_owner(self):
        from datetime import timedelta
        from locks import guest_ops
        now = datetime.now(timezone.utc)
        SmartLock.objects.create(property_id=None, lock_name="Loose", device_id="loose1")   # must never be used
        g = Guest.objects.create(first_name="Ana", last_name="Reyes", email="a@x.com", status="reserved",
                                 check_in=now - timedelta(minutes=5), check_out=now + timedelta(days=1))
        self.assertEqual(guest_ops.guest_locks(g), [])
        self.assertEqual(guest_ops.auto_checkin_due(), 0)
        self.assertEqual(guest_ops.guests_due_for_pin(10), [])
        g.refresh_from_db()
        self.assertEqual(g.status, "reserved")


from django.test import SimpleTestCase  # noqa: E402


@override_settings(TUYA_ACCESS_ID="id", TUYA_ACCESS_SECRET="secret", TUYA_API_BASE_URL="https://tuya.test")
class TuyaSigningTests(SimpleTestCase):
    def test_query_parameters_are_sorted_for_the_signature(self):
        self.assertEqual(
            tuya.canonical_url("/v1.0/devices/x/door-lock/open-logs?page_no=1&page_size=20&start_time=5&end_time=9"),
            "/v1.0/devices/x/door-lock/open-logs?end_time=9&page_no=1&page_size=20&start_time=5",
        )
        self.assertEqual(tuya.canonical_url("/v1.0/token?grant_type=1"), "/v1.0/token?grant_type=1")
        self.assertEqual(tuya.canonical_url("/v1.0/devices/x"), "/v1.0/devices/x")

    def test_sent_url_matches_the_signed_url(self):
        import hashlib
        import hmac as _hmac

        sent = {}

        class Resp:
            status_code = 200
            ok = True

            def json(self):
                return {"success": True, "result": []}

        def fake_request(method, url, headers=None, data=None, timeout=None):
            sent.update(url=url, headers=headers)
            return Resp()

        with mock.patch.object(tuya.requests, "request", fake_request):
            tuya.request("GET", "/v1.0/devices/x/door-lock/open-logs?page_no=1&start_time=5&end_time=9", "tok")

        path = "/v1.0/devices/x/door-lock/open-logs?end_time=9&page_no=1&start_time=5"
        self.assertEqual(sent["url"], "https://tuya.test" + path)
        h = sent["headers"]
        string_to_sign = "\n".join(["GET", hashlib.sha256(b"").hexdigest(), "", path])
        expected = _hmac.new(b"secret", ("id" + "tok" + h["t"] + h["nonce"] + string_to_sign).encode(),
                             hashlib.sha256).hexdigest().upper()
        self.assertEqual(h["sign"], expected)
