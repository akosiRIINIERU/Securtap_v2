"""Signed access tokens and stored refresh tokens.

Access token: a Django-signed, timestamped value holding the user id. It is
short-lived (ACCESS_TOKEN_SECONDS) and checked without a database write.
Refresh token: a random string, stored hashed, rotated on every refresh and
deleted on sign-out or password change.
"""
import secrets
import time
from datetime import timedelta

from django.conf import settings
from django.core import signing
from django.core.exceptions import ValidationError
from django.utils import timezone

from .models import RefreshToken, User, sha256

SALT = "securtap.access"


def make_access_token(user):
    return signing.dumps({"uid": str(user.id)}, salt=SALT, compress=True)


def read_access_token(token):
    """Return the user id inside a valid token, or None."""
    try:
        data = signing.loads(token, salt=SALT, max_age=settings.ACCESS_TOKEN_SECONDS)
    except signing.BadSignature:  # also covers SignatureExpired
        return None
    return data.get("uid") if isinstance(data, dict) else None


def issue_session(user):
    """Create a new session in the same shape supabase-js used."""
    refresh = secrets.token_urlsafe(48)
    RefreshToken.objects.create(
        user=user,
        token_hash=sha256(refresh),
        expires_at=timezone.now() + timedelta(days=settings.REFRESH_TOKEN_DAYS),
    )
    lifetime = settings.ACCESS_TOKEN_SECONDS
    return {
        "access_token": make_access_token(user),
        "refresh_token": refresh,
        "token_type": "bearer",
        "expires_in": lifetime,
        "expires_at": int(time.time()) + lifetime,
        "user": user.as_json(),
    }


def rotate_refresh_token(raw):
    """Swap a valid refresh token for a new session. Returns None if invalid."""
    if not isinstance(raw, str) or not raw:
        return None
    row = RefreshToken.objects.select_related("user").filter(token_hash=sha256(raw)).first()
    if row is None:
        return None
    user = row.user
    expired = row.expires_at <= timezone.now()
    row.delete()
    if expired or not user.is_active or not user.email_verified:
        return None
    return issue_session(user)


def revoke_refresh_token(raw):
    if isinstance(raw, str) and raw:
        RefreshToken.objects.filter(token_hash=sha256(raw)).delete()


def revoke_all(user):
    RefreshToken.objects.filter(user=user).delete()


def user_from_token(token):
    uid = read_access_token(token)
    if not uid:
        return None
    try:
        return User.objects.filter(id=uid, is_active=True, email_verified=True).first()
    except (ValueError, ValidationError):
        return None
