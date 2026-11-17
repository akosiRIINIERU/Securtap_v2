"""Deleting entry logs from the app.

POST /api/entry-logs/delete/  {"ids": ["...", ...]}  or  {"all": true}

Rows are hidden at once (deleted_at) and removed for good by the sync a day later.
Removing them immediately would let the next sync, which looks back 15 minutes,
store a recent event again and notify about it a second time.
"""
import uuid
from datetime import datetime, timedelta, timezone

from rest_framework.response import Response
from rest_framework.views import APIView

from .models import EntryLog

PURGE_AFTER = timedelta(days=1)
MAX_IDS = 1000


class EntryLogDeleteView(APIView):
    def post(self, request):
        if not getattr(request.user, "is_owner", False):
            # Entry logs are the door's history: staff cannot erase them.
            return Response({"error": "Only an owner can delete entry logs.", "code": "owner_only"}, status=403)
        body = request.data if isinstance(request.data, dict) else {}
        rows = EntryLog.objects.filter(deleted_at__isnull=True)  # shared by every admin
        if body.get("all") is True:
            pass
        else:
            ids = body.get("ids")
            if not isinstance(ids, list) or not ids:
                return Response({"error": "Choose the entries to delete."}, status=400)
            clean = []
            for value in ids[:MAX_IDS]:
                try:
                    clean.append(uuid.UUID(str(value)))
                except ValueError:
                    continue
            rows = rows.filter(id__in=clean)
        deleted = rows.update(deleted_at=datetime.now(timezone.utc))
        if deleted:
            from .models import ActivityLog
            ActivityLog.objects.create(admin_id=request.user.id, activity_type="entry_logs_deleted",
                                       title="Entry logs deleted", description=f"{deleted} entry log(s) were deleted.")
        return Response({"success": True, "deleted": deleted})


def purge_deleted_entry_logs():
    """Run by the sync: remove hidden rows once they are older than the look-back window."""
    cutoff = datetime.now(timezone.utc) - PURGE_AFTER
    removed, _ = EntryLog.objects.filter(deleted_at__isnull=False, deleted_at__lt=cutoff).delete()
    return removed
