-- Run once in the Supabase SQL editor.

-- One push token row per device (lets the app upsert its token).
create unique index if not exists admin_push_tokens_token_key
  on public.admin_push_tokens (expo_push_token);

-- Stops the same Tuya event from being stored (and notified) twice.
create unique index if not exists entry_logs_dedupe_key
  on public.entry_logs (admin_id, lock_device_id, tuya_record_id);

-- Tracks alert state so battery and offline alerts are not repeated.
alter table public.smart_locks
  add column if not exists low_battery_notified_at timestamptz,
  add column if not exists offline_notified boolean not null default false;
