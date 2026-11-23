"""Table access for the app: the replacement for Supabase's REST API + Row Level Security.

    GET    /api/data/<table>/?select=a,b&col=eq.value&order=col.desc&limit=5
    POST   /api/data/<table>/            body: row or [rows]   (?on_conflict=col for upsert)
    PATCH  /api/data/<table>/?id=eq.<uuid>   body: changed columns
    DELETE /api/data/<table>/?id=eq.<uuid>
    GET    /api/data/changes/?tables=a,b  -> a cheap "has anything changed" stamp per table

SecurTap is one shared workspace (Mesa Verde, see locks/workspace.py): every admin sees
the same properties, locks, guests and logs. Per-admin rows (notifications, settings,
push tokens) stay private. Owner columns are always set by the server, never trusted
from the app.
"""
import uuid as uuidlib

from django.core.exceptions import FieldDoesNotExist, ValidationError
from django.db import transaction
from django.db.models import Count, Max, Q
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.views import APIView

from . import bookings
from .errors import ApiError
from .models import (ActivityLog, AdminPushToken, AdminSettings, AppNotification, Complaint, EntryLog, Guest,
                     LockPasscode, Property, PropertyUnit, SmartLock)

MAX_ROWS = 1000
ALL_OPS = {"select", "insert", "update", "delete"}


def owned_property_ids(user):
    """Properties this admin may manage: all of them (one shared workspace)."""
    return list(Property.objects.values_list("id", flat=True))


SHARED = lambda u: Q()  # noqa: E731  every admin sees every row


def _require_owned_property(user, property_id, required=True):
    if property_id is None:
        if required:
            raise ApiError("Select a property.", 400)
        return
    if not Property.objects.filter(id=property_id).exists():
        raise ApiError("That property no longer exists.", 400)


def _is_owner(user):
    return getattr(user, "is_owner", False)


def _owner_only(what):
    return ApiError(f"Only an owner can {what}. Ask an owner (Settings > Admin accounts).", 403, {"code": "owner_only"})


def _log(user, kind, title, text, property_id=None, lock_id=None, guest_id=None, status=None):
    """Recent Activities entry for something done in the app (stamped "by <name>")."""
    ActivityLog.objects.create(admin_id=user.id, property_id=property_id, lock_id=lock_id, guest_id=guest_id,
                               activity_type=kind, title=title, description=text, status=status)


def _guest_name(g):
    return f"{g.first_name or ''} {g.last_name or ''}".strip() or "Guest"


class Table:
    def __init__(self, model, ops, scope, forced=None, protected=(), check=None, on_delete=None,
                 upsert_columns=(), upsert_takeover=False, writable=None, owner_ops=(), owner_columns=(),
                 after_update=None):
        self.model = model
        self.ops = set(ops)
        self.scope = scope                # user -> Q of visible rows
        self.forced = forced or (lambda user: {})  # columns the server sets on insert
        self.protected = set(protected) | {"id"}   # never writable from the app
        self.check = check                # (user, instance) -> raise ApiError if not allowed
        self.on_delete = on_delete        # (queryset) -> clean up dependent rows
        self.upsert_columns = set(upsert_columns)
        self.upsert_takeover = upsert_takeover  # an upsert may move a row from another admin
        self.writable = set(writable) if writable else None  # limit updates to these columns
        self.owner_ops = set(owner_ops)          # only owners may do these (e.g. delete)
        self.owner_columns = set(owner_columns)  # only owners may change these columns
        self.after_update = after_update         # (user, instance, before) -> e.g. record an activity

    @property
    def columns(self):
        return {f.name for f in self.model._meta.concrete_fields}


def _check_property(user, row):
    _require_owned_property(user, row.property_id)


