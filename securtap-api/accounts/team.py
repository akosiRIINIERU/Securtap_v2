"""Admin accounts for the one shared workspace (Mesa Verte).

GET    /api/auth/team/                          -> {"organization", "you", "members": [...], "invites": [...]}
POST   /api/auth/team/  {"email", "role"}       -> invite that email (or give a removed admin access again)
PATCH  /api/auth/team/  {"userId", "role"}      -> make an admin an owner or staff
DELETE /api/auth/team/  {"email"} | {"userId"}  -> cancel an invitation / remove an admin's access

Roles: an OWNER can do everything, including the changes above, removing properties and
locks, deleting guest records, complaints and entry logs, and the data retention period.
STAFF do the day-to-day work (guests, check-in / out, PINs, lock / unlock, complaints).
Every admin can see the list; only owners can change it. At least one owner always remains.

Sensitive changes need the owner's own password in the request ("password"): changing a
role, removing an account, and inviting someone as an owner. A stolen, unlocked phone is
then not enough to take over the account. 5 wrong passwords block it for 5 minutes.

Only invited emails can sign up (see may_join). The very first account, and emails in
ADMIN_EMAILS (Render environment), never need an invitation and become owners.
"""
import logging
import uuid

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.views import APIView

from . import tokens
from .mail import EmailError, send_invite
from .models import AdminInvite, User

logger = logging.getLogger(__name__)


def members():
    return User.objects.filter(is_active=True, email_verified=True)


def may_join(email):
    email = (email or "").strip().lower()
    if not members().exists():
        return True  # the first admin sets up the workspace
    return email in settings.ADMIN_EMAILS or AdminInvite.objects.filter(email__iexact=email).exists()


def not_invited_message():
    return (f"SecurTap is for {settings.ORGANIZATION_NAME} staff only. Ask an admin to invite your email "
            "(Settings > Admin accounts), then sign up again.")


ROLES = (User.OWNER, User.STAFF)


def joined(user):
    """Called once, when a new admin verifies their email: gives them their role."""
    invite = AdminInvite.objects.filter(email__iexact=user.email).first()
    if not members().exists() or user.email.lower() in settings.ADMIN_EMAILS:
        role = User.OWNER
    else:
        role = invite.role if invite and invite.role in ROLES else User.STAFF
    user.role = role
    user.save(update_fields=["role"])
    AdminInvite.objects.filter(email__iexact=user.email).delete()


def owners():
    return members().filter(role=User.OWNER)


def require_owner(user, what="do this"):
    """Returns an error Response for staff, or None for owners."""
    if getattr(user, "is_owner", False):
        return None
    return Response({"error": f"Only an owner can {what}. Ask an owner (Settings > Admin accounts).",
                     "code": "owner_only"}, status=403)


def _payload(request):
    me = request.user.id
    return {
        "organization": settings.ORGANIZATION_NAME,
        "you": {"id": str(me), "role": request.user.role},
        "members": [
            {"id": str(u.id), "email": u.email, "full_name": u.full_name, "created_at": u.created_at.isoformat(),
             "role": u.role, "is_you": u.id == me}
            for u in members().order_by("created_at")
        ],
        "invites": [
            {"email": i.email, "role": i.role, "created_at": i.created_at.isoformat()}
            for i in AdminInvite.objects.order_by("created_at")
        ],
    }


def _error(message, status=400):
    return Response({"error": message}, status=status)


MAX_PASSWORD_TRIES = 5


def confirm_password(request, body):
    """None if the signed-in owner typed their password correctly, otherwise an error Response."""
    from django.core.cache import caches
    cache = caches["security"]  # shared by every server process (settings.CACHES)

    key = f"team-password-fail:{request.user.id}"
    if (cache.get(key) or 0) >= MAX_PASSWORD_TRIES:
        return Response({"error": "Too many wrong passwords. Try again in 5 minutes.", "code": "too_many_tries"},
                        status=429)
    password = body.get("password") if isinstance(body.get("password"), str) else ""
    if not password:
        return Response({"error": "Enter your password to confirm.", "code": "password_required"}, status=400)
    if not request.user.check_password(password):
        cache.set(key, (cache.get(key) or 0) + 1, 300)
        return Response({"error": "Wrong password. Nothing was changed.", "code": "wrong_password"}, status=403)
    cache.delete(key)
    return None


