# SecurTap backend (Django REST Framework on Render)

The app talks only to this API. It handles:
- **Sign-in** (`accounts/`): email + password, 6-digit email codes for sign-up and password reset,
  short-lived access tokens with rotating refresh tokens.
- **Data** (`locks/data.py`): table reads and writes for the app, limited to the signed-in admin's
  properties (the job Supabase Row Level Security used to do).
- **Locks** (`locks/views.py`, `pins.py`): Tuya lock status, lock/unlock and PIN management.
- **Events** (`locks/events.py`): the scheduled door-event and battery check that sends push notifications.
- **Guest registration** from the Google Form (`locks/guests.py`).

Django owns the database: `python manage.py migrate` creates and updates the tables. On Render it runs
every time the service starts (see `render.yaml` at the repo root).

## Run locally
```
cd securtap-api
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env    # then edit; EMAIL_PROVIDER=console prints codes to the terminal
export DJANGO_SECRET_KEY=dev DJANGO_DEBUG=true ALLOWED_HOSTS=*
python manage.py migrate
python manage.py runserver 0.0.0.0:8000
```
Without `DATABASE_URL` it uses a local `db.sqlite3`. Point the app at it with
`EXPO_PUBLIC_API_URL=http://<your-computer-ip>:8000`.

## Run the tests
```
DJANGO_SECRET_KEY=x DATABASE_URL=sqlite:///:memory: python manage.py test
```

## Deploy on Render
See `SETUP.md` at the repo root. In short: Render > New > Blueprint > pick the repo, then fill in
`BREVO_API_KEY`, `EMAIL_FROM_ADDRESS` and the Tuya values.

## Email
`EMAIL_PROVIDER`:
- `brevo` (default on Render): HTTPS API, works on the free plan. Needs `BREVO_API_KEY` and a verified `EMAIL_FROM_ADDRESS`.
- `smtp`: e.g. Gmail with an app password. Render blocks SMTP ports on free instances, so this needs a paid one.
- `console`: prints emails to the log.

## Scheduled notifications
Make any scheduler send this once a minute (for example a free cron-job.org job):
```
POST https://<your-service>.onrender.com/api/internal/sync-events/
Header: X-Sync-Secret: <your SYNC_SECRET>
```
This also deletes guest records past their retention date and keeps the free service awake
(free services sleep after 15 idle minutes and take about a minute to wake).
Add `{"debug": true}` as the JSON body once to see what Tuya returns for your lock.

## API
Auth (`/api/auth/`): `signup/`, `verify/`, `resend/`, `recover/`, `login/`, `refresh/`, `logout/`, `user/` (GET, PATCH).

Data (`/api/data/<table>/`, header `Authorization: Bearer <access token>`):
```
GET    ?select=a,b&col=eq.value&order=col.desc&limit=5
POST   body: row or [rows]          (?on_conflict=col for upsert)
PATCH  ?id=eq.<uuid>  body: changes
DELETE ?id=eq.<uuid>
GET    /api/data/changes/?tables=a,b   -> stamps the app polls to refresh screens
```
Tables: properties, property_units, smart_locks, lock_passcodes (read-only), guests, activity_logs
(read-only), entry_logs (read-only), app_notifications, admin_settings, admin_push_tokens.

Locks: `POST /api/tuya-lock/` with
`{ "action": "status|lock|unlock|pin_create|pin_modify|pin_revoke|pin_regenerate|pin_reset_all", "deviceId": "...", ... }`