def _check_guest(user, row):
    _require_owned_property(user, row.property_id, required=False)
    if row.status == "checked_in" and not row.property_id:
        raise ApiError("Assign a property to this guest first, so SecurTap knows which door PIN to make.", 400)
    if row.pk and row.property_id:
        # Moving a guest who already has door PINs would leave working PINs on the old door.
        moved = LockPasscode.objects.filter(guest_id=row.pk, status="active").exclude(property_id=row.property_id)
        if moved.exists():
            raise ApiError("This guest already has a door PIN on another property. Check them out or cancel "
                           "the booking first, then register them again for the new property.", 400)

    before = Guest.objects.filter(pk=row.pk).first() if row.pk else None
    _check_status_change(row, before)
    _check_booking_times(row, before)


# The app may only register a guest (reserved / checked in) or check a reserved guest in.
# Check-out and cancellation go through /api/guests/checkout/ and /api/guests/cancel/,
# which also remove the guest's door PINs; setting the status directly would leave them working.
GUEST_STATUSES_ON_INSERT = ("reserved", "checked_in")
GUEST_STATUS_CHANGES = {("reserved", "checked_in")}


def _check_status_change(row, before):
    if before is None:
        if not row.status:
            row.status = "reserved"
        if row.status not in GUEST_STATUSES_ON_INSERT:
            raise ApiError("A new booking must be reserved or checked in.", 400)
        return
    if row.status != before.status and (before.status, row.status) not in GUEST_STATUS_CHANGES:
        raise ApiError("Use Check Out or Cancel Booking in the app for this change, so the guest's door PIN "
                       "is removed too.", 400, {"code": "use_guest_action"})


def _check_booking_times(row, before):
    """No double bookings, and no time changes once the door PIN went out."""
    times_changed = before is not None and (before.check_in != row.check_in or before.check_out != row.check_out)
    if times_changed and before.pin_sent_at and row.status in bookings.ACTIVE:
        raise ApiError("This guest's door PIN was already emailed and only works for the booked times. Check them "
                       "out (or cancel), then register the new times as a new booking.", 400)
    if row.status not in bookings.ACTIVE:
        return
    watched = ("property_id", "unit_id", "check_in", "check_out", "status", "check_in_date")
    if before is not None and before.status in bookings.ACTIVE and all(
            getattr(before, f) == getattr(row, f) for f in watched):
        return  # nothing about the booking's room or times changed
    start = bookings.occupied_from(row)
    other = bookings.find_conflict(row.property_id, row.unit_id, start, row.check_out, exclude_id=row.pk)
    if other:
        info = bookings.availability(row.property_id, row.unit_id, start, row.check_out, exclude_id=row.pk)
        free = bookings.availability_text(info, start, row.check_out).replace("as long as yours", "this long")
        raise ApiError(bookings.conflict_message(other, for_guest=False) + "\n\n" + free, 409,
                       {**bookings.conflict_details(other), "availability": bookings.availability_json(info)})


def _check_complaint(user, row):
    if row.status not in Complaint.STATUSES:
        raise ApiError("Status must be open, in_progress or resolved.", 400)


def _delete_guest_children(queryset, user=None):
    if user:
        for g in queryset:
            _log(user, "guest_deleted", "Guest record deleted", f"The booking record of {_guest_name(g)} was deleted.",
                 property_id=g.property_id, guest_id=g.id)


def _guest_updated(user, g, before):
    """Activities for guest changes made in the app, so everyone sees who did what."""
    name = _guest_name(g)
    if g.status == "checked_in" and before.get("status") != "checked_in":
        _log(user, "guest_checked_in", "Guest checked in", f"{name} was checked in.", g.property_id, guest_id=g.id,
             status="manual")
    if g.property_id and g.property_id != before.get("property_id"):
        prop = Property.objects.filter(id=g.property_id).first()
        place = (prop.name or prop.property_name) if prop else "a property"
        _log(user, "guest_property_assigned", "Property assigned", f"{name} was assigned to {place}.",
             g.property_id, guest_id=g.id)
    if g.check_in != before.get("check_in") or g.check_out != before.get("check_out"):
        _log(user, "booking_time_changed", "Booking time changed",
             f"{name}'s stay is now {bookings.local_time(g.check_in)} to {bookings.local_time(g.check_out)}.",
             g.property_id, guest_id=g.id)


