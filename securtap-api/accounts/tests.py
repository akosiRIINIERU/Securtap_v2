import re
from unittest import mock

from django.core.cache import caches
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import AdminInvite, EmailCode, RefreshToken, User

cache = caches["security"]  # sign-in locks and code limits (settings.CACHES)


@override_settings(EMAIL_PROVIDER="console", EMAIL_RESEND_SECONDS=0)
class AuthFlowTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.sent = []
        patcher = mock.patch("accounts.views.send_code", lambda email, code, purpose: self.sent.append((email, code, purpose)))
        patcher.start()
        self.addCleanup(patcher.stop)

    def post(self, path, body, token=None):
        headers = {"HTTP_AUTHORIZATION": f"Bearer {token}"} if token else {}
        return self.client.post(f"/api/auth/{path}/", body, format="json", **headers)

    def signup_and_verify(self, email="Ana@Example.com", password="password123"):
        r = self.post("signup", {"email": email, "password": password, "full_name": "Ana Cruz"})
        self.assertEqual(r.status_code, 201, r.content)
        self.assertIsNone(r.json()["session"])
        code = self.sent[-1][1]
        r = self.post("verify", {"email": email, "token": code, "type": "signup"})
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()["session"]

    def test_signup_verify_login_and_profile(self):
        session = self.signup_and_verify()
        self.assertEqual(session["user"]["email"], "ana@example.com")
        self.assertEqual(session["user"]["user_metadata"]["full_name"], "Ana Cruz")
        self.assertTrue(re.fullmatch(r"\d{6}", self.sent[0][1]))

        r = self.client.get("/api/auth/user/", HTTP_AUTHORIZATION=f"Bearer {session['access_token']}")
        self.assertEqual(r.json()["user"]["email"], "ana@example.com")

        r = self.post("login", {"email": "ana@example.com", "password": "password123"})
        self.assertEqual(r.status_code, 200)
        self.assertIn("access_token", r.json()["session"])

    def test_login_before_verification_is_refused_with_code(self):
        self.post("signup", {"email": "b@example.com", "password": "password123"})
        r = self.post("login", {"email": "b@example.com", "password": "password123"})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.json()["code"], "email_not_confirmed")

    def test_wrong_password_and_wrong_code(self):
        self.signup_and_verify()
        r = self.post("login", {"email": "ana@example.com", "password": "nope-nope"})
        self.assertEqual(r.json()["code"], "invalid_credentials")

        AdminInvite.objects.create(email="c@example.com")
        self.post("signup", {"email": "c@example.com", "password": "password123"})
        r = self.post("verify", {"email": "c@example.com", "token": "000000" if self.sent[-1][1] != "000000" else "111111"})
        self.assertEqual(r.status_code, 400)
        self.assertFalse(User.objects.get(email="c@example.com").email_verified)

    def test_code_locks_after_too_many_attempts(self):
        self.post("signup", {"email": "d@example.com", "password": "password123"})
        good = self.sent[-1][1]
        bad = "000000" if good != "000000" else "111111"
        for _ in range(5):
            self.post("verify", {"email": "d@example.com", "token": bad})
        self.assertEqual(self.post("verify", {"email": "d@example.com", "token": good}).status_code, 400)

    def test_existing_verified_email_cannot_sign_up_again(self):
        self.signup_and_verify()
        r = self.post("signup", {"email": "ana@example.com", "password": "password456"})
        self.assertEqual(r.json()["code"], "user_already_exists")

    def test_password_recovery(self):
        self.signup_and_verify()
        self.assertEqual(self.post("recover", {"email": "ana@example.com"}).status_code, 200)
        self.assertEqual(self.sent[-1][2], "recovery")
        r = self.post("verify", {"email": "ana@example.com", "token": self.sent[-1][1], "type": "recovery"})
        session = r.json()["session"]

        r = self.client.patch("/api/auth/user/", {"password": "brand-new-pass"}, format="json",
                              HTTP_AUTHORIZATION=f"Bearer {session['access_token']}")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNotNone(r.json()["session"])
        self.assertEqual(self.post("login", {"email": "ana@example.com", "password": "brand-new-pass"}).status_code, 200)

    def test_recover_unknown_email_looks_the_same(self):
        self.assertEqual(self.post("recover", {"email": "ghost@example.com"}).status_code, 200)
        self.assertEqual(self.sent, [])

    def test_refresh_rotates_and_logout_revokes(self):
        session = self.signup_and_verify()
        r = self.post("refresh", {"refresh_token": session["refresh_token"]})
        self.assertEqual(r.status_code, 200)
        new = r.json()["session"]
        # The old refresh token is single-use.
        self.assertEqual(self.post("refresh", {"refresh_token": session["refresh_token"]}).status_code, 401)
        self.post("logout", {"refresh_token": new["refresh_token"]})
        self.assertEqual(self.post("refresh", {"refresh_token": new["refresh_token"]}).status_code, 401)

    def test_profile_update(self):
        session = self.signup_and_verify()
        r = self.client.patch("/api/auth/user/", {"data": {"full_name": "Ana C."}}, format="json",
                              HTTP_AUTHORIZATION=f"Bearer {session['access_token']}")
        self.assertEqual(r.json()["user"]["user_metadata"]["full_name"], "Ana C.")
        self.assertEqual(RefreshToken.objects.count(), 1)  # name change keeps other sessions

    def test_bad_token_rejected(self):
        self.assertEqual(self.client.get("/api/auth/user/", HTTP_AUTHORIZATION="Bearer junk").status_code, 401)
        self.assertEqual(self.client.get("/api/auth/user/").status_code, 401)

    def test_weak_password(self):
        r = self.post("signup", {"email": "e@example.com", "password": "short"})
        self.assertEqual(r.json()["code"], "weak_password")
        self.assertEqual(EmailCode.objects.count(), 0)


