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
cp .env.example .env    # then edit (read automatically); EMAIL_PROVIDER=console prints codes to the terminal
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
This also checks guests in and out automatically, warns the owner when a guest's lock is offline before
check-in (`OFFLINE_CHECKIN_WARN_HOURS`, default 3, `0` = off), deletes guest records past their retention date, and keeps the free service awake
(free services sleep after 15 idle minutes and take about a minute to wake).
Add `{"debug": true}` as the JSON body once to see what Tuya returns for your lock.

## API
Auth (`/api/auth/`): `signup/`, `verify/`, `resend/`, `recover/`, `login/`, `refresh/`, `logout/`, `user/` (GET, PATCH),
`team/` (GET list admins + invitations, POST `{email}` invite, DELETE `{email}` cancel invite / `{userId}` remove admin).

**One shared workspace (Mesa Verte).** Every active, verified admin sees every property, lock, guest, complaint,
entry log and activity, and every admin is notified (`locks/workspace.py`). Only invited emails can sign up
(`accounts/team.py`); the first account and emails in `ADMIN_EMAILS` need no invitation. Removing an admin
deactivates the account, signs it out and deletes its push tokens. Per-admin rows stay private: notifications,
settings and push tokens. Set the organization name with `ORGANIZATION_NAME` (default "Mesa Verte").

**Roles.** `users.role` is `owner` or `staff` (`team/` PATCH `{userId, role}`, owners only; one owner always remains).
Owner-only: managing admins, deleting properties / locks / guests / complaints (`Table.owner_ops`), entry-log
deletion, and `admin_settings.guest_data_retention_months` (`Table.owner_columns`). Refusals are HTTP 403 with
`"code": "owner_only"`.

**Who did it.** The signed-in admin is remembered per request (`locks/actor.py`), and `ActivityLog.save()` stamps
`actor_id` / `actor_name`. Push notices sent during that request end with "(by name)". App unlocks also name the
admin on the matching entry log ("by name" in `guest_name`).

**Forms.** `GET /api/form/properties/` (header `X-Form-Secret`) returns the property names for the forms' dropdown.
`/api/guest-registration/` and `/api/complaint/` take `propertyName` (the chosen name) or the older `propertyId`.
A registration with an unknown or missing property is refused (400, `{"code": "property_required"}`), so every
booking is checked for clashes (first come, first served). A complaint without one is still saved. Older guests saved
without a property are never auto-checked-in and get no PIN until an admin assigns one.

**No double bookings** (`locks/bookings.py`). A guest save (form registration, or `/api/data/guests/` insert or
update) is refused with HTTP 409 and `{"code": "booking_conflict"}` when another reserved / checked-in booking holds
the same room at an overlapping time. Room = the whole property, or the unit when the property has units (a booking
with no unit yet clashes with nothing). An early check-in holds the room from `check_in_date`. Changing the times of
a booking whose PIN was already emailed is refused (400). A refusal also carries `availability` (booked periods
nearby, the earliest free stay of the same length, and `freeUntil`), plus `availabilityText` from the form endpoint,
which the script puts in the guest email. Messages use `LOCAL_UTC_OFFSET` (default `+08:00`).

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

### Check-in PINs and offline locks
`POST /api/internal/guest-pins/` (header `X-Form-Secret`, body `{"minutesBefore": 10}`) is called by the Google
Forms script. For each guest whose check-in has arrived, it creates one PIN on every lock the guest uses and returns
it for the script to email:
```json
{"pins": [{"guestName": "...", "email": "...", "pin": "4829137", "locks": ["Room 2"],
           "validFrom": "...", "validUntil": "...", "partialFailures": [],
           "offlinePins": [{"lock": "Front door", "pin": "8271940356", "validFrom": "...", "validUntil": "..."}]}],
 "problems": [{"guest": "...", "email": "...", "errors": [{"lock": "...", "error": "..."}]}]}
```
If a lock is **offline** (Tuya says it is not online) and the normal PIN fails, the server asks Tuya for an
**offline PIN** (`POST /v1.1/devices/{id}/door-lock/offline-temp-password`, type `multiple`) and returns it in
`offlinePins`. The lock checks offline PINs by itself, so they work without internet. Tuya works in whole hours (the
start is rounded down and the end rounded up) and chooses the digits, so they differ per door. They cannot be deleted
early: `pin_revoke` and `pin_modify` refuse them, and cancelling or checking out reports that they keep working until
they expire. Turn the fallback off with `OFFLINE_PIN_FALLBACK=false`. Guests with no PIN at all stay in `problems`
and are retried on the next call.

