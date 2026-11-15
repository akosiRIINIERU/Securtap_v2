# SecurTap setup (Render + React Native + Google Form)

Everything runs on Render: the Django API (`securtap-api/`), its Postgres database,
sign-in, and the sign-up / password-reset emails. Supabase is no longer used.

| Folder | What it is |
|---|---|
| `render.yaml` | Render Blueprint: creates the API and the database |
| `securtap-api/` | Django REST API (login, data, Tuya locks, PINs, notifications) |
| `securtap-app/` | React Native app (Expo SDK 58, React Native 0.88) |
| `google-form/Code.gs` | Google Form script that registers guests |

## 1. Email sender (Brevo, free)
Render's free plan blocks SMTP ports, so codes are sent with Brevo's HTTPS API.
1. Sign up at https://www.brevo.com (free: 300 emails/day).
2. Senders, Domains & Dedicated IPs > Senders > Add a sender: your Gmail address. Confirm the email Brevo sends you.
3. SMTP & API > API Keys > Generate a new API key. Keep it for step 2.

Gmail SMTP still works if you move the API to a paid Render instance: set
`EMAIL_PROVIDER=smtp`, `EMAIL_HOST_USER` (your Gmail), `EMAIL_HOST_PASSWORD`
(a Google app password) instead of the Brevo values.

## 2. Deploy on Render
1. Push this repo to GitHub (`git status` first: no `.env` file may be committed).
2. Render > New > Blueprint > pick the repo. It creates:
   - `securtap-db`: Postgres (Singapore, free)
   - `securtap-api`: the web service (Singapore, free). Tables are created automatically on start (`manage.py migrate`).
3. Fill the values Render asks for:
   - `BREVO_API_KEY`: from step 1
   - `EMAIL_FROM_ADDRESS`: the sender you verified in Brevo
   - `TUYA_ACCESS_ID`, `TUYA_ACCESS_SECRET` (and the 4 lock/unlock command values if you use them)
   `DJANGO_SECRET_KEY`, `SYNC_SECRET`, `FORM_SECRET` and `DATABASE_URL` are filled in for you.
4. Open `https://securtap-api.onrender.com/api/health/` (your service URL) -> `{"ok": true}`.

**Free database limit:** Render's free Postgres expires 30 days after it is created
(then a 14-day grace period before deletion). Before you store real guest data, change
`plan: free` under `databases` in `render.yaml` to `basic-256mb` (paid) and re-sync, or
upgrade it in the dashboard.

## 3. Regular server check (door alerts, auto check-out)
The server needs a regular nudge to collect door events, send alerts while the app is closed, check guests out
automatically, and stay awake on the free plan. Pick one:

- **Easiest: the Google Apps Script from step 5 does it.** Add `SYNC_SECRET` to its Script properties (copy the value from
  Render > securtap-api > Environment) and run **setupForms**. It runs every 5 minutes (`SYNC_EVERY_MINUTES` can be
  1, 5, 10, 15 or 30; free Google accounts allow about 90 minutes of script time per day, so 5 is the safe choice).
- **Every minute:** a free cron-job.org job: POST `https://YOUR-SERVICE.onrender.com/api/internal/sync-events/`
  every minute with header `X-Sync-Secret: <SYNC_SECRET>`. Use one or the other, not both.

## 4. React Native app
The app is React Native, run and built with Expo.

### 4.1 Install the tools (once per computer)
- **Node.js 22.13 or newer** (LTS recommended). Check with `node -v`.
  - Windows / macOS: installer from https://nodejs.org (LTS).
  - macOS without admin rights or Homebrew: download the `darwin-arm64` (Apple Silicon) or `darwin-x64` tarball
    from https://nodejs.org/dist/, extract it to `~/.local/node`, and add
    `export PATH="$HOME/.local/node/bin:$PATH"` to `~/.zshrc`. Then open a new terminal.
- **Expo Go** on your phone (Play Store / App Store). It must support **SDK 58**, so update it if it is old.
- Git. You don't need Android Studio for Expo Go or EAS builds.

### 4.2 Set up the project
```bash
cd securtap-app
npm ci                    # installs the exact versions from package-lock.json
cp .env.example .env      # Windows: copy .env.example .env
```
Set `EXPO_PUBLIC_API_URL` in `.env` to your Render URL (for example `https://securtap-api.onrender.com`).
`.env` is git-ignored. Restart Expo with `npx expo start -c` after changing it.

Optional check: `npx expo-doctor` should report no issues.

