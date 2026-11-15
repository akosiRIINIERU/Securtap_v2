# SecurTap database schema

PostgreSQL on Render. Django creates and updates the tables. They are defined in
[`securtap-api/locks/models.py`](securtap-api/locks/models.py) and
[`securtap-api/accounts/models.py`](securtap-api/accounts/models.py).

> **Note:** apart from the two `auth_*` tables, links between tables are plain UUID columns
> (for example `guests.property_id` → `properties.id`) rather than database foreign keys.
> The diagram shows these logical links. Access rules are enforced in the API (`locks/data.py`).

## Diagram

```mermaid
erDiagram
    users ||--o{ auth_refresh_tokens : "user_id"
    users ||--o{ auth_email_codes : "user_id"
    users ||--o{ properties : "admin_id / created_by"
    users ||--|| admin_settings : "admin_id"
    users ||--o{ admin_push_tokens : "admin_id"
    users ||--o{ app_notifications : "admin_id"
    users ||--o{ entry_logs : "admin_id"
    users ||--o{ activity_logs : "admin_id"

    properties ||--o{ property_units : "property_id"
    properties ||--o{ smart_locks : "property_id"
    properties ||--o{ guests : "property_id"
    properties ||--o{ complaints : "property_id"
    property_units |o--o{ smart_locks : "unit_id"
    property_units |o--o{ guests : "unit_id"

    smart_locks ||--o{ lock_passcodes : "lock_id"
    smart_locks ||--o{ entry_logs : "lock_device_id"
    guests |o--o{ lock_passcodes : "guest_id"
    guests |o--o{ complaints : "guest_id"
    guests |o--o{ activity_logs : "guest_id"
    entry_logs |o--o{ app_notifications : "entry_log_id"

    users {
        uuid id PK
        text email UK
        text password "hashed"
        text full_name
        bool email_verified
        bool is_active
        timestamptz created_at
        timestamptz updated_at
    }
    auth_refresh_tokens {
        uuid id PK
        uuid user_id FK
        text token_hash UK
        timestamptz expires_at
        timestamptz created_at
    }
    auth_email_codes {
        uuid id PK
        uuid user_id FK
        text purpose "signup | recovery"
        text code_hash
        int attempts
        timestamptz expires_at
        timestamptz created_at
    }
    properties {
        uuid id PK
        text name
        text property_name
        text address
        uuid created_by
        uuid admin_id
        timestamptz created_at
        timestamptz updated_at
    }
    property_units {
        uuid id PK
        uuid property_id
        text unit_name
        text unit_number
        timestamptz created_at
        timestamptz updated_at
    }
    smart_locks {
        uuid id PK
        uuid property_id
        uuid unit_id
        text lock_name
        text provider "tuya"
        text device_id
        text device_name
        text lock_model
        text tuya_device_id
        text tuya_device_name
        text tuya_product_id
        text tuya_region
        text status "online | offline | locked | unlocked"
        int battery_level
        bool auto_lock_enabled
        int auto_lock_seconds
        timestamptz last_seen_at
        timestamptz last_synced_at
        timestamptz low_battery_notified_at
        bool offline_notified
        timestamptz created_at
        timestamptz updated_at
    }
    lock_passcodes {
        uuid id PK
        uuid lock_id
        uuid property_id
        uuid guest_id
        text label
        text passcode
        text status
        timestamptz valid_from
        timestamptz valid_until
        text tuya_password_id
        text kind "online | offline"
        timestamptz created_at
        timestamptz updated_at
    }
    guests {
        uuid id PK
        uuid property_id
        uuid unit_id
        uuid created_by
        text first_name
        text last_name
        text email
        text phone
        text address
        text booking_reference
        timestamptz check_in
        timestamptz check_out
        timestamptz check_in_date
        timestamptz check_out_date
        text status "reserved | checked_in | checked_out | cancelled"
        text payment_status
        text payment_method "cash | gcash"
        text payment_reference
        text payment_proof_url
        timestamptz payment_submitted_at
        text payment_receipt_type "set when a screenshot is stored"
        timestamptz pin_sent_at
        timestamptz offline_warning_sent_at
        text notes
        timestamptz archived_at
        timestamptz deletion_scheduled_at
        timestamptz created_at
        timestamptz updated_at
    }
    entry_logs {
        uuid id PK
        uuid admin_id
        uuid lock_device_id
        uuid property_id
        text guest_name
        text event_type
        text access_method
        text result
        timestamptz event_time
        text tuya_record_id "unique per lock"
        jsonb raw_event
        timestamptz created_at
        timestamptz deleted_at
    }
    activity_logs {
        uuid id PK
        uuid admin_id
        uuid property_id
        uuid unit_id
        uuid lock_id
        uuid guest_id
        text activity_type
        text title
        text description
        text authentication_method
        text status
        timestamptz created_at
    }
    app_notifications {
        uuid id PK
        uuid admin_id
        uuid entry_log_id
        text title
        text body
        text notification_type
        bool is_read
        timestamptz created_at
    }
    admin_push_tokens {
        uuid id PK
        uuid admin_id
        text expo_push_token UK
        text device_label
        timestamptz updated_at
    }
    admin_settings {
        uuid id PK
        uuid admin_id UK
        int guest_data_retention_months "default 36"
        timestamptz activities_cleared_at
        timestamptz updated_at
    }
    complaints {
        uuid id PK
        uuid property_id
        uuid guest_id
        text reference UK
        text full_name
        text email
        text phone
        text booking_reference
        text room
        text category
        text urgency "low | medium | high"
        text description
        date incident_date
        text status "open | in_progress | resolved"
        text admin_notes
        timestamptz resolved_at
        timestamptz created_at
        timestamptz updated_at
    }
```

