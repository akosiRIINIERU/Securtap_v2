# SecurTap backend (Django REST Framework)

Replaces the two Supabase Edge Functions (`tuya-lock-status`, `lock-events-sync`).
The mobile app calls this API for lock status, lock/unlock, PIN management, and
the scheduled event/battery check that sends push notifications.

## What stays on Supabase (for now)
- **Login** (Supabase Auth). Django verifies each request's token with Supabase.
- **Postgres database.** Django connects to the same tables with `DATABASE_URL`.
- The app's direct reads (dashboard, guests, properties, logs) and push-token saving.

Because Django connects as the database owner, it bypasses Row Level Security.
Access is enforced in code instead: every lock request checks that the signed-in
admin created or administers the lock's property (`locks/views.py`,
`_authorized_lock`). Keep `DATABASE_URL` secret.

## Run the tests
```
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
DJANGO_SECRET_KEY=x DATABASE_URL=sqlite:///:memory: DATABASE_SSL=false python manage.py test locks
```
**Never run `python manage.py migrate` against your real database.** The models
map tables that already exist; Django does not manage them.

## Deploy on Render
1. Put the `backend/` folder and `render.yaml` in your Git repo (render.yaml at the repo root). Push to GitHub.
2. Render dashboard: **New > Blueprint**, pick the repo. It creates `securtap-api` (Singapore, free plan).
3. Fill the environment variables Render asks for (values from your Supabase and Tuya settings):
   - `DATABASE_URL`: Supabase > Connect > **Session pooler** connection string (the direct one is IPv6-only and often fails from Render).
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`: same as in the app.
   - `TUYA_ACCESS_ID`, `TUYA_ACCESS_SECRET`, and the four lock/unlock command values if you use them.
   - `SYNC_SECRET`: any long random string.
4. When it is live, open `https://<your-service>.onrender.com/api/health/`. You should see `{"ok": true}`.
5. In the app, set `EXPO_PUBLIC_API_URL` to that URL (or edit `API_BASE_URL` in `src/constants.js`) and rebuild.

## Scheduled notifications
Make any scheduler send this once a minute (for example a free cron-job.org job):
```
POST https://<your-service>.onrender.com/api/internal/sync-events/
Header: X-Sync-Secret: <your SYNC_SECRET>
```
This also keeps the free Render service awake (free services sleep after 15 idle minutes and take about a minute to wake).
Add `{"debug": true}` as the JSON body once to see what Tuya returns for your lock.
Alternative: a Render Cron Job running `python manage.py sync_lock_events`.

## Cut over from Supabase Edge Functions
After Django works from the app:
1. Stop the old scheduler: `select cron.unschedule('lock-events-sync');`
2. Delete the edge functions `tuya-lock-status` and `lock-events-sync` in Supabase, and remove their secrets.

## API
`POST /api/tuya-lock/` (header `Authorization: Bearer <Supabase access token>`)
Body: `{ "action": "status|lock|unlock|pin_create|pin_modify|pin_revoke|pin_regenerate|pin_reset_all", "deviceId": "...", ... }`
Same request and response shapes as the old edge function.