### 4.3 Run it on your phone with Expo Go
1. Connect the phone and the computer to the **same Wi-Fi**.
2. `npx expo start` (add `-c` to clear the cache after changing `.env` or assets).
3. Scan the QR code: on Android with Expo Go's **Scan QR code**, on iPhone with the Camera app.
4. If the phone cannot connect (guest Wi-Fi, office network, firewall), use `npx expo start --tunnel`.
5. Create your admin account in the app: **Sign Up** -> enter the 6-digit code from your email.
   The first account needs no invitation. Everyone after that must be invited by an admin in
   **Settings › Admin accounts** (SecurTap is one shared workspace for Mesa Verde: every admin sees the same
   properties, locks and guests). If nobody can sign in any more, add the email to `ADMIN_EMAILS` in Render.

Push notifications do not work in Expo Go. Everything else works. Use a build (4.4) to test push.

### 4.4 Push notifications and the APK
1. `npx eas init` (writes `extra.eas.projectId` into `app.json`).
2. Put your Firebase `google-services.json` in `securtap-app/`. It is git-ignored, and `app.config.js` picks it up
   automatically (on EAS, upload it as the file variable `GOOGLE_SERVICES_JSON`; see BUILD.md step 3).
3. Build with EAS (BUILD.md), or locally with `npx expo run:android` (needs Android Studio).

### 4.5 Branding and the in-app user manual
- Logos: `assets/Logo.png` (app icon) and `assets/Title_logo.png`. The app uses transparent copies
  (`assets/logo-mark.png`, `assets/title-logo.png`) so they can change colour in dark mode. If you replace a logo,
  replace its transparent copy too.
- The manual in **Settings › User Manual** is generated from `USER_MANUAL.txt` in the repo root. After editing it, run
  `npm run manual` in `securtap-app/` and reload the app. Never edit `src/content/userManual.js` by hand.

## 5. Google Forms (guest registration + complaints)
One Apps Script builds **both** forms in your Google account and sends their answers to the API.
1. Go to https://script.google.com > **New project**, name it "SecurTap Forms".
2. Delete the sample code, paste `google-form/Code.gs`, and save.
3. **Project Settings** (gear) > **Script properties** > add:
   - `API_URL` = `https://securtap-api.onrender.com`
   - `FORM_SECRET` = same value as `FORM_SECRET` in Render > securtap-api > Environment
   - optional `PROPERTY_NAME` (shown on the forms and in guest emails, default "Mesa Verde"), `SEND_GUEST_EMAIL=false`
     to turn off guest emails
   - `PROPERTY_ID` is **not needed** any more. The guest and complaint forms get a **"Which property are you staying
     at?"** dropdown that lists every property in the app. The `refreshPropertyChoices` trigger updates it every
     5 minutes, so adding, renaming or removing a property in the app needs no script change. Guests who choose
     "Not sure yet" appear in the app with a **NEEDS PROPERTY** badge, and an admin assigns the property there.
4. In the toolbar choose **setupForms** > **Run**. Approve the permissions (Google warns because it is your own
   unverified script: Advanced > Go to SecurTap Forms).
5. Open **Execution log**: it prints each form's link. Share the "share this" links with guests
   (booking messages, QR code at the door, etc.).

What happens:
- **Guest registration** -> the guest appears in the app's Guests tab as "reserved" at the property they chose (or
  "NEEDS PROPERTY"), every admin gets a push, and the guest gets an email with their booking reference. No PIN is created automatically: an admin approves the guest and
  generates the PIN in the app.
- **Complaints** -> the complaint appears in the app under Settings › Complaints (and Guests › Complaints), admins get a push ("Urgent complaint" for
  high urgency), it shows in Recent Activities, and the guest gets an email with a reference number.
- **PIN at check-in time:** every 5 minutes the script asks the server which guests' check-in time has arrived
  (the PIN goes out 5 to 10 minutes before check-in; `PIN_SEND_MINUTES_BEFORE`, default 5). The server creates a new PIN on the guest's lock(s), valid
  until their check-out time, and the script emails it **from your Gmail**. A guest checked in early with the Check In
  button gets a PIN that works right away. Each guest gets it once. If a PIN can't be created (no lock, lock offline), you get an email. Set `AUTO_SEND_PINS=false` to turn this off.
