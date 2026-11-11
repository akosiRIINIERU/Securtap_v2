"""Verifies the app's Supabase login token.

The token is checked by asking Supabase Auth who it belongs to, so this works
with any Supabase signing-key setup and needs no JWT secret. Results are cached
for 60 seconds to avoid a round trip on every request.
"""
import hashlib
import logging
import uuid

import requests
from django.conf import settings
from django.core.cache import cache
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed

logger = logging.getLogger(__name__)


class SupabaseUser:
    is_authenticated = True

    def __init__(self, user_id, email=None):
        self.id = uuid.UUID(str(user_id))
        self.email = email


class SupabaseAuthentication(BaseAuthentication):
    def authenticate(self, request):
        header = request.headers.get("Authorization", "")

        if not header.startswith("Bearer "):
            return None

        token = header[7:].strip()
        if not token:
            return None

        cache_key = "sbtoken:" + hashlib.sha256(token.encode()).hexdigest()
        info = cache.get(cache_key)

        if info is None:
            if not settings.SUPABASE_URL or not settings.SUPABASE_ANON_KEY:
                logger.error("SUPABASE_URL or SUPABASE_ANON_KEY is not configured.")
                raise AuthenticationFailed("Server configuration is incomplete.")

            try:
                response = requests.get(
                    f"{settings.SUPABASE_URL}/auth/v1/user",
                    headers={"Authorization": f"Bearer {token}", "apikey": settings.SUPABASE_ANON_KEY},
                    timeout=settings.HTTP_TIMEOUT_AUTH,
                )
            except requests.RequestException:
                logger.warning("Could not reach Supabase Auth.")
                raise AuthenticationFailed("Could not verify your session. Try again.")

            if response.status_code != 200:
                raise AuthenticationFailed("Invalid or expired session.")

            data = response.json()
            info = {"id": data["id"], "email": data.get("email")}
            cache.set(cache_key, info, settings.AUTH_CACHE_SECONDS)

        return (SupabaseUser(info["id"], info.get("email")), token)

    def authenticate_header(self, request):
        return "Bearer"