class TeamView(APIView):
    def get(self, request):
        return Response(_payload(request))

    def post(self, request):
        from .views import EMAIL  # same email check as sign-up

        denied = require_owner(request.user, "invite admins")
        if denied:
            return denied
        body = request.data if isinstance(request.data, dict) else {}
        email = str(body.get("email") or "").strip().lower()
        if not EMAIL.match(email):
            return _error("Enter a valid email address.")
        role = body.get("role") if body.get("role") in ROLES else User.STAFF
        if role == User.OWNER:
            wrong = confirm_password(request, body)  # inviting an owner hands over everything
            if wrong:
                return wrong

        user = User.objects.filter(email__iexact=email).first()
        if user and user.is_active and user.email_verified:
            return _error("This email already has an admin account.")
        if user and not user.is_active:
            # A removed admin: give access back. They sign in with their old password
            # (or use Forgot password).
            user.is_active = True
            user.updated_at = timezone.now()
            user.save(update_fields=["is_active", "updated_at"])
            if user.email_verified:
                return Response({**_payload(request), "restored": email}, status=201)

        AdminInvite.objects.update_or_create(email=email, defaults={"invited_by": request.user.id, "role": role})
        emailed = True
        try:
            send_invite(email, request.user.email)
        except EmailError:
            logger.exception("Sending the admin invitation failed")
            emailed = False
        return Response({**_payload(request), "invited": email, "emailed": emailed}, status=201)

    def patch(self, request):
        denied = require_owner(request.user, "change roles")
        if denied:
            return denied
        body = request.data if isinstance(request.data, dict) else {}
        role = body.get("role")
        if role not in ROLES:
            return _error("Role must be owner or staff.")
        wrong = confirm_password(request, body)
        if wrong:
            return wrong
        try:
            user = members().filter(id=uuid.UUID(str(body.get("userId")))).first()
        except ValueError:
            user = None
        if user is None:
            return _error("Unknown admin.", 404)
        if role == User.STAFF and user.role == User.OWNER and owners().count() <= 1:
            return _error("At least one owner must remain. Make someone else an owner first.")
        user.role = role
        user.updated_at = timezone.now()
        user.save(update_fields=["role", "updated_at"])
        if user.id == request.user.id:
            request.user.role = role
        return Response({**_payload(request), "changed": user.email})

    def delete(self, request):
        denied = require_owner(request.user, "remove admins or cancel invitations")
        if denied:
            return denied
        body = request.data if isinstance(request.data, dict) else {}
        if body.get("userId"):
            try:
                uid = uuid.UUID(str(body.get("userId")))
            except ValueError:
                return _error("Unknown admin.")
            if uid == request.user.id:
                return _error("You cannot remove your own account. Ask another admin to do it.")
            wrong = confirm_password(request, body)
            if wrong:
                return wrong
            user = members().filter(id=uid).first()
            if user is None:
                return _error("Unknown admin.", 404)
            if members().count() <= 1:
                return _error("At least one admin must remain.")
            if user.role == User.OWNER and owners().count() <= 1:
                return _error("At least one owner must remain.")
            with transaction.atomic():
                user.is_active = False
                user.updated_at = timezone.now()
                user.save(update_fields=["is_active", "updated_at"])
                tokens.revoke_all(user)
                from locks.models import AdminPushToken
                AdminPushToken.objects.filter(admin_id=user.id).delete()  # no more door alerts
            return Response({**_payload(request), "removed": user.email})

        email = str(body.get("email") or "").strip().lower()
        deleted, _ = AdminInvite.objects.filter(email__iexact=email).delete()
        if not deleted:
            return _error("No invitation for that email.", 404)
        return Response(_payload(request))
