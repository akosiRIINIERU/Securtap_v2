"""Sign-up, email codes, sign-in, token refresh and profile endpoints.

Responses keep the shapes the app used with supabase-js:
a session is {access_token, refresh_token, expires_at, expires_in, user}
and errors are {"error": "...", "code": "..."}.
"""
import hmac
import logging
import re
import secrets
from datetime import timedelta

from django.conf import settings
from django.core.cache import cache
from django.db import transaction
from django.utils import timezone
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from . import team, tokens
from .mail import EmailError, send_code
from .models import EmailCode, User, sha256

logger = logging.getLogger(__name__)
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
MAX_CODE_ATTEMPTS = 5


def error(message, status=400, code=None):
    body = {"error": message}
    if code:
        body["code"] = code
    return Response(body, status=status)


def _email(body):
    value = body.get("email")
    return value.strip().lower()[:254] if isinstance(value, str) else ""


def _body(request):
    return request.data if isinstance(request.data, dict) else {}


def _password_problem(password):
    if not isinstance(password, str) or len(password) < settings.PASSWORD_MIN_LENGTH:
        return f"Password must contain at least {settings.PASSWORD_MIN_LENGTH} characters."
    if len(password) > 128:
        return "Password is too long."
    return None


def _create_and_send_code(user, purpose):
    """Replace any earlier code for this purpose and email a new one."""
    code = f"{secrets.randbelow(1_000_000):06d}"
    with transaction.atomic():
        EmailCode.objects.filter(user=user, purpose=purpose).delete()
        EmailCode.objects.create(
            user=user,
            purpose=purpose,
            code_hash=sha256(code),
            expires_at=timezone.now() + timedelta(minutes=settings.EMAIL_CODE_MINUTES),
        )
    send_code(user.email, code, purpose)


def _cooling_down(user, purpose):
    last = EmailCode.objects.filter(user=user, purpose=purpose).order_by("-created_at").first()
    return bool(last and (timezone.now() - last.created_at).total_seconds() < settings.EMAIL_RESEND_SECONDS)


def _too_many_logins(email):
    return (cache.get(f"login-fail:{email}") or 0) >= settings.LOGIN_MAX_FAILURES


def _record_login_failure(email):
    key = f"login-fail:{email}"
    cache.set(key, (cache.get(key) or 0) + 1, settings.LOGIN_LOCKOUT_SECONDS)


class _Public(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]


class SignUpView(_Public):
    def post(self, request):
        body = _body(request)
        email = _email(body)
        password = body.get("password")
        full_name = body.get("full_name") if isinstance(body.get("full_name"), str) else ""

        if not EMAIL.match(email):
            return error("Please enter a valid email address.", code="validation_failed")
        problem = _password_problem(password)
        if problem:
            return error(problem, code="weak_password")

        user = User.objects.filter(email=email).first()
        if user and user.email_verified:
            return error("An account with this email already exists. Sign in instead.", code="user_already_exists")
        if not team.may_join(email):
            return error(team.not_invited_message(), status=403, code="not_invited")

        if user is None:
            user = User(email=email)
        user.full_name = full_name.strip()[:120]
        user.set_password(password)
        user.updated_at = timezone.now()
        user.save()

        try:
            _create_and_send_code(user, EmailCode.SIGNUP)
        except EmailError:
            logger.exception("Sending sign-up code failed")
            return error("Your account was created, but the verification email could not be sent. "
                         "Try resending the code.", status=502, code="email_send_failed")

        return Response({"user": user.as_json(), "session": None}, status=201)


class VerifyCodeView(_Public):
    def post(self, request):
        body = _body(request)
        email = _email(body)
        token = body.get("token").strip() if isinstance(body.get("token"), str) else ""
        purpose = body.get("type") if body.get("type") in (EmailCode.SIGNUP, EmailCode.RECOVERY) else EmailCode.SIGNUP

        invalid = error("The code is invalid or has expired. Request a new one.", code="otp_expired")
        user = User.objects.filter(email=email, is_active=True).first()
        if user is None or not re.fullmatch(r"\d{6}", token):
            return invalid

        row = EmailCode.objects.filter(user=user, purpose=purpose).order_by("-created_at").first()
        if row is None or row.expires_at <= timezone.now() or row.attempts >= MAX_CODE_ATTEMPTS:
            return invalid

        if not hmac.compare_digest(row.code_hash, sha256(token)):
            EmailCode.objects.filter(id=row.id).update(attempts=row.attempts + 1)
            return invalid

        if not user.email_verified and not team.may_join(user.email):
            return error(team.not_invited_message(), status=403, code="not_invited")

        EmailCode.objects.filter(user=user, purpose=purpose).delete()
        if not user.email_verified:
            team.joined(user)  # first time: gives the role from the invitation
            # Receiving either code proves the person controls this inbox.
            user.email_verified = True
            user.updated_at = timezone.now()
            user.save(update_fields=["email_verified", "updated_at"])

        session = tokens.issue_session(user)
        return Response({"user": user.as_json(), "session": session, "type": purpose})


