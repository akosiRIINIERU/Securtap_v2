import uuid

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from accounts.tokens import make_access_token
from locks.models import AdminPushToken, Guest, LockPasscode, Property, PropertyUnit, SmartLock


def make_user(email, role="owner"):
    user = User(email=email, email_verified=True, role=role)
    user.set_password("password123")
    user.save()
    return user


class DataApiTests(TestCase):
    def setUp(self):
        self.me = make_user("me@example.com")
        self.them = make_user("them@example.com", role="staff")
        self.mine = Property.objects.create(name="Mine", created_by=self.me.id, admin_id=self.me.id)
        self.theirs = Property.objects.create(name="Theirs", created_by=self.them.id, admin_id=self.them.id)
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.me)}")

    def test_requires_login(self):
        self.assertEqual(APIClient().get("/api/data/properties/").status_code, 401)

    def test_every_admin_sees_every_property(self):
        r = self.client.get("/api/data/properties/?select=id,name&order=name.asc")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual([p["name"] for p in r.json()], ["Mine", "Theirs"])   # one shared workspace
        self.assertEqual(set(r.json()[0]), {"id", "name"})

    def test_removed_admin_has_no_access(self):
        self.them.is_active = False
        self.them.save()
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.them)}")
        self.assertEqual(client.get("/api/data/properties/").status_code, 401)

    def test_unknown_table_and_column(self):
        self.assertEqual(self.client.get("/api/data/users/").status_code, 404)
        self.assertEqual(self.client.get("/api/data/properties/?select=password").status_code, 400)

    def test_insert_forces_owner(self):
        r = self.client.post("/api/data/properties/", {"name": "New", "property_name": "New",
                                                       "created_by": str(self.them.id)}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        row = Property.objects.get(name="New")
        self.assertEqual((row.created_by, row.admin_id), (self.me.id, self.me.id))

    def test_locks_and_units_need_an_existing_property(self):
        r = self.client.post("/api/data/smart_locks/", {"property_id": str(self.theirs.id), "lock_name": "x",
                                                        "device_id": "d"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)                 # another admin's property is fine
        r = self.client.post("/api/data/property_units/", {"property_id": str(uuid.uuid4()), "unit_name": "1"},
                             format="json")
        self.assertEqual(r.status_code, 400)
        self.assertEqual((SmartLock.objects.count(), PropertyUnit.objects.count()), (1, 0))

    def test_any_admin_can_update_and_delete(self):
        lock = SmartLock.objects.create(property_id=self.theirs.id, lock_name="Their door")
        r = self.client.patch(f"/api/data/smart_locks/?id=eq.{lock.id}", {"status": "locked"}, format="json")
        self.assertEqual(r.json()[0]["status"], "locked")
        r = self.client.delete(f"/api/data/smart_locks/?id=eq.{lock.id}")
        self.assertEqual(r.json()["deleted"], 1)

    def test_update_needs_filter_and_moving_lock_away_is_blocked(self):
        lock = SmartLock.objects.create(property_id=self.mine.id, lock_name="Door")
        self.assertEqual(self.client.patch("/api/data/smart_locks/", {"status": "x"}, format="json").status_code, 400)
        r = self.client.patch(f"/api/data/smart_locks/?id=eq.{lock.id}", {"property_id": str(uuid.uuid4())},
                              format="json")
        self.assertEqual(r.status_code, 400)                            # a property that does not exist

    def test_delete_lock_removes_its_pins(self):
        lock = SmartLock.objects.create(property_id=self.mine.id, lock_name="Door")
        LockPasscode.objects.create(lock_id=lock.id, label="a", passcode="1", status="active")
        r = self.client.delete(f"/api/data/smart_locks/?id=eq.{lock.id}")
        self.assertEqual(r.json()["deleted"], 1)
        self.assertEqual(LockPasscode.objects.count(), 0)

    def test_pins_are_read_only(self):
        self.assertEqual(self.client.post("/api/data/lock_passcodes/", {}, format="json").status_code, 403)

    def test_guest_insert_and_update(self):
        r = self.client.post("/api/data/guests/", {
            "property_id": str(self.mine.id), "first_name": "Maria", "last_name": "Cruz",
            "check_in": "2026-12-01T14:00:00Z", "archived_at": None,
        }, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        gid = r.json()[0]["id"]
        self.assertEqual(Guest.objects.get(id=gid).created_by, self.me.id)
        r = self.client.patch(f"/api/data/guests/?id=eq.{gid}", {"status": "checked_in"}, format="json")
        self.assertEqual(r.json()[0]["status"], "checked_in")
        r = self.client.post("/api/data/guests/", {"first_name": ""}, format="json")
        self.assertEqual(r.status_code, 400)

    def test_upserts(self):
        r = self.client.post("/api/data/admin_settings/?on_conflict=admin_id",
                             {"guest_data_retention_months": 3}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.client.post("/api/data/admin_settings/?on_conflict=admin_id", {"guest_data_retention_months": 9},
                         format="json")
        r = self.client.get(f"/api/data/admin_settings/?admin_id=eq.{self.me.id}")
        self.assertEqual([s["guest_data_retention_months"] for s in r.json()], [9])

        # A phone that was registered to another admin moves to the one now signed in.
        AdminPushToken.objects.create(admin_id=self.them.id, expo_push_token="ExponentPushToken[abc]")
        self.client.post("/api/data/admin_push_tokens/?on_conflict=expo_push_token",
                         {"expo_push_token": "ExponentPushToken[abc]", "device_label": "Pixel"}, format="json")
        self.assertEqual(AdminPushToken.objects.get().admin_id, self.me.id)

    def test_comparison_filters_and_clearing_activities(self):
        from datetime import datetime, timedelta, timezone as tz
        from locks.models import ActivityLog
        old = datetime.now(tz.utc) - timedelta(hours=2)
        ActivityLog.objects.create(admin_id=self.me.id, activity_type="pin_created", title="Old", created_at=old)
        ActivityLog.objects.create(admin_id=self.me.id, activity_type="door_unlocked", title="New")
        cutoff = (datetime.now(tz.utc) - timedelta(hours=1)).isoformat()
        r = self.client.get("/api/data/activity_logs/", {"created_at": f"gt.{cutoff}", "select": "title"})
        self.assertEqual([a["title"] for a in r.json()], ["New"])

        r = self.client.post("/api/data/admin_settings/?on_conflict=admin_id",
                             {"activities_cleared_at": datetime.now(tz.utc).isoformat()}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertIsNotNone(r.json()[0]["activities_cleared_at"])

    def test_changes_stamp(self):
        before = self.client.get("/api/data/changes/?tables=properties,guests").json()
        self.assertEqual(set(before), {"properties", "guests"})
        self.client.post("/api/data/properties/", {"name": "Another"}, format="json")
        after = self.client.get("/api/data/changes/?tables=properties,guests").json()
        self.assertNotEqual(before["properties"], after["properties"])
        self.assertEqual(before["guests"], after["guests"])
        # Another admin's change refreshes this admin's screens too (shared workspace).
        Property.objects.create(name="Elsewhere", created_by=self.them.id)
        self.assertNotEqual(after, self.client.get("/api/data/changes/?tables=properties,guests").json())

    def test_unassigned_guest_can_be_assigned_but_not_checked_in(self):
        g = Guest.objects.create(first_name="Ana", last_name="Reyes", status="reserved")
        r = self.client.patch(f"/api/data/guests/?id=eq.{g.id}", {"status": "checked_in"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("Assign a property", r.json()["error"])
        r = self.client.patch(f"/api/data/guests/?id=eq.{g.id}", {"property_id": str(self.theirs.id)}, format="json")
        self.assertEqual(r.json()[0]["property_id"], str(self.theirs.id))

    def test_guest_with_a_pin_cannot_move_to_another_property(self):
        lock = SmartLock.objects.create(property_id=self.mine.id, lock_name="Door")
        g = Guest.objects.create(property_id=self.mine.id, first_name="Ana", last_name="Reyes", status="reserved")
        LockPasscode.objects.create(lock_id=lock.id, property_id=self.mine.id, guest_id=g.id, label="a",
                                    passcode="1", status="active")
        r = self.client.patch(f"/api/data/guests/?id=eq.{g.id}", {"property_id": str(self.theirs.id)}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("already has a door PIN", r.json()["error"])


class RolesAndActivityTests(TestCase):
    """Owners can do everything; staff do the daily work. Every activity says who did it."""

    def setUp(self):
        from locks.models import ActivityLog  # noqa: F401
        self.owner = make_user("owner@example.com")
        self.staff = make_user("staff@example.com", role="staff")
        self.staff.full_name = "Juan Staff"
        self.staff.save()
        self.prop = Property.objects.create(name="Villa", created_by=self.owner.id)
        self.lock = SmartLock.objects.create(property_id=self.prop.id, lock_name="Door")

    def as_user(self, user):
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(user)}")
        return c

    def test_staff_cannot_remove_or_erase_history(self):
        staff = self.as_user(self.staff)
        for table, rid in (("properties", self.prop.id), ("smart_locks", self.lock.id)):
            r = staff.delete(f"/api/data/{table}/?id=eq.{rid}")
            self.assertEqual(r.status_code, 403, table)
            self.assertEqual(r.json()["code"], "owner_only")
        g = Guest.objects.create(property_id=self.prop.id, first_name="A", last_name="B", status="checked_out")
        self.assertEqual(staff.delete(f"/api/data/guests/?id=eq.{g.id}").status_code, 403)
        self.assertEqual(staff.post("/api/entry-logs/delete/", {"all": True}, format="json").status_code, 403)
        r = staff.post("/api/data/admin_settings/?on_conflict=admin_id", {"guest_data_retention_months": 6},
                       format="json")
        self.assertEqual(r.status_code, 403)
        self.assertTrue(Property.objects.filter(id=self.prop.id).exists())

    def test_staff_can_do_daily_work(self):
        staff = self.as_user(self.staff)
        r = staff.post("/api/data/properties/", {"name": "New"}, format="json")
        self.assertEqual(r.status_code, 201)
        g = Guest.objects.create(property_id=self.prop.id, first_name="Ana", last_name="Reyes", status="reserved")
        r = staff.patch(f"/api/data/guests/?id=eq.{g.id}", {"status": "checked_in"},
                        format="json")
        self.assertEqual(r.status_code, 200, r.content)
        # Personal settings (not the shared retention) are still theirs to change.
        r = staff.post("/api/data/admin_settings/?on_conflict=admin_id",
                       {"activities_cleared_at": "2026-11-15T00:00:00Z"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)

    def test_activities_say_who_did_it(self):
        from locks.models import ActivityLog
        staff = self.as_user(self.staff)
        g = Guest.objects.create(property_id=self.prop.id, first_name="Ana", last_name="Reyes", status="reserved")
        staff.patch(f"/api/data/guests/?id=eq.{g.id}", {"status": "checked_in"}, format="json")
        a = ActivityLog.objects.get(activity_type="guest_checked_in")
        self.assertEqual((a.actor_id, a.actor_name), (self.staff.id, "Juan Staff"))

        self.as_user(self.owner).delete(f"/api/data/smart_locks/?id=eq.{self.lock.id}")
        a = ActivityLog.objects.get(activity_type="lock_removed")
        self.assertEqual(a.actor_name, "owner")                      # no name set: the email's first part

        # Automatic events (no one signed in) have no actor.
        auto = ActivityLog.objects.create(activity_type="lock_offline", title="Lock offline")
        self.assertIsNone(auto.actor_name)


class GuestStatusLockdownTests(TestCase):
    """The app cannot skip Check Out / Cancel (which remove door PINs) or rewrite server fields."""

    def setUp(self):
        from datetime import datetime, timedelta, timezone
        self.me = make_user("staff@example.com", role="staff")
        self.prop = Property.objects.create(name="Villa", created_by=self.me.id)
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.me)}")
        now = datetime.now(timezone.utc)
        self.sent_at = now - timedelta(hours=1)
        self.guest = Guest.objects.create(property_id=self.prop.id, first_name="Ana", last_name="Cruz",
                                          status="checked_in", check_in=now, check_out=now + timedelta(days=1),
                                          check_in_date=now, pin_sent_at=self.sent_at)

    def patch(self, values):
        return self.client.patch(f"/api/data/guests/?id=eq.{self.guest.id}", values, format="json")

    def test_check_out_or_cancel_only_through_the_guest_actions(self):
        for status in ("checked_out", "cancelled", "reserved"):
            r = self.patch({"status": status})
            self.assertEqual((r.status_code, r.json().get("code")), (400, "use_guest_action"), status)
        self.guest.refresh_from_db()
        self.assertEqual(self.guest.status, "checked_in")

    def test_server_fields_are_ignored(self):
        r = self.patch({"pin_sent_at": None, "archived_at": "2020-01-01T00:00:00Z", "notes": "VIP"})
        self.assertEqual(r.status_code, 200, r.content)
        self.guest.refresh_from_db()
        self.assertEqual((self.guest.pin_sent_at, self.guest.archived_at, self.guest.notes), (self.sent_at, None, "VIP"))

    def test_new_bookings_cannot_start_checked_out(self):
        r = self.client.post("/api/data/guests/", {"property_id": str(self.prop.id), "first_name": "B", "last_name": "C",
                                                   "status": "checked_out"}, format="json")
        self.assertEqual(r.status_code, 400)
