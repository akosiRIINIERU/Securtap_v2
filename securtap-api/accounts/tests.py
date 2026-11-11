import re
from unittest import mock

from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import EmailCode, RefreshToken, User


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
