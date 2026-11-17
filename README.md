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
  adding a property needs no script change. Guests who pick "Not sure yet" are saved with a **NEEDS PROPERTY** badge,
  and an admin taps **Assign Property**; the PIN is then made for that property's lock
- **Automatic check-in** when the check-in time arrives
- **PIN emailed 5 minutes before check-in** from the owner's Gmail
- **Automatic check-out** after the check-out time; every PIN on the door is reset so old codes stop working
- **Offline-lock protection:** the owner is warned when a guest's lock is offline in the 3 hours before check-in, and if the lock is still offline when the PIN is due, the guest is emailed a **Tuya offline PIN** that the lock checks without internet
- Manual Check In, Check Out and Cancel booking buttons are still available
- Payment by **cash** or **GCash**: guests get a QR code by email and send proof (reference number and screenshot) through a form; the owner views the **receipt screenshot inside the app**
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
                              │ guest / payment /     │
                              │ complaint forms,      │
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
│   └── locks/             # Tuya client, PINs, guests, events, payments, entry logs
├── google-form/Code.gs    # Builds the forms, sends PIN and GCash emails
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
| 📝 **Guest Registration** | Book a stay: property, name, contact details, check-in / check-out, payment method | [Open form](https://docs.google.com/forms/d/e/1FAIpQLSdJ3kvO912p5F17nhWurqZHizMDV_NGLynNHHYj1MBEINGfMg/viewform) |
| 💬 **Complaints** | Report a problem during their stay | [Open form](https://docs.google.com/forms/d/e/1FAIpQLScs3le2WzFNXi4uswRgorWGfyPrpsjrwhD0M_lg4OoD1rnjuA/viewform) |
| 💳 **GCash Proof of Payment** | Send the GCash reference number and receipt screenshot | [Open form](https://docs.google.com/forms/d/e/1FAIpQLSeEIMCRc4IxjCfGReXBeLnAgQ0GDVfH0D-1_M1AXGXJ81Ihsw/viewform) |

GCash guests normally get a pre-filled payment link in their QR-code email, with the booking reference and email
already filled in. The direct link above works too. If the forms are ever rebuilt (`setupForms` after deleting a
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
