# SecurTap full setup (Django + Render + React Native + Google Form)

Folders in this bundle
- `securtap-api/`   -> its own Git repo, deployed on Render (Django REST Framework)
- `securtap-app/`   -> copy these files over your React Native project (same paths)
- `google-form/Code.gs` -> pasted into the Google Form's script editor
- `sql/003_notifications.sql` -> run once in Supabase

What still lives on Supabase: login and the Postgres database. Django replaces the two edge functions.

## 1. Database (Supabase SQL editor)
Run `sql/003_notifications.sql`. (Earlier files 001 and 002 should already be applied.)

## 2. Backend on Render
1. Create a new GitHub repo, copy the contents of `securtap-api/` into its root (manage.py at the top), push.
   Check `git status` first: no `.env` file may be committed.
2. Render > New > Blueprint > pick the repo. It creates `securtap-api` (Singapore, free).
3. Fill the environment variables Render asks for:
   - DATABASE_URL: Supabase > Connect > Session pooler connection string
   - SUPABASE_URL, SUPABASE_ANON_KEY: same values the app uses
   - TUYA_ACCESS_ID, TUYA_ACCESS_SECRET (and the 4 lock/unlock command values if you use them)
   - SYNC_SECRET and FORM_SECRET: two different long random strings you make up
4. Open https://YOUR-SERVICE.onrender.com/api/health/  -> {"ok": true}
5. Never run `manage.py migrate` against the real database.

## 3. Notifications schedule
Create a free job at cron-job.org: POST https://YOUR-SERVICE.onrender.com/api/internal/sync-events/
every minute, header `X-Sync-Secret: <SYNC_SECRET>`. It also keeps the free server awake.
Stop the old Supabase one: `select cron.unschedule('lock-events-sync');`

## 4. React Native app
1. Copy `securtap-app/` files over your project: App.js, src/constants.js, src/lib/tuya.js,
   src/lib/notifications.js, src/screens/{Dashboard,LockManagement,Settings}Screen.js
2. In src/constants.js set API_BASE_URL to your Render URL (or set EXPO_PUBLIC_API_URL).
3. app.json needs (you did not send it, so merge by hand):
   "plugins": ["expo-notifications"],
   "extra": { "eas": { "projectId": "<your EAS project id>" } },
   "android": { "googleServicesFile": "./google-services.json" }
4. Android push needs Firebase (google-services.json, FCM key via `eas credentials`).
   Build with `npx expo run:android` (not Expo Go).

## 5. Google Form -> app
1. Create the form with questions titled exactly: First name, Last name, Email, Phone number,
   Check-in date, Check-out date, Notes (date questions as "Date"). Add a consent line about
   how you use the data (Philippines Data Privacy Act).
2. Form > three dots > Script editor > paste `google-form/Code.gs`. Fill CONFIG:
   API_URL, FORM_SECRET (same as Render), PROPERTY_ID (the `id` of a row in Supabase `properties`).
3. Triggers (clock icon) > Add trigger > onFormSubmit > From form > On form submit. Approve permissions.
4. Submit a test response. The guest appears in the app's Guests tab as "reserved" and admins get a push.
   No PIN is created automatically: an admin approves the guest and generates the PIN in the app.

---

## Changing settings without editing code

| Where | How | What you can change |
|---|---|---|
| Render (backend) | Dashboard > Environment | PIN length/limits, battery alert levels, sync look-back, timeouts, Tuya region URL. See `securtap-api/.env.example` for every name and default. |
| Expo app | `.env` file or `eas.json` "env" (names start with `EXPO_PUBLIC_`) | API URL, app name, URL scheme, request timeout, polling interval, PIN duration choices. See `securtap-app/.env.example`. |
| Google Form | Apps Script > Project Settings > Script properties | API URL, secrets, property ID, time zone, check-in/out times, retries, question titles. `Code.gs` needs no edits. |

Restart the Render service after changing env vars, and restart Expo (`npx expo start -c`) after changing `.env`.
Still in code on purpose: table/column names, notification wording, colors and layout.

## Restored app files
The app folder is now complete (restored from the original repo): all screens, `NetworkStatus`, `ThemeContext`, `app.json` (with the `expo-notifications` plugin added), assets and `package.json`.
Before push notifications work on Android: run `npx eas init` (writes `extra.eas.projectId` into `app.json`), add your Firebase `google-services.json` and set `"googleServicesFile": "./google-services.json"` under `android` in `app.json`. Then `npm install` and `npx expo start -c`.
