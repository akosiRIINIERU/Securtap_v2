from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed

from .tokens import user_from_token


class BearerTokenAuthentication(BaseAuthentication):
    """Reads `Authorization: Bearer <access token>` issued by /api/auth/."""

    def authenticate(self, request):
        header = request.headers.get("Authorization", "")
        if not header.startswith("Bearer "):
            return None

        token = header[7:].strip()
        if not token:
            return None

        user = user_from_token(token)
        if user is None:
            raise AuthenticationFailed("Invalid or expired session.")
        from locks.actor import set_actor
        set_actor(user)  # activities record who did it (locks/actor.py)
        return (user, token)

    def authenticate_header(self, request):
        return "Bearer"
