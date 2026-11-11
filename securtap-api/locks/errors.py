from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_exception_handler


class ApiError(Exception):
    """An error with a message that is safe to show in the app."""

    def __init__(self, message, status=400, extra=None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.extra = extra or {}


def exception_handler(exc, context):
    """Return {"error": "..."} so the app reads errors the same way as before."""
    response = drf_exception_handler(exc, context)

    if response is not None:
        detail = response.data.get("detail") if isinstance(response.data, dict) else None
        response.data = {"error": str(detail) if detail else "Request failed."}
        return response

    return None


def error_response(message, status=400, **extra):
    return Response({"error": message, **extra}, status=status)
