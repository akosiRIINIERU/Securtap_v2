# SecurTap — Code Snippets

Code excerpts that back the implementation described in the paper (Chapter III, Phase 4:
Implementation). Each section names the paper step it supports and the source file it was
taken from. Snippets are shortened; see the source file for the full version.

| Paper reference | Section here |
|---|---|
| Step 3 — five-attempt login lockout (FR-10, TC-16) | [1](#1-five-attempt-login-lockout) |
| Step 3 — access and refresh tokens | [2](#2-access-and-refresh-tokens) |
| Step 3 — booking module, overlap check | [3](#3-overlapping-booking-check) |
| Step 6 — Tuya Cloud request signing | [4](#4-tuya-cloud-request-signing-hmac-sha256) |
| Step 6 — temporary PIN created on the lock | [5](#5-temporary-pin-on-the-lock) |
| Step 6 — offline PIN when the lock has no internet | [6](#6-offline-pin) |
| Workflow 1 — PIN valid from check-in to check-out | [7](#7-booking-bound-pin) |
| Step 7 / Workflow 2 — automatic check-in (cron every minute) | [8](#8-automatic-check-in) |
| Expo Push Notification Service | [9](#9-push-notifications) |
| Step 4 — token stored securely on the device | [10](#10-secure-session-storage-mobile) |
| Step 5 — Google Form booking submission (Apps Script) | [11](#11-google-apps-script-booking-submission) |
| Step 5 — retry when the free Render server is asleep | [12](#12-google-apps-script-sending-data-to-the-backend) |
| Step 5 / Workflow 1 — door PIN email 5-10 minutes before check-in | [13](#13-google-apps-script-door-pin-email) |
| Step 7 — scheduled triggers | [14](#14-google-apps-script-triggers-and-scheduled-sync) |

---

## 1. Five-attempt login lockout

Paper: Step 3 (authentication module), FR-10, TC-16.
Source: `securtap-api/accounts/views.py`

Five wrong passwords lock the account for one minute. Each further lock within a day doubles
the wait, up to 15 minutes. The lock is per account **and** IP, so an attacker cannot lock the
real owner out of their own phone.

```python
def _record_login_failure(email, ip):
    """Counts a wrong password. Returns (attempts left before the lock, lock seconds or 0)."""
    for key, _, window in _wide_keys(email, ip):
        _bump(key, window)
    fail_key, lock_key, locks_key = _lock_keys(email, ip)
    _bump(fail_key, settings.LOGIN_LOCKOUT_SECONDS)
    failures = _count(fail_key)
    if failures < settings.LOGIN_MAX_FAILURES:          # LOGIN_MAX_FAILURES = 5
        return settings.LOGIN_MAX_FAILURES - failures, 0
    locks = _count(locks_key)
    seconds = min(settings.LOGIN_LOCK_SECONDS * (2 ** locks), settings.LOGIN_LOCK_MAX_SECONDS)
    cache.set(lock_key, timezone.now().timestamp() + seconds, seconds)
    cache.set(locks_key, locks + 1, DAY)
    cache.delete(fail_key)  # after the wait, LOGIN_MAX_FAILURES more tries
    return 0, seconds
```

## 2. Access and refresh tokens

Paper: Step 3 ("issue access and refresh tokens upon login").
Source: `securtap-api/accounts/tokens.py`

The access token is short-lived and signed. The refresh token is random, stored only as a
hash, and rotated on every use.

```python
def make_access_token(user):
    return signing.dumps({"uid": str(user.id)}, salt=SALT, compress=True)


def read_access_token(token):
    """Return the user id inside a valid token, or None."""
    try:
        data = signing.loads(token, salt=SALT, max_age=settings.ACCESS_TOKEN_SECONDS)
    except signing.BadSignature:  # also covers SignatureExpired
        return None
    return data.get("uid") if isinstance(data, dict) else None


def issue_session(user):
    refresh = secrets.token_urlsafe(48)
    RefreshToken.objects.create(
        user=user,
        token_hash=sha256(refresh),
        expires_at=timezone.now() + timedelta(days=settings.REFRESH_TOKEN_DAYS),
    )
    return {
        "access_token": make_access_token(user),
        "refresh_token": refresh,
        "token_type": "bearer",
        "expires_in": settings.ACCESS_TOKEN_SECONDS,
        "user": user.as_json(),
    }
```

## 3. Overlapping booking check

Paper: Step 3 (booking module "check for duplicate or overlapping bookings"), Step 5.
Source: `securtap-api/locks/bookings.py`

Two bookings saved at the same moment for the same property wait for each other, so they
cannot both pass the check.

```python
def find_conflict(property_id, unit_id, start, end, exclude_id=None):
    """The first active booking that holds the same room at some point between start and
    end, or None."""
    if not property_id or not start or not end or end <= start:
        return None
    if transaction.get_connection().in_atomic_block:
        Property.objects.select_for_update().filter(id=property_id).first()  # row lock
    qs = _room_bookings(property_id, unit_id)
    if qs is None:
        return None
    qs = qs.filter(held_from__lt=end, check_out__gt=start)   # intervals overlap
    if exclude_id:
        qs = qs.exclude(id=exclude_id)
    return qs.order_by("check_in").first()
```

## 4. Tuya Cloud request signing (HMAC-SHA256)

Paper: Step 3 / Step 6 ("every request is signed using the project's Access ID and Access
Secret"). The credentials come from environment variables on Render, never from the app.
Source: `securtap-api/locks/tuya.py`

```python
def request(method, path_and_query, access_token=None, body=None):
    path_and_query = canonical_url(path_and_query)  # the signed URL and the sent URL must match
    timestamp = str(int(time.time() * 1000))
    nonce = str(uuid.uuid4())

    body_text = "" if body is None else json.dumps(body, separators=(",", ":"), ensure_ascii=False)
    content_hash = hashlib.sha256(body_text.encode("utf-8")).hexdigest()
    string_to_sign = "\n".join([method, content_hash, "", path_and_query])

    sign_content = settings.TUYA_ACCESS_ID + (access_token or "") + timestamp + nonce + string_to_sign
    sign = hmac.new(
        settings.TUYA_ACCESS_SECRET.encode("utf-8"), sign_content.encode("utf-8"), hashlib.sha256
    ).hexdigest().upper()

    headers = {
        "client_id": settings.TUYA_ACCESS_ID,
        "sign": sign,
        "sign_method": "HMAC-SHA256",
        "t": timestamp,
        "nonce": nonce,
    }
    if access_token:
        headers["access_token"] = access_token
    ...
```

## 5. Temporary PIN on the lock

Paper: Step 6 ("create temporary PINs with start and end times").
Source: `securtap-api/locks/pins.py`

The PIN is never sent to Tuya in plain text. It is AES-encrypted with a one-time ticket key.

```python
def encrypt_pin(pin, ticket_key_hex):
    """Decrypt Tuya's ticket key with the access secret, then AES-ECB encrypt the PIN with it."""
    secret = settings.TUYA_ACCESS_SECRET.encode("utf-8")
    raw_key = unpad(AES.new(secret, AES.MODE_ECB).decrypt(bytes.fromhex(ticket_key_hex)), 16)
    encrypted = AES.new(raw_key, AES.MODE_ECB).encrypt(pad(pin.encode("utf-8"), 16))
    return encrypted.hex().upper()


def create_tuya_pin(device_id, token, pin, name, effective, invalid):
    ticket_id, ticket_key = get_ticket(device_id, token)
    data = tuya.request(
        "POST",
        f"/v1.0/devices/{encode_id(device_id)}/door-lock/temp-password",
        token,
        {
            "name": name[:settings.PIN_NAME_MAX_LENGTH],
            "password": encrypt_pin(pin, ticket_key),
            "password_type": "ticket",
            "ticket_id": ticket_id,
            "effective_time": effective,   # check-in
            "invalid_time": invalid,       # check-out
        },
    )
    ...
```

PIN generation uses a cryptographic random source and rejects easy-to-guess patterns:

```python
def generate_pin():
    for _ in range(20):
        pin = "".join(str(secrets.randbelow(10)) for _ in range(pin_length()))
        digits = [int(c) for c in pin]
        same = len(set(digits)) == 1
        ascending = all(digits[i] == digits[i - 1] + 1 for i in range(1, len(digits)))
        descending = all(digits[i] == digits[i - 1] - 1 for i in range(1, len(digits)))
        if not (same or ascending or descending):
            return pin
```

## 6. Offline PIN

Paper: Step 6 ("If the lock is offline, the backend requests an offline PIN that the lock can
validate without an internet connection").
Source: `securtap-api/locks/pins.py`

```python
def create_offline_pin(device_id, token, name, effective, invalid, kind="multiple"):
    # Tuya works in whole hours: the start is rounded down and the end rounded up.
    start, end = _hour_floor(effective), _hour_ceil(invalid)
    data = tuya.request(
        "POST",
        f"/v1.1/devices/{encode_id(device_id)}/door-lock/offline-temp-password",
        token,
        {"type": kind, "name": name[:settings.PIN_NAME_MAX_LENGTH],
         "effective_time": start, "invalid_time": end},
    )
    result = data.get("result") or {}
    pin = result.get("offline_temp_password")
    if not pin:
        raise RuntimeError("Tuya did not return an offline PIN.")
    return {"pin": str(pin), "id": str(result.get("offline_temp_password_id") or ""), ...}
```

## 7. Booking-bound PIN

Paper: Workflow 1 ("the backend creates a PIN valid until check-out"), FR-4.
Source: `securtap-api/locks/guest_ops.py`

If creating the PIN on the lock fails, the code falls back to an offline PIN. If saving the
PIN in the database fails, the PIN is removed from the lock, so the lock and the database never
disagree.

```python
def issue_guest_pin(guest, token):
    """Create one PIN on each of the guest's locks, valid from check-in to check-out."""
    start = min(_now(), guest.check_in) if guest.check_in else _now()
    window = pins.resolve_window(start, guest.check_out)
    effective, invalid = window
    pin = pins.generate_pin()

    for lock in guest_locks(guest):
        try:
            tuya_id = pins.create_tuya_pin(lock.device_id, token, pin, label, effective, invalid)
        except Exception as error:
            backup = _offline_pin_backup(lock, token, label, effective, invalid, guest)
            ...
            continue
        try:
            LockPasscode.objects.create(
                lock_id=lock.id, guest_id=guest.id, label=label, passcode=pin, status="active",
                valid_from=pins._ts(effective), valid_until=pins._ts(invalid),
                tuya_password_id=tuya_id,
            )
        except Exception:
            pins.delete_tuya_pin(lock.device_id, token, tuya_id)   # undo on the lock
```

## 8. Automatic check-in

Paper: Step 7 and Workflow 2 ("When the check-in time is reached, the booking status is
automatically updated to Checked In"). cron-job.org calls the sync endpoint every minute.
Source: `securtap-api/locks/guest_ops.py`

```python
def auto_checkin_due(property_ids=None):
    now = _now()
    qs = Guest.objects.filter(status="reserved", check_in__isnull=False, check_in__lte=now,
                              check_out__gt=now, property_id__isnull=False)
    for guest in list(qs[:50]):
        guest.status = "checked_in"
        guest.check_in_date = now
        guest.save(update_fields=["status", "check_in_date", "updated_at"])
        _activity(prop, guest, "guest_checked_in", "Guest checked in",
                  f"{guest_name(guest)} was checked in automatically at their check-in time.",
                  status="auto")
```

## 9. Push notifications

Paper: FR-8, Expo Push Notification Service. Each event is saved as an in-app notification and
then pushed to the owner's registered devices.
Source: `securtap-api/locks/notify.py`

```python
EXPO_TOKEN = re.compile(r"^Expo(nent)?PushToken\[.+\]$")

def send_notices(notices):
    AppNotification.objects.bulk_create([
        AppNotification(admin_id=n.admin_id, entry_log_id=n.entry_log_id, title=n.title,
                        body=n.body, notification_type=n.type, is_read=False)
        for n in notices
    ])
    tokens = AdminPushToken.objects.filter(admin_id__in={n.admin_id for n in notices})
    ...  # one Expo message per valid push token
```

## 10. Secure session storage (mobile)

Paper: Step 4 ("The application stores the token securely on the device so that the owner
remains logged in").
Source: `securtap-app/src/lib/api.js`

```js
// The session (sign-in tokens) lives in the phone's encrypted keystore (expo-secure-store),
// not in plain AsyncStorage, so a backup or a rooted phone cannot simply copy it.
async function saveSession(next, event) {
  session = next;
  if (next) {
    await SecureStore.setItemAsync(SECURE_SESSION_KEY, JSON.stringify(next));
  } else {
    await SecureStore.deleteItemAsync(SECURE_SESSION_KEY);
    await SecureStore.deleteItemAsync('securtap_offline_pins'); // the phone copy of offline PINs
  }
}
```

Push registration (same app, `securtap-app/src/lib/notifications.js`) obtains the device's Expo
token with `Notifications.getExpoPushTokenAsync({ projectId })` and sends it to the backend.

---

## Google Apps Script (Google Form integration)

Paper: Step 5 (Integrating the Google Form), Software Implementation (Google Forms and Google
Apps Script), Workflow 1.
Source: `google-form/Code.gs` (pasted into script.google.com; the backend URL and the shared
secrets are stored as Script properties, not in the code).

## 11. Google Apps Script: booking submission

Every time a guest submits the form, `onGuestSubmit` reads the answers, builds the booking and
sends it to the backend. The guest then gets a confirmation email with the booking reference. If
the backend rejects the booking (for example, the dates overlap another booking), the guest is
emailed the reason and the free times instead.

```javascript
function onGuestSubmit(e) {
  var a = answersOf_(e);
  var property = chosenProperty_(a[GUEST_Q.property]);
  var payload = {
    propertyId: property.propertyId,
    propertyName: property.propertyName,
    firstName: a[GUEST_Q.firstName],
    lastName: a[GUEST_Q.lastName],
    email: a[GUEST_Q.email],
    phone: a[GUEST_Q.phone],
    address: a[GUEST_Q.address],
    checkIn: toIso_(a[GUEST_Q.checkIn], a[GUEST_Q.checkInTime], setting_('CHECK_IN_TIME')),
    checkOut: toIso_(a[GUEST_Q.checkOut], a[GUEST_Q.checkOutTime], setting_('CHECK_OUT_TIME')),
    notes: notes.join('\n')
  };

  var who = payload.firstName + ' ' + payload.lastName;
  var result = post_('/api/guest-registration/', payload, 'guest registration for ' + who);
  if (!result && lastPostError_ && payload.email) {
    var body = lastPostError_.body || {};
    tellGuestRegistrationFailed_(payload, lastPostError_.message, body.code, body.availabilityText);
    return;
  }
  if (!result || !result.bookingReference || !payload.email) return;

  emailGuest_(
    payload.email,
    'Your booking at ' + place + ' - ' + result.bookingReference,
    'Hi ' + payload.firstName + ',\n\nThank you for registering. Your booking reference is:\n\n    ' +
    result.bookingReference + '\n\nCheck-in: ' + formatLocal_(payload.checkIn) + '\n' +
    'Check-out: ' + formatLocal_(payload.checkOut)
  );
}
```

The form's date picker and 12-hour time dropdown are converted to an ISO timestamp with the
property's time zone offset (+08:00):

```javascript
// dateAnswer: "2026-12-01"; timeAnswer: "8:00 PM".
// Returns "2026-12-01T20:00:00+08:00".
function toIso_(dateAnswer, timeAnswer, defaultTime) {
  if (!dateAnswer) return null;
  var m = String(dateAnswer).trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  var time = parseTime12_(timeAnswer) ||
    (m[2] ? ('0' + m[2]).slice(-2) + ':' + m[3] + ':00' : defaultTime);
  return m[1] + 'T' + time + setting_('TIMEZONE_OFFSET');
}

// "8:00 PM" -> "20:00:00", "12:00 AM" -> "00:00:00", "12:30 PM" -> "12:30:00".
function parseTime12_(text) {
  var t = String(text || '').trim().match(/^(\d{1,2}):(\d{2})\s*([AaPp])\.?[Mm]\.?$/);
  if (!t) return null;
  var h = (parseInt(t[1], 10) % 12) + (t[3].toUpperCase() === 'P' ? 12 : 0);
  return ('0' + h).slice(-2) + ':' + t[2] + ':00';
}
```

## 12. Google Apps Script: sending data to the backend

The free Render server sleeps when idle, so the script retries with a growing delay. Only
server errors are retried: if the backend rejects the data (HTTP 4xx), retrying would not
help. If every attempt fails, the owner is emailed the data so the booking is not lost. The
shared secret is sent in a header.

```javascript
function post_(path, payload, what) {
  lastPostError_ = null;
  var maxAttempts = parseInt(setting_('MAX_ATTEMPTS'), 10);          // default 4
  var delayMs = parseInt(setting_('RETRY_DELAY_SECONDS'), 10) * 1000; // default 15 s
  var lastError = '';

  for (var attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      var res = UrlFetchApp.fetch(apiUrl_(path), {
        method: 'post',
        contentType: 'application/json',
        headers: { 'X-Form-Secret': setting_('FORM_SECRET') },
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      });
      var code = res.getResponseCode();
      var text = res.getContentText();
      if (code === 200 || code === 201) return JSON.parse(text);
      lastError = 'HTTP ' + code + ': ' + text;
      if (code >= 400 && code < 500) {
        lastPostError_ = { code: code, message: text, body: JSON.parse(text) };
        break; // the data was rejected; retrying will not help
      }
    } catch (err) {
      lastError = String(err);
    }
    Utilities.sleep(delayMs * attempt);
  }

  MailApp.sendEmail(
    Session.getEffectiveUser().getEmail(),
    'SecurTap form: could not save ' + what,
    'Reason: ' + lastError + '\n\nData:\n' + JSON.stringify(payload, null, 2)
  );
  return null;
}
```

## 13. Google Apps Script: door PIN email

A time trigger runs `sendDuePins` every five minutes. The backend creates the PIN on the lock
for the guests who are about to check in and returns them. The script emails each PIN from the
owner's Gmail account. It asks a little further ahead than the lead time, so the PIN arrives
5 to 10 minutes before check-in and never late.

```javascript
var PIN_CHECK_EVERY_MINUTES_ = 5;

function sendDuePins() {
  if (setting_('AUTO_SEND_PINS') === 'false') return;
  var result = post_('/api/internal/guest-pins/', {
    minutesBefore: pinLeadMinutes_() + PIN_CHECK_EVERY_MINUTES_
  }, 'check-in PINs');
  if (!result) return;

  (result.pins || []).forEach(function (p) {
    var text = 'Hi ' + (p.firstName || p.guestName) + ',\n\nWelcome to ' + place + '!\n\n' +
      'Your door PIN is:\n\n    ' + p.pin + '\n\n' +
      'Works from: ' + formatLocal_(p.validFrom) + '\n' +
      'Until: ' + formatLocal_(p.validUntil) + '\n\n' +
      'Enter the PIN on the lock keypad. Please do not share this PIN. ' +
      'It stops working automatically when you check out.';
    try {
      MailApp.sendEmail({ to: p.email, subject: 'Your door PIN for ' + place, body: text });
    } catch (err) {
      notifyOwner_('Could not email the door PIN to ' + p.guestName,
        'PIN: ' + p.pin + '\nPlease send it to the guest yourself.');
    }
  });

  if ((result.problems || []).length) {
    notifyOwner_('Some check-in PINs could not be created', /* list of guests and errors */);
  }
}
```

## 14. Google Apps Script: triggers and scheduled sync

Running `setupForms` once installs the form-submit trigger and the timed triggers. When
`SYNC_SECRET` is set, `runSync` also performs the backend's regular check (lock events, battery,
automatic check-in and check-out, retention clean-up), replacing a cron-job.org job.

```javascript
function setupForms() {
  var guestForm = getOrCreateForm_('GUEST_FORM_ID', buildGuestForm_);

  ScriptApp.newTrigger('onGuestSubmit').forForm(guestForm).onFormSubmit().create();
  ScriptApp.newTrigger('refreshPropertyChoices').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('sendDuePins').timeBased().everyMinutes(PIN_CHECK_EVERY_MINUTES_).create();
  if (optional_('SYNC_SECRET')) {
    ScriptApp.newTrigger('runSync').timeBased().everyMinutes(syncMinutes_()).create();
  }
  Logger.log('Guest registration form (share this): ' + guestForm.getPublishedUrl());
}

function runSync() {
  var res = UrlFetchApp.fetch(apiUrl_('/api/internal/sync-events/'), {
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-Sync-Secret': setting_('SYNC_SECRET') },
    payload: '{}',
    muteHttpExceptions: true
  });
}
```

The "Which property" dropdown on the form is refreshed from the app every five minutes, so a
new property needs no script change:

```javascript
function refreshPropertyChoices() {
  var names = fetchPropertyNames_();   // GET /api/form/properties/ with X-Form-Secret
  if (!names) return null;
  var form = FormApp.openById(optional_('GUEST_FORM_ID'));
  ensurePropertyQuestion_(form, GUEST_Q.checkIn, GUEST_PROPERTY_HELP).setChoiceValues(names);
  return names;
}
```