class ResendCodeView(_Public):
    def post(self, request):
        body = _body(request)
        email = _email(body)
        purpose = body.get("type") if body.get("type") in (EmailCode.SIGNUP, EmailCode.RECOVERY) else EmailCode.SIGNUP

        user = User.objects.filter(email=email, is_active=True).first()
        eligible = user is not None and (purpose == EmailCode.RECOVERY or not user.email_verified)

        if eligible:
            if _cooling_down(user, purpose):
                return error(f"Please wait {settings.EMAIL_RESEND_SECONDS} seconds before requesting another code.",
                             status=429, code="over_email_send_rate_limit")
            try:
                _create_and_send_code(user, purpose)
            except EmailError:
                logger.exception("Resending code failed")
                return error("The email could not be sent. Try again later.", status=502, code="email_send_failed")

        # Same answer whether or not the account exists.
        return Response({"success": True})


class RecoverView(_Public):
    def post(self, request):
        body = _body(request)
        email = _email(body)
        if not EMAIL.match(email):
            return error("Please enter a valid email address.", code="validation_failed")

        user = User.objects.filter(email=email, is_active=True).first()
        if user and not _cooling_down(user, EmailCode.RECOVERY):
            try:
                _create_and_send_code(user, EmailCode.RECOVERY)
            except EmailError:
                logger.exception("Sending recovery code failed")
                return error("The email could not be sent. Try again later.", status=502, code="email_send_failed")

        return Response({"success": True})


class LoginView(_Public):
    def post(self, request):
        body = _body(request)
        email = _email(body)
        password = body.get("password") if isinstance(body.get("password"), str) else ""

        if _too_many_logins(email):
            return error("Too many failed attempts. Try again in a few minutes.", status=429,
                         code="over_request_rate_limit")

        user = User.objects.filter(email=email).first()
        if user is None or not user.check_password(password):
            _record_login_failure(email)
            return error("The email or password is incorrect.", code="invalid_credentials")
        if not user.is_active:
            return error(f"This account no longer has access to {settings.ORGANIZATION_NAME}. Ask an admin to "
                         "invite you again.", status=403, code="access_removed")

        if not user.email_verified:
            if not _cooling_down(user, EmailCode.SIGNUP):
                try:
                    _create_and_send_code(user, EmailCode.SIGNUP)
                except EmailError:
                    logger.exception("Sending sign-up code at login failed")
            return error("Please verify your email before logging in. We sent you a new code.",
                         code="email_not_confirmed")

        cache.delete(f"login-fail:{email}")
        return Response({"user": user.as_json(), "session": tokens.issue_session(user)})


class RefreshView(_Public):
    def post(self, request):
        session = tokens.rotate_refresh_token(_body(request).get("refresh_token"))
        if session is None:
            return error("Your session has expired. Please log in again.", status=401, code="refresh_token_not_found")
        return Response({"user": session["user"], "session": session})


class LogoutView(_Public):
    def post(self, request):
        tokens.revoke_refresh_token(_body(request).get("refresh_token"))
        return Response({"success": True})


class UserView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({"user": request.user.as_json()})

    def patch(self, request):
        body = _body(request)
        user = request.user
        fields = ["updated_at"]
        session = None

        data = body.get("data")
        if isinstance(data, dict) and isinstance(data.get("full_name"), str):
            name = data["full_name"].strip()[:120]
            if not name:
                return error("Please enter your name.", code="validation_failed")
            user.full_name = name
            fields.append("full_name")

        if "password" in body:
            problem = _password_problem(body.get("password"))
            if problem:
                return error(problem, code="weak_password")
            user.set_password(body["password"])
            fields.append("password")

        user.updated_at = timezone.now()
        user.save(update_fields=fields)

        if "password" in fields:
            # Sign out every other device, keep this one signed in.
            tokens.revoke_all(user)
            session = tokens.issue_session(user)

        return Response({"user": user.as_json(), "session": session})
