import hmac
import json
import logging
import os
from datetime import datetime, timezone as dt_timezone

from django.conf import settings
from django.core.cache import cache
from django.http import JsonResponse
from django.utils import timezone
from rest_framework.exceptions import ParseError, UnsupportedMediaType
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from . import events, pins, tuya, workspace
from .errors import ApiError
from .models import Property, SmartLock
from .tuya import TuyaApiError

logger = logging.getLogger(__name__)

ACTIONS = ["status", "lock", "unlock", *pins.PIN_ACTIONS]


def health(request):
    return JsonResponse({"ok": True})


def _authorized_lock(user_id, device_id):
    """Any admin may use a lock that belongs to a property (one shared workspace)."""
    locks = list(SmartLock.objects.filter(device_id=device_id))
    if not locks:
        raise ApiError("Smart lock not found.", 404)

    property_ids = {l.property_id for l in locks if l.property_id}
    if not property_ids:
        raise ApiError("Smart lock has no associated property.", 403)

    owned = {p.id: p for p in Property.objects.filter(id__in=property_ids)}
    for lock in locks:
        if lock.property_id in owned:
            return lock, owned[lock.property_id]

    raise ApiError("You do not have access to this smart lock.", 403)


def _log_missing_battery(lock, status):
    """Writes what the lock reported to the server log (Render > Logs), at most every
    10 minutes per lock, so an unknown battery format can be added. PINs are never in it."""
    key = f"battery-missing-logged:{lock.id}"
    if cache.get(key):
        return
    cache.set(key, True, 600)
    codes = [f"{it.get('code')}={it.get('value')!r}" for it in (status or []) if isinstance(it, dict)]
    logger.warning("NO BATTERY VALUE for lock %s (%s). Lock status codes: %s",
                   lock.lock_name, lock.device_id, ", ".join(codes) or "none")


def _save_lock_status(lock, status, online):
    """Store state/battery on the lock, touching updated_at only when they change.

    updated_at drives the app's change check, so writing it on every status
    poll would make every open screen reload for nothing.
    """
    unlock = events.last_unlock(lock)
    state = events.display_state(status, online, unlock)
    battery = tuya.battery_level(status)
    now = timezone.now()

    changes = {}
    if state != lock.status:
        changes["status"] = state
    if battery is not None and battery != lock.battery_level:
        changes["battery_level"] = battery

    # Only a clear "online" from Tuya counts as seen. None means Tuya did not say,
    # which must not make an unplugged lock look online.
    seen = {"last_seen_at": now} if online is True else {}
    if changes:
        SmartLock.objects.filter(id=lock.id).update(**changes, **seen, updated_at=now)
    elif seen:
        SmartLock.objects.filter(id=lock.id).update(**seen)

    return {
        "id": str(lock.id),
        "status": state,
        "battery_level": battery if battery is not None else lock.battery_level,
        "online": online,
        "last_seen_at": (seen.get("last_seen_at") or lock.last_seen_at),
        "last_unlock": unlock,
    }


def _maybe_check_events(lock, token, changed):
    """While someone has the app open, pick up door events quickly instead of
    waiting for the every-minute sync: right away when the lock state changed,
    otherwise at most every LIVE_EVENT_CHECK_SECONDS per lock."""
    key = events.LIVE_EVENTS_KEY.format(lock.id)
    if not changed and cache.get(key):
        return
    cache.set(key, True, settings.LIVE_EVENT_CHECK_SECONDS)
    try:
        events.check_events_now(lock, token)
    except Exception:
        logger.exception("Live event check failed")


def _json_secret(name):
    value = os.environ.get(name)
    if not value:
        raise ApiError(f"Missing server setting: {name}", 500)
    try:
        return json.loads(value)
    except ValueError:
        raise ApiError(f"{name} must contain a valid JSON value.", 500)


