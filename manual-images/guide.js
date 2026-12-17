// SecurTap User Manual (with pictures): the steps, their screenshots and the red circles / arrows.
//
// Build the PDF:   cd securtap-app && npm run manual:pdf
//    -> docs/SecurTap_User_Manual.pdf (and .html)
// Part 1 is the picture steps below. Part 2 is the full text manual (USER_MANUAL.txt).
// The app's own User Manual stays text only.
//
// If a circle or arrow is not on the right button, change its numbers here and build again.
// Tip: `npm run manual:pdf -- --grid` draws a 10% grid over every screenshot.
//
// SCREENSHOT MARKS (numbers are percent of the screenshot: 0 = left/top, 100 = right/bottom)
//   { circle: [x, y], r: 8, label: 'Tap here', at: 'below' }
//       r  = radius, percent of the screenshot width (default 8)
//       at = where the label goes: 'below' (default), 'above', 'left', 'right'
//   { arrow: [fromX, fromY, toX, toY], label: 'Your Wi-Fi' }
//       the arrow points at (toX, toY); the label sits at its tail
//
// KEYPAD STEPS draw a lock keypad (1-9, * bottom left, 0, # bottom right, fingerprint reader):
//   keypad: { display: '* #', marks: [{ key: '*', label: '1. Press *', at: 'below' }] }
//       key = '0'-'9', '*', '#', 'finger' (fingerprint reader) or 'pad' (the whole keypad, for NFC cards)

const S = 'Smart Life';