## Tables at a glance

| Table | What it holds |
|---|---|
| `users` | Owner / admin accounts (email login) |
| `auth_refresh_tokens`, `auth_email_codes` | Sign-in sessions and 6-digit email codes |
| `auth_admin_invites` | Emails allowed to sign up (Mesa Verde staff only); removed when the person verifies |
| `properties`, `property_units` | The owner's properties and their rooms or units |
| `smart_locks` | Tuya locks linked to a property, with their status and battery |
| `lock_passcodes` | Door PINs created through the app or the check-in automation. `kind` is `online` (normal Tuya PIN) or `offline` (Tuya offline PIN made while the lock had no internet; it has no `tuya_password_id` and cannot be deleted early) |
| `guests` | Bookings from the Google Form, with stay status and payment. `offline_warning_sent_at` records the "lock offline before check-in" warning, so it is sent once |
| `entry_logs` | Door events read from Tuya (unlocks and failed attempts) |
| `activity_logs` | "Recent activities" on the dashboard (check-ins, PINs sent, payments, ...) |
| `app_notifications`, `admin_push_tokens` | In-app notifications and the phone tokens used for push |
| `admin_settings` | Settings for each owner (data retention, cleared activities) |
| `complaints` | Guest complaints from the complaints form |
| `payment_receipts` | GCash receipt screenshots (one per guest: `guest_id`, `content_type`, `size`, binary `data`). Never exposed through `/api/data/`; served only to the property owner by `GET /api/guests/<id>/receipt/`, and deleted with the guest |

## Joining tables in SQL

```sql
-- Guests with their property name
SELECT g.first_name, g.last_name, g.status, p.name AS property
FROM guests g
JOIN properties p ON p.id = g.property_id;

-- Door events with the lock name
SELECT e.event_time AT TIME ZONE 'Asia/Manila' AS time, l.lock_name, e.event_type, e.access_method, e.result
FROM entry_logs e
JOIN smart_locks l ON l.id = e.lock_device_id
WHERE e.deleted_at IS NULL
ORDER BY e.event_time DESC
LIMIT 50;
```
