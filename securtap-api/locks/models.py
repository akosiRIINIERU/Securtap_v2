"""Unmanaged models that map the tables already in your Postgres database.

Django never creates or alters these tables. Only the columns listed here are
read or written.
"""
import uuid

from django.db import models
from django.utils import timezone


class Property(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    name = models.TextField(null=True)
    created_by = models.UUIDField(null=True)
    admin_id = models.UUIDField(null=True)

    class Meta:
        managed = False
        db_table = "properties"


class SmartLock(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    property_id = models.UUIDField(null=True)
    unit_id = models.UUIDField(null=True)
    lock_name = models.TextField(null=True)
    device_id = models.TextField(null=True)
    battery_level = models.IntegerField(null=True)
    last_seen_at = models.DateTimeField(null=True)
    low_battery_notified_at = models.DateTimeField(null=True)
    offline_notified = models.BooleanField(default=False)

    class Meta:
        managed = False
        db_table = "smart_locks"


class LockPasscode(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    lock_id = models.UUIDField()
    property_id = models.UUIDField(null=True)
    guest_id = models.UUIDField(null=True)
    label = models.TextField()
    passcode = models.TextField()
    status = models.TextField()
    valid_from = models.DateTimeField(null=True)
    valid_until = models.DateTimeField(null=True)
    tuya_password_id = models.TextField(null=True)
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        managed = False
        db_table = "lock_passcodes"


class EntryLog(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    admin_id = models.UUIDField()
    lock_device_id = models.UUIDField()
    property_id = models.UUIDField(null=True)
    guest_name = models.TextField(null=True)
    event_type = models.TextField()
    access_method = models.TextField(null=True)
    result = models.TextField()
    event_time = models.DateTimeField()
    tuya_record_id = models.TextField(null=True)
    raw_event = models.JSONField(null=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        managed = False
        db_table = "entry_logs"


class ActivityLog(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    admin_id = models.UUIDField(null=True)
    property_id = models.UUIDField(null=True)
    unit_id = models.UUIDField(null=True)
    lock_id = models.UUIDField(null=True)
    guest_id = models.UUIDField(null=True)
    activity_type = models.TextField()
    title = models.TextField()
    description = models.TextField(null=True)
    authentication_method = models.TextField(null=True)
    status = models.TextField(null=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        managed = False
        db_table = "activity_logs"


class AppNotification(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    admin_id = models.UUIDField()
    entry_log_id = models.UUIDField(null=True)
    title = models.TextField()
    body = models.TextField()
    notification_type = models.TextField()
    is_read = models.BooleanField(default=False)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        managed = False
        db_table = "app_notifications"


class AdminPushToken(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    admin_id = models.UUIDField()
    expo_push_token = models.TextField()
    device_label = models.TextField(null=True)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        managed = False
        db_table = "admin_push_tokens"


class Guest(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    property_id = models.UUIDField(null=True)
    unit_id = models.UUIDField(null=True)
    created_by = models.UUIDField(null=True)
    first_name = models.TextField()
    last_name = models.TextField()
    email = models.TextField(null=True)
    phone = models.TextField(null=True)
    address = models.TextField(null=True)
    booking_reference = models.TextField(null=True)
    check_in = models.DateTimeField(null=True)
    check_out = models.DateTimeField(null=True)
    payment_status = models.TextField(null=True)
    status = models.TextField(null=True)
    notes = models.TextField(null=True)
    check_in_date = models.DateTimeField(null=True)
    check_out_date = models.DateTimeField(null=True)

    class Meta:
        managed = False
        db_table = "guests"
