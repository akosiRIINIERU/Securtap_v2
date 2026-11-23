"""Double bookings, booking time changes and early check-in."""
from datetime import datetime, timedelta, timezone
from unittest import mock

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.tokens import make_access_token
from locks import notify
from locks.bookings import availability, availability_text, find_conflict, local_time
from locks.models import ActivityLog, Guest, Property, PropertyUnit

from .test_data import make_user


def at(day, hour, minute=0):
    """Dec <day> 2026, <hour>:<minute> UTC."""
    return datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc)


def iso(d):
    return d.isoformat().replace("+00:00", "Z")


class BookingRules(TestCase):
    def setUp(self):
        self.prop = Property.objects.create(name="Villa")

    def book(self, start, end, status="reserved", unit=None, prop=None, **kw):
        return Guest.objects.create(property_id=(prop or self.prop).id, unit_id=unit, first_name="A", last_name="B",
                                    check_in=start, check_out=end, check_in_date=start, status=status, **kw)

    def test_overlap_rules(self):
        self.book(at(1, 14), at(3, 11))
        self.assertIsNotNone(find_conflict(self.prop.id, None, at(2, 14), at(4, 11)))   # overlaps the end
        self.assertIsNotNone(find_conflict(self.prop.id, None, at(1, 10), at(1, 15)))   # overlaps the start
        self.assertIsNotNone(find_conflict(self.prop.id, None, at(1, 16), at(1, 18)))   # inside
        self.assertIsNone(find_conflict(self.prop.id, None, at(3, 11), at(4, 11)))      # back to back is fine
        self.assertIsNone(find_conflict(self.prop.id, None, at(5, 14), at(6, 11)))      # later dates
        other = Property.objects.create(name="Other")
        self.assertIsNone(find_conflict(other.id, None, at(1, 14), at(3, 11)))         # another property

    def test_finished_bookings_do_not_block(self):
        self.book(at(1, 14), at(3, 11), status="cancelled")
        self.book(at(1, 14), at(3, 11), status="checked_out")
        self.assertIsNone(find_conflict(self.prop.id, None, at(1, 14), at(3, 11)))

    def test_units_are_booked_separately(self):
        room1 = PropertyUnit.objects.create(property_id=self.prop.id, unit_name="1")
        room2 = PropertyUnit.objects.create(property_id=self.prop.id, unit_name="2")
        self.book(at(1, 14), at(3, 11), unit=room1.id)
        self.assertIsNotNone(find_conflict(self.prop.id, room1.id, at(2, 14), at(4, 11)))
        self.assertIsNone(find_conflict(self.prop.id, room2.id, at(2, 14), at(4, 11)))
        self.assertIsNone(find_conflict(self.prop.id, None, at(2, 14), at(4, 11)))      # unit not chosen yet

    def test_early_check_in_holds_the_room_from_then(self):
        # Booked from 16:30, but checked in at 13:00.
        self.book(at(1, 16, 30), at(2, 11), status="checked_in")
        Guest.objects.update(check_in_date=at(1, 13))
        self.assertIsNotNone(find_conflict(self.prop.id, None, at(1, 9), at(1, 14)))

    def test_availability_finds_the_earliest_gap_that_fits(self):
        self.book(at(1, 14), at(3, 11))
        self.book(at(3, 11), at(4, 11))          # back to back: one long busy period
        self.book(at(5, 14), at(8, 11))          # leaves a 1-day gap on Dec 4-5
        # Wants Dec 2 14:00 for 2 days: the Dec 4-5 gap is too short, so after Dec 8 11:00.
        info = availability(self.prop.id, None, at(2, 14), at(4, 14))
        self.assertEqual(info["nextFree"], (at(8, 11), at(10, 11)))
        self.assertIsNone(info["freeUntil"])
        self.assertEqual(info["booked"], [(at(1, 14), at(4, 11)), (at(5, 14), at(8, 11))])
        # A 1-day stay fits in the gap.
        self.assertEqual(availability(self.prop.id, None, at(2, 14), at(3, 14))["nextFree"], (at(4, 11), at(5, 11)))

    def test_availability_reports_free_time_before_the_clash(self):
        self.book(at(1, 8, 30), at(2, 3))        # 4:30 PM to 11:00 AM local
        info = availability(self.prop.id, None, at(1, 5), at(2, 3))
        self.assertEqual(info["freeUntil"], at(1, 8, 30))
        text = availability_text(info, at(1, 5), at(2, 3))
        self.assertIn("Dec 1, 4:30 PM to Dec 2, 11:00 AM", text)
        self.assertIn("free from your check-in until Dec 1, 4:30 PM", text)
        self.assertIn("Earliest free check-in for a stay as long as yours (22 hours): Dec 2, 11:00 AM", text)

    @override_settings(LOCAL_UTC_OFFSET="+08:00")
    def test_local_time(self):
        self.assertEqual(local_time(at(1, 8, 30)), "Dec 1, 4:30 PM")
        self.assertEqual(local_time(at(1, 16, 5)), "Dec 2, 12:05 AM")