class TuyaLockView(APIView):
    """Same request and response shapes as the old Supabase edge function."""

    def post(self, request):
        try:
            return self._handle(request)
        except ApiError as error:
            return Response({"error": error.message, **error.extra}, status=error.status)
        except TuyaApiError as error:
            # tuyaPath/tuyaAttempts show which Tuya API refused the request. The
            # caller already owns this lock, so its device ID is not a secret here.
            return Response(
                {
                    "error": tuya.describe_error(error), "tuyaCode": error.code, "tuyaMessage": error.tuya_message,
                    "tuyaPath": (error.path or "").split("?")[0],
                    "tuyaAttempts": error.attempts or None,
                    "action": request.data.get("action") if isinstance(request.data, dict) else None,
                },
                status=502,
            )
        except Exception as error:
            logger.exception("Lock operation failed")
            return Response({"error": f"Smart lock operation failed: {str(error)[:200]}"}, status=502)

    def _status(self, lock, device_id, token, fresh=False):
        """Live status for the app. Every phone and screen polls this, so one Tuya read is
        shared for TUYA_STATUS_CACHE_SECONDS (the Refresh button can ask for a newer one).
        Once the daily Tuya budget is used up, the last read (or the saved state) is shown."""
        snap = tuya.cached_snapshot(device_id)
        max_age = settings.TUYA_REFRESH_MIN_SECONDS if fresh else settings.TUYA_STATUS_CACHE_SECONDS
        limited = False

        if snap and snap[2] < max_age:
            status, online, _ = snap
            fetched = False
        elif tuya.over_budget():
            limited = True
            if not snap:
                # Nothing read recently: answer with what is saved on the lock.
                return {
                    "success": True, "action": "status", "deviceId": device_id, "status": [], "online": None,
                    "budgetLimited": True,
                    "lock": {"id": str(lock.id), "status": lock.status, "battery_level": lock.battery_level,
                             "online": None, "last_seen_at": lock.last_seen_at, "last_unlock": events.last_unlock(lock)},
                }
            status, online, _ = snap
            fetched = False
        else:
            status, online = tuya.fetch_snapshot(device_id, token)
            fetched = True

        if fetched and tuya.battery_level(status) is None:
            _log_missing_battery(lock, status)
        if not limited:
            # Look for new door events first, so a fresh unlock shows as "Unlocked".
            changed = fetched and tuya.lock_state(status, online) != lock.status
            _maybe_check_events(lock, token, changed=changed)
        saved = _save_lock_status(lock, status, online)
        reported = tuya.reported_at(device_id)
        return {
            "success": True, "action": "status", "deviceId": device_id,
            "status": status, "online": online, "lock": saved,
            # When the lock last reported anything, and whether it went quiet while Tuya still
            # said "online" (sleeping battery lock that lost power or Wi-Fi).
            "reportedAt": datetime.fromtimestamp(reported, tz=dt_timezone.utc).isoformat() if reported else None,
            "notResponding": tuya.is_stale(device_id),
            **({"budgetLimited": True} if limited else {}),
        }

    def _handle(self, request):
        if not (settings.TUYA_ACCESS_ID and settings.TUYA_ACCESS_SECRET):
            raise ApiError("Server configuration is incomplete.", 500)

        body = request.data if isinstance(request.data, dict) else {}
        action = body.get("action") if isinstance(body.get("action"), str) else "status"
        device_id = body.get("deviceId").strip() if isinstance(body.get("deviceId"), str) else ""

        if not device_id or len(device_id) > 200:
            raise ApiError("Invalid device ID.", 400)
        if action not in ACTIONS:
            raise ApiError("Unsupported action.", 400)

        lock, owner = _authorized_lock(request.user.id, device_id)
        verified_device_id = lock.device_id  # only ever use the ID from the database record
        token = tuya.get_access_token()

        if action in pins.PIN_ACTIONS:
            result = pins.handle_pin_action(action, body, lock, verified_device_id, token)
            try:
                recipients = list(dict.fromkeys([*workspace.recipients(owner), request.user.id]))
                pins.record_pin_activity(action, body, lock, request.user.id, recipients)
            except Exception:
                logger.exception("Recording PIN activity failed")
            return Response(result)

        if action == "status":
            return Response(self._status(lock, verified_device_id, token, fresh=body.get("fresh") is True))

        prefix = "TUYA_LOCK" if action == "lock" else "TUYA_UNLOCK"
        code = os.environ.get(f"{prefix}_COMMAND_CODE")
        if not code:
            raise ApiError(f"Lock command is not configured ({prefix}_COMMAND_CODE).", 501)

        value = _json_secret(f"{prefix}_COMMAND_VALUE")
        result = tuya.send_device_command(verified_device_id, token, code, value)
        tuya.forget_snapshot(verified_device_id)
        try:
            from .actor import display_name
            from .models import ActivityLog
            who = display_name(request.user)
            word = "Locked" if action == "lock" else "Unlocked"
            ActivityLog.objects.create(
                admin_id=request.user.id, property_id=lock.property_id, unit_id=lock.unit_id, lock_id=lock.id,
                activity_type=f"app_{action}", title=f"{word} from the app",
                description=f"{lock.lock_name or 'The lock'} was {word.lower()} from the SecurTap app.",
                authentication_method="app", status="success",
            )
            if action == "unlock":
                # The lock reports this unlock a moment later as "unlocked with the app";
                # the entry log then shows who pressed the button (events.APP_UNLOCK_KEY).
                cache.set(events.APP_UNLOCK_KEY.format(lock.id), who, 300)
        except Exception:
            logger.exception("Recording the app lock/unlock failed")
        return Response({"success": True, "action": action, "deviceId": verified_device_id, "result": result})


class TuyaUsageView(APIView):
    """GET (signed in): Tuya calls this server sent today / this month since its last restart.
    Compare with the Tuya console, which has the real monthly total."""

    def get(self, request):
        return Response(tuya.usage())


class SyncEventsView(APIView):
    """Called every minute by a scheduler with a shared secret (not by a signed-in user)."""

    authentication_classes = []
    permission_classes = [AllowAny]

    def post(self, request):
        secret = settings.SYNC_SECRET
        provided = request.headers.get("X-Sync-Secret", "")

        if not secret or not hmac.compare_digest(provided.encode(), secret.encode()):
            return Response({"error": "Unauthorized."}, status=401)

        # Schedulers (cron-job.org etc.) may send an empty body or no JSON content type;
        # the body is optional, so never reject the call over it (was HTTP 415).
        try:
            body = request.data if isinstance(request.data, dict) else {}
        except (UnsupportedMediaType, ParseError):
            body = {}

        try:
            return Response(events.sync_all(debug=body.get("debug") is True))
        except TuyaApiError as error:
            return Response({"error": tuya.describe_error(error)}, status=502)
        except Exception:
            logger.exception("Event sync failed")
            return Response({"error": "Event sync failed."}, status=500)