def _delete_property_children(queryset, user=None):
    """Removing a property also removes its rooms and its locks (from SecurTap only; the
    locks stay paired in Smart Life). Refused while guests are booked or staying, so nobody
    loses access by accident. Past guest records are kept until their retention date."""
    ids = list(queryset.values_list("id", flat=True))
    current = Guest.objects.filter(property_id__in=ids, status__in=("reserved", "checked_in")).count()
    if current:
        raise ApiError(
            f"This property has {current} current guest(s) (reserved or checked in). Check them out or "
            "cancel their bookings first, then remove the property.", 400)
    locks = SmartLock.objects.filter(property_id__in=ids)
    lock_count = locks.count()
    _delete_lock_children(locks)
    locks.delete()
    PropertyUnit.objects.filter(property_id__in=ids).delete()
    if user:
        for p in queryset:
            extra = f" with {lock_count} lock(s)" if lock_count else ""
            _log(user, "property_removed", "Property removed",
                 f"{p.name or p.property_name or 'A property'} was removed{extra}.", p.id)


def _delete_lock_children(queryset, user=None):
    LockPasscode.objects.filter(lock_id__in=list(queryset.values_list("id", flat=True))).delete()
    if user:
        for lock in queryset:
            _log(user, "lock_removed", "Lock removed", f"{lock.lock_name or 'A lock'} was removed from SecurTap.",
                 lock.property_id, lock_id=lock.id)


TABLES = {
    "properties": Table(
        Property, {"select", "insert", "update", "delete"},
        scope=SHARED,
        forced=lambda u: {"created_by": u.id, "admin_id": u.id},
        protected={"created_by", "admin_id"},
        on_delete=_delete_property_children,
        owner_ops={"delete"},
    ),
    "property_units": Table(
        PropertyUnit, ALL_OPS,
        scope=SHARED,
        check=_check_property,
    ),
    "smart_locks": Table(
        SmartLock, ALL_OPS,
        scope=SHARED,
        protected={"low_battery_notified_at", "offline_notified"},
        check=_check_property,
        on_delete=_delete_lock_children,
        owner_ops={"delete"},
    ),
    "lock_passcodes": Table(
        # PINs are created and revoked only through /api/tuya-lock/.
        LockPasscode, {"select"},
        scope=SHARED,
    ),
    "guests": Table(
        Guest, ALL_OPS,
        scope=SHARED,
        forced=lambda u: {"created_by": u.id},
        # Set only by the server (PIN emails, offline warnings, check-out / retention).
        protected={"created_by", "pin_sent_at", "offline_warning_sent_at", "archived_at", "deletion_scheduled_at"},
        check=_check_guest,
        on_delete=_delete_guest_children,
        owner_ops={"delete"},
        after_update=_guest_updated,
    ),
    "complaints": Table(
        # Created only by the complaints form; admins update the status and notes.
        Complaint, {"select", "update", "delete"},
        scope=SHARED,
        writable={"status", "admin_notes", "resolved_at"},
        check=_check_complaint,
        owner_ops={"delete"},
    ),
    "activity_logs": Table(
        ActivityLog, {"select"},
        scope=SHARED,
    ),
    # Deleted from the app through /api/entry-logs/delete/ (hidden, then purged).
    "entry_logs": Table(EntryLog, {"select"}, scope=lambda u: Q(deleted_at__isnull=True)),
    "app_notifications": Table(
        AppNotification, {"select", "update", "delete"},
        scope=lambda u: Q(admin_id=u.id),
        writable={"is_read"},
    ),
    "admin_settings": Table(
        AdminSettings, {"select", "insert", "update"},
        scope=lambda u: Q(admin_id=u.id),
        forced=lambda u: {"admin_id": u.id},
        protected={"admin_id"},
        upsert_columns={"admin_id"},
        owner_columns={"guest_data_retention_months"},  # applies to everyone's guest records
    ),
    "admin_push_tokens": Table(
        AdminPushToken, {"select", "insert", "update", "delete"},
        scope=lambda u: Q(admin_id=u.id),
        forced=lambda u: {"admin_id": u.id},
        protected={"admin_id"},
        upsert_columns={"expo_push_token"},
        upsert_takeover=True,  # the same phone signed in with another admin account
    ),
}


