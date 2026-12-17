// SecurTap picture guide: the steps, their screenshots and the red circles / arrows.
//
// 1. Put the screenshots in this folder (manual-images/), named as in `image` below
//    (.png, .jpg or .webp). Full-screen phone screenshots, not cropped.
// 2. Build:   cd securtap-app && npm run manual:pictures
//    -> docs/SecurTap_Picture_Guide.pdf  (and .html)
//    -> the Picture guide in the app (Settings > User Manual)
// 3. Open the PDF. If a circle or arrow is not on the right button, change its numbers
//    here and build again. Tip: `npm run manual:pictures -- --grid` draws a 10% grid
//    over every screenshot so you can read the numbers off it.
//
// A step without a screenshot yet still shows its text (the PDF shows a grey box).
//
// MARKS (all numbers are percent of the screenshot: 0 = left/top, 100 = right/bottom)
//   { circle: [x, y], r: 8, label: 'Tap here', at: 'below' }
//       r  = radius, percent of the screenshot width (default 8)
//       at = where the label goes: 'below' (default), 'above', 'left', 'right'
//   { arrow: [fromX, fromY, toX, toY], label: 'Your Wi-Fi' }
//       the arrow points at (toX, toY); the label sits at its tail (fromX, fromY)

module.exports = {
  title: 'SecurTap Picture Guide',
  subtitle: 'Step by step, with pictures',
  chapters: [
    {
      title: 'Install the app',
      icon: 'download-outline',
      intro: 'Do this once on each phone. You need the SecurTap download link from your administrator.',
      steps: [
        {
          text: 'Open the SecurTap download link on your phone. Tap Download.',
          image: '01-install-link',
          marks: [{ circle: [50, 60], r: 14, label: 'Tap Download' }],
        },
        {
          text: 'When the download is done, tap the file "SecurTap.apk" (or open it from your notifications).',
        },
        {
          text: 'Does your phone say it is not allowed to install apps from this source? Tap Settings.',
          image: '02-install-blocked',
          marks: [{ circle: [74, 62], r: 10, label: 'Tap Settings' }],
        },
        {
          text: 'Turn ON "Allow from this source". Then press Back.',
          image: '03-install-allow',
          marks: [
            { circle: [86, 24], r: 8, label: 'Turn this ON', at: 'below' },
            { arrow: [30, 14, 8, 5], label: 'Then Back' },
          ],
        },
        {
          text: 'Tap Install and wait a few seconds.',
          image: '04-install-button',
          marks: [{ circle: [78, 92], r: 10, label: 'Tap Install', at: 'above' }],
        },
        {
          text: 'A Play Protect warning? This is normal for apps from a link. Tap More details, then Install anyway.',
          image: '05-play-protect',
          marks: [
            { circle: [50, 56], r: 11, label: '1. More details', at: 'left' },
            { circle: [50, 70], r: 11, label: '2. Install anyway', at: 'left' },
          ],
        },
        {
          text: 'Tap Open. When SecurTap asks to send you notifications, tap Allow. You need them for door alerts.',
        },
      ],
    },
    {
      title: 'Connect your phone to Wi-Fi',
      icon: 'wifi-outline',
      intro: 'SecurTap needs internet. Wi-Fi or mobile data both work, and your phone does not need to be on the same Wi-Fi as the lock.',
      steps: [
        {
          text: 'Open your phone Settings and tap Wi-Fi. Turn Wi-Fi ON, then tap your Wi-Fi name.',
          image: '06-wifi-settings',
          marks: [
            { circle: [86, 18], r: 8, label: 'Turn ON' },
            { arrow: [55, 48, 40, 34], label: 'Tap your Wi-Fi' },
          ],
        },
        {
          text: 'Type the Wi-Fi password and tap Connect.',
          image: '07-wifi-password',
          marks: [
            { circle: [50, 42], r: 12, label: 'Type the password', at: 'above' },
            { circle: [80, 56], r: 9, label: 'Tap Connect' },
          ],
        },
        {
          text: 'Done when the Wi-Fi name says "Connected". No Wi-Fi? Turn on mobile data instead.',
        },
      ],
    },
    {
      title: 'Connect a lock to Wi-Fi (Smart Life)',
      icon: 'construct-outline',
      intro: 'Done ONCE per lock by the owner or installer, at the property. Use the property\'s 2.4 GHz Wi-Fi. Guests and staff never need Smart Life.',
      steps: [
        {
          text: 'On the phone, turn on Bluetooth, Wi-Fi and Location. Connect the phone to the property\'s 2.4 GHz Wi-Fi.',
        },
        {
          text: 'Open the Smart Life app. Tap + at the top right, then Add Device.',
          image: '08-smartlife-add',
          marks: [{ circle: [92, 7], r: 7, label: 'Tap +' }],
        },
        {
          text: 'If the lock is not found by itself, choose your lock type: Security, then Lock (Wi-Fi).',
          image: '09-smartlife-lock',
          marks: [
            { circle: [12, 40], r: 9, label: '1. Security', at: 'right' },
            { arrow: [70, 45, 60, 32], label: '2. Lock (Wi-Fi)' },
          ],
        },
        {
          text: 'Wake the lock by touching its keypad. Put it in pairing mode as its own manual says.',
        },
        {
          text: 'Enter the Wi-Fi name and password. It must be 2.4 GHz, not 5 GHz. Tap Next.',
          image: '10-smartlife-wifi',
          marks: [
            { circle: [50, 36], r: 12, label: 'Wi-Fi name (2.4 GHz)', at: 'above' },
            { circle: [50, 47], r: 12, label: 'Password' },
            { circle: [50, 88], r: 12, label: 'Tap Next', at: 'above' },
          ],
        },
        {
          text: 'Wait for "Added successfully". Give the lock a clear name, like "Front door". Tap Done.',
          image: '11-smartlife-done',
          marks: [
            { circle: [50, 38], r: 14, label: 'Added!' },
            { circle: [50, 90], r: 10, label: 'Tap Done', at: 'above' },
          ],
        },
        {
          text: 'New router? Give it EXACTLY the same Wi-Fi name and password. The locks reconnect by themselves.',
        },
      ],
    },
    {
      title: 'Create an account and sign in',
      icon: 'person-add-outline',
      intro: 'An admin must invite your email first (Settings > Team). The very first account needs no invitation.',
      steps: [
        {
          text: 'Tap Sign Up. Type your full name, email and a password (at least 8 characters) twice. Tap Create Account.',
          image: '12-signup',
          marks: [
            { circle: [50, 45], r: 16, label: 'Fill in your details', at: 'above' },
            { circle: [50, 78], r: 12, label: 'Tap Create Account' },
          ],
        },
        {
          text: 'Open your email. Type the 6-digit code in the app and tap Verify Account. Not there? Check Spam.',
        },
        {
          text: 'Next time: type your email and password and tap Log In.',
          image: '13-login',
          marks: [
            { circle: [50, 46], r: 16, label: 'Email and password', at: 'above' },
            { circle: [50, 66], r: 11, label: 'Tap Log In' },
            { arrow: [30, 58, 70, 56], label: 'Forgot it? Tap here' },
          ],
        },
      ],
    },
    {
      title: 'The main screens',
      icon: 'apps-outline',
      intro: 'The bar at the bottom has five tabs. Tap one to go there.',
      steps: [
        {
          text: 'Home shows your properties, locks, batteries and the latest door events. The tabs are at the bottom.',
          image: '14-dashboard',
          marks: [
            { circle: [50, 55], r: 16, label: 'Latest door events', at: 'above' },
            { arrow: [10, 80, 10, 95], label: 'Home' },
            { arrow: [30, 86, 30, 95], label: 'Properties' },
            { arrow: [50, 80, 50, 95], label: 'Guests' },
            { arrow: [70, 86, 70, 95], label: 'Lock' },
            { arrow: [90, 80, 90, 95], label: 'Settings' },
          ],
        },
      ],
    },
    {
      title: 'Add a property and its rooms',
      icon: 'business-outline',
      steps: [
        {
          text: 'Tap the Properties tab, then Add Property. Type the name and address. Tap Save.',
          image: '15-add-property',
          marks: [
            { circle: [50, 20], r: 13, label: 'Tap Add Property' },
            { arrow: [30, 88, 30, 95], label: 'Properties tab' },
          ],
        },
        {
          text: 'Optional: add rooms or units (like "Room 101") with Add Unit / Room Number.',
          image: '16-add-unit',
          marks: [{ circle: [50, 60], r: 13, label: 'Add Unit / Room Number' }],
        },
      ],
    },
    {
      title: 'Add a lock',
      icon: 'lock-closed-outline',
      intro: 'First connect the lock to Wi-Fi in Smart Life (see that chapter) and copy its Device ID.',
      steps: [
        {
          text: 'Tap the Lock tab, then Add Lock. Type a name, choose the property and room, and paste the Device ID. Tap Save and Connect.',
          image: '17-add-lock',
          marks: [
            { circle: [50, 18], r: 12, label: 'Tap Add Lock' },
            { circle: [50, 60], r: 16, label: 'Name, property, Device ID', at: 'above' },
            { arrow: [70, 88, 70, 95], label: 'Lock tab' },
          ],
        },
        {
          text: 'The lock shows Online or Offline, Locked or Unlocked, and its battery. Offline? Touch the keypad to wake it.',
          image: '18-lock-details',
          marks: [
            { circle: [30, 30], r: 12, label: 'Online?' },
            { circle: [75, 30], r: 12, label: 'Battery' },
            { circle: [50, 62], r: 12, label: 'Manage PINs', at: 'above' },
          ],
        },
      ],
    },
    {
      title: 'Door PINs',
      icon: 'keypad-outline',
      intro: 'Guests get their PIN by email by themselves. Use this for cleaners, staff or a new PIN.',
      steps: [
        {
          text: 'Tap the lock, then Manage PINs. Type who it is for. Tap Generate PIN and send to lock.',
          image: '19-create-pin',
          marks: [
            { circle: [50, 35], r: 14, label: 'Who is it for?', at: 'above' },
            { circle: [50, 50], r: 13, label: 'Generate PIN' },
          ],
        },
        {
          text: 'Tap Share to send the PIN by SMS, Messenger or email.',
          image: '20-share-pin',
          marks: [{ circle: [80, 40], r: 9, label: 'Tap Share' }],
        },
      ],
    },
    {
      title: 'Guests',
      icon: 'people-outline',
      steps: [
        {
          text: 'Tap the Guests tab, then the + button. Type the guest\'s name, phone, email, property, check-in and check-out. Tap Register.',
          image: '21-add-guest',
          marks: [
            { circle: [87, 85], r: 9, label: 'Tap +', at: 'above' },
            { arrow: [50, 88, 50, 95], label: 'Guests tab' },
          ],
        },
        {
          text: 'Tap a guest to see details, check them in, change times or cancel the booking.',
          image: '22-guest-list',
          marks: [{ circle: [50, 35], r: 16, label: 'Tap a guest' }],
        },
      ],
    },
    {
      title: 'Alerts on your phone',
      icon: 'notifications-outline',
      steps: [
        {
          text: 'SecurTap tells you when a door is opened, forced, low on battery or offline. Tap an alert to open the app.',
          image: '23-notifications',
          marks: [{ circle: [50, 20], r: 16, label: 'SecurTap alert' }],
        },
        {
          text: 'Wrong PIN, fingerprint or card: you get ONE alert after 5 wrong tries in a row (the lock locks for a while). A single mistake does not alert you.',
        },
        {
          text: 'Turn alerts on or off for this phone: Settings > Notifications > Push notifications.',
        },
      ],
    },
    {
      title: 'Entry Logs',
      icon: 'document-text-outline',
      steps: [
        {
          text: 'Settings > Entry Logs lists every door event: green = unlocked, red = wrong try, orange = alert. Tap a card to show only that kind.',
          image: '24-entry-logs',
          marks: [
            { circle: [50, 20], r: 16, label: 'Unlocks, Denied, Alerts' },
            { circle: [50, 33], r: 14, label: 'Search' },
          ],
        },
      ],
    },
    {
      title: 'Settings and help',
      icon: 'settings-outline',
      steps: [
        {
          text: 'Tap the Settings tab. Here you find Entry Logs, your password, alerts, this User Manual and Log Out.',
          image: '25-settings',
          marks: [
            { circle: [50, 70], r: 13, label: 'User Manual' },
            { arrow: [90, 80, 90, 95], label: 'Settings tab' },
          ],
        },
      ],
    },
  ],
};