- **Check-out:** checking a guest out (in the app, **Check Out Early**, or automatically) **resets all PINs** on the
  guest's door(s): every temporary PIN on the lock is deleted, including old or manually made ones, so no earlier PIN
  keeps working. PINs of other guests still staying (e.g. a shared front door) are kept, and the lock's own master
  code is not touched. Set `RESET_PINS_ON_CHECKOUT=false` on Render to delete only the guest's own PIN. Guests still checked in 30 minutes after their booked check-out are checked out automatically (needs the
  server check from step 3: Apps Script or cron-job.org). Checked-out guest records are deleted after 3 years.
- **Automatic check-in:** reserved guests move to Checked In at their check-in time (needs the server check from
  step 3). The Check In button still works for early arrivals.
- **Offline locks (power or internet outage):**
  - **Warning:** if a guest who checks in within `OFFLINE_CHECKIN_WARN_HOURS` (default 3) has an offline lock, the
    owner gets one push notification and a Recent Activity ("Lock offline before check-in"). It needs the server check
    from step 3.
  - **Offline PIN:** if the lock is still offline when the PIN is due, the server asks Tuya for an **offline PIN**,
    which the lock checks by itself without internet, and the script emails that to the guest. The owner also gets an
    email.
  - Offline PINs are rounded to whole hours, differ per door, and **cannot be deleted early**. They stop at the
    booked check-out time.
  - It needs a lock that supports Tuya offline passwords. Test once with the lock's Wi-Fi switched off. Turn it off
    with `OFFLINE_PIN_FALLBACK=false` on Render.
  - **After updating to this version, paste the new `google-form/Code.gs` into your Apps Script project and save.**
    The old script cannot show offline PINs in the guest email.
- **Payment:** the guest form asks for the mode of payment (face to face cash, or GCash). GCash guests get an email
  with your QR code (Script property `GCASH_QR` = Drive share link of the image, plus optional `GCASH_NAME`,
  `GCASH_NUMBER`, `PAYMENT_INSTRUCTIONS`) and a pre-filled link to the **GCash Payment Proof** form. When they send
  their GCash reference number, the booking is marked **paid** in the app (you can still mark it unpaid).
  - **Receipt screenshots:** add a "File upload" question titled `Upload the proof of payment receipt` (any title works) to the payment form
    yourself (Apps Script cannot create upload questions). Set it to images only, 1 file, 10 MB. Guests must sign in
    to Google to upload.
  - The script copies each uploaded image (JPG, PNG, WEBP or GIF, up to 10 MB) to the server, and the owner sees it in
    the app under **Guests › guest › Payment**. Other files (PDF, HEIC) only get the Drive link.
  - **Paste the new `Code.gs`** for this to work.
- **Cancel Booking:** a reserved guest (not checked in yet) can be cancelled in the app. Any PIN already emailed is
  deleted from the lock, the guest moves to Past Guests, and the record is deleted after the retention period.
- Guests pick a check-in/check-out **date** (calendar) and a **time** from a 12-hour dropdown (12:00 AM to 11:30 PM,
  every 30 minutes), so AM/PM is always clear. Google's own time box was not used because it shows 24-hour time for
  some guests depending on their language setting. Running **setupForms** again upgrades an older form in place
  (same link).
- Gmail can send about 100 emails a day from a free account, which covers registrations, PINs and complaint replies for
  a small property.
- If the server rejects a response (for example check-out before check-in), you get an email with the reason. Every
  response also stays in each form's Responses tab.

To rebuild a form from scratch, delete `GUEST_FORM_ID` or `COMPLAINT_FORM_ID` in Script properties and run
**setupForms** again. If you used the old form script, you can delete that old form's trigger.

---

## Changing settings without editing code

| Where | How | What you can change |
|---|---|---|
| Render (backend) | Dashboard > Environment | Email sender, sign-in timings, PIN length/limits, battery alert levels, sync look-back, timeouts, Tuya region URL, offline PIN backup (`OFFLINE_PIN_FALLBACK`), offline warning lead time (`OFFLINE_CHECKIN_WARN_HOURS`). See `securtap-api/.env.example` for every name and default. |
| Expo app | `.env` file or `eas.json` "env" (names start with `EXPO_PUBLIC_`) | API URL, app name, refresh interval, request timeout, lock polling interval, PIN duration choices. See `securtap-app/.env.example`. |
| Google Forms | Apps Script > Project Settings > Script properties | API URL, secret, property ID and name, guest emails on/off, time zone, check-in/out times, retries. |

Restart the Render service after changing env vars, and restart Expo (`npx expo start -c`) after changing `.env`.
