# Building and publishing the SecurTap app

The app is built in the cloud with **EAS Build** (Expo's build service). You do not need Android Studio.
The free Expo plan includes monthly builds, which is enough for this project.

Run every command from `securtap-app/`:

```bash
cd securtap-app
```

## 1. One-time setup

1. Create a free account at https://expo.dev/signup.
2. Install the EAS command line tool and log in:
   ```bash
   npm install -g eas-cli
   eas login
   ```
3. Link the app to your Expo account:
   ```bash
   eas init
   ```
   This adds `extra.eas.projectId` to `app.json`. **Push notifications need it**; without it the app logs
   "Push notifications need an EAS project ID". Commit the change.

The server address is already set for builds in `eas.json` (`EXPO_PUBLIC_API_URL`), because `.env` is not
uploaded to EAS. If the Render URL ever changes, update it in both `.env` and `eas.json`.

## 2. Test build (APK you can install and share)

```bash
eas build -p android --profile preview
```

About 10 to 20 minutes later you get a link and a QR code. Open it on the phone, download the APK and
install it (allow "Install unknown apps" when Android asks). Send the same link to anyone who should test.

This build is a real app: it does not need Expo Go or your computer. It talks to your Render server.

## 3. Push notifications on Android (Firebase, free)

Built apps (unlike Expo Go) need Firebase to receive notifications. Do this once:

1. https://console.firebase.google.com > **Add project** > name it `SecurTap` (Google Analytics is not needed).
2. In the project: **Add app > Android**. Package name: `com.J2KMR.Securtap` (exactly as in `app.json`).
   Download **google-services.json** and put it in `securtap-app/` (it is git-ignored).
3. Give the file to EAS (once):
   ```bash
   eas env:create --name GOOGLE_SERVICES_JSON --type file --value ./google-services.json --environment preview --environment production --visibility secret
   ```
   `app.config.js` picks it up automatically.
4. Let Expo send through Firebase: Firebase console > ⚙ **Project settings > Service accounts >
   Generate new private key** (downloads a JSON file; keep it private, never commit it). Then:
   ```bash
   eas credentials -p android
   ```
   Choose the production build profile > **Google Service Account** > **Manage your Google Service Account Key for
   Push Notifications (FCM V1)** > **Set up** > pick the JSON file.
5. Build again (step 2). Open the app, sign in and allow notifications.

## 4. Publish on Google Play

1. Create a Google Play developer account at https://play.google.com/console (one-time USD 25 fee, takes a
   few days for ID verification).
2. Build the Play Store version (an `.aab`; the version number goes up automatically):
   ```bash
   eas build -p android --profile production
   ```
3. In Play Console: **Create app** > name SecurTap, App, Free. Then fill in the required pages:
   - **Privacy policy URL**: required, because the app stores guest names, emails, phone numbers and
     payment details. A simple page (for example a public Google Doc or Google Site) is enough.
   - **Data safety**: declare personal info (name, email, phone, address), financial info (payment status and
     reference numbers), collected for app functionality, encrypted in transit, deletable on request.
   - **Content rating**, **Target audience** (18+), **App access**: give a test login for the reviewer
     (create an account in the app for them).
4. Upload the first `.aab` by hand: **Testing > Closed testing** (or Internal testing) > Create release.
   New personal developer accounts must run a **closed test with at least 12 testers for 14 days** before they
   can apply for production.
5. After that, later versions can be sent from the command line:
   ```bash
   eas build -p android --profile production
   eas submit -p android --latest
   ```
   (`eas submit` asks for a Google Play service account key the first time; EAS shows how to create it.)

## 5. iPhone (optional)

Needs an Apple Developer account (USD 99 per year).

```bash
eas build -p ios --profile production
eas submit -p ios --latest
```

EAS creates the certificates and the push key for you when asked; no Firebase is needed for iPhone.
Test through TestFlight before release.

## 6. Before real guests use it: server checklist

| Item | Why |
|---|---|
| **Upgrade the Render Postgres database** from Free to a paid plan | The free database **expires after 30 days** and is deleted after a 14-day grace period: all guests, locks and settings would be lost. |
| Keep the cron-job.org job running (every minute) | Keeps the free Render server awake and runs automatic check-in/out, alerts and guest data cleanup. |
| Check the Tuya Cloud project's **IoT Core** service expiry | Tuya's free trial must be extended (free) when it runs out, or the locks stop responding. |
| Brevo: sender verified, IP blocking off | Sign-up and password-reset codes are sent through Brevo. |
| Apps Script: run **checkSetup**, all lines OK | Forms, PIN emails and GCash emails depend on it. |

## 7. Releasing an update

- **App changes** (screens, features): build again (step 2 or 4). Increase `"version"` in `app.json`
  (for example `1.0.1`) for releases that users see; the internal build number increases automatically.
- **Server changes**: push to GitHub; Render redeploys. No new app build is needed.
- **Form or email changes**: paste the new `google-form/Code.gs` in Apps Script and run setupForms.
- A new native package (like the date/time picker) always needs a new build; JavaScript-only changes
  could later use `eas update`, but a rebuild is the simplest.
