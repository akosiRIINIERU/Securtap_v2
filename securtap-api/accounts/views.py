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
from django.core.cache import caches
from django.db import transaction
from django.utils import timezone
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from . import team, tokens
from .mail import EmailError, send_code
from .models import EmailCode, User, sha256

logger = logging.getLogger(__name__)
# Sign-in locks and code limits live in the shared database cache (see settings.CACHES).
cache = caches["security"]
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
    _bump(f"codes-sent:{user.id}", DAY)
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


def client_ip(request):
    """The caller's real IP. Behind Cloudflare (Render) that is CF-Connecting-IP; without it,
    read X-Forwarded-For from the right (TRUSTED_PROXY_COUNT hops), since anything further
    left can be faked."""
    for header in settings.CLIENT_IP_HEADERS:
        value = request.headers.get(header, "").strip()
        if value:
            return value.split(",")[0].strip()[:64]
    hops = [h.strip() for h in request.headers.get("X-Forwarded-For", "").split(",") if h.strip()]
    n = settings.TRUSTED_PROXY_COUNT
    if n > 0 and len(hops) >= n:
        return hops[-n]
    return request.META.get("REMOTE_ADDR", "") or "unknown"


def _count(key):
    return cache.get(key) or 0


def _bump(key, seconds):
    cache.set(key, _count(key) + 1, seconds)


# ---- Sign-in lock ----
# LOGIN_MAX_FAILURES (5) wrong passwords for one account from one IP lock it there for
# LOGIN_LOCK_SECONDS (1 minute). Each further lock within a day doubles the wait, up to
# LOGIN_LOCK_MAX_SECONDS (15 minutes), so guessing stays slow. The lock is per account AND
# IP, so an attacker cannot lock the real owner out of their own phone. Two wider limits
# stay as a safety net: one IP across many accounts, and one account from many IPs.

def _lock_keys(email, ip):
    pair = f"{email}:{ip}"
    return f"login-fail:{pair}", f"login-lock:{pair}", f"login-locks:{pair}"


def _wide_keys(email, ip):
    # (cache key, limit, window)
    return [
        (f"login-fail-ip:{ip}", settings.LOGIN_IP_MAX_FAILURES, settings.LOGIN_LOCKOUT_SECONDS),
        (f"login-fail-acct:{email}", settings.LOGIN_ACCOUNT_MAX_FAILURES, 3600),
    ]


def _login_wait(email, ip):
    """Seconds until this account may try again from this IP (0 = may try now)."""
    _, lock_key, _ = _lock_keys(email, ip)
    until = cache.get(lock_key)
    if until:
        left = int(until - timezone.now().timestamp()) + 1
        if left > 0:
            return left
    for key, limit, window in _wide_keys(email, ip):
        if _count(key) >= limit:
            return window
    return 0


def _record_login_failure(email, ip):
    """Counts a wrong password. Returns (attempts left before the lock, lock seconds or 0)."""
    for key, _, window in _wide_keys(email, ip):
        _bump(key, window)
    fail_key, lock_key, locks_key = _lock_keys(email, ip)
    _bump(fail_key, settings.LOGIN_LOCKOUT_SECONDS)
    failures = _count(fail_key)
    if failures < settings.LOGIN_MAX_FAILURES:
        return settings.LOGIN_MAX_FAILURES - failures, 0
    locks = _count(locks_key)
    seconds = min(settings.LOGIN_LOCK_SECONDS * (2 ** locks), settings.LOGIN_LOCK_MAX_SECONDS)
    cache.set(lock_key, timezone.now().timestamp() + seconds, seconds)
    cache.set(locks_key, locks + 1, DAY)
    cache.delete(fail_key)  # after the wait, LOGIN_MAX_FAILURES more tries
    return 0, seconds


def _wait_text(seconds):
    if seconds < 60:
        return f"{seconds} seconds"
    minutes = (seconds + 59) // 60
    return f"{minutes} minute{'s' if minutes != 1 else ''}"


def _locked_response(seconds):
    return Response({
        "error": f"Too many failed attempts. For your security, sign-in is locked. Try again in {_wait_text(seconds)}.",
        "code": "login_locked",
        "retry_after": seconds,
    }, status=429, headers={"Retry-After": str(seconds)})


DAY = 24 * 3600


def _codes_left_today(user):
    """Sign-up / reset codes are capped per account per day, so a reset code cannot be
    guessed by requesting new codes over and over."""
    return _count(f"codes-sent:{user.id}") < settings.EMAIL_CODES_PER_DAY


