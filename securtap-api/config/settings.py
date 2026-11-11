import os
from pathlib import Path

import dj_database_url

BASE_DIR = Path(__file__).resolve().parent.parent


def env_int(name, default):
    """Read an integer setting from the environment, falling back to the default."""
    try:
        return int(os.environ.get(name, default))
    except (TypeError, ValueError):
        return default


# Fail fast if the secret key is missing.
SECRET_KEY = os.environ["DJANGO_SECRET_KEY"]
DEBUG = os.environ.get("DJANGO_DEBUG", "false").lower() == "true"

ALLOWED_HOSTS = [h.strip() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()]
_render_host = os.environ.get("RENDER_EXTERNAL_HOSTNAME")
if _render_host:
    ALLOWED_HOSTS.append(_render_host)

# No Django auth/admin/sessions: login is verified against Supabase Auth and
# the existing tables are mapped as unmanaged models, so `migrate` must never
# be run against this database.
INSTALLED_APPS = [
    "rest_framework",
    "locks",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.common.CommonMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

_ssl_required = os.environ.get("DATABASE_SSL", "true").lower() == "true"
DATABASES = {
    "default": dj_database_url.config(
        env="DATABASE_URL",
        conn_max_age=0,  # safe with connection poolers
        ssl_require=_ssl_required,
    )
}
# Required when connecting through a transaction pooler (pgbouncer).
DATABASES["default"]["DISABLE_SERVER_SIDE_CURSORS"] = True

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
USE_TZ = True
TIME_ZONE = "UTC"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["locks.auth.SupabaseAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "UNAUTHENTICATED_USER": None,
    "EXCEPTION_HANDLER": "locks.errors.exception_handler",
}

# Render terminates HTTPS in front of the app.
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SUPABASE_ANON_KEY = os.environ.get("SUPABASE_ANON_KEY", "")

TUYA_ACCESS_ID = os.environ.get("TUYA_ACCESS_ID", "")
TUYA_ACCESS_SECRET = os.environ.get("TUYA_ACCESS_SECRET", "")
TUYA_API_BASE_URL = os.environ.get("TUYA_API_BASE_URL", "https://openapi-sg.iotbing.com").rstrip("/")

EXPO_PUSH_URL = os.environ.get("EXPO_PUSH_URL", "https://exp.host/--/api/v2/push/send")

# ---- Tunable behaviour (all optional; defaults shown) ----
HTTP_TIMEOUT_AUTH = env_int("HTTP_TIMEOUT_AUTH", 10)        # seconds, Supabase token check
HTTP_TIMEOUT_TUYA = env_int("HTTP_TIMEOUT_TUYA", 20)        # seconds, Tuya API calls
HTTP_TIMEOUT_PUSH = env_int("HTTP_TIMEOUT_PUSH", 15)        # seconds, Expo push
AUTH_CACHE_SECONDS = env_int("AUTH_CACHE_SECONDS", 60)      # how long a verified login is remembered
TUYA_TOKEN_DEFAULT_LIFETIME = env_int("TUYA_TOKEN_DEFAULT_LIFETIME", 7200)

EVENT_LOOKBACK_MINUTES = env_int("EVENT_LOOKBACK_MINUTES", 15)  # how far back each sync looks
EVENT_PAGE_SIZE = env_int("EVENT_PAGE_SIZE", 20)

BATTERY_LOW_PERCENT = env_int("BATTERY_LOW_PERCENT", 20)            # notify at or below
BATTERY_CRITICAL_PERCENT = env_int("BATTERY_CRITICAL_PERCENT", 10)  # urgent at or below
BATTERY_RESET_PERCENT = env_int("BATTERY_RESET_PERCENT", 30)        # re-arm alert above this
BATTERY_COOLDOWN_LOW_HOURS = env_int("BATTERY_COOLDOWN_LOW_HOURS", 24)
BATTERY_COOLDOWN_CRITICAL_HOURS = env_int("BATTERY_COOLDOWN_CRITICAL_HOURS", 6)
# Some locks report low/middle/high instead of a percentage
BATTERY_LEVEL_LOW = env_int("BATTERY_LEVEL_LOW", 15)
BATTERY_LEVEL_MIDDLE = env_int("BATTERY_LEVEL_MIDDLE", 50)
BATTERY_LEVEL_HIGH = env_int("BATTERY_LEVEL_HIGH", 90)

PIN_NAME_MAX_LENGTH = env_int("PIN_NAME_MAX_LENGTH", 30)    # Tuya limit for the PIN name
PIN_LABEL_MAX_LENGTH = env_int("PIN_LABEL_MAX_LENGTH", 60)
PIN_DEFAULT_HOURS = env_int("PIN_DEFAULT_HOURS", 24)        # when no end time is sent
PIN_MIN_SECONDS = env_int("PIN_MIN_SECONDS", 60)
PIN_MAX_DAYS = env_int("PIN_MAX_DAYS", 365)

SYNC_SECRET = os.environ.get("SYNC_SECRET", "")
FORM_SECRET = os.environ.get("FORM_SECRET", "")

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": "INFO"},
}
