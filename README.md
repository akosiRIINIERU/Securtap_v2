# SecurTap

**Smart-lock management for short-term rentals, boarding houses and small properties.**

> **Made exclusively for Mesa Verte.** All admin accounts share one workspace, and new admins join by invitation only.

SecurTap is an Android app built with **React Native (Expo)** and a Django cloud backend that connects to **Tuya smart locks**. Guests book through a Google Form. Their door PIN is created and emailed automatically just before check-in, and the locks are cleaned up automatically after check-out. The owner manages all of it from their phone.

![Platform](https://img.shields.io/badge/platform-Android-3DDC84?logo=android&logoColor=white)
![React Native](https://img.shields.io/badge/React%20Native-0.88-61DAFB?logo=react&logoColor=black)
![Expo](https://img.shields.io/badge/Expo-58-000020?logo=expo&logoColor=white)
![Django](https://img.shields.io/badge/Django-REST-092E20?logo=django&logoColor=white)
![Render](https://img.shields.io/badge/hosted%20on-Render-46E3B7?logo=render&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue)

---

## Features

### 🏢 One shared Mesa Verte account
- **Every admin account shares everything**: properties, locks, guests, complaints, entry logs and activity. A change
  by one admin shows up for the others within seconds, and every admin gets the alerts
- **Invite-only sign-up**: an admin invites an email in **Settings › Admin accounts**; anyone else who installs the
  APK cannot create an account. Admins can cancel invitations and remove (or restore) other admins
- **Owner and Staff roles**: owners can do everything; staff do the daily work (guests, check-in / out, PINs, lock /
  unlock, complaints) but cannot remove properties or locks, delete records or entry logs, change data retention or
  manage admins. Enforced by the server, and the buttons are hidden in the app. Changing a role, removing an account or
  inviting an Owner asks for the owner's **password** first (checked by the server; 5 wrong tries lock it for 5 minutes)
- **Who did what**: every action from the app is stamped with the admin's name ("Unlocked from the app · by Juan",
  "PIN created · by Maria") in Recent Activities, push notifications and, for app unlocks, the Entry Logs
- **Property status** on the PROPERTY page and the Dashboard: **AVAILABLE**, **RESERVED** (next guest and check-in) or
  **OCCUPIED** (who and until when), with totals on the Dashboard

### 🔐 Locks
- Live lock status, battery level and a clear **Online / Offline** indicator for each door (with when it was last online)
- "Locked" shows again a few seconds after the door relocks (faster checks while a lock is unlocked)
- Battery for every common Tuya format: exact percentages, or an estimate for locks that only report bars (high / medium / low)
- **Technical details** in each lock, showing exactly what the lock reports, for troubleshooting
- Lock and unlock from the app
- Create, share and reset door PINs (one-tap **Reset all PINs**)
- Supports Tuya Wi-Fi and gateway smart locks through the Tuya Cloud API

### 🧳 Guests and bookings
- Guests register with a **Google Form**; bookings appear in the app automatically
- The form's **"Which property" dropdown lists every property in the app** and updates itself every 5 minutes, so
  adding a property needs no script change. Choosing a property is required (no "Not sure yet"), so every booking is
  checked against the others there: **first come, first served**
- **Automatic check-in** when the check-in time arrives
- **PIN emailed 5 minutes before check-in** from the owner's Gmail
- **Automatic check-out** after the check-out time; every PIN on the door is reset so old codes stop working
- **Offline-lock protection:** the owner is warned when a guest's lock is offline in the 3 hours before check-in, and if the lock is still offline when the PIN is due, the guest is emailed a **Tuya offline PIN** that the lock checks without internet
- **No double bookings:** a booking that overlaps another guest in the same property (or the same unit, for
  properties with units) is refused, in the app and from the Google Form; back-to-back stays are allowed. The refusal
  shows the booked times nearby and the **earliest free check-in** for a stay of the same length
- **Change Time** moves a booking's check-in or check-out (e.g. a guest who wants to arrive early); the PIN is then
  emailed before the new time
- Manual Check In, Check Out and Cancel booking buttons are still available
- Past-guest records are kept for 3 years by default (6 months to 5 years, set in Settings), and single records can be deleted

### 📋 Activity and alerts
- **Entry Logs**: every unlock (PIN, fingerprint, card, app), grouped by day, with filters for period, type and door
- Detailed failed-attempt alerts: *Wrong PIN*, *Wrong fingerprint*, *Wrong NFC / card*
- Push notifications for door events, low battery and tamper alarms, even while the app is closed (Firebase Cloud Messaging, set up for the APK)
- Properties can be added, edited and **removed** (blocked while guests are booked or staying)
- Complaints form for guests, managed in the app

### 📱 App
- Five tabs with a clear page title on each: **DASHBOARD**, **PROPERTY**, **GUESTS**, **LOCK**, **SETTINGS**
- Everything else lives in the Settings tab: Entry Logs, Complaints, security, notifications, data retention, theme, **About Us**, the in-app **User Manual**, and Log Out
- Email sign-up with a 6-digit verification code
- Password reset with a 6-digit email code, from the sign-in screen (**Forgot password?**) or while signed in (**Settings › Reset password**)
- Offline warning: a popup and a red banner (with **Retry**) when the phone has no internet, including when the app is opened offline
- Light, dark or system theme. The SecurTap logo follows the theme
- App lock with fingerprint or face (biometric)
- 12-hour time format throughout

---

## Architecture

```
┌──────────────────┐        HTTPS / JWT        ┌────────────────────────┐      Tuya Cloud API     ┌──────────────┐
│  SecurTap app    │ ────────────────────────▶ │  Django REST API       │ ──────────────────────▶ │  Smart locks │
│  (Expo / RN,     │ ◀──────── polling ─────── │  (Render, Postgres)    │ ◀────── events ──────── │  (Tuya)      │
│   Android)       │                           └────────────────────────┘                         └──────────────┘
└──────────────────┘                              ▲            ▲
        ▲  FCM push                                │            │ every minute
        └──────────────────────────────────────────┤            │
                                                   │     ┌──────────────┐
                              ┌────────────────────┴─┐   │ cron-job.org │
                              │ Google Apps Script    │   └──────────────┘
                              │ guest and complaint   │
                              │ forms,                │
                              │ PIN emails via Gmail  │
                              └───────────────────────┘
```

| Part | Tech | Folder |
|---|---|---|
| Mobile app | **React Native 0.88** with **Expo SDK 58**, React 19, React Navigation 7 | [`securtap-app/`](securtap-app/) |
| Backend API | Django and Django REST Framework, PostgreSQL | [`securtap-api/`](securtap-api/) |
| Forms and emails | Google Apps Script (Forms, Gmail, Drive) | [`google-form/Code.gs`](google-form/Code.gs) |
| Hosting | Render Blueprint (web service and database) | [`render.yaml`](render.yaml) |
| Push notifications | Expo Notifications and Firebase Cloud Messaging | |
| Scheduler | cron-job.org calling `/api/internal/sync-events/` | |

---

## Repository structure

```
Securtap_v2/
├── securtap-app/          # React Native (Expo) Android app
│   ├── App.js             # Navigation: 5 tabs + the Settings stack
│   ├── assets/            # Logo.png, Title_logo.png and their transparent copies
│   ├── scripts/
│   │   └── build-manual.js  # USER_MANUAL.txt -> src/content/userManual.js
│   └── src/
│       ├── screens/       # Dashboard, Properties, Guests, Lock, Settings, Entry Logs,
│       │                  # Complaints, About Us, User Manual, auth screens
│       ├── components/    # PageTitle, BrandLogo, AuthLayout, AppLock, NetworkStatus
│       ├── content/       # userManual.js (generated, do not edit by hand)
│       ├── context/       # Theme (light / dark / system)
│       └── lib/           # API client, push notifications
├── securtap-api/          # Django REST API
│   ├── accounts/          # Sign-up, login, tokens, email codes
│   └── locks/             # Tuya client, PINs, guests, events, entry logs
├── google-form/Code.gs    # Builds the forms, sends PIN emails
├── render.yaml            # Render Blueprint
├── SETUP.md               # Full deployment guide
├── BUILD.md               # Building and publishing the APK
└── USER_MANUAL.txt        # End-user manual (also shown in the app: Settings › User Manual)
```

---

## Guest forms (live)

Share these links with guests (booking messages, a QR code at the door, etc.). Guests don't need to install anything.

| Form | What guests use it for | Link |
|---|---|---|
| 📝 **Guest Registration** | Book a stay: property, name, contact details, check-in / check-out | [Open form](https://docs.google.com/forms/d/e/1FAIpQLSdJ3kvO912p5F17nhWurqZHizMDV_NGLynNHHYj1MBEINGfMg/viewform) |
| 💬 **Complaints** | Report a problem during their stay | [Open form](https://docs.google.com/forms/d/e/1FAIpQLScs3le2WzFNXi4uswRgorWGfyPrpsjrwhD0M_lg4OoD1rnjuA/viewform) |

If the forms are ever rebuilt (`setupForms` after deleting a
form ID), copy the new links from the Apps Script execution log and update this table.

---

## Getting started

Full step-by-step instructions are in **[SETUP.md](SETUP.md)**. In short:

1. **Backend:** Render › New › Blueprint › choose this repo, then fill in the Tuya and email (Brevo) keys.
2. **Scheduler:** create a cron-job.org job that sends a POST to `https://<your-service>.onrender.com/api/internal/sync-events/` every minute, with the header `X-Sync-Secret`.
3. **App** (needs Node.js 22.13 or newer):
   ```bash
   cd securtap-app
   npm ci
   cp .env.example .env      # set EXPO_PUBLIC_API_URL to your Render URL
   npx expo start -c         # scan the QR code with Expo Go on your phone
   ```
4. **Forms:** paste `google-form/Code.gs` into a new Apps Script project, add the Script properties, and run `setupForms`.
5. **Build the APK:** see **[BUILD.md](BUILD.md)** (EAS Build).

### About the mobile app (React Native)
The app is written in **React Native**, using **Expo** for the tooling, the native modules (notifications, biometrics,
clipboard and so on) and the cloud builds (EAS). It has no hand-written Android code. `android/` is generated by
`npx expo prebuild` or EAS and is git-ignored.

- **Try it on a phone without building:** install **Expo Go** (SDK 58) from the Play Store or App Store, run
  `npx expo start`, and scan the QR code. Push notifications do not work in Expo Go. Everything else does.
- **Install it as a real app:** build an APK with EAS ([BUILD.md](BUILD.md)).
- **Edit the in-app manual:** change `USER_MANUAL.txt`, then run `npm run manual` in `securtap-app/`.

### Run the backend locally
```bash
cd securtap-api
python -m venv .venv && .venv\Scripts\activate     # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
python manage.py migrate
python manage.py runserver 0.0.0.0:8000
```

### Tests
```bash
cd securtap-api
DJANGO_SECRET_KEY=x DATABASE_URL=sqlite:///:memory: python manage.py test
```

---

## Security notes
- **Exclusive to Mesa Verde: strangers cannot get in.** Suppose someone signs up with their own Gmail to reach the
  locks. Two things stop them:
  1. **The app is not public.** SecurTap is not on the Play Store or any public download site. The APK is handed only
     to Mesa Verde's owner and admins, so outsiders normally never get a copy.
  2. **Sign-up is invite-only on the server**, and this is the real protection. Even if the APK leaks, an email that
     an admin has not invited (**Settings › Admin accounts**) is refused with "Mesa Verde staff only". No account
     means no access to any property, lock, PIN or guest. A password-reset code cannot get around it either, and a
     removed admin is signed out at once and cannot sign in again.
- Secrets (Tuya keys, `SYNC_SECRET`, `FORM_SECRET`, Django secret key) live only in Render environment variables. **No `.env` file is committed.**
- The app never talks to Tuya directly. Every lock action goes through the API, which checks that the signed-in owner owns the property.
- Short-lived access tokens with rotating refresh tokens; optional biometric app lock.
- Guest data is deleted automatically after the retention period.

---

## Advantages and limitations

### ✅ Advantages
- **Hands-off guest flow:** book by form, PIN emailed 5 minutes before check-in, automatic check-in and check-out.
- **Safer doors:** check-out resets **every** PIN on the door, so old codes stop working.
- **Monitoring:** entry logs; wrong PIN, fingerprint and NFC alerts; low-battery and offline alerts; push notifications while the app is closed.
- **Common hardware:** works with Tuya-compatible smart locks.
- **Privacy:** automatic data retention (3 years by default) and deletion of single records.
- **Secure design:** Tuya keys stay on the server, short-lived login tokens, biometric app lock.
- **Low cost and easy to maintain:** mostly free services; server settings change on Render without rebuilding the app; 74 automated backend tests.

### ⚠️ Limitations
- **Needs internet:** the phone, server and lock must be online. Without Wi-Fi the lock's keypad and fingerprint reader still work, but remote PINs, unlocking and logs do not.
- **Near real-time, not instant:** door events arrive through the every-minute server check, so alerts can lag by about a minute.
- **Android only:** no iPhone version.
- **Depends on Tuya Cloud:** API changes or limits on Tuya's free plan affect the lock features (see [Tuya API limit](#tuya-api-limit)).
- **Depends on free services:** cron-job.org (automation and closed-app alerts), Brevo (300 emails a day), Gmail sending limits (about 100 PIN emails a day on a normal account).
- **One owner per account:** no staff accounts or roles yet.
- **PIN delivery by email only:** no SMS, and a PIN email can land in spam.

### Render hosting

| Advantages | Disadvantages |
|---|---|
| Deploys automatically on every `git push` | **Free web service sleeps** after 15 minutes idle (about a minute to wake); cron-job.org keeps it awake |
| One `render.yaml` sets up the API and database | **Free Postgres expires 30 days after creation**, so it isn't for real data |
| HTTPS, logs and environment variables included | Free plan: no shell, SMTP ports blocked (we use Brevo), slow CPU |
| Singapore region, close to the Philippines | No built-in SQL editor or table viewer (use DBeaver, see [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md)) |

---

## Estimated monthly cost

Approximate prices as of November 2026, at about ₱58 = $1. Check each provider's pricing page before launch.

| Item | Plan | Per month |
|---|---|---|
| Render web service (API) | Starter: always on, 512 MB | **$7** |
| Render PostgreSQL | Basic-256mb: does not expire, 1 GB | **$6** |
| Render workspace | Hobby | $0 |
| Brevo (sign-up and reset emails) | Free, 300 a day | $0 |
| Google Forms, Apps Script, Gmail | Free | $0 |
| cron-job.org | Free | $0 |
| Firebase / Expo push notifications | Free | $0 |
| EAS Build (APK) | Free tier, or build locally | $0 |
| Tuya Cloud API | Trial: free, renewable | $0 while within limits |
| **Total** | | **about $13 a month (about ₱750)** |

**One-time costs:**
- **$25 (about ₱1,450):** a Google Play developer account, only if you publish on the Play Store. Sharing the APK directly is free.
- **Smart lock:** at least **₱2,500** (about $43) per lock (Tuya-compatible).

### Tuya API limit
Tuya's free Trial ("Cloud Develop Base Resource Trial") allows **30,000 API calls a month** (about 1,000 a day). Message Subscription (140,000) is a separate quota that SecurTap does not use. Check the current usage in the Tuya console (**Cloud › project › resource usage**).

How the server saves calls:
- **One live read is shared by everyone.** The app checks lock status every 30 s while a lock screen is open, and the server reuses one Tuya read for `TUYA_STATUS_CACHE_SECONDS` (30 s), however many phones are open. Online state is reused for `TUYA_ONLINE_CACHE_SECONDS` (2 min).
- **Door logs: one call per check.** Many locks return their whole history (page 1 = oldest). The server learns once per lock whether the newest records are on the first or the last page, and remembers the record count, so later checks read just that one page (it used to read 3 pages for unlocks and 3 for alarms every time).
- **The working Tuya API is remembered per lock** (7 days), so a lock that only answers on a fallback API doesn't cost a failed call every time.
- **The scheduled check** (Apps Script `runSync`, every 10 min by default) reads online/battery at most every `SYNC_DEVICE_CHECK_SECONDS` (30 min). With the app open, door events are also checked at most every `LIVE_EVENT_CHECK_SECONDS` (60 s), and right away when the lock state changes.
- **Daily safety limit:** `TUYA_DAILY_BUDGET` (900 in render.yaml). Once today's calls reach it, live polls and scheduled checks pause and the app shows the last known state. PINs and lock/unlock still work. `GET /api/tuya-usage/` (signed in) and each sync-events response show the calls since the last restart.

Rough calls per lock (estimates):

| Situation | Calls a minute | Per day |
|---|---|---|
| App open on Home / Lock (any number of phones) | about 4.5 | — |
| Scheduled check every 10 min (default), app closed | about 0.3 | about 400 |
| Scheduled check every 5 min, app closed | about 0.5 | about 700 |
| Scheduled check every 1 min, app closed | about 2 | about 3,000 |

**Low on quota before a demo:**
1. Read how many calls are left in the Tuya console. Set `TUYA_DAILY_BUDGET` on Render to about *calls left ÷ days left*.
2. Until the demo, keep `SYNC_EVERY_MINUTES` at 10 or more (Apps Script, then run setupForms), and keep the app closed when you aren't using it.
3. On demo day you can set it to 5 (faster closed-app alerts) and raise `TUYA_DAILY_BUDGET`.
4. Upgrade to a paid Tuya plan for real deployments.

---

## Documentation
- 📘 [USER_MANUAL.txt](USER_MANUAL.txt): how to use the app, connect a Tuya lock and register guests (also in the app under Settings › User Manual)
- ⚙️ [SETUP.md](SETUP.md): deploying the backend, forms and scheduler
- 📦 [BUILD.md](BUILD.md): building and installing the Android APK
- 🧩 [securtap-api/README.md](securtap-api/README.md): API reference
- 🗄️ [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md): every table, its columns and how the tables connect (ER diagram)


## Overview of System Architecture
https://gitdiagram.com/akosiriinieru/securtap_v2

## Download the app (Android APK)
SecurTap is installed as an **APK** (not from Google Play):
[**Download SecurTap**](https://drive.google.com/drive/folders/1VghMRNTyu9zQcT02csPNC9S8XEl-hucr)

On the phone: download the `.apk` › tap it › allow **Install unknown apps** › **Install** (tap **More details › Install
anyway** if Play Protect warns). To update, install the new APK over the old one; your data stays on the server. After
installing or updating, log out and sign in once so the phone registers for notifications.

## Credits
SecurTap was designed and built by **LockTech@USTP**.

## License
[MIT](LICENSE) © 2026 akosiRIINIERU
