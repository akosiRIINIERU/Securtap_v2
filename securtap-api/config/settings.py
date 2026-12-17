import os
from pathlib import Path

import dj_database_url

BASE_DIR = Path(__file__).resolve().parent.parent


def _load_dotenv(path):
    """Local development: read securtap-api/.env (KEY=value lines). Variables that are
    already set win, and there is no .env on Render, so production is unaffected."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ.setdefault(key.strip(), value)


_load_dotenv(BASE_DIR / ".env")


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

# Django owns the database (Render Postgres). `python manage.py migrate` runs
# on every deploy (see render.yaml) and creates/updates the tables.
# Login is handled by the `accounts` app (email + password, emailed codes).
INSTALLED_APPS = [
    "rest_framework",
    "accounts",
    "locks",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.common.CommonMiddleware",
    "locks.actor.ActorMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

# Render's internal database URL does not need SSL; set DATABASE_SSL=true when
# connecting through the external URL (for example from your own computer).
_ssl_required = os.environ.get("DATABASE_SSL", "false").lower() == "true"
DATABASES = {
    "default": dj_database_url.config(
        env="DATABASE_URL",
        default="sqlite:///" + str(BASE_DIR / "db.sqlite3"),  # local development only
        conn_max_age=env_int("DB_CONN_MAX_AGE", 60),
        ssl_require=_ssl_required,
    )
}

# "default": fast in-memory cache (Tuya status, tokens). "security": sign-in locks, code
# limits and password-confirm tries, kept in the database so every server process and
# instance shares them and they survive restarts and deploys (the table is created by
# accounts migration 0004).
CACHES = {
    "default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"},
    "security": {"BACKEND": "django.core.cache.backends.db.DatabaseCache", "LOCATION": "security_cache"},
}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
USE_TZ = True
TIME_ZONE = "UTC"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["accounts.authentication.BearerTokenAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "UNAUTHENTICATED_USER": None,
    "EXCEPTION_HANDLER": "locks.errors.exception_handler",
}

# Render terminates HTTPS in front of the app.
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
# Browsers and clients that honour it never talk to the API over plain HTTP (off for local dev).
SECURE_HSTS_SECONDS = 0 if DEBUG else env_int("SECURE_HSTS_SECONDS", 31536000)
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "same-origin"

APP_NAME = os.environ.get("APP_NAME", "SecurTap")
# SecurTap runs as one shared workspace for this organization (see locks/workspace.py).
ORGANIZATION_NAME = os.environ.get("ORGANIZATION_NAME", "Mesa Verte")
# Emails that may always create an admin account, even without an invitation (comma
# separated). A safety net in case nobody can sign in to invite a new admin.
ADMIN_EMAILS = {e.strip().lower() for e in os.environ.get("ADMIN_EMAILS", "").split(",") if e.strip()}

# ---- Sign-in ----
ACCESS_TOKEN_SECONDS = env_int("ACCESS_TOKEN_SECONDS", 3600)   # app refreshes it automatically
REFRESH_TOKEN_DAYS = env_int("REFRESH_TOKEN_DAYS", 30)          # stay signed in this long without use
PASSWORD_MIN_LENGTH = env_int("PASSWORD_MIN_LENGTH", 8)
EMAIL_CODE_MINUTES = env_int("EMAIL_CODE_MINUTES", 15)          # sign-up / reset code lifetime
EMAIL_RESEND_SECONDS = env_int("EMAIL_RESEND_SECONDS", 60)      # wait between code emails
LOGIN_MAX_FAILURES = env_int("LOGIN_MAX_FAILURES", 5)                  # wrong passwords before the sign-in lock
LOGIN_LOCK_SECONDS = env_int("LOGIN_LOCK_SECONDS", 60)                  # first lock: 1 minute
LOGIN_LOCK_MAX_SECONDS = env_int("LOGIN_LOCK_MAX_SECONDS", 900)         # repeated locks double, up to 15 minutes
LOGIN_IP_MAX_FAILURES = env_int("LOGIN_IP_MAX_FAILURES", 30)           # one IP, any accounts
LOGIN_ACCOUNT_MAX_FAILURES = env_int("LOGIN_ACCOUNT_MAX_FAILURES", 100)  # one account, all IPs, per hour
LOGIN_LOCKOUT_SECONDS = env_int("LOGIN_LOCKOUT_SECONDS", 900)
EMAIL_CODES_PER_DAY = env_int("EMAIL_CODES_PER_DAY", 5)      # sign-up / reset codes per account per day
CODE_GUESSES_PER_DAY = env_int("CODE_GUESSES_PER_DAY", 15)   # wrong codes per account per day
# Where the caller's real IP comes from, for per-IP limits. Render sits behind Cloudflare,
# which puts the phone's IP in CF-Connecting-IP (and overwrites any value a caller sends).
# X-Forwarded-For only holds Cloudflare's relay IPs, which change from request to request.
CLIENT_IP_HEADERS = [h.strip() for h in os.environ.get("CLIENT_IP_HEADERS", "CF-Connecting-IP,True-Client-IP").split(",")
                     if h.strip()]
# Fallback when none of those headers is present: proxies that add to X-Forwarded-For.
TRUSTED_PROXY_COUNT = env_int("TRUSTED_PROXY_COUNT", 1)

# ---- Email (sign-up and password-reset codes) ----
# brevo: HTTPS API, works on Render's free plan (SMTP ports are blocked there).
# smtp: e.g. Gmail + app password; needs a paid Render instance.
# console: prints emails to the log.
EMAIL_PROVIDER = os.environ.get("EMAIL_PROVIDER", "console").lower()
EMAIL_FROM_ADDRESS = os.environ.get("EMAIL_FROM_ADDRESS", "")
EMAIL_FROM_NAME = os.environ.get("EMAIL_FROM_NAME", APP_NAME)
BREVO_API_KEY = os.environ.get("BREVO_API_KEY", "")
EMAIL_HOST = os.environ.get("EMAIL_HOST", "smtp.gmail.com")
EMAIL_PORT = env_int("EMAIL_PORT", 587)
EMAIL_HOST_USER = os.environ.get("EMAIL_HOST_USER", "")
EMAIL_HOST_PASSWORD = os.environ.get("EMAIL_HOST_PASSWORD", "")
EMAIL_USE_TLS = os.environ.get("EMAIL_USE_TLS", "true").lower() == "true"
EMAIL_TIMEOUT = env_int("HTTP_TIMEOUT_EMAIL", 15)
HTTP_TIMEOUT_EMAIL = EMAIL_TIMEOUT

TUYA_ACCESS_ID = os.environ.get("TUYA_ACCESS_ID", "")
TUYA_ACCESS_SECRET = os.environ.get("TUYA_ACCESS_SECRET", "")
TUYA_API_BASE_URL = os.environ.get("TUYA_API_BASE_URL", "https://openapi-sg.iotbing.com").rstrip("/")

EXPO_PUSH_URL = os.environ.get("EXPO_PUSH_URL", "https://exp.host/--/api/v2/push/send")

# ---- Tunable behaviour (all optional; defaults shown) ----
HTTP_TIMEOUT_TUYA = env_int("HTTP_TIMEOUT_TUYA", 20)        # seconds, Tuya API calls
HTTP_TIMEOUT_PUSH = env_int("HTTP_TIMEOUT_PUSH", 15)        # seconds, Expo push
TUYA_TOKEN_DEFAULT_LIFETIME = env_int("TUYA_TOKEN_DEFAULT_LIFETIME", 7200)
# ---- Tuya API quota savers (seconds unless noted) ----
# Online state changes slowly; one read is reused this long.
TUYA_ONLINE_CACHE_SECONDS = env_int("TUYA_ONLINE_CACHE_SECONDS", 120)
# Battery locks sleep, and Tuya often keeps calling them "online" after they lose power or
# Wi-Fi. A lock that has not reported anything for this many hours is shown as offline
# ("not responding"). 0 = trust Tuya's flag only.
LOCK_STALE_HOURS = env_int("LOCK_STALE_HOURS", 24)
# One live status read is shared by every phone and screen for this long.
TUYA_STATUS_CACHE_SECONDS = env_int("TUYA_STATUS_CACHE_SECONDS", 30)
# The Refresh button reads the lock again only if the last read is older than this.
TUYA_REFRESH_MIN_SECONDS = env_int("TUYA_REFRESH_MIN_SECONDS", 5)
# While the app is open, a status check also looks for new door events at most this often
# (right away when the lock state changes).
LIVE_EVENT_CHECK_SECONDS = env_int("LIVE_EVENT_CHECK_SECONDS", 60)
# The scheduled check reads online state / battery at most this often per lock
# (door events are still checked on every run).
SYNC_DEVICE_CHECK_SECONDS = env_int("SYNC_DEVICE_CHECK_SECONDS", 1800)
# Stop background Tuya use (live polls, scheduled checks) after this many calls a day (UTC).
# PINs and lock/unlock always go through. 0 = no limit.
TUYA_DAILY_BUDGET = env_int("TUYA_DAILY_BUDGET", 0)
# After an unlock event the lock shows "Unlocked" for this long (most locks relock on their own).
UNLOCKED_DISPLAY_SECONDS = env_int("UNLOCKED_DISPLAY_SECONDS", 8)
TUYA_MOTOR_TRUE_IS_LOCKED = os.environ.get("TUYA_MOTOR_TRUE_IS_LOCKED", "true").lower() != "false"

# ---- Guests ----
GUEST_RETENTION_MONTHS = env_int("GUEST_RETENTION_MONTHS", 36)        # keep checked-out guests 3 years
RESET_PINS_ON_CHECKOUT = os.environ.get("RESET_PINS_ON_CHECKOUT", "true").lower() != "false"  # wipe the lock's PINs at check-out
AUTO_CHECKOUT_GRACE_MINUTES = env_int("AUTO_CHECKOUT_GRACE_MINUTES", 30)  # after the booked check-out time
# If a guest's lock is offline when their check-in PIN is due, ask Tuya for an offline PIN
# instead (the lock checks it without internet). Needs a lock model that supports it.
OFFLINE_PIN_FALLBACK = os.environ.get("OFFLINE_PIN_FALLBACK", "true").lower() != "false"
# Warn the owner when a guest's lock is offline this many hours before check-in (0 = off).
OFFLINE_CHECKIN_WARN_HOURS = env_int("OFFLINE_CHECKIN_WARN_HOURS", 3)
# Local time used in booking messages ("already booked from Nov 23, 4:30 PM ..."). Philippines = +08:00.
LOCAL_UTC_OFFSET = os.environ.get("LOCAL_UTC_OFFSET", "+08:00")

EVENT_LOOKBACK_MINUTES = env_int("EVENT_LOOKBACK_MINUTES", 15)  # how far back each sync looks
EVENT_PAGE_SIZE = env_int("EVENT_PAGE_SIZE", 20)

BATTERY_LOW_PERCENT = env_int("BATTERY_LOW_PERCENT", 20)            # notify at or below
BATTERY_CRITICAL_PERCENT = env_int("BATTERY_CRITICAL_PERCENT", 10)  # urgent at or below
BATTERY_RESET_PERCENT = env_int("BATTERY_RESET_PERCENT", 30)        # re-arm alert above this
BATTERY_COOLDOWN_LOW_HOURS = env_int("BATTERY_COOLDOWN_LOW_HOURS", 24)
# Failed unlock attempts are only notified once this many happen in a row (the lock then
# goes into its cooldown); a successful unlock resets the count. Every attempt is still logged.
FAILED_ATTEMPT_ALERT_THRESHOLD = env_int("FAILED_ATTEMPT_ALERT_THRESHOLD", 5)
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
# Longest offline PIN an admin can create by hand (Settings > Offline PINs). It cannot be
# deleted early, so it is kept short (7 days).
OFFLINE_PIN_MAX_HOURS = env_int("OFFLINE_PIN_MAX_HOURS", 168)
# After deleting a PIN, wait this long before checking the lock's PIN list (Tuya needs a moment).
PIN_DELETE_CONFIRM_DELAY = float(os.environ.get("PIN_DELETE_CONFIRM_DELAY", "2"))
# Warn the admins if a lock has not removed a deleted PIN after this many minutes.
PIN_DELETE_WARN_MINUTES = env_int("PIN_DELETE_WARN_MINUTES", 60)

SYNC_SECRET = os.environ.get("SYNC_SECRET", "")
FORM_SECRET = os.environ.get("FORM_SECRET", "")

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": "INFO"},
}