def _reset_grant_key(user):
    return f"pw-reset-ok:{user.id}"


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

        if not _codes_left_today(user):
            # Stops anyone from flooding an invited person's inbox by signing up again and again.
            return error("Too many codes requested today. Try again tomorrow.", status=429,
                         code="over_email_send_rate_limit")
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

        guesses_key = f"code-guesses:{user.id}"
        if _count(guesses_key) >= settings.CODE_GUESSES_PER_DAY:
            return error("Too many wrong codes today. Try again tomorrow, or ask an owner for help.",
                         status=429, code="over_request_rate_limit")

        row = EmailCode.objects.filter(user=user, purpose=purpose).order_by("-created_at").first()
        if row is None or row.expires_at <= timezone.now() or row.attempts >= MAX_CODE_ATTEMPTS:
            return invalid

        if not hmac.compare_digest(row.code_hash, sha256(token)):
            EmailCode.objects.filter(id=row.id).update(attempts=row.attempts + 1)
            _bump(guesses_key, DAY)
            return invalid

        if not user.email_verified and not team.may_join(user.email):
            return error(team.not_invited_message(), status=403, code="not_invited")

        EmailCode.objects.filter(user=user, purpose=purpose).delete()
        if purpose == EmailCode.RECOVERY:
            # The emailed code proved who this is, so the next password change may skip the
            # current password (the person forgot it). Used once, within the code lifetime.
            cache.set(_reset_grant_key(user), True, settings.EMAIL_CODE_MINUTES * 60)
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
            if not _codes_left_today(user):
                return error("Too many codes requested today. Try again tomorrow.", status=429,
                             code="over_email_send_rate_limit")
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
        # Same answer either way (no hint whether the account exists or hit the daily cap).
        if user and not _cooling_down(user, EmailCode.RECOVERY) and _codes_left_today(user):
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

        ip = client_ip(request)
        wait = _login_wait(email, ip)
        if wait:
            return _locked_response(wait)

        user = User.objects.filter(email=email).first()
        if user is None or not user.check_password(password):
            left, locked_for = _record_login_failure(email, ip)
            if locked_for:
                return _locked_response(locked_for)
            # Shown on every wrong try, so it is clear sign-in locks after LOGIN_MAX_FAILURES (5).
            hint = f" {left} attempt{'s' if left != 1 else ''} left before sign-in is locked."
            return Response({"error": "The email or password is incorrect." + hint, "code": "invalid_credentials",
                             "attempts_left": left}, status=400)
        if not user.is_active:
            return error(f"This account no longer has access to {settings.ORGANIZATION_NAME}. Ask an admin to "
                         "invite you again.", status=403, code="access_removed")

        if not user.email_verified:
            if not _cooling_down(user, EmailCode.SIGNUP) and _codes_left_today(user):
                try:
                    _create_and_send_code(user, EmailCode.SIGNUP)
                except EmailError:
                    logger.exception("Sending sign-up code at login failed")
            return error("Please verify your email before logging in. We sent you a new code.",
                         code="email_not_confirmed")

        fail_key, _, locks_key = _lock_keys(email, ip)
        cache.delete_many([fail_key, locks_key])  # signed in: start fresh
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
            # Needs the current password, unless a reset code was just verified. Otherwise an
            # unlocked phone or a stolen session could set a new password and then pass every
            # "confirm your password" check.
            grant = _reset_grant_key(user)
            if not cache.get(grant):
                tries_key = f"pw-change-fail:{user.id}"
                if _count(tries_key) >= settings.LOGIN_MAX_FAILURES:
                    return error("Too many wrong passwords. Try again in a few minutes.", status=429,
                                 code="over_request_rate_limit")
                current = body.get("current_password")
                if not isinstance(current, str) or not current:
                    return error("Enter your current password. Forgot it? Use Reset password.", status=403,
                                 code="current_password_required")
                if not user.check_password(current):
                    _bump(tries_key, settings.LOGIN_LOCKOUT_SECONDS)
                    return error("Your current password is wrong. Nothing was changed.", status=403,
                                 code="wrong_password")
            cache.delete(grant)
            user.set_password(body["password"])
            fields.append("password")

        user.updated_at = timezone.now()
        user.save(update_fields=fields)

        if "password" in fields:
            # Sign out every other device, keep this one signed in.
            tokens.revoke_all(user)
            session = tokens.issue_session(user)

        return Response({"user": user.as_json(), "session": session})