module.exports = {
  title: 'SecurTap User Manual',
  subtitle: 'Step by step, with pictures',
  chapters: [
    {
      title: 'Install the app',
      intro: 'Do this once on each phone. You need the SecurTap download link (APK) from your administrator.',
      steps: [
        { text: 'Open the SecurTap download link on your Android phone and download the file. When it is done, tap the file "SecurTap.apk" (or open it from your notifications).' },
        { text: 'Does Android say it is not allowed to install apps from this source? Tap Settings, turn ON "Allow from this source", then press Back.' },
        {
          text: 'Google Play Protect may ask to scan the app. Tap Scan app, or Install without scanning. Both are fine.',
          image: 'install-1-play-protect',
          marks: [{ circle: [50, 59], r: 18, label: 'Tap here', at: 'above' }],
        },
        {
          text: 'When it says "App installed", tap Open.',
          image: 'install-2-installed',
          marks: [{ circle: [83, 56], r: 8, label: 'Tap Open', at: 'below' }],
        },
        {
          text: 'SecurTap asks to send you notifications. Tap Allow, so you get door alerts.',
          image: 'install-3-notifications',
          marks: [
            { circle: [50, 52], r: 10 },
            { arrow: [50, 33, 50, 47.5], label: 'Tap Allow' },
          ],
        },
      ],
    },
    {
      title: 'Connect your phone to the internet',
      intro: 'SecurTap needs internet on your phone. Wi-Fi or mobile data both work. Your phone does NOT need to be on the same Wi-Fi as the lock.',
      steps: [
        { text: 'Open your phone\'s Settings and tap Wi-Fi (or Connections > Wi-Fi).' },
        { text: 'Turn Wi-Fi ON. Tap your Wi-Fi name, type the password and tap Connect.' },
        { text: 'It is connected when your Wi-Fi name says "Connected". No Wi-Fi? Turn on Mobile data instead.' },
        { text: 'To connect a LOCK to Wi-Fi, see the next two chapters. Use the property\'s 2.4 GHz Wi-Fi for the lock.' },
      ],
    },
    {
      title: 'Set up a new lock on its keypad',
      intro: 'Do this FIRST on a new lock, before connecting it to Wi-Fi. It creates the lock\'s admin (you).',
      steps: [
        {
          text: 'Touch the keypad to wake the lock. Press * then #.',
          keypad: {
            display: '* #',
            marks: [
              { key: '*', label: '1. Press *', at: 'below' },
              { key: '#', label: '2. Press #', at: 'below' },
            ],
          },
        },
        {
          text: 'Type the factory admin code 1 2 3 4 5 6, then press #. The admin menu opens.',
          keypad: {
            display: '123456 #',
            marks: [
              { key: '1', r: 9 }, { key: '2', r: 9 }, { key: '3', r: 9 },
              { key: '4', r: 9 }, { key: '5', r: 9 }, { key: '6', r: 9 },
              { key: '#', label: 'Then #', at: 'below' },
            ],
          },
        },
        {
          text: 'Press 1 (admin settings). Then press 1 again (add admin).',
          keypad: {
            display: '1  1',
            marks: [{ key: '1', label: 'Press 1 two times', at: 'above' }],
          },
        },
        {
          text: 'Make your admin: type a new PIN and press #, OR put your finger on the reader, OR tap your NFC card on the keypad. Keep it private.',
          keypad: {
            display: 'NEW ADMIN',
            marks: [
              { key: '#', label: 'New PIN, then #', at: 'below' },
              { key: 'pad', label: 'Or tap your NFC card here', at: 'above' },
              { key: 'finger', label: 'Or your finger', at: 'below' },
            ],
          },
        },
        {
          text: 'When it is saved, press * two times to go back to the menu.',
          keypad: {
            display: '* *',
            marks: [{ key: '*', label: 'Press * two times', at: 'below' }],
          },
        },
        {
          text: 'Press 3 (network configuration). The lock is now ready to connect. Open the Smart Life (Tuya) app: next chapter.',
          keypad: {
            display: '3',
            marks: [{ key: '3', label: 'Press 3: Network', at: 'above' }],
          },
        },
        { text: 'Later, the code 123456 no longer works. Open the menu with * then #, then your admin PIN (and #), finger or card.' },
      ],
    },
    {
      title: 'Connect the lock to Wi-Fi (Smart Life)',
      intro: `Done ONCE per lock by the owner or installer, at the property. Turn on the phone's Bluetooth, Wi-Fi and Location, and connect the phone to the property's 2.4 GHz Wi-Fi. Guests and staff never need ${S}.`,
      steps: [
        {
          text: `Open the ${S} (Tuya) app.`,
          image: 'smartlife-1-open-app',
          marks: [{ circle: [12.5, 40], r: 7, label: `Open ${S} / Tuya`, at: 'right' }],
        },
        {
          text: 'Tap Add Device.',
          image: 'smartlife-2-home',
          marks: [{ circle: [47, 55], r: 13, label: 'Tap Add Device', at: 'below' }],
        },
        {
          text: 'Or: tap + at the top right, then Add Device.',
          image: 'smartlife-3-plus-menu',
          marks: [
            { circle: [93, 6.4], r: 6, label: '1. Tap +', at: 'left' },
            { circle: [76, 12.5], r: 9, label: '2. Add Device', at: 'left' },
          ],
        },
        {
          text: 'The app looks for the lock (it must be in network mode: keypad, then 3). When your lock shows at the top, tap it.',
          image: 'smartlife-4-found',
          marks: [{ circle: [14.4, 22], r: 9, label: 'Your lock: tap it', at: 'right' }],
        },
        {
          text: 'Not found? Under Add Manually, tap your lock type (here: Smart lock MINI).',
          image: 'smartlife-5-add-manually',
          marks: [{ circle: [36, 76.5], r: 10, label: 'Tap your lock type', at: 'above' }],
        },
        {
          text: 'Choose the 2.4 GHz Wi-Fi (not 5 GHz). Type its name and password. Tap Confirm.',
          image: 'smartlife-6-wifi',
          marks: [
            { circle: [30, 52.6], r: 8, label: '1. Wi-Fi name (2.4 GHz)', at: 'right' },
            { circle: [30, 60.5], r: 8, label: '2. Password', at: 'right' },
            { circle: [50, 70], r: 10, label: '3. Tap Confirm', at: 'below' },
          ],
        },
        {
          text: 'Wait. Keep the phone close to the lock.',
          image: 'smartlife-7-connecting',
        },
        {
          text: '"Device Added Successfully". Tap Device Name to give it a clear name (for example "Front door"). Tap Done.',
          image: 'smartlife-8-added',
          marks: [
            { circle: [80, 41], r: 8, label: 'Rename it', at: 'left' },
            { circle: [50, 67], r: 10, label: 'Tap Done', at: 'below' },
          ],
        },
        {
          text: `The lock is now in ${S}. Router changed later? Give the new router EXACTLY the same Wi-Fi name and password: the lock reconnects by itself.`,
          image: 'smartlife-9-home-lock',
          marks: [{ circle: [24, 34], r: 12, label: 'Your lock', at: 'right' }],
        },
      ],
    },
    {
      title: 'Find the lock\'s Device ID',
      intro: 'SecurTap needs this code to reach the lock.',
      steps: [
        {
          text: `In ${S}, open the lock. Tap the pencil at the top right.`,
          image: 'deviceid-1-lock-page',
          marks: [{ circle: [95, 7], r: 6, label: 'Tap the pencil', at: 'below' }],
        },
        {
          text: 'Tap Device Information.',
          image: 'deviceid-2-settings',
          marks: [{ circle: [21, 25], r: 13, label: 'Tap here', at: 'below' }],
        },
        {
          text: 'The Virtual ID is the Device ID. Tap Copy.',
          image: 'deviceid-3-virtual-id',
          marks: [
            { circle: [87, 15], r: 7, label: 'Tap Copy', at: 'below' },
            { arrow: [40, 30, 55, 17], label: 'This is the Device ID' },
          ],
        },
      ],
    },
    {
      title: 'Create an account and sign in',
      intro: 'An admin must invite your email first (Settings > Admin accounts). The very first account needs no invitation.',
      steps: [
        {
          text: 'New? Tap Sign Up.',
          image: 'account-2-login',
          marks: [{ circle: [66, 84.6], r: 8, label: 'Tap Sign Up', at: 'below' }],
        },
        {
          text: 'Type your full name, email and a password (at least 8 characters) two times. Tap Create Account.',
          image: 'account-1-signup',
          marks: [
            { arrow: [50, 40, 50, 45.5], label: '1. Fill in all boxes' },
            { circle: [50, 83], r: 12, label: '2. Tap Create Account', at: 'below' },
          ],
        },
        { text: 'Open your email. Type the 6-digit code in the app and tap Verify Account. Not there? Check Spam, or wait a minute and tap Resend.' },
        {
          text: 'Next time: type your email and password and tap Log In. Forgot it? Tap Forgot password?',
          image: 'account-2-login',
          marks: [
            { arrow: [50, 46, 50, 52.5], label: '1. Email and password' },
            { circle: [50, 75.5], r: 11, label: '2. Tap Log In', at: 'below' },
          ],
        },
      ],
    },
    {
      title: 'The main screens',
      intro: 'The bar at the bottom has five tabs. Tap one to go there.',
      steps: [
        {
          text: 'HOME shows your properties, your locks (online, battery) and the latest door events.',
          image: 'screens-1-dashboard',
          marks: [
            { circle: [86, 61.5], r: 9, label: 'Lock & battery', at: 'above' },
            { circle: [22, 72], r: 9, label: 'Latest door events', at: 'right' },
            { arrow: [10, 86, 10, 94.5], label: 'Home' },
            { arrow: [30, 90.5, 30, 94.5], label: 'Properties' },
            { arrow: [50, 86, 50, 94.5], label: 'Guests' },
            { arrow: [70, 90.5, 70, 94.5], label: 'Lock' },
            { arrow: [90, 86, 90, 94.5], label: 'Settings' },
          ],
        },
        {
          text: 'On Home, tap View all to see every event: unlocks, wrong tries, check-ins and more.',
          image: 'screens-2-activities',
        },
      ],
    },
    {
      title: 'Add a property and its rooms',
      steps: [
        {
          text: 'Tap the PROPERTIES tab, then Add Property. Type the name and address and save. Tap a property to open it.',
          image: 'property-1-list',
          marks: [
            { circle: [50, 16.4], r: 12, label: 'Tap Add Property', at: 'right' },
            { circle: [90, 27], r: 6, label: 'Open', at: 'below' },
          ],
        },
        {
          text: 'Optional: add a room or unit (like "Room 101"). Tap Save Changes.',
          image: 'property-2-edit',
          marks: [
            { circle: [50, 66.5], r: 10, label: 'Add a room', at: 'above' },
            { circle: [50, 77.5], r: 10, label: 'Tap Save Changes', at: 'right' },
          ],
        },
      ],
    },
    {
      title: 'Add the lock to SecurTap',
      intro: 'First connect the lock to Wi-Fi and copy its Device ID (the chapters before).',
      steps: [
        {
          text: 'Tap the LOCK tab, then Connect Tuya Smart Lock.',
          image: 'lock-1-list',
          marks: [{ circle: [50, 16.6], r: 12, label: 'Tap here', at: 'right' }],
        },
        {
          text: 'Type a name for the door, paste the Device ID, choose the property. Tap Save and Connect.',
          image: 'lock-2-connect',
          marks: [
            { circle: [12, 33], r: 6, label: '1. Door name', at: 'right' },
            { circle: [12, 42.5], r: 6, label: '2. Paste Device ID', at: 'right' },
            { circle: [17, 51], r: 7, label: '3. Property', at: 'right' },
            { circle: [50, 58], r: 9, label: '4. Save and Connect', at: 'below' },
          ],
        },
        {
          text: 'Tap the lock to see it. Green "Device online" means it works. You also see Locked / Unlocked and the battery.',
          image: 'lock-3-details',
          marks: [
            { circle: [12, 22], r: 6, label: 'Online', at: 'right' },
            { circle: [19, 35], r: 8, label: 'Door', at: 'below' },
            { circle: [50, 35], r: 8, label: 'Battery', at: 'below' },
            { circle: [80, 35], r: 8, label: 'Check now', at: 'below' },
          ],
        },
        {
          text: 'A red banner means the lock is offline. Touch the keypad to wake it, and check the batteries and the Wi-Fi. PINs already on the lock still work.',
          image: 'lock-4-offline',
          marks: [{ circle: [50, 22], r: 14, label: 'Offline warning', at: 'below' }],
        },
      ],
    },
    {
      title: 'Door PINs',
      intro: 'Guests get their PIN by email automatically. Use this for cleaners, staff or a new PIN.',
      steps: [
        {
          text: 'Open the lock (LOCK tab > Manage PINs). Type who the PIN is for. Tap Generate PIN and send to lock. Tap Share to send it.',
          image: 'lock-3-details',
          marks: [
            { circle: [20, 76], r: 7, label: '1. Who is it for?', at: 'right' },
            { circle: [20, 83], r: 7, label: '2. Generate PIN', at: 'right' },
          ],
        },
        {
          text: 'Lock with no internet? Settings > Offline PINs. Choose the door and how long, then tap Create offline PIN.',
          image: 'pins-1-offline-pins',
          marks: [
            { circle: [19, 40], r: 7, label: '1. Door', at: 'right' },
            { circle: [65, 48], r: 7, label: '2. How long', at: 'right' },
            { circle: [50, 73], r: 10, label: '3. Create offline PIN', at: 'below' },
          ],
        },
      ],
    },
    {
      title: 'Guests',
      steps: [
        {
          text: 'Tap the GUESTS tab, then + (or Register Guest).',
          image: 'guests-1-list',
          marks: [
            { circle: [90, 9], r: 6, label: 'Tap +', at: 'below' },
            { circle: [50, 72], r: 11, label: 'Or here', at: 'below' },
          ],
        },
        {
          text: 'Type the guest\'s name, email and phone. Choose the property, room, check-in and check-out. Scroll down and tap Register.',
          image: 'guests-2-register',
          marks: [
            { circle: [12, 20.5], r: 6, label: '1. Name', at: 'right' },
            { circle: [12, 63.75], r: 6, label: '2. Property and room', at: 'right' },
            { circle: [12, 81.4], r: 6, label: '3. Check-in and check-out', at: 'right' },
          ],
        },
        {
          text: 'Tap a guest to see the booking. You can call, text or email them. Old guests are under Past Guests.',
          image: 'guests-3-details',
          marks: [
            { circle: [75, 20], r: 9, label: 'Past Guests', at: 'below' },
            { circle: [50, 83], r: 14, label: 'Call, text or email', at: 'above' },
          ],
        },
      ],
    },
    {
      title: 'Alerts on your phone',
      steps: [
        { text: 'SecurTap tells you when a door is opened, forced, low on battery, offline, or a guest registers. Tap the alert to open the app.' },
        { text: 'Wrong PIN, fingerprint or card: you get ONE alert after 5 wrong tries in a row (the lock then locks for a while). One mistake does not send an alert.' },
        {
          text: 'Turn alerts on or off for this phone: SETTINGS > Push notifications.',
          image: 'settings-7-bottom',
          marks: [{ circle: [88, 27], r: 6, label: 'Alerts on / off', at: 'below' }],
        },
      ],
    },
    {
      title: 'Entry Logs',
      steps: [
        {
          text: 'SETTINGS > Entry Logs lists every door event. Green = unlocked, red = wrong try, orange = alert. Tap a card to show only that kind.',
          image: 'logs-1-entry-logs',
          marks: [
            { circle: [50, 20.6], r: 12, label: 'Tap to filter', at: 'below' },
            { circle: [83, 8.5], r: 9, label: 'Delete (owners)', at: 'below' },
          ],
        },
      ],
    },
    {
      title: 'Settings',
      steps: [
        {
          text: 'Tap the SETTINGS tab. Tap your name to change it. Entry Logs and Admin accounts (invite staff) are here.',
          image: 'settings-1-top',
          marks: [
            { circle: [88, 18], r: 6, label: 'Your name', at: 'below' },
            { circle: [88, 31], r: 6, label: 'Entry Logs', at: 'below' },
            { circle: [88, 43], r: 6, label: 'Invite staff', at: 'below' },
          ],
        },
        {
          text: 'Change your name and tap Save.',
          image: 'settings-2-profile',
          marks: [
            { circle: [20, 83], r: 9, label: 'Your name', at: 'right' },
            { circle: [50, 94], r: 8, label: 'Tap Save', at: 'right' },
          ],
        },
        {
          text: 'App lock: turn it on to open SecurTap with your fingerprint or face. Tap OK.',
          image: 'settings-3-app-lock',
          marks: [{ circle: [83, 56], r: 7, label: 'Tap OK', at: 'below' }],
        },
        {
          text: 'Change password: type your current password, then the new one two times. Tap Update password.',
          image: 'settings-4-change-password',
          marks: [
            { circle: [12, 67.5], r: 5, label: '1. Current password', at: 'right' },
            { circle: [12, 76.75], r: 5, label: '2. New password', at: 'right' },
            { circle: [12, 86], r: 5, label: '3. Type it again', at: 'right' },
            { circle: [50, 93.75], r: 9, label: '4. Update', at: 'right' },
          ],
        },
        {
          text: 'Forgot your password but still signed in? Reset password sends a 6-digit code to your email. Tap Send code.',
          image: 'settings-5-reset-password',
          marks: [{ circle: [50, 93.75], r: 9, label: 'Tap Send code', at: 'right' }],
        },
        {
          text: 'Data retention (owners): how long old guest records are kept. 3 years is recommended.',
          image: 'settings-6-data-retention',
          marks: [{ circle: [16, 86], r: 10, label: 'Recommended', at: 'right' }],
        },
        {
          text: 'At the bottom: theme (Light / Dark), About Us, this User Manual and Log Out.',
          image: 'settings-7-bottom',
          marks: [
            { circle: [88, 69.4], r: 6, label: 'User Manual', at: 'above' },
            { circle: [53, 78.6], r: 9, label: 'Log Out', at: 'below' },
          ],
        },
      ],
    },
  ],
};