# ---- helpers -----------------------------------------------------------------

def _get_table(name, op):
    table = TABLES.get(name)
    if table is None:
        raise ApiError(f"Unknown table: {name}", 404)
    if op not in table.ops:
        raise ApiError(f"{op} is not allowed on {name}.", 403)
    return table


def _columns_from_select(table, raw):
    if not raw or raw.strip() == "*":
        return sorted(table.columns)
    names = [c.strip() for c in raw.split(",") if c.strip()]
    unknown = [c for c in names if c not in table.columns]
    if unknown:
        raise ApiError(f"Unknown column(s) on this table: {', '.join(unknown)}", 400, {"code": "PGRST204"})
    return names


def _coerce(table, column, value):
    try:
        field = table.model._meta.get_field(column)
    except FieldDoesNotExist:
        raise ApiError(f"Unknown column: {column}", 400, {"code": "PGRST204"})
    if value == "null":
        return None
    try:
        return field.to_python(value)
    except ValidationError:
        raise ApiError(f"Invalid value for {column}.", 400)


def _filters(table, params):
    """Read PostgREST-style filters: col=eq.v, neq, gt, gte, lt, lte, in.(a,b), is.null."""
    q = Q()
    count = 0
    for key, raw in params.items():
        if key in ("select", "order", "limit", "on_conflict"):
            continue
        if key not in table.columns:
            raise ApiError(f"Unknown column: {key}", 400, {"code": "PGRST204"})
        op, _, value = raw.partition(".")
        if op == "eq":
            q &= Q(**{key: _coerce(table, key, value)})
        elif op == "neq":
            q &= ~Q(**{key: _coerce(table, key, value)})
        elif op == "in":
            values = [v.strip() for v in value.strip("()").split(",") if v.strip()]
            q &= Q(**{f"{key}__in": [_coerce(table, key, v) for v in values]})
        elif op in ("gt", "gte", "lt", "lte"):
            q &= Q(**{f"{key}__{op}": _coerce(table, key, value)})
        elif op == "is" and value == "null":
            q &= Q(**{f"{key}__isnull": True})
        else:
            raise ApiError(f"Unsupported filter on {key}.", 400)
        count += 1
    return q, count


def _order(table, raw):
    if not raw:
        return []
    out = []
    for part in raw.split(","):
        column, _, direction = part.strip().partition(".")
        if column not in table.columns:
            raise ApiError(f"Unknown column: {column}", 400, {"code": "PGRST204"})
        out.append(f"-{column}" if direction == "desc" else column)
    return out


def _limit(raw):
    try:
        n = int(raw)
    except (TypeError, ValueError):
        return MAX_ROWS
    return max(1, min(n, MAX_ROWS))


def _row(instance, columns):
    return {c: getattr(instance, c) for c in columns}


def _apply(table, user, instance, values, inserting):
    unknown = [k for k in values if k not in table.columns]
    if unknown:
        raise ApiError(f"Unknown column(s) on this table: {', '.join(unknown)}", 400, {"code": "PGRST204"})

    for key, value in values.items():
        if key in table.protected:
            continue
        if key in table.owner_columns and not _is_owner(user) and getattr(instance, key, None) != value:
            raise _owner_only("change this setting")
        if not inserting and table.writable is not None and key not in table.writable:
            continue
        setattr(instance, key, value)

    if inserting:
        for key, value in table.forced(user).items():
            setattr(instance, key, value)
    if "updated_at" in table.columns:
        instance.updated_at = timezone.now()

    try:
        instance.full_clean(validate_unique=False, validate_constraints=False)
    except ValidationError as error:
        messages = "; ".join(f"{k}: {' '.join(v)}" for k, v in error.message_dict.items())
        raise ApiError(f"Invalid data. {messages}", 400, {"code": "23502"})

    if table.check:
        table.check(user, instance)


def _rows_from_body(data):
    if isinstance(data, dict):
        return [data]
    if isinstance(data, list) and data and all(isinstance(r, dict) for r in data):
        return data
    raise ApiError("Send a row object or a list of rows.", 400)


