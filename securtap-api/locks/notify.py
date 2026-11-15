"""Saves in-app notifications and sends Expo push notifications."""
import logging
import re
from dataclasses import dataclass
from typing import Optional

import requests
from django.conf import settings

from .models import AdminPushToken, AppNotification

logger = logging.getLogger(__name__)

EXPO_TOKEN = re.compile(r"^Expo(nent)?PushToken\[.+\]$")


@dataclass
class Notice:
    admin_id: object
    title: str
    body: str
    type: str
    entry_log_id: Optional[object] = None


def send_notices(notices):
    if not notices:
        return

    # Sent because an admin did something in the app: say who (locks/actor.py).
    from .actor import current, display_name
    who = display_name(current())
    if who:
        for n in notices:
            if who not in n.body:
                n.body = f"{n.body} (by {who})"

    try:
        AppNotification.objects.bulk_create(
            [
                AppNotification(
                    admin_id=n.admin_id, entry_log_id=n.entry_log_id, title=n.title,
                    body=n.body, notification_type=n.type, is_read=False,
                )
                for n in notices
            ]
        )
    except Exception:
        logger.exception("Saving app notifications failed")

    admin_ids = {n.admin_id for n in notices}
    tokens = list(AdminPushToken.objects.filter(admin_id__in=admin_ids).values("admin_id", "expo_push_token"))

    messages = []
    for notice in notices:
        for row in tokens:
            if row["admin_id"] != notice.admin_id or not EXPO_TOKEN.match(row["expo_push_token"]):
                continue
            messages.append(
                {
                    "to": row["expo_push_token"],
                    "title": notice.title,
                    "body": notice.body,
                    "sound": "default",
                    "priority": "high",
                    "channelId": "default",
                    "data": {
                        "type": notice.type,
                        "entryLogId": str(notice.entry_log_id) if notice.entry_log_id else None,
                    },
                }
            )

    dead = []
    for start in range(0, len(messages), 100):
        chunk = messages[start:start + 100]
        try:
            response = requests.post(
                settings.EXPO_PUSH_URL, json=chunk, headers={"Accept": "application/json"}, timeout=settings.HTTP_TIMEOUT_PUSH
            )
            tickets = (response.json() or {}).get("data") or []
            for index, ticket in enumerate(tickets):
                if isinstance(ticket, dict) and ticket.get("status") == "error":
                    error = (ticket.get("details") or {}).get("error")
                    logger.warning("Expo push error: %s %s", error, ticket.get("message"))
                    if error == "DeviceNotRegistered" and index < len(chunk):
                        dead.append(chunk[index]["to"])
        except Exception:
            logger.exception("Expo push request failed")

    if dead:
        AdminPushToken.objects.filter(expo_push_token__in=dead).delete()
