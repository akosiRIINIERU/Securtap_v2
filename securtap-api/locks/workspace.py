"""One shared workspace: SecurTap is run for Mesa Verte only.

Every admin account (active, email verified) sees and manages the same properties,
locks, guests, complaints, entry logs and activity, and every admin gets the alerts.
Who may have an account is controlled by invitations (accounts/team.py): only
invited emails can sign up, and an admin can remove another admin's access.

Owner columns (`created_by`, `admin_id`) are still filled in, but they only record
who created a row; they no longer limit who can see it.
"""
from accounts.models import User

from .models import Property


def admin_ids():
    """Every admin who can sign in, oldest account first (a stable order)."""
    return list(
        User.objects.filter(is_active=True, email_verified=True).order_by("created_at", "id").values_list("id", flat=True)
    )


def recipients(_property=None):
    """Who gets a notification about a property: all admins (one shared workspace)."""
    return admin_ids()


def primary_admin_id():
    ids = admin_ids()
    return ids[0] if ids else None


def property_ids():
    return list(Property.objects.values_list("id", flat=True))


def property_label_map():
    """The names guests see in the Google Forms dropdown -> property id.

    Usually just the property name. Two properties with the same name get their
    address (or a number) added, so every choice is unique."""
    rows = list(Property.objects.order_by("name", "created_at").values("id", "name", "property_name", "address"))
    base = {r["id"]: ((r["name"] or r["property_name"] or r["address"] or "Property").strip() or "Property") for r in rows}
    counts = {}
    for label in base.values():
        counts[label.lower()] = counts.get(label.lower(), 0) + 1

    labels, used = {}, set()
    for r in rows:
        label = base[r["id"]]
        if counts[label.lower()] > 1 and (r["address"] or "").strip() and r["address"].strip() != label:
            label = f"{label} - {r['address'].strip()}"
        candidate, n = label, 2
        while candidate.lower() in used:
            candidate, n = f"{label} ({n})", n + 1
        used.add(candidate.lower())
        labels[candidate] = r["id"]
    return labels


def property_from_label(label):
    if not isinstance(label, str) or not label.strip():
        return None
    wanted = " ".join(label.split()).lower()
    for text, pid in property_label_map().items():
        if " ".join(text.split()).lower() == wanted:
            return Property.objects.filter(id=pid).first()
    return None