@override_settings(EMAIL_PROVIDER="console", EMAIL_RESEND_SECONDS=0)
class TeamTests(TestCase):
    """Mesa Verte only: invited emails can sign up, admins can remove each other."""

    def setUp(self):
        from accounts.tokens import make_access_token
        self.sent = []
        patcher = mock.patch("accounts.views.send_code", lambda email, code, purpose: self.sent.append((email, code)))
        patcher.start()
        self.addCleanup(patcher.stop)
        invites = mock.patch("accounts.team.send_invite", lambda email, by=None: self.sent.append((email, "invite")))
        invites.start()
        self.addCleanup(invites.stop)
        self.owner = User(email="owner@example.com", email_verified=True, role="owner")
        self.owner.set_password("password123")
        self.owner.save()
        self.api = APIClient()
        self.api.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.owner)}")

    def signup(self, email):
        return self.client.post("/api/auth/signup/", {"email": email, "password": "password123"},
                                content_type="application/json")

    def test_uninvited_email_cannot_sign_up(self):
        r = self.signup("stranger@example.com")
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json()["code"], "not_invited")
        self.assertIn("Mesa Verte", r.json()["error"])

    def test_invited_email_signs_up_and_the_invite_is_used(self):
        r = self.api.post("/api/auth/team/", {"email": "Staff@Example.com"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual([i["email"] for i in r.json()["invites"]], ["staff@example.com"])
        self.assertIn(("staff@example.com", "invite"), self.sent)

        self.assertEqual(self.signup("staff@example.com").status_code, 201)
        code = self.sent[-1][1]
        r = self.client.post("/api/auth/verify/", {"email": "staff@example.com", "token": code},
                             content_type="application/json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(AdminInvite.objects.exists())
        members = self.api.get("/api/auth/team/").json()["members"]
        self.assertEqual([m["email"] for m in members], ["owner@example.com", "staff@example.com"])

    def test_recovery_code_does_not_bypass_the_invitation(self):
        User.objects.create(email="sneaky@example.com", password="x")           # unverified leftover
        self.client.post("/api/auth/recover/", {"email": "sneaky@example.com"}, content_type="application/json")
        r = self.client.post("/api/auth/verify/", {"email": "sneaky@example.com", "token": self.sent[-1][1],
                                                   "type": "recovery"}, content_type="application/json")
        self.assertEqual(r.status_code, 403)
        self.assertFalse(User.objects.get(email="sneaky@example.com").email_verified)

    def test_remove_and_restore_an_admin(self):
        staff = User(email="staff@example.com", email_verified=True)
        staff.set_password("password123")
        staff.save()
        r = self.api.delete("/api/auth/team/", {"userId": str(self.owner.id), "password": "password123"}, format="json")
        self.assertEqual(r.status_code, 400)                                   # not yourself
        r = self.api.delete("/api/auth/team/", {"userId": str(staff.id), "password": "password123"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        staff.refresh_from_db()
        self.assertFalse(staff.is_active)
        r = self.client.post("/api/auth/login/", {"email": "staff@example.com", "password": "password123"},
                             content_type="application/json")
        self.assertEqual(r.json()["code"], "access_removed")

        r = self.api.post("/api/auth/team/", {"email": "staff@example.com"}, format="json")
        self.assertEqual(r.json()["restored"], "staff@example.com")
        r = self.client.post("/api/auth/login/", {"email": "staff@example.com", "password": "password123"},
                             content_type="application/json")
        self.assertEqual(r.status_code, 200)

    def test_last_admin_and_existing_members(self):
        r = self.api.post("/api/auth/team/", {"email": "owner@example.com"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.api.delete("/api/auth/team/", {"email": "none@example.com"}, format="json").status_code, 404)


@override_settings(EMAIL_PROVIDER="console", EMAIL_RESEND_SECONDS=0)
class RoleTests(TestCase):
    def setUp(self):
        from accounts.tokens import make_access_token
        self.make_token = make_access_token
        self.sent = []
        for target in ("accounts.views.send_code", "accounts.team.send_invite"):
            p = mock.patch(target, lambda *a, **k: self.sent.append(a))
            p.start()
            self.addCleanup(p.stop)
        self.owner = User(email="owner@example.com", email_verified=True, role="owner")
        self.owner.set_password("password123")
        self.owner.save()
        self.staff = User(email="staff@example.com", email_verified=True, role="staff")
        self.staff.set_password("password123")
        self.staff.save()

    def as_user(self, user):
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f"Bearer {self.make_token(user)}")
        return c

    def test_first_account_is_owner_and_invites_carry_the_role(self):
        User.objects.all().delete()
        self.client.post("/api/auth/signup/", {"email": "first@example.com", "password": "password123"},
                         content_type="application/json")
        self.client.post("/api/auth/verify/", {"email": "first@example.com", "token": self.sent[-1][1]},
                         content_type="application/json")
        first = User.objects.get(email="first@example.com")
        self.assertEqual(first.role, "owner")

        self.as_user(first).post("/api/auth/team/", {"email": "boss@example.com", "role": "owner", "password": "password123"}, format="json")
        self.as_user(first).post("/api/auth/team/", {"email": "help@example.com"}, format="json")
        for email in ("boss@example.com", "help@example.com"):
            self.client.post("/api/auth/signup/", {"email": email, "password": "password123"},
                             content_type="application/json")
            self.client.post("/api/auth/verify/", {"email": email, "token": self.sent[-1][1]},
                             content_type="application/json")
        self.assertEqual(User.objects.get(email="boss@example.com").role, "owner")
        self.assertEqual(User.objects.get(email="help@example.com").role, "staff")   # default

    def test_staff_can_view_but_not_change_the_team(self):
        staff = self.as_user(self.staff)
        r = staff.get("/api/auth/team/")
        self.assertEqual(r.json()["you"]["role"], "staff")
        self.assertEqual(staff.post("/api/auth/team/", {"email": "x@example.com"}, format="json").status_code, 403)
        self.assertEqual(staff.delete("/api/auth/team/", {"userId": str(self.owner.id), "password": "password123"}, format="json").status_code, 403)
        self.assertEqual(staff.patch("/api/auth/team/", {"userId": str(self.staff.id), "role": "owner", "password": "password123"},
                                     format="json").status_code, 403)

    def test_owner_changes_roles_but_one_owner_always_remains(self):
        owner = self.as_user(self.owner)
        r = owner.patch("/api/auth/team/", {"userId": str(self.owner.id), "role": "staff", "password": "password123"}, format="json")
        self.assertEqual(r.status_code, 400)                                   # the only owner
        r = owner.patch("/api/auth/team/", {"userId": str(self.staff.id), "role": "owner", "password": "password123"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        r = owner.patch("/api/auth/team/", {"userId": str(self.owner.id), "role": "staff", "password": "password123"}, format="json")
        self.assertEqual(r.json()["you"]["role"], "staff")                     # now allowed
        self.assertEqual(User.objects.get(id=self.owner.id).role, "staff")

    def test_owner_can_remove_another_owner_but_not_the_last(self):
        other = User.objects.create(email="owner2@example.com", email_verified=True, role="owner")
        owner = self.as_user(self.owner)
        r = owner.delete("/api/auth/team/", {"userId": str(other.id), "password": "password123"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(User.objects.get(id=other.id).is_active)
        self.assertEqual(owner.delete("/api/auth/team/", {"userId": str(self.staff.id), "password": "password123"}, format="json").status_code, 200)


@override_settings(EMAIL_PROVIDER="console")
class PasswordConfirmTests(TestCase):
    def setUp(self):
        from accounts.tokens import make_access_token
        cache.clear()
        self.owner = User(email="o@example.com", email_verified=True, role="owner")
        self.owner.set_password("password123")
        self.owner.save()
        self.staff = User.objects.create(email="s@example.com", email_verified=True, role="staff")
        self.api = APIClient()
        self.api.credentials(HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.owner)}")

    def test_role_change_and_removal_need_the_password(self):
        body = {"userId": str(self.staff.id), "role": "owner"}
        r = self.api.patch("/api/auth/team/", body, format="json")
        self.assertEqual(r.json()["code"], "password_required")
        r = self.api.patch("/api/auth/team/", {**body, "password": "nope"}, format="json")
        self.assertEqual((r.status_code, r.json()["code"]), (403, "wrong_password"))
        self.assertEqual(User.objects.get(id=self.staff.id).role, "staff")       # nothing changed
        r = self.api.delete("/api/auth/team/", {"userId": str(self.staff.id)}, format="json")
        self.assertEqual(r.json()["code"], "password_required")
        self.assertTrue(User.objects.get(id=self.staff.id).is_active)
        r = self.api.post("/api/auth/team/", {"email": "x@example.com", "role": "owner"}, format="json")
        self.assertEqual(r.json()["code"], "password_required")
        # Inviting staff needs no password.
        with mock.patch("accounts.team.send_invite"):
            self.assertEqual(self.api.post("/api/auth/team/", {"email": "y@example.com"}, format="json").status_code, 201)

    def test_too_many_wrong_passwords_block_for_a_while(self):
        body = {"userId": str(self.staff.id), "role": "owner", "password": "nope"}
        for _ in range(5):
            self.api.patch("/api/auth/team/", body, format="json")
        r = self.api.patch("/api/auth/team/", {**body, "password": "password123"}, format="json")
        self.assertEqual(r.status_code, 429)


@override_settings(EMAIL_PROVIDER="console", EMAIL_RESEND_SECONDS=0, LOGIN_MAX_FAILURES=10,
                   LOGIN_IP_MAX_FAILURES=30, LOGIN_ACCOUNT_MAX_FAILURES=100, EMAIL_CODES_PER_DAY=5,
                   CODE_GUESSES_PER_DAY=15, TRUSTED_PROXY_COUNT=1)
class SecurityHardeningTests(TestCase):
    """Fixes from the penetration test (November 2026)."""

    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.sent = []
        patcher = mock.patch("accounts.views.send_code", lambda email, code, purpose: self.sent.append(code))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.user = User(email="owner@example.com", email_verified=True, role="owner")
        self.user.set_password("password123")
        self.user.save()

    def login(self, password, ip="1.1.1.1", email="owner@example.com"):
        return self.client.post("/api/auth/login/", {"email": email, "password": password}, format="json",
                                HTTP_X_FORWARDED_FOR=ip)

    def change_password(self, body):
        from accounts.tokens import make_access_token
        return self.client.patch("/api/auth/user/", body, format="json",
                                 HTTP_AUTHORIZATION=f"Bearer {make_access_token(self.user)}")

    def test_password_change_needs_the_current_password(self):
        r = self.change_password({"password": "attacker-pass"})
        self.assertEqual((r.status_code, r.json()["code"]), (403, "current_password_required"))
        r = self.change_password({"password": "attacker-pass", "current_password": "wrong"})
        self.assertEqual((r.status_code, r.json()["code"]), (403, "wrong_password"))
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("password123"))           # unchanged
        r = self.change_password({"password": "brand-new-pass", "current_password": "password123"})
        self.assertEqual(r.status_code, 200, r.content)

    def test_reset_code_allows_one_change_without_the_old_password(self):
        self.client.post("/api/auth/recover/", {"email": "owner@example.com"}, format="json")
        self.client.post("/api/auth/verify/", {"email": "owner@example.com", "token": self.sent[-1], "type": "recovery"},
                         format="json")
        self.assertEqual(self.change_password({"password": "brand-new-pass"}).status_code, 200)
        self.assertEqual(self.change_password({"password": "another-pass"}).status_code, 403)   # used up

    def test_attacker_cannot_lock_the_owner_out(self):
        for i in range(12):
            self.login(f"guess{i}", ip="6.6.6.6")
        self.assertEqual(self.login("password123", ip="6.6.6.6").status_code, 429)   # the attacker is blocked
        self.assertEqual(self.login("password123", ip="1.1.1.1").status_code, 200)   # the owner is not

    def test_one_ip_cannot_spray_many_accounts(self):
        codes = [self.login("Summer2026!", ip="6.6.6.6", email=f"x{i}@example.com").status_code for i in range(31)]
        self.assertEqual(codes[-1], 429)

    def test_forwarded_for_cannot_be_faked(self):
        # The proxy appends the real address; a header the attacker sends is further left.
        for i in range(12):
            self.login(f"guess{i}", ip=f"9.9.9.{i}, 6.6.6.6")
        self.assertEqual(self.login("password123", ip="1.2.3.4, 6.6.6.6").status_code, 429)

    def test_reset_codes_are_capped_per_day(self):
        for _ in range(7):
            self.client.post("/api/auth/recover/", {"email": "owner@example.com"}, format="json")
        self.assertEqual(len(self.sent), 5)                                   # EMAIL_CODES_PER_DAY

    def test_signing_up_again_and_again_cannot_flood_an_inbox(self):
        AdminInvite.objects.create(email="owner2@example.com", invited_by=self.user.id)
        sent_before = len(self.sent)
        codes = [self.client.post("/api/auth/signup/", {"email": "owner2@example.com", "password": "password123"},
                                  format="json").status_code for _ in range(7)]
        self.assertEqual(len(self.sent) - sent_before, 5)
        self.assertEqual(codes[-1], 429)

    def test_wrong_code_guesses_are_capped_per_day(self):
        def guess(token):
            return self.client.post("/api/auth/verify/", {"email": "owner@example.com", "token": token,
                                                          "type": "recovery"}, format="json")
        for _ in range(3):                         # 3 codes x 5 wrong guesses = the daily 15
            self.client.post("/api/auth/recover/", {"email": "owner@example.com"}, format="json")
            wrong = [t for t in ("000001", "000002", "000003", "000004", "000005", "000006") if t != self.sent[-1]]
            for t in wrong[:5]:
                guess(t)
        self.client.post("/api/auth/recover/", {"email": "owner@example.com"}, format="json")
        self.assertEqual(guess(self.sent[-1]).status_code, 429)              # even the right code, today

    @override_settings(SECURE_HSTS_SECONDS=31536000)
    def test_hsts_on_https(self):
        r = self.client.get("/api/health/", secure=True)
        self.assertIn("Strict-Transport-Security", r.headers)


@override_settings(LOGIN_MAX_FAILURES=5, LOGIN_LOCK_SECONDS=60, LOGIN_LOCK_MAX_SECONDS=900)
class SignInLockTests(TestCase):
    """5 wrong passwords lock sign-in for at least a minute; repeated locks wait longer."""

    def setUp(self):
        cache.clear()
        self.client = APIClient()
        u = User(email="owner@example.com", email_verified=True, role="owner")
        u.set_password("password123")
        u.save()

    def login(self, password, ip="1.1.1.1"):
        return self.client.post("/api/auth/login/", {"email": "owner@example.com", "password": password},
                                format="json", HTTP_X_FORWARDED_FOR=ip)

    def test_fifth_wrong_password_locks_for_one_minute(self):
        lefts = [self.login("wrong").json().get("attempts_left") for _ in range(4)]
        self.assertEqual(lefts, [4, 3, 2, 1])
        r = self.login("wrong")                                      # 5th
        self.assertEqual((r.status_code, r.json()["code"], r.json()["retry_after"]), (429, "login_locked", 60))
        self.assertEqual(r["Retry-After"], "60")
        # Even the right password waits while locked.
        r = self.login("password123")
        self.assertEqual(r.status_code, 429)
        self.assertLessEqual(r.json()["retry_after"], 61)

    def test_can_sign_in_after_the_minute(self):
        for _ in range(5):
            self.login("wrong")
        cache.delete("login-lock:owner@example.com:1.1.1.1")       # the minute has passed (key expired)
        self.assertEqual(self.login("password123").status_code, 200)

    def test_repeated_locks_wait_longer(self):
        waits = []
        for _ in range(4):
            for _ in range(4):
                self.login("wrong")
            waits.append(self.login("wrong").json()["retry_after"])
            cache.delete("login-lock:owner@example.com:1.1.1.1")   # wait it out
        self.assertEqual(waits, [60, 120, 240, 480])
        for _ in range(3):
            for _ in range(5):
                self.login("wrong")
            cache.delete("login-lock:owner@example.com:1.1.1.1")
        for _ in range(4):
            self.login("wrong")
        self.assertEqual(self.login("wrong").json()["retry_after"], 900)   # capped at 15 minutes

    def test_successful_sign_in_resets_the_count(self):
        for _ in range(4):
            self.login("wrong")
        self.assertEqual(self.login("password123").status_code, 200)
        self.assertEqual(self.login("wrong").json()["attempts_left"], 4)

    def test_lock_is_per_phone_or_network(self):
        for _ in range(5):
            self.login("wrong", ip="6.6.6.6")
        self.assertEqual(self.login("password123", ip="6.6.6.6").status_code, 429)
        self.assertEqual(self.login("password123", ip="1.1.1.1").status_code, 200)

    def test_attempts_warning_text(self):
        for _ in range(3):
            r = self.login("wrong")
        self.assertIn("2 attempts left", r.json()["error"])


class ClientIpTests(TestCase):
    """Behind Cloudflare the real phone IP is in CF-Connecting-IP; X-Forwarded-For only shows
    Cloudflare relays, which change between requests (that split the sign-in count)."""

    def setUp(self):
        u = User(email="owner@example.com", email_verified=True, role="owner")
        u.set_password("password123")
        u.save()

    def test_lock_counts_one_phone_across_cloudflare_relays(self):
        c = APIClient()
        codes = []
        for i in range(5):
            r = c.post("/api/auth/login/", {"email": "owner@example.com", "password": "wrong"}, format="json",
                       HTTP_CF_CONNECTING_IP="203.0.113.7", HTTP_X_FORWARDED_FOR=f"203.0.113.7, 172.70.{i}.1")
            codes.append(r.status_code)
        self.assertEqual(codes, [400, 400, 400, 400, 429])

    def test_counters_survive_a_server_restart(self):
        # Stored in the database cache, not in one process's memory.
        from django.core.cache import caches as fresh
        fresh["security"].set("probe", 1, 60)
        self.assertEqual(fresh["security"].get("probe"), 1)
        self.assertEqual(fresh["security"].__class__.__name__, "DatabaseCache")


@override_settings(LOGIN_MAX_FAILURES=5, LOGIN_LOCK_SECONDS=60)
class FiveAttemptsTests(TestCase):
    def test_every_wrong_try_shows_the_count_and_the_fifth_locks(self):
        u = User(email="owner@example.com", email_verified=True, role="owner")
        u.set_password("password123")
        u.save()
        c = APIClient()
        msgs = [c.post("/api/auth/login/", {"email": "owner@example.com", "password": "wrong"}, format="json",
                       HTTP_CF_CONNECTING_IP="203.0.113.9").json()["error"] for _ in range(5)]
        self.assertIn("4 attempts left", msgs[0])
        self.assertIn("1 attempt left", msgs[3])
        self.assertIn("Try again in 1 minute", msgs[4])
