"""Admin accounts, sign-in sessions and emailed one-time codes.

Passwords are hashed with Django's password hashers (PBKDF2 by default).
Refresh tokens and email codes are stored only as SHA-256 hashes.
"""
import hashlib
import uuid

from django.contrib.auth.hashers import check_password, make_password
from django.db import models
from django.utils import timezone


def sha256(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class User(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    email = models.EmailField(unique=True)
    password = models.CharField(max_length=256)
    full_name = models.TextField(blank=True, default="")
    email_verified = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    # owner: everything, including admin accounts and removals. staff: day-to-day work.
    OWNER, STAFF = "owner", "staff"
    role = models.TextField(default=STAFF)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    # DRF's IsAuthenticated checks this attribute.
    is_authenticated = True

    class Meta:
        db_table = "users"

    def set_password(self, raw):
        self.password = make_password(raw)

    def check_password(self, raw):
        return check_password(raw, self.password)

    def as_json(self):
        """Same shape the app used from Supabase (user.id, user.email, user.user_metadata.full_name)."""
        return {
            "id": str(self.id),
            "email": self.email,
            "email_confirmed_at": self.updated_at.isoformat() if self.email_verified else None,
            "created_at": self.created_at.isoformat(),
            "user_metadata": {"full_name": self.full_name},
            "role": self.role,
        }

    @property
    def is_owner(self):
        return self.role == self.OWNER


class RefreshToken(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="refresh_tokens")
    token_hash = models.CharField(max_length=64, unique=True)
    expires_at = models.DateTimeField()
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "auth_refresh_tokens"


class EmailCode(models.Model):
    SIGNUP = "signup"
    RECOVERY = "recovery"
    PURPOSES = [(SIGNUP, "Sign-up"), (RECOVERY, "Password recovery")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="email_codes")
    purpose = models.CharField(max_length=16, choices=PURPOSES)
    code_hash = models.CharField(max_length=64)
    attempts = models.IntegerField(default=0)
    expires_at = models.DateTimeField()
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "auth_email_codes"


class AdminInvite(models.Model):
    """An email allowed to create an admin account (SecurTap is for Mesa Verte staff only).
    Removed once that person verifies their email."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    email = models.EmailField(unique=True)
    invited_by = models.UUIDField(null=True, blank=True)
    role = models.TextField(default="staff")  # the role they get when they join
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "auth_admin_invites"
