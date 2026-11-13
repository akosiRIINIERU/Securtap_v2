# SecurTap

**Smart-lock management for short-term rentals, boarding houses and small properties.**

SecurTap is an Android app with a cloud backend that connects to **Tuya smart locks**. Guests book through a Google Form. Their door PIN is created and emailed automatically just before check-in, and the locks are cleaned up automatically after check-out. The owner manages all of it from their phone.

![Platform](https://img.shields.io/badge/platform-Android-3DDC84?logo=android&logoColor=white)
![Expo](https://img.shields.io/badge/Expo-58-000020?logo=expo&logoColor=white)
![Django](https://img.shields.io/badge/Django-REST-092E20?logo=django&logoColor=white)
![Render](https://img.shields.io/badge/hosted%20on-Render-46E3B7?logo=render&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue)

---

## Features

### 🔐 Locks
- Live lock status, battery level and online state for each door
- Lock and unlock from the app
- Create, share and reset door PINs (one-tap **Reset all PINs**)
- Supports Tuya Wi-Fi and gateway smart locks through the Tuya Cloud API

### 🧳 Guests and bookings
- Guests register with a **Google Form**; bookings appear in the app automatically
- **Automatic check-in** when the check-in time arrives
- **PIN emailed 5 minutes before check-in** from the owner's Gmail
- **Automatic check-out** after the check-out time; every PIN on the door is reset so old codes stop working
- Manual Check In, Check Out and Cancel booking buttons are still available
- Payment by **cash** or **GCash**: guests get a QR code by email and send proof (reference number and screenshot) through a form
- Past-guest records are kept for 3 years by default (6 months to 5 years, set in Settings), and single records can be deleted

### 📋 Activity and alerts
- **Entry Logs**: every unlock (PIN, fingerprint, card, app), grouped by day, with filters for period, type and door
- Detailed failed-attempt alerts: *Wrong PIN*, *Wrong fingerprint*, *Wrong NFC / card*
- Push notifications for door events, low battery and tamper alarms, even while the app is closed
- Complaints form for guests, managed in the app

### 📱 App
- Light, dark or system theme
- App lock with fingerprint or face (biometric)
- 12-hour time format throughout
- Email sign-up with a 6-digit verification code, and password reset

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
| Mobile app | Expo SDK 58, React Native, React Navigation | [`securtap-app/`](securtap-app/) |
| Backend API | Django and Django REST Framework, PostgreSQL | [`securtap-api/`](securtap-api/) |
| Forms and emails | Google Apps Script (Forms, Gmail, Drive) | [`google-form/Code.gs`](google-form/Code.gs) |
| Hosting | Render Blueprint (web service and database) | [`render.yaml`](render.yaml) |
| Push notifications | Expo Notifications and Firebase Cloud Messaging | |
| Scheduler | cron-job.org calling `/api/internal/sync-events/` | |

---

## Repository structure

```
Securtap_v2/
├── securtap-app/          # Expo / React Native Android app
│   ├── App.js             # Navigation, tabs, More menu
│   └── src/
│       ├── screens/       # Dashboard, Guests, Locks, Entry Logs, Complaints, Settings, auth screens
│       ├── components/    # AppLock and shared UI
│       ├── context/       # Theme (light / dark / system)
│       └── lib/           # API client, push notifications
├── securtap-api/          # Django REST API
│   ├── accounts/          # Sign-up, login, tokens, email codes
│   └── locks/             # Tuya client, PINs, guests, events, payments, entry logs
├── google-form/Code.gs    # Builds the forms, sends PIN and GCash emails
├── render.yaml            # Render Blueprint
├── SETUP.md               # Full deployment guide
├── BUILD.md               # Building and publishing the APK
└── USER_MANUAL.txt        # End-user manual
```

---

## Getting started

Full step-by-step instructions are in **[SETUP.md](SETUP.md)**. In short:

1. **Backend:** Render › New › Blueprint › choose this repo, then fill in the Tuya and email (Brevo) keys.
2. **Scheduler:** create a cron-job.org job that sends a POST to `https://<your-service>.onrender.com/api/internal/sync-events/` every minute, with the header `X-Sync-Secret`.
3. **App:**
   ```bash
   cd securtap-app
   npm install
   cp .env.example .env      # set EXPO_PUBLIC_API_URL to your Render URL
   npx expo start -c
   ```
4. **Forms:** paste `google-form/Code.gs` into a new Apps Script project, add the Script properties, and run `setupForms`.
5. **Build the APK:** see **[BUILD.md](BUILD.md)** (EAS Build).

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
- Secrets (Tuya keys, `SYNC_SECRET`, `FORM_SECRET`, Django secret key) live only in Render environment variables. **No `.env` file is committed.**
- The app never talks to Tuya directly. Every lock action goes through the API, which checks that the signed-in owner owns the property.
- Short-lived access tokens with rotating refresh tokens; optional biometric app lock.
- Guest data is deleted automatically after the retention period.

---

## Documentation
- 📘 [USER_MANUAL.txt](USER_MANUAL.txt): how to use the app, connect a Tuya lock and register guests
- ⚙️ [SETUP.md](SETUP.md): deploying the backend, forms and scheduler
- 📦 [BUILD.md](BUILD.md): building and installing the Android APK
- 🧩 [securtap-api/README.md](securtap-api/README.md): API reference
- 🗄️ [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md): every table, its columns and how the tables connect (ER diagram)


## Overview of System Architecture
https://gitdiagram.com/akosiriinieru/securtap_v2

## Credits
SecurTap was designed and built by **LockTech@USTP**.

## License
[MIT](LICENSE) © 2026 akosiRIINIERU