# ---- views ---------------------------------------------------------------------

class DataView(APIView):
    def handle_exception(self, exc):
        if isinstance(exc, ApiError):
            return Response({"error": exc.message, **exc.extra}, status=exc.status)
        return super().handle_exception(exc)

    def get(self, request, table):
        t = _get_table(table, "select")
        params = request.query_params
        columns = _columns_from_select(t, params.get("select"))
        q, _ = _filters(t, params)
        qs = t.model.objects.filter(t.scope(request.user)).filter(q)
        order = _order(t, params.get("order"))
        if order:
            qs = qs.order_by(*order)
        rows = qs[: _limit(params.get("limit"))]
        return Response([_row(r, columns) for r in rows])

    def post(self, request, table):
        t = _get_table(table, "insert")
        params = request.query_params
        columns = _columns_from_select(t, params.get("select"))
        conflict = params.get("on_conflict")
        if conflict and conflict not in t.upsert_columns:
            raise ApiError(f"Upsert on {conflict} is not supported for {table}.", 400)

        saved = []
        with transaction.atomic():
            for values in _rows_from_body(request.data):
                instance = None
                if conflict:
                    key = t.forced(request.user).get(conflict, values.get(conflict))
                    instance = t.model.objects.filter(**{conflict: _coerce(t, conflict, key)}).first() if key else None
                    if instance is not None and not t.upsert_takeover:
                        visible = t.model.objects.filter(t.scope(request.user), pk=instance.pk).exists()
                        if not visible:
                            raise ApiError("You do not have access to this record.", 403)
                inserting = instance is None
                if inserting:
                    instance = t.model()
                elif t.upsert_takeover:
                    for k, v in t.forced(request.user).items():
                        setattr(instance, k, v)
                _apply(t, request.user, instance, values, inserting)
                instance.save()
                saved.append(instance)

        return Response([_row(r, columns) for r in saved], status=201)

    def patch(self, request, table):
        t = _get_table(table, "update")
        params = request.query_params
        columns = _columns_from_select(t, params.get("select"))
        q, count = _filters(t, params)
        if not count:
            raise ApiError("An update needs a filter, e.g. ?id=eq.<id>.", 400)
        if not isinstance(request.data, dict) or not request.data:
            raise ApiError("Send the columns to change.", 400)

        saved = []
        with transaction.atomic():
            for instance in t.model.objects.select_for_update().filter(t.scope(request.user)).filter(q)[:MAX_ROWS]:
                before = {f: getattr(instance, f) for f in t.columns}
                _apply(t, request.user, instance, request.data, inserting=False)
                instance.save()
                if t.after_update:
                    t.after_update(request.user, instance, before)
                saved.append(instance)

        return Response([_row(r, columns) for r in saved])

    def delete(self, request, table):
        t = _get_table(table, "delete")
        if "delete" in t.owner_ops and not _is_owner(request.user):
            raise _owner_only(f"delete {table.replace('_', ' ')}")
        q, count = _filters(t, request.query_params)
        if not count:
            raise ApiError("A delete needs a filter, e.g. ?id=eq.<id>.", 400)

        with transaction.atomic():
            qs = t.model.objects.filter(t.scope(request.user)).filter(q)
            if t.on_delete:
                t.on_delete(qs, request.user)
            deleted, _ = qs.delete()

        return Response({"deleted": deleted})


class ChangesView(APIView):
    """Returns a stamp per table; the app re-loads a screen when its stamp changes."""

    def get(self, request):
        names = [n.strip() for n in request.query_params.get("tables", "").split(",") if n.strip()]
        out = {}
        for name in names[:12]:
            t = TABLES.get(name)
            if t is None or "select" not in t.ops:
                continue
            stamp_field = "updated_at" if "updated_at" in t.columns else "created_at"
            agg = t.model.objects.filter(t.scope(request.user)).aggregate(n=Count("pk"), last=Max(stamp_field))
            out[name] = f"{agg['n']}:{agg['last'].isoformat() if agg['last'] else ''}"
        return Response(out)
