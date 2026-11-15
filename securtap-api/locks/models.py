"""Database tables for SecurTap.

Django owns these tables (Render Postgres): `python manage.py migrate` creates
and updates them. Owner columns (`admin_id`, `created_by`) hold the
`accounts.User` id as a plain UUID so the lock/PIN code can stay simple;
access rules live in `locks/data.py` and `locks/views.py`.
"""
import uuid

from django.db import models
from django.utils import timezone


class Property(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    name = models.TextField(null=True, blank=True)
    property_name = models.TextField(null=True, blank=True)
    address = models.TextField(null=True, blank=True)
    created_by = models.UUIDField(null=True, blank=True, db_index=True)
    admin_id = models.UUIDField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "properties"


class PropertyUnit(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    property_id = models.UUIDField(db_index=True)
    unit_name = models.TextField(null=True, blank=True)
    unit_number = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "property_units"


class SmartLock(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    property_id = models.UUIDField(null=True, blank=True, db_index=True)
    unit_id = models.UUIDField(null=True, blank=True)
    lock_name = models.TextField(null=True, blank=True)
    provider = models.TextField(null=True, blank=True, default="tuya")
    device_id = models.TextField(null=True, blank=True, db_index=True)
    device_name = models.TextField(null=True, blank=True)
    lock_model = models.TextField(null=True, blank=True)
    status = models.TextField(null=True, blank=True, default="offline")
    battery_level = models.IntegerField(null=True, blank=True)
    auto_lock_enabled = models.BooleanField(default=False)
    auto_lock_seconds = models.IntegerField(null=True, blank=True)
    last_seen_at = models.DateTimeField(null=True, blank=True)
    last_synced_at = models.DateTimeField(null=True, blank=True)
    tuya_device_id = models.TextField(null=True, blank=True)
    tuya_device_name = models.TextField(null=True, blank=True)
    tuya_product_id = models.TextField(null=True, blank=True)
    tuya_region = models.TextField(null=True, blank=True)
    low_battery_notified_at = models.DateTimeField(null=True, blank=True)
    offline_notified = models.BooleanField(default=False)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "smart_locks"


class LockPasscode(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    lock_id = models.UUIDField(db_index=True)
    property_id = models.UUIDField(null=True, blank=True)
    guest_id = models.UUIDField(null=True, blank=True)
    label = models.TextField()
    passcode = models.TextField()
    status = models.TextField()
    valid_from = models.DateTimeField(null=True, blank=True)
    valid_until = models.DateTimeField(null=True, blank=True)
    tuya_password_id = models.TextField(null=True, blank=True)
    # "online": a normal Tuya temporary PIN (can be changed or deleted on the lock).
    # "offline": a Tuya offline PIN made while the lock had no internet. The lock checks
    # it by itself; it cannot be deleted early and stops working at valid_until.
    kind = models.TextField(default="online")
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "lock_passcodes"


class EntryLog(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    admin_id = models.UUIDField(db_index=True)
    lock_device_id = models.UUIDField()  # smart_locks.id
    property_id = models.UUIDField(null=True, blank=True)
    guest_name = models.TextField(null=True, blank=True)
    event_type = models.TextField()
    access_method = models.TextField(null=True, blank=True)
    result = models.TextField()
    event_time = models.DateTimeField()
    tuya_record_id = models.TextField(null=True, blank=True)
    raw_event = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True)  # hidden; purged a day later

    class Meta:
        db_table = "entry_logs"
        constraints = [
            # Stops the same Tuya event from being stored (and notified) twice.
            models.UniqueConstraint(
                fields=["admin_id", "lock_device_id", "tuya_record_id"], name="entry_logs_dedupe_key"
            )
        ]


class ActivityLog(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    admin_id = models.UUIDField(null=True, blank=True, db_index=True)
    property_id = models.UUIDField(null=True, blank=True)
    unit_id = models.UUIDField(null=True, blank=True)
    lock_id = models.UUIDField(null=True, blank=True)
    guest_id = models.UUIDField(null=True, blank=True)
    activity_type = models.TextField()
    title = models.TextField()
    description = models.TextField(null=True, blank=True)
    authentication_method = models.TextField(null=True, blank=True)
    status = models.TextField(null=True, blank=True)
    # The admin who did it (empty for automatic events such as door unlocks or the sync).
    actor_id = models.UUIDField(null=True, blank=True)
    actor_name = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "activity_logs"

    def save(self, *args, **kwargs):
        if self._state.adding and self.actor_id is None:
            from .actor import current, display_name
            user = current()
            if user is not None:
                self.actor_id, self.actor_name = user.id, display_name(user)
        super().save(*args, **kwargs)


class AppNotification(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    admin_id = models.UUIDField(db_index=True)
    entry_log_id = models.UUIDField(null=True, blank=True)
    title = models.TextField()
    body = models.TextField()
    notification_type = models.TextField()
    is_read = models.BooleanField(default=False)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "app_notifications"


class AdminPushToken(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    admin_id = models.UUIDField(db_index=True)
    expo_push_token = models.TextField(unique=True)
    device_label = models.TextField(null=True, blank=True)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "admin_push_tokens"


class AdminSettings(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    admin_id = models.UUIDField(unique=True)
    # Checked-out guest records are deleted after this many months (3 years by default).
    guest_data_retention_months = models.IntegerField(default=36)
    # Recent Activities only shows entries newer than this ("Clear" button).
    activities_cleared_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "admin_settings"


class Guest(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    property_id = models.UUIDField(null=True, blank=True, db_index=True)
    unit_id = models.UUIDField(null=True, blank=True)
    created_by = models.UUIDField(null=True, blank=True, db_index=True)
    first_name = models.TextField()
    last_name = models.TextField()
    email = models.TextField(null=True, blank=True)
    phone = models.TextField(null=True, blank=True)
    address = models.TextField(null=True, blank=True)
    booking_reference = models.TextField(null=True, blank=True)
    check_in = models.DateTimeField(null=True, blank=True)
    check_out = models.DateTimeField(null=True, blank=True)
    payment_status = models.TextField(null=True, blank=True)
    status = models.TextField(null=True, blank=True)
    notes = models.TextField(null=True, blank=True)
    check_in_date = models.DateTimeField(null=True, blank=True)
    check_out_date = models.DateTimeField(null=True, blank=True)
    archived_at = models.DateTimeField(null=True, blank=True)
    deletion_scheduled_at = models.DateTimeField(null=True, blank=True)
    # When the check-in PIN was created and handed to the email script.
    pin_sent_at = models.DateTimeField(null=True, blank=True)
    # When the owner was warned that a lock was offline before this guest's check-in.
    offline_warning_sent_at = models.DateTimeField(null=True, blank=True)
    payment_method = models.TextField(null=True, blank=True)  # cash | gcash
    payment_reference = models.TextField(null=True, blank=True)  # GCash reference / receipt number
    payment_proof_url = models.TextField(null=True, blank=True)  # receipt screenshot link
    payment_submitted_at = models.DateTimeField(null=True, blank=True)
    # Set when the receipt screenshot itself is stored (PaymentReceipt), e.g. "image/jpeg".
    payment_receipt_type = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "guests"


class Complaint(models.Model):
    """A guest complaint sent from the complaints Google Form."""

    STATUSES = ["open", "in_progress", "resolved"]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    # Empty when the guest did not say which property and no booking matched.
    property_id = models.UUIDField(null=True, blank=True, db_index=True)
    guest_id = models.UUIDField(null=True, blank=True)
    reference = models.TextField(unique=True)
    full_name = models.TextField()
    email = models.TextField(null=True, blank=True)
    phone = models.TextField(null=True, blank=True)
    booking_reference = models.TextField(null=True, blank=True)
    room = models.TextField(null=True, blank=True)
    category = models.TextField()
    urgency = models.TextField(default="medium")  # low | medium | high
    description = models.TextField()
    incident_date = models.DateField(null=True, blank=True)
    status = models.TextField(default="open")  # open | in_progress | resolved
    admin_notes = models.TextField(null=True, blank=True)
    resolved_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "complaints"


class PaymentReceipt(models.Model):
    """The guest's GCash receipt screenshot, copied from the payment form's upload so the
    owner can view it in the app. Kept out of the guests table so guest lists stay small,
    never exposed through /api/data/, and deleted together with the guest."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    guest_id = models.UUIDField(unique=True)
    content_type = models.TextField()
    file_name = models.TextField(null=True, blank=True)
    size = models.IntegerField()
    data = models.BinaryField()
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "payment_receipts"
