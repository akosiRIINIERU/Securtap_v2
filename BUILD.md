# Building the SecurTap Android APK

SecurTap is distributed as an **Android APK only**: no Google Play, no App Store, no `.aab`. You share the APK
link or file and people install it directly.

The APK is built in the cloud with **EAS Build** (Expo's build service). You don't need Android Studio or Java.
The free Expo plan includes monthly builds, which is enough for this project. Both build profiles in `eas.json`
(`preview` and `production`) produce an APK.

Run every command from `securtap-app/`:

```bash
cd securtap-app
```

## 1. One-time setup

1. Create a free account at https://expo.dev/signup.
2. Log in with the EAS command line tool (no global install needed):
   ```bash
   npx eas-cli login
   ```
3. Link the app to your Expo account:
   ```bash
   npx eas-cli init
   ```
   This adds `extra.eas.projectId` to `app.json`. **Push notifications need it**; without it the app logs
   "Push notifications need an EAS project ID". Commit the change.

The server address is already set for builds in `eas.json` (`EXPO_PUBLIC_API_URL`), because `.env` is not
uploaded to EAS. If the Render URL ever changes, update it in both `.env` and `eas.json`.

## 2. Build the APK

```bash
npm run build:apk            # = npx eas-cli build -p android --profile preview
```

- **The first time**, EAS asks to generate an Android keystore (the app's signing key). Answer **Yes**. EAS stores it
  for you. Every later APK is signed with the same key, so new versions install over old ones without uninstalling.
  Don't delete it in expo.dev, or users would have to uninstall and reinstall.
- The build waits in Expo's free queue, then takes about 10 to 20 minutes. You get a link and a QR code (also under
  expo.dev > your project > Builds).
- Open the link on the phone, download the APK and install it. Allow "Install unknown apps" when Android asks, and
  tap "Install anyway" if Play Protect warns about an unknown developer. Send the same link (or the `.apk` file) to
  anyone who should use it.

This build is a real app: it doesn't need Expo Go or your computer. It talks to your Render server.

`npm run build:apk:release` does the same with the `production` profile, which also increases the internal build
number automatically. Use it for versions you hand out to users.

## 3. Push notifications on Android (Firebase, free)

Built apps (unlike Expo Go) need Firebase to receive notifications. Do this once:

1. https://console.firebase.google.com > **Add project** > name it `SecurTap` (Google Analytics is not needed).
2. In the project: **Add app > Android**. Package name: `com.J2KMR.Securtap` (exactly as in `app.json`).
   Download **google-services.json** and put it in `securtap-app/` (it is git-ignored).
3. Give the file to EAS (once):
   ```bash
   npx eas-cli env:create --name GOOGLE_SERVICES_JSON --type file --value ./google-services.json --environment preview --environment production --visibility secret
   ```
   `app.config.js` picks it up automatically.
4. Let Expo send through Firebase: Firebase console > ⚙ **Project settings > Service accounts >
   Generate new private key** (downloads a JSON file; keep it private, never commit it). Then:
   ```bash
   npx eas-cli credentials -p android
   ```
   Choose the build profile you use (preview or production) > **Google Service Account** > **Manage your Google Service Account Key for
   Push Notifications (FCM V1)** > **Set up** > pick the JSON file.
5. Build again (step 2). Open the app, sign in and allow notifications.

## 4. Google Play / iPhone (not used)

SecurTap is not published in any store. If that ever changes: set `"buildType": "app-bundle"` under
`build.production.android` in `eas.json` for Google Play (which needs a USD 25 developer account and a 14-day closed
test), or use `npx eas-cli build -p ios` with an Apple Developer account (USD 99/year) for iPhone.

## 5. Before real guests use it: server checklist

| Item | Why |
|---|---|
| **Upgrade the Render Postgres database** from Free to a paid plan | The free database **expires after 30 days** and is deleted after a 14-day grace period: all guests, locks and settings would be lost. |
| Keep the cron-job.org job running (every minute) | Keeps the free Render server awake and runs automatic check-in/out, alerts and guest data cleanup. |
| Check the Tuya Cloud project's **IoT Core** service expiry | Tuya's free trial must be extended (free) when it runs out, or the locks stop responding. |
| Brevo: sender verified, IP blocking off | Sign-up and password-reset codes are sent through Brevo. |
| Apps Script: run **checkSetup**, all lines OK | Forms, PIN emails and GCash emails depend on it. |

## 6. Releasing an update

- **App changes** (screens, features): increase `"version"` in `app.json` (for example `1.0.1`), run
  `npm run build:apk:release`, and send users the new link. They install it over the old app (tap "Update").
  Their data stays, because it lives on the server.
- **Server changes**: push to GitHub; Render redeploys. No new app build is needed.
- **Form or email changes**: paste the new `google-form/Code.gs` in Apps Script and run setupForms.
- A new native package (like the date/time picker) always needs a new build; JavaScript-only changes
  could later use `eas update`, but a rebuild is the simplest.
