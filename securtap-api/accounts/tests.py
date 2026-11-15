import re
from unittest import mock

from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import AdminInvite, EmailCode, RefreshToken, User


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
    """Mesa Verde only: invited emails can sign up, admins can remove each other."""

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
        self.assertIn("Mesa Verde", r.json()["error"])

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
        from django.core.cache import cache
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