@override_settings(FORM_SECRET="form-secret")
class FormDoubleBooking(TestCase):
    def setUp(self):
        self.admin = make_user("owner@example.com")
        self.prop = Property.objects.create(name="Villa", created_by=self.admin.id)
        self.client = APIClient()
        patcher = mock.patch.object(notify, "requests")
        patcher.start()
        self.addCleanup(patcher.stop)

    def register(self, first, start, end):
        body = {"propertyId": str(self.prop.id), "firstName": first, "lastName": "Cruz", "email": "x@x.com",
                "checkIn": iso(start), "checkOut": iso(end)}
        return self.client.post("/api/guest-registration/", body, format="json", HTTP_X_FORM_SECRET="form-secret")

    def test_second_overlapping_registration_is_refused(self):
        self.assertEqual(self.register("Ana", at(1, 6), at(3, 3)).status_code, 201)
        r = self.register("Ben", at(2, 6), at(4, 3))
        self.assertEqual(r.status_code, 409, r.content)
        self.assertEqual(r.json()["code"], "booking_conflict")
        self.assertIn("already booked from Dec 1, 2:00 PM to Dec 3, 11:00 AM", r.json()["error"])
        self.assertEqual(r.json()["availability"]["nextFree"]["from"], at(3, 3).isoformat())
        self.assertIn("Earliest free check-in for a stay as long as yours (2 days): Dec 3, 11:00 AM",
                      r.json()["availabilityText"])
        self.assertEqual(Guest.objects.count(), 1)
        self.assertTrue(ActivityLog.objects.filter(activity_type="booking_conflict").exists())

    def test_back_to_back_registration_is_fine(self):
        self.assertEqual(self.register("Ana", at(1, 6), at(3, 3)).status_code, 201)
        self.assertEqual(self.register("Ben", at(3, 3), at(4, 3)).status_code, 201)


class AppDoubleBooking(TestCase):
    def setUp(self):
        self.me = make_user("me@example.com")
        self.prop = Property.objects.create(name="Villa", created_by=self.me.id)
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.me)}")
        self.ana = Guest.objects.create(property_id=self.prop.id, first_name="Ana", last_name="Cruz",
                                        booking_reference="SEC-1", check_in=at(1, 8, 30), check_out=at(2, 3),
                                        check_in_date=at(1, 8, 30), status="reserved")

    def insert(self, start, end, **kw):
        row = {"property_id": str(self.prop.id), "first_name": "Ben", "last_name": "Reyes", "status": "reserved",
               "check_in": iso(start), "check_out": iso(end)}
        row.update(kw)
        return self.client.post("/api/data/guests/", row, format="json")

    def patch(self, guest, values):
        return self.client.patch(f"/api/data/guests/?id=eq.{guest.id}", values, format="json")

    def test_registering_over_another_booking_is_refused(self):
        r = self.insert(at(1, 10), at(1, 20))
        self.assertEqual(r.status_code, 409, r.content)
        self.assertIn("Ana Cruz (SEC-1)", r.json()["error"])
        self.assertEqual(self.insert(at(2, 3), at(3, 3)).status_code, 201)            # starts as Ana leaves

    def test_changing_time_checks_for_clashes(self):
        ben = Guest.objects.create(property_id=self.prop.id, first_name="Ben", last_name="Reyes",
                                   check_in=at(2, 6), check_out=at(3, 3), check_in_date=at(2, 6), status="reserved")
        r = self.patch(ben, {"check_in": iso(at(1, 20)), "check_in_date": iso(at(1, 20))})
        self.assertEqual(r.status_code, 409, r.content)
        r = self.patch(ben, {"check_in": iso(at(2, 3)), "check_in_date": iso(at(2, 3))})   # earlier, still free
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(ActivityLog.objects.filter(activity_type="booking_time_changed").exists())

    def test_guest_can_move_their_own_check_in_earlier(self):
        # Booked 4:30 PM, wants 1:00 PM: their own booking is not a clash.
        r = self.patch(self.ana, {"check_in": iso(at(1, 5)), "check_in_date": iso(at(1, 5))})
        self.assertEqual(r.status_code, 200, r.content)
        self.ana.refresh_from_db()
        self.assertEqual(self.ana.check_in, at(1, 5))

    def test_no_time_change_after_the_pin_was_sent(self):
        Guest.objects.filter(id=self.ana.id).update(pin_sent_at=at(1, 8, 25))
        r = self.patch(self.ana, {"check_out": iso(at(2, 6))})
        self.assertEqual(r.status_code, 400, r.content)
        self.assertIn("already emailed", r.json()["error"])

    def test_early_check_in_is_refused_while_the_previous_guest_stays(self):
        Guest.objects.filter(id=self.ana.id).update(status="checked_in")
        ben = Guest.objects.create(property_id=self.prop.id, first_name="Ben", last_name="Reyes",
                                   check_in=at(2, 6), check_out=at(3, 3), check_in_date=at(2, 6), status="reserved")
        # Ben arrives at 01:00 on Dec 2, while Ana stays until 03:00.
        r = self.patch(ben, {"status": "checked_in", "check_in_date": iso(at(2, 1))})
        self.assertEqual(r.status_code, 409, r.content)
        r = self.patch(ben, {"status": "checked_in", "check_in_date": iso(at(2, 4))})    # after Ana left
        self.assertEqual(r.status_code, 200, r.content)

    def test_saving_other_fields_is_not_blocked_by_an_old_clash(self):
        # Two overlapping bookings made before this check existed.
        old = Guest.objects.create(property_id=self.prop.id, first_name="Old", last_name="Clash",
                                   check_in=at(1, 10), check_out=at(1, 20), check_in_date=at(1, 10),
                                   status="reserved")
        self.assertEqual(self.patch(old, {"notes": "VIP"}).status_code, 200)
