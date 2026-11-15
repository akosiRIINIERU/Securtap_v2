/**
 * SecurTap Google Forms: builds and runs three forms.
 * SecurTap is set up for Mesa Verde: one shared workspace, so every admin account sees the
 * same properties and guests.
 *
 *   1. Guest registration  -> creates a "reserved" guest in the SecurTap app
 *                             (guests choose face-to-face cash or GCash; GCash guests get your QR by email)
 *   2. Complaints          -> creates a complaint in the app and notifies admins
 *   3. GCash payment proof -> guest sends the GCash reference number (+ screenshot); the app marks it paid
 *
 * SETUP (once, about 5 minutes)
 *   1. Go to https://script.google.com > New project. Name it "SecurTap Forms".
 *   2. Delete the sample code and paste this whole file. Save.
 *   3. Project Settings (gear) > Script properties > add:
 *        API_URL       https://securtap-api.onrender.com
 *        FORM_SECRET   same value as FORM_SECRET on Render (securtap-api > Environment)
 *      Optional:
 *        PROPERTY_NAME      shown on the forms and in emails (default "Mesa Verde")
 *        PROPERTY_ID        not needed any more. The guest and complaint forms have a
 *                           "Which property" dropdown that lists every property in the app and
 *                           updates itself every 5 minutes (no script changes when you add one).
 *                           Guests who choose "Not sure yet" appear in the app as
 *                           "Needs property"; assign it there (Guests > guest > Assign property).
 *        SEND_GUEST_EMAIL   "false" to stop emailing guests their reference number
 *        AUTO_SEND_PINS     "false" to stop emailing guests their door PIN at check-in time
 *        PIN_SEND_MINUTES_BEFORE  email the PIN at least this many minutes before the check-in time
 *                           (default 5). Checked every 5 minutes, so it arrives 5-10 minutes early and works
 *                           as soon as it arrives. Early Check In in the app sends it right away.
 *        SYNC_SECRET        same value as SYNC_SECRET on Render. When set, this script also runs the
 *                           server's regular check (door events, alerts, automatic check-out) and keeps
 *                           the free Render server awake, so no cron-job.org account is needed.
 *        SYNC_EVERY_MINUTES how often that check runs: 1, 5, 10, 15 or 30 (default 5)
 *        GCASH_QR           your GCash QR code image in Google Drive: upload it to Drive, then paste its
 *                           share link (or file ID) here. Emailed to guests who choose GCash.
 *        GCASH_NAME         account name shown in the GCash email, e.g. "Juan D."
 *        GCASH_NUMBER       GCash number shown in the email, e.g. 0917 123 4567
 *        PAYMENT_INSTRUCTIONS  extra text in the GCash email, e.g. "PHP 1,500 per night. Pay before check-in."
 *        TIMEZONE_OFFSET    default +08:00
 *        CHECK_IN_TIME      default 14:00:00
 *        CHECK_OUT_TIME     default 11:00:00
 *   4. In the dropdown next to Run, choose "setupForms" and click Run. Approve the permissions.
 *      (It is the only function listed besides the two form handlers, which run automatically.)
 *   5. Open View > Logs (or Execution log): it prints the link of each form to share with guests.
 *
 * Running setupForms again is safe: it keeps the existing forms and only re-installs the triggers.
 * It also upgrades the guest form in place (same link): check-in/out = a date picker plus a
 * 12-hour time dropdown (12:00 AM ... 11:30 PM), so every guest clearly sees AM or PM.
 * To rebuild a form from scratch, delete GUEST_FORM_ID or COMPLAINT_FORM_ID in Script properties first.
 */

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

var DEFAULTS = {
  PROPERTY_NAME: 'Mesa Verde',
  SEND_GUEST_EMAIL: 'true',
  AUTO_SEND_PINS: 'true',
  PIN_SEND_MINUTES_BEFORE: '5',
  SYNC_EVERY_MINUTES: '5',
  TIMEZONE_OFFSET: '+08:00', // Philippines / Singapore
  CHECK_IN_TIME: '14:00:00',
  CHECK_OUT_TIME: '11:00:00',
  MAX_ATTEMPTS: '4',
  RETRY_DELAY_SECONDS: '15'
};

function setting_(name) {
  if (!name) {
    throw new Error('Run "setupForms" (choose it in the dropdown next to Run), not this helper.');
  }
  var value = PropertiesService.getScriptProperties().getProperty(name);
  if (value !== null) value = value.trim(); // ignore spaces/newlines from copy-paste
  if (value !== null && value !== '') return value;
  if (DEFAULTS.hasOwnProperty(name)) return DEFAULTS[name];
  throw new Error('Missing script property: ' + name + ' (Project Settings > Script properties)');
}

// Accepts the base URL or an old full endpoint URL.
function apiUrl_(path) {
  var base = setting_('API_URL').replace(/\/+$/, '').replace(/\/api\/.*$/, '');
  return base + path;
}

// Question titles. Responses are read by title, so keep these in sync with the forms.
// The "Which property" dropdown on the guest and complaint forms. Its choices are the
// property names in the SecurTap app (refreshPropertyChoices, every 5 minutes) plus this one.
var PROPERTY_Q = 'Which property are you staying at?';
var NOT_SURE_CHOICE = 'Not sure yet (the host will assign it)';

var GUEST_Q = {
  property: PROPERTY_Q,
  firstName: 'First name',
  lastName: 'Last name',
  email: 'Email',
  phone: 'Phone number',
  address: 'Home address',
  checkIn: 'Check-in date',
  checkInTime: 'Check-in time',
  checkOut: 'Check-out date',
  checkOutTime: 'Check-out time',
  payment: 'Mode of payment',
  guests: 'Number of guests',
  notes: 'Special requests or notes',
  consent: 'Data privacy consent'
};

var COMPLAINT_Q = {
  property: PROPERTY_Q,
  fullName: 'Full name',
  email: 'Email',
  phone: 'Phone number',
  bookingReference: 'Booking reference',
  room: 'Room or unit',
  category: 'What is the problem about?',
  urgency: 'How urgent is it?',
  incidentDate: 'When did it happen?',
  description: 'Describe the problem',
  consent: 'Data privacy consent'
};

var PAYMENT_CHOICES = ['Face to face (cash at the property)', 'GCash'];

var PAYMENT_Q = {
  bookingReference: 'Booking reference',
  email: 'Email',
  reference: 'GCash reference number',
  amount: 'Amount paid (PHP)',
  // A "File upload" question you add yourself in the form editor (Google does not let scripts
  // create upload questions). Any upload question on the payment form works, whatever its title.
  screenshot: 'Upload the proof of payment receipt',
  note: 'Notes'
};

var CATEGORIES = [
  'Noise',
  'Cleanliness',
  'Maintenance or repair',
  'Door lock or access',
  'Wi-Fi or utilities',
  'Safety or security',
  'Staff or service',
  'Other'
];

var URGENCIES = [
  'Low - it can wait',
  'Medium - please fix it today',
  'High - needs attention now'
];

// ---------------------------------------------------------------------------
// Setup: builds both forms and installs their submit triggers
// ---------------------------------------------------------------------------

function setupForms() {
  setting_('API_URL');
  setting_('FORM_SECRET'); // fail early if anything is missing

  var guestForm = getOrCreateForm_('GUEST_FORM_ID', buildGuestForm_);
  var complaintForm = getOrCreateForm_('COMPLAINT_FORM_ID', buildComplaintForm_);
  var paymentForm = getOrCreateForm_('PAYMENT_FORM_ID', buildPaymentForm_);
  upgradeStayQuestions_(guestForm); // older forms asked for a date only; now date + time
  addPaymentQuestion_(guestForm);   // older forms had no "Mode of payment"

  // Remove old triggers for these handlers, then add fresh ones.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === 'onGuestSubmit' || fn === 'onComplaintSubmit' || fn === 'onFormSubmit' ||
        fn === 'sendDuePins' || fn === 'runSync' || fn === 'onPaymentSubmit' || fn === 'refreshPropertyChoices') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('onGuestSubmit').forForm(guestForm).onFormSubmit().create();
  ScriptApp.newTrigger('onComplaintSubmit').forForm(complaintForm).onFormSubmit().create();
  ScriptApp.newTrigger('onPaymentSubmit').forForm(paymentForm).onFormSubmit().create();
  // Every 5 minutes: copy the property names from the app into the forms' dropdown.
  ScriptApp.newTrigger('refreshPropertyChoices').timeBased().everyMinutes(5).create();
  PropertiesService.getScriptProperties().deleteProperty('PROPERTY_CHOICES'); // force a fresh copy
  var names = refreshPropertyChoices();
  Logger.log(names
    ? 'Property dropdown: ' + (names.length ? names.join(', ') : 'no properties in the app yet') +
      ' (+ "' + NOT_SURE_CHOICE + '"). Updates every 5 minutes.'
    : 'Property dropdown: could not read the properties from the server yet (it may be waking up). ' +
      'It is filled in automatically within 5 minutes.');
  if (setting_('AUTO_SEND_PINS') !== 'false') {
    // Every 5 minutes: create and email the door PIN for guests whose check-in time has come.
    ScriptApp.newTrigger('sendDuePins').timeBased().everyMinutes(PIN_CHECK_EVERY_MINUTES_).create();
    Logger.log('Check-in PIN emails: ON (sent ' + pinLeadMinutes_() + ' minutes before the check-in time, ' +
      'checked every ' + PIN_CHECK_EVERY_MINUTES_ + ' minutes)');
  }
  if (optional_('SYNC_SECRET')) {
    var every = syncMinutes_();
    ScriptApp.newTrigger('runSync').timeBased().everyMinutes(every).create();
    Logger.log('Server check (door events, alerts, auto check-out): ON, every ' + every + ' minutes');
  } else {
    Logger.log('Server check: OFF. Add SYNC_SECRET (from Render) to Script properties and run setupForms again,');
    Logger.log('  or use a cron-job.org job instead (see SETUP.md step 3).');
  }

  Logger.log('Guest registration form (share this): ' + guestForm.getPublishedUrl());
  Logger.log('Guest registration form (edit):       ' + guestForm.getEditUrl());
  Logger.log('Complaints form (share this):         ' + complaintForm.getPublishedUrl());
  Logger.log('Complaints form (edit):               ' + complaintForm.getEditUrl());
  Logger.log('GCash payment proof form (share):     ' + paymentForm.getPublishedUrl());
  Logger.log('GCash payment proof form (edit):      ' + paymentForm.getEditUrl());
  if (!optional_('GCASH_QR')) {
    Logger.log('GCash: add GCASH_QR (Drive link of your QR image) to Script properties, or GCash guests get no QR.');
  }
  if (!findItemOfType_(paymentForm, FormApp.ItemType.FILE_UPLOAD)) {
    Logger.log('ACTION: add the receipt upload button (Google does not let scripts create it). Open the payment form');
    Logger.log('  edit link above > Add question > change the type to "File upload" > Continue >');
    Logger.log('  title "' + PAYMENT_Q.screenshot + '", Required off, Allow only specific file types = Image,');
    Logger.log('  Maximum number of files = 1, Maximum file size = 10 MB. (Guests must sign in to Google to upload.)');
  }
}

// Run this if responses do not show up in the app. It checks every setting
// against the server without creating anything, and prints what is wrong.
function checkSetup() {
  var props = PropertiesService.getScriptProperties();
  ['API_URL', 'FORM_SECRET'].forEach(function (key) {
    var v = props.getProperty(key);
    Logger.log((v ? 'OK      ' : 'MISSING ') + key + (v && key !== 'FORM_SECRET' ? ' = ' + v : ''));
  });

  // Triggers: without them, form submissions never reach this script.
  var handlers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  ['onGuestSubmit', 'onComplaintSubmit', 'onPaymentSubmit', 'sendDuePins', 'runSync', 'refreshPropertyChoices'].forEach(function (fn) {
    Logger.log((handlers.indexOf(fn) >= 0 ? 'OK      ' : 'MISSING ') + 'trigger ' + fn +
      (handlers.indexOf(fn) >= 0 ? '' : '  -> run setupForms'));
  });

  if (optional_('GCASH_QR')) {
    try {
      var qr = DriveApp.getFileById(driveId_(optional_('GCASH_QR')));
      Logger.log('OK      GCASH_QR = ' + qr.getName() + ' (' + qr.getMimeType() + ')');
    } catch (err) {
      Logger.log('FAIL    GCASH_QR: cannot open that Drive file (' + err + '). Paste the share link of the image again.');
    }
  } else {
    Logger.log('INFO    GCASH_QR not set: guests who choose GCash will not get a QR code');
  }

  if (optional_('PAYMENT_FORM_ID')) {
    try {
      var upload = findItemOfType_(FormApp.openById(optional_('PAYMENT_FORM_ID')), FormApp.ItemType.FILE_UPLOAD);
      Logger.log(upload
        ? 'OK      payment form has an upload question: "' + upload.getTitle() + '"'
        : 'MISSING payment form upload question: open the payment form > Add question > File upload > "' +
          PAYMENT_Q.screenshot + '" (images, 1 file, 10 MB). Scripts cannot add it.');
    } catch (err) {
      Logger.log('FAIL    cannot open the payment form (' + err + ')');
    }
  }

  if (optional_('SYNC_SECRET')) {
    try {
      var sync = UrlFetchApp.fetch(apiUrl_('/api/internal/sync-events/'), {
        method: 'post', contentType: 'application/json', payload: '{}', muteHttpExceptions: true,
        headers: { 'X-Sync-Secret': setting_('SYNC_SECRET') }
      });
      var sc = sync.getResponseCode();
      Logger.log((sc === 200 ? 'OK      ' : 'FAIL    ') + 'SYNC_SECRET -> HTTP ' + sc +
        (sc === 200 ? ': server check works' : sc === 401 ? ': WRONG SYNC_SECRET - copy it again from Render' : ': ' + sync.getContentText().slice(0, 150)));
    } catch (err) {
      Logger.log('FAIL    SYNC_SECRET check: server not reachable (' + err + ')');
    }
  } else {
    Logger.log('INFO    SYNC_SECRET not set: door alerts with the app closed and auto check-out need it (or cron-job.org)');
  }

  var names = fetchPropertyNames_();
  Logger.log(names
    ? 'OK      properties in the app (form dropdown): ' + (names.length ? names.join(', ') :
      'none yet - add a property in the app')
    : 'FAIL    could not read the properties from the server (see the HTTP error above)');

  // An almost-empty request: a correct secret gives HTTP 400 ("name required"), so nothing
  // is saved. 401 = wrong FORM_SECRET.
  [['/api/guest-registration/', 'Guest form'], ['/api/complaint/', 'Complaints form']].forEach(function (pair) {
    var res;
    try {
      res = UrlFetchApp.fetch(apiUrl_(pair[0]), {
        method: 'post',
        contentType: 'application/json',
        headers: { 'X-Form-Secret': setting_('FORM_SECRET') },
        payload: JSON.stringify({}),
        muteHttpExceptions: true
      });
    } catch (err) {
      Logger.log('FAIL    ' + pair[1] + ': cannot reach the server (' + err + '). Check API_URL.');
      return;
    }
    var code = res.getResponseCode();
    var meaning = {
      400: 'OK - the secret is correct',
      401: 'WRONG FORM_SECRET - copy it again from Render > securtap-api > Environment',
      404: 'WRONG API_URL - it should be https://securtap-api.onrender.com',
      502: 'Server is waking up - wait a minute and run checkSetup again',
      503: 'Server is waking up - wait a minute and run checkSetup again'
    }[code] || ('Unexpected reply: ' + res.getContentText().slice(0, 200));
    Logger.log((code === 400 ? 'OK      ' : 'FAIL    ') + pair[1] + ' -> HTTP ' + code + ': ' + meaning);
  });
}

// ---------------------------------------------------------------------------
// "Which property" dropdown: filled from the app, so new properties need no script change
// ---------------------------------------------------------------------------

// The property names in the SecurTap app, or null if the server could not be reached.
function fetchPropertyNames_() {
  try {
    var res = UrlFetchApp.fetch(apiUrl_('/api/form/properties/'), {
      method: 'get',
      headers: { 'X-Form-Secret': setting_('FORM_SECRET') },
      muteHttpExceptions: true
    });
    var code = res.getResponseCode();
    if (code !== 200) {
      console.error('Property list: HTTP ' + code + (code === 401 ? ' (wrong FORM_SECRET)' : '') + ' ' +
        res.getContentText().slice(0, 150));
      return null;
    }
    return (JSON.parse(res.getContentText()).properties || []).map(function (p) { return p.label; });
  } catch (err) {
    console.error('Property list: server not reachable (' + err + ')');
    return null;
  }
}

// Runs every 5 minutes (installed by setupForms); you can also run it yourself after adding
// a property. Updates the dropdown on the guest and complaint forms only when the list changed.
function refreshPropertyChoices() {
  var names = fetchPropertyNames_();
  if (!names) return null;
  var props = PropertiesService.getScriptProperties();
  var choices = names.concat([NOT_SURE_CHOICE]);
  var key = JSON.stringify(choices);
  if (props.getProperty('PROPERTY_CHOICES') === key) return names;

  [['GUEST_FORM_ID', GUEST_Q.checkIn], ['COMPLAINT_FORM_ID', COMPLAINT_Q.room]].forEach(function (pair) {
    var id = optional_(pair[0]);
    if (!id) return;
    try {
      var form = FormApp.openById(id);
      ensurePropertyQuestion_(form, pair[1]).setChoiceValues(choices);
    } catch (err) {
      console.error('Could not update the property dropdown on ' + pair[0] + ': ' + err);
      key = null; // try again next time
    }
  });
  if (key) props.setProperty('PROPERTY_CHOICES', key);
  return names;
}

// The dropdown on this form, created just before the question titled `beforeTitle` if missing.
function ensurePropertyQuestion_(form, beforeTitle) {
  var item = findItem_(form, PROPERTY_Q);
  if (item && item.getType() === FormApp.ItemType.LIST) return item.asListItem();
  if (item) form.deleteItem(item);
  var list = form.addListItem().setTitle(PROPERTY_Q).setRequired(true)
    .setHelpText('Choose the place you booked. If you are not sure, choose "' + NOT_SURE_CHOICE + '".');
  var before = findItem_(form, beforeTitle);
  if (before) form.moveItem(list.getIndex(), before.getIndex());
  Logger.log('Added "' + PROPERTY_Q + '" to ' + form.getTitle());
  return list;
}

// What to send for the dropdown answer: the property name, or nothing for "Not sure".
// Forms without the dropdown (older setups) still use PROPERTY_ID if it is set.
function chosenProperty_(answer) {
  if (answer === undefined || answer === null || answer === '') {
    return { propertyName: null, propertyId: optional_('PROPERTY_ID') };
  }
  return { propertyName: answer === NOT_SURE_CHOICE ? null : String(answer), propertyId: null };
}

function getOrCreateForm_(propertyKey, builder) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(propertyKey);
  if (id) {
    try {
      return FormApp.openById(id);
    } catch (err) {
      Logger.log(propertyKey + ' points to a form that no longer exists; creating a new one.');
    }
  }
  var form = builder();
  props.setProperty(propertyKey, form.getId());
  return form;
}

function consentText_() {
  return 'I agree that ' + setting_('PROPERTY_NAME') + ' may collect and store the details in this form ' +
    'to manage my stay and respond to me, in line with the Data Privacy Act of 2012 (RA 10173). ' +
    'My details are deleted after the retention period.';
}

function emailValidation_() {
  return FormApp.createTextValidation()
    .setHelpText('Enter a valid email address, e.g. name@gmail.com')
    .requireTextIsEmail()
    .build();
}

function phoneValidation_() {
  return FormApp.createTextValidation()
    .setHelpText('Enter a phone number, e.g. 0917 123 4567 or +63 917 123 4567')
    .requireTextMatchesPattern('^[0-9+()\\-\\s]{7,20}$')
    .build();
}

function buildGuestForm_() {
  var name = setting_('PROPERTY_NAME');
  var form = FormApp.create(name + ' - Guest Registration');
  form.setDescription(
    'Welcome! Please fill in this form before your stay at ' + name + '.\n' +
    'The host reviews your booking and sends your personal door PIN before check-in.'
  );
  form.setConfirmationMessage(
    'Thank you! Your registration was received. The host will review it and send your door PIN ' +
    'before check-in. If you gave your email, a confirmation with your booking reference is on its way.'
  );
  form.setProgressBar(false);
  form.setAllowResponseEdits(false);

  form.addSectionHeaderItem().setTitle('Your details');
  form.addTextItem().setTitle(GUEST_Q.firstName).setRequired(true);
  form.addTextItem().setTitle(GUEST_Q.lastName).setRequired(true);
  form.addTextItem().setTitle(GUEST_Q.email).setRequired(true).setValidation(emailValidation_())
    .setHelpText('Your booking reference is sent here.');
  form.addTextItem().setTitle(GUEST_Q.phone).setRequired(true).setValidation(phoneValidation_());
  form.addTextItem().setTitle(GUEST_Q.address).setRequired(false);

  form.addSectionHeaderItem().setTitle('Your stay');
  addStayQuestions_(form);
  addPaymentChoice_(form);
  form.addTextItem().setTitle(GUEST_Q.guests).setRequired(false)
    .setValidation(FormApp.createTextValidation().requireNumberBetween(1, 50).build());
  form.addParagraphTextItem().setTitle(GUEST_Q.notes).setRequired(false);

  var consent = form.addCheckboxItem().setTitle(GUEST_Q.consent).setRequired(true);
  consent.setChoices([consent.createChoice(consentText_())]);
  return form;
}

function checkInHelp_() {
  return 'Tap to choose your arrival date. Then pick the time below.';
}

function checkOutHelp_() {
  return 'Tap to choose your departure date (must be after check-in). Then pick the time below.';
}

// (14, 0) -> "2:00 PM", (0, 30) -> "12:30 AM"
function label12_(hours, minutes) {
  var h = hours % 12 === 0 ? 12 : hours % 12;
  return h + ':' + ('0' + minutes).slice(-2) + (hours < 12 ? ' AM' : ' PM');
}

// "14:00:00" -> "2:00 PM"
function standardLabel_(name) {
  var parts = setting_(name).split(':');
  return label12_(parseInt(parts[0], 10), parseInt(parts[1], 10));
}

// Every 30 minutes of the day: "12:00 AM", "12:30 AM", ... "11:30 PM".
function timeChoices_() {
  var choices = [];
  for (var h = 0; h < 24; h++) choices.push(label12_(h, 0), label12_(h, 30));
  return choices;
}

function timeHelp_(standardSetting, what) {
  return 'Pick your ' + what + ' time. Standard ' + what + ' is ' + standardLabel_(standardSetting) +
    '. Your door PIN works from check-in time until check-out time.';
}

function addTimeList_(form, title, help) {
  return form.addListItem().setTitle(title).setRequired(true).setChoiceValues(timeChoices_()).setHelpText(help);
}

var STAY_QUESTIONS_ = [
  // [date title, time title, date help, time help]
  function () { return [GUEST_Q.checkIn, GUEST_Q.checkInTime, checkInHelp_(), timeHelp_('CHECK_IN_TIME', 'check-in')]; },
  function () { return [GUEST_Q.checkOut, GUEST_Q.checkOutTime, checkOutHelp_(), timeHelp_('CHECK_OUT_TIME', 'check-out')]; }
];

function addStayQuestions_(form) {
  STAY_QUESTIONS_.forEach(function (get) {
    var q = get();
    form.addDateItem().setTitle(q[0]).setRequired(true).setHelpText(q[2]);
    addTimeList_(form, q[1], q[3]);
  });
}

function findItem_(form, title) {
  var items = form.getItems();
  for (var i = 0; i < items.length; i++) {
    if (items[i].getTitle() === title) return items[i];
  }
  return null;
}

// Upgrades an existing guest form in place (same link): any older "date and time" or
// date-only question becomes a date picker followed by the 12-hour time dropdown.
// Does nothing if the form is already up to date.
function upgradeStayQuestions_(form) {
  STAY_QUESTIONS_.forEach(function (get) {
    var q = get();
    var dateItem = findItem_(form, q[0]);
    if (!dateItem) return;
    if (dateItem.getType() !== FormApp.ItemType.DATE) {
      var index = dateItem.getIndex();
      form.deleteItem(dateItem);
      var replacement = form.addDateItem().setTitle(q[0]).setRequired(true).setHelpText(q[2]);
      form.moveItem(replacement.getIndex(), index);
      Logger.log('"' + q[0] + '" is now a date picker.');
    } else {
      dateItem.setHelpText(q[2]);
    }
    var timeItem = findItem_(form, q[1]);
    if (timeItem && timeItem.getType() === FormApp.ItemType.LIST) {
      timeItem.asListItem().setChoiceValues(timeChoices_()).setHelpText(q[3]);
      return;
    }
    if (timeItem) form.deleteItem(timeItem);
    var list = addTimeList_(form, q[1], q[3]);
    form.moveItem(list.getIndex(), findItem_(form, q[0]).getIndex() + 1);
    Logger.log('Added "' + q[1] + '" (12-hour dropdown, 12:00 AM to 11:30 PM).');
  });
}

function paymentHelp_() {
  return 'GCash: we email you our GCash QR code right away. After paying, send your reference number ' +
    'with the link in that email. Face to face: pay in cash when you arrive.';
}

function addPaymentChoice_(form) {
  return form.addMultipleChoiceItem().setTitle(GUEST_Q.payment).setRequired(true)
    .setChoiceValues(PAYMENT_CHOICES).setHelpText(paymentHelp_());
}

// Adds "Mode of payment" to an existing guest form, right after the check-out time (same link).
function addPaymentQuestion_(form) {
  if (findItem_(form, GUEST_Q.payment)) return;
  var item = addPaymentChoice_(form);
  var after = findItem_(form, GUEST_Q.checkOutTime) || findItem_(form, GUEST_Q.checkOut);
  if (after) form.moveItem(item.getIndex(), after.getIndex() + 1);
  Logger.log('Added "' + GUEST_Q.payment + '" (face to face or GCash).');
}

function findItemOfType_(form, type) {
  var items = form.getItems(type);
  return items.length ? items[0] : null;
}

function buildPaymentForm_() {
  var name = setting_('PROPERTY_NAME');
  var form = FormApp.create(name + ' - GCash Payment Proof');
  form.setDescription(
    'Paid with GCash? Send your proof of payment here.\n' +
    'Use the booking reference and email from your registration.'
  );
  form.setConfirmationMessage('Thank you! Your payment proof was sent to the host. You will get an email confirmation.');
  form.setAllowResponseEdits(false);

  form.addTextItem().setTitle(PAYMENT_Q.bookingReference).setRequired(true)
    .setHelpText('From your registration email, e.g. SEC-20261201-AB12.');
  form.addTextItem().setTitle(PAYMENT_Q.email).setRequired(true).setValidation(emailValidation_())
    .setHelpText('The same email you registered with.');
  form.addTextItem().setTitle(PAYMENT_Q.reference).setRequired(true)
    .setHelpText('The "Ref No." on your GCash receipt (usually 13 digits).')
    .setValidation(FormApp.createTextValidation()
      .setHelpText('Enter the reference number from your GCash receipt, e.g. 1234 567 890123')
      .requireTextMatchesPattern('^[0-9A-Za-z \\-]{6,40}$').build());
  form.addTextItem().setTitle(PAYMENT_Q.amount).setRequired(false)
    .setValidation(FormApp.createTextValidation().requireNumberGreaterThan(0).build());
  form.addParagraphTextItem().setTitle(PAYMENT_Q.note).setRequired(false);
  return form;
}

// A link to the payment form with the booking reference and email already filled in.
function paymentLink_(bookingReference, email) {
  var id = optional_('PAYMENT_FORM_ID');
  if (!id) return null;
  try {
    var form = FormApp.openById(id);
    var response = form.createResponse();
    var ref = findItem_(form, PAYMENT_Q.bookingReference);
    var mail = findItem_(form, PAYMENT_Q.email);
    if (ref) response.withItemResponse(ref.asTextItem().createResponse(bookingReference));
    if (mail && email) response.withItemResponse(mail.asTextItem().createResponse(email));
    return response.toPrefilledUrl();
  } catch (err) {
    console.error('Payment link failed: ' + err);
    return null;
  }
}

// Accepts a Drive share link (".../d/FILE_ID/view", "...?id=FILE_ID") or the bare file ID.
function driveId_(value) {
  var text = String(value || '').trim();
  var m = text.match(/\/d\/([\w-]{20,})/) || text.match(/[?&]id=([\w-]{20,})/);
  return m ? m[1] : text;
}

function isGcash_(choice) {
  return /gcash/i.test(String(choice || ''));
}

// Emails the guest your GCash QR code (inline and as an attachment they can save and
// upload in the GCash app), plus a pre-filled link to send their proof of payment.
function sendGcashEmail_(guest, bookingReference) {
  var place = setting_('PROPERTY_NAME');
  var qrSetting = optional_('GCASH_QR');
  var qr = null;
  if (qrSetting) {
    try {
      qr = DriveApp.getFileById(driveId_(qrSetting)).getBlob().setName('GCash-QR-' + place + '.png');
    } catch (err) {
      console.error('GCash QR not readable: ' + err);
    }
  }
  if (!qr) {
    notifyOwner_('GCash QR missing for ' + guest.firstName + ' ' + guest.lastName,
      guest.firstName + ' ' + guest.lastName + ' (' + guest.email + ', ' + bookingReference + ') chose GCash, ' +
      'but the QR code could not be attached. Add GCASH_QR in Script properties and send them the QR yourself.');
  }
  var link = paymentLink_(bookingReference, guest.email);
  var gname = optional_('GCASH_NAME');
  var gnumber = optional_('GCASH_NUMBER');
  var extra = optional_('PAYMENT_INSTRUCTIONS');

  var text =
    'Hi ' + guest.firstName + ',\n\n' +
    'You chose to pay with GCash for your stay at ' + place + ' (booking ' + bookingReference + ').\n\n' +
    (qr ? 'Scan the attached QR code in the GCash app (Pay QR > Upload QR).\n' : '') +
    (gname ? 'Account name: ' + gname + '\n' : '') +
    (gnumber ? 'GCash number: ' + gnumber + '\n' : '') +
    (extra ? '\n' + extra + '\n' : '') +
    '\nAfter paying, send your GCash reference number' + (link ? ' here:\n' + link : ' with the payment form.') + '\n\n' +
    place;
  var html =
    '<p>Hi ' + escape_(guest.firstName) + ',</p>' +
    '<p>You chose to pay with <b>GCash</b> for your stay at <b>' + escape_(place) + '</b> ' +
    '(booking <b>' + escape_(bookingReference) + '</b>).</p>' +
    (qr ? '<p><img src="cid:gcashqr" alt="GCash QR code" style="width:260px;max-width:100%;border:1px solid #ddd;border-radius:8px"></p>' +
      '<p>Scan it in the GCash app, or save the attached image and use <b>Pay QR &gt; Upload QR</b>.</p>' : '') +
    ((gname || gnumber) ? '<p>' + (gname ? '<b>Account name:</b> ' + escape_(gname) + '<br>' : '') +
      (gnumber ? '<b>GCash number:</b> ' + escape_(gnumber) : '') + '</p>' : '') +
    (extra ? '<p>' + escape_(extra) + '</p>' : '') +
    (link ? '<p><a href="' + link + '" style="display:inline-block;padding:12px 18px;background:#0b63f6;color:#fff;' +
      'border-radius:8px;text-decoration:none;font-weight:bold">I have paid: send my receipt</a></p>' : '') +
    '<p style="color:#666">Keep your GCash receipt. You will need the reference number.</p>';

  var options = { htmlBody: html, name: place };
  if (qr) {
    options.inlineImages = { gcashqr: qr };
    options.attachments = [qr];
  }
  try {
    MailApp.sendEmail(guest.email, 'Pay with GCash - ' + place + ' (' + bookingReference + ')', text, options);
  } catch (err) {
    notifyOwner_('Could not send the GCash email to ' + guest.email, String(err));
  }
}

function buildComplaintForm_() {
  var name = setting_('PROPERTY_NAME');
  var form = FormApp.create(name + ' - Complaints & Concerns');
  form.setDescription(
    'Something wrong during your stay? Tell us here and the host is notified right away.\n' +
    'For emergencies (fire, medical, crime) call 911 first.'
  );
  form.setConfirmationMessage(
    'Thank you. Your concern was sent to the host. If you gave your email, you will receive a ' +
    'reference number you can mention when you follow up.'
  );
  form.setAllowResponseEdits(false);

  form.addSectionHeaderItem().setTitle('About you');
  form.addTextItem().setTitle(COMPLAINT_Q.fullName).setRequired(true);
  form.addTextItem().setTitle(COMPLAINT_Q.email).setRequired(true).setValidation(emailValidation_());
  form.addTextItem().setTitle(COMPLAINT_Q.phone).setRequired(false).setValidation(phoneValidation_());
  form.addTextItem().setTitle(COMPLAINT_Q.bookingReference).setRequired(false)
    .setHelpText('Optional. From your registration email, e.g. SEC-20261201-AB12.');
  form.addTextItem().setTitle(COMPLAINT_Q.room).setRequired(false);

  form.addSectionHeaderItem().setTitle('The problem');
  var category = form.addMultipleChoiceItem().setTitle(COMPLAINT_Q.category).setRequired(true);
  category.setChoiceValues(CATEGORIES);
  var urgency = form.addMultipleChoiceItem().setTitle(COMPLAINT_Q.urgency).setRequired(true);
  urgency.setChoiceValues(URGENCIES);
  form.addDateItem().setTitle(COMPLAINT_Q.incidentDate).setRequired(false);
  form.addParagraphTextItem().setTitle(COMPLAINT_Q.description).setRequired(true)
    .setHelpText('What happened, where, and anything that would help us fix it quickly.')
    .setValidation(FormApp.createParagraphTextValidation().requireTextLengthGreaterThanOrEqualTo(10).build());

  var consent = form.addCheckboxItem().setTitle(COMPLAINT_Q.consent).setRequired(true);
  consent.setChoices([consent.createChoice(consentText_())]);
  return form;
}

// ---------------------------------------------------------------------------
// Submit handlers (run by the triggers that setupForms installs)
// ---------------------------------------------------------------------------

// File IDs from the form's "File upload" question, whatever it is titled
// ("Upload the proof of payment receipt", the older "Screenshot of receipt", ...).
function uploadedFiles_(e) {
  var files = null;
  e.response.getItemResponses().forEach(function (r) {
    if (!files && r.getItem().getType() === FormApp.ItemType.FILE_UPLOAD) {
      var value = r.getResponse();
      files = Array.isArray(value) ? value : (value ? [value] : null);
    }
  });
  return files;
}

function answersOf_(e) {
  var answers = {};
  e.response.getItemResponses().forEach(function (r) {
    answers[r.getItem().getTitle().trim()] = r.getResponse();
  });
  return answers;
}

function onGuestSubmit(e) {
  var a = answersOf_(e);
  var notes = [];
  if (a[GUEST_Q.guests]) notes.push('Guests: ' + a[GUEST_Q.guests]);
  if (a[GUEST_Q.notes]) notes.push(a[GUEST_Q.notes]);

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
    paymentMethod: a[GUEST_Q.payment] ? (isGcash_(a[GUEST_Q.payment]) ? 'gcash' : 'cash') : null,
    notes: notes.join('\n')
  };

  // Overnight stay entered with the same date (e.g. in 5:00 PM, out 5:30 AM): Google Forms
  // cannot compare questions, so assume the guest means the next morning.
  var movedCheckout = false;
  if (payload.checkIn && payload.checkOut && payload.checkOut.slice(0, 10) === payload.checkIn.slice(0, 10) &&
      new Date(payload.checkOut) <= new Date(payload.checkIn)) {
    payload.checkOut = nextDay_(payload.checkOut);
    movedCheckout = true;
  }

  var who = payload.firstName + ' ' + payload.lastName;
  var result = post_('/api/guest-registration/', payload, 'guest registration for ' + who);
  if (!result && lastPostError_ && payload.email) {
    tellGuestRegistrationFailed_(payload, lastPostError_.message);
    return;
  }
  if (!result || !result.bookingReference || !payload.email) return;

  var place = result.propertyName || setting_('PROPERTY_NAME');
  emailGuest_(
    payload.email,
    'Your booking at ' + place + ' - ' + result.bookingReference,
    'Hi ' + payload.firstName + ',\n\n' +
    'Thank you for registering' + (result.propertyName ? ' for ' + result.propertyName : '') +
    '. Your booking reference is:\n\n    ' + result.bookingReference + '\n\n' +
    'Check-in: ' + formatLocal_(payload.checkIn) + '\n' +
    'Check-out: ' + formatLocal_(payload.checkOut) + '\n' +
    (movedCheckout ? '(Your check-out time was earlier than check-in on the same day, so we set it to the ' +
      'next day. If that is wrong, reply to this email.)\n' : '') + '\n' +
    'Your door PIN will be emailed to you a few minutes before your check-in time. ' +
    'It works until your check-out time.\n\n' +
    (payload.paymentMethod === 'gcash'
      ? 'Payment: GCash. Our GCash QR code is in a separate email.\n\n'
      : payload.paymentMethod === 'cash' ? 'Payment: face to face (cash) when you arrive.\n\n' : '') +
    setting_('PROPERTY_NAME')
  );
  if (payload.paymentMethod === 'gcash') sendGcashEmail_(payload, result.bookingReference);
}

// "2026-11-13T05:30:00+08:00" -> "2026-11-14T05:30:00+08:00"
function nextDay_(iso) {
  var parts = iso.slice(0, 10).split('-');
  var d = new Date(Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10) + 1));
  var date = d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
  return date + iso.slice(10);
}

// The registration was rejected (e.g. check-out before check-in): the guest would otherwise
// never know, because the form already said "Thank you".
function tellGuestRegistrationFailed_(payload, reason) {
  var link = '';
  try {
    var id = optional_('GUEST_FORM_ID');
    if (id) link = FormApp.openById(id).getPublishedUrl();
  } catch (ignore) {}
  emailGuest_(payload.email, 'Action needed: your booking at ' + setting_('PROPERTY_NAME') + ' was not saved',
    'Hi ' + (payload.firstName || '') + ',\n\n' +
    'We could not save your registration:\n\n    ' + reason + '\n\n' +
    'You entered:\n' +
    'Check-in: ' + formatLocal_(payload.checkIn) + '\n' +
    'Check-out: ' + formatLocal_(payload.checkOut) + '\n\n' +
    'Please fill in the form again' + (link ? ':\n' + link : '.') + '\n\n' +
    'Tip: check-out must be after check-in. For an overnight stay, choose the next day as the check-out date.\n\n' +
    setting_('PROPERTY_NAME'));
}

// The guest sent their GCash reference number (and maybe a screenshot) with the payment form.
function onPaymentSubmit(e) {
  var a = answersOf_(e);
  var proofUrl = null;
  var receipt = null;
  var upload = uploadedFiles_(e);
  if (upload && upload.length) {
    var fileId = Array.isArray(upload) ? upload[0] : upload;
    // Uploaded files land in your Drive; the link opens for you (the owner) only.
    proofUrl = 'https://drive.google.com/file/d/' + fileId + '/view';
    receipt = receiptForApp_(fileId);
  }
  var payload = {
    bookingReference: String(a[PAYMENT_Q.bookingReference] || '').trim(),
    email: String(a[PAYMENT_Q.email] || '').trim(),
    referenceNumber: String(a[PAYMENT_Q.reference] || '').trim(),
    amount: a[PAYMENT_Q.amount] || null,
    note: a[PAYMENT_Q.note] || null,
    proofUrl: proofUrl,
    receipt: receipt
  };
  var result = post_('/api/payment-proof/', payload, 'GCash payment proof for ' + payload.bookingReference);
  if (!result) {
    emailGuest_(payload.email, 'We could not match your payment - ' + setting_('PROPERTY_NAME'),
      'Hi,\n\nWe received your GCash reference number ' + payload.referenceNumber + ', but could not find booking ' +
      payload.bookingReference + ' with this email. The host has been notified and will check it.\n\n' +
      setting_('PROPERTY_NAME'));
    return;
  }
  emailGuest_(payload.email, 'Payment received - ' + result.bookingReference,
    'Hi ' + (result.firstName || '') + ',\n\n' +
    'Thank you! We received your GCash payment proof for booking ' + result.bookingReference + '.\n' +
    'Reference number: ' + payload.referenceNumber + '\n\n' +
    'Your booking is marked as paid. Your door PIN will be emailed a few minutes before your check-in time.\n\n' +
    setting_('PROPERTY_NAME'));
}

// Copies the uploaded screenshot (from your Drive) to SecurTap, so you can view it in the
// app under Guests > guest > Payment. Images only (JPG, PNG, WEBP, GIF), up to 10 MB;
// other files (PDF, HEIC) keep just the Drive link.
var RECEIPT_TYPES_ = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];
var RECEIPT_MAX_BYTES_ = 10 * 1024 * 1024;

function receiptForApp_(fileId) {
  try {
    var file = DriveApp.getFileById(fileId);
    var type = String(file.getMimeType() || '').toLowerCase();
    if (RECEIPT_TYPES_.indexOf(type) === -1) {
      console.log('Receipt ' + file.getName() + ' is ' + type + ': only the Drive link is sent.');
      return null;
    }
    if (file.getSize() > RECEIPT_MAX_BYTES_) {
      console.log('Receipt ' + file.getName() + ' is larger than 10 MB: only the Drive link is sent.');
      return null;
    }
    return {
      contentType: type,
      name: file.getName(),
      data: Utilities.base64Encode(file.getBlob().getBytes())
    };
  } catch (err) {
    console.error('Could not read the receipt screenshot from Drive: ' + err);
    return null;
  }
}

function onComplaintSubmit(e) {
  var a = answersOf_(e);
  var property = chosenProperty_(a[COMPLAINT_Q.property]);
  var payload = {
    propertyId: property.propertyId,
    propertyName: property.propertyName,
    fullName: a[COMPLAINT_Q.fullName],
    email: a[COMPLAINT_Q.email],
    phone: a[COMPLAINT_Q.phone],
    bookingReference: a[COMPLAINT_Q.bookingReference],
    room: a[COMPLAINT_Q.room],
    category: a[COMPLAINT_Q.category],
    urgency: a[COMPLAINT_Q.urgency],
    incidentDate: a[COMPLAINT_Q.incidentDate] || null,
    description: a[COMPLAINT_Q.description]
  };
  var result = post_('/api/complaint/', payload, 'complaint from ' + payload.fullName);
  if (!result || !result.reference || !payload.email) return;

  emailGuest_(
    payload.email,
    'We received your concern - ' + result.reference,
    'Hi ' + payload.fullName + ',\n\n' +
    'Thank you for telling us. Your concern was sent to the host.\n\n' +
    'Reference: ' + result.reference + '\n' +
    'Topic: ' + payload.category + '\n\n' +
    'We will get back to you as soon as possible. For emergencies call 911.\n\n' +
    setting_('PROPERTY_NAME')
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Sends the data to the SecurTap server. The free Render server may be asleep,
// so it retries a few times. Returns the parsed reply, or null on failure
// (the script owner gets an email explaining what went wrong).
var lastPostError_ = null; // { code, message } of the last rejected request

function post_(path, payload, what) {
  lastPostError_ = null;
  var maxAttempts = parseInt(setting_('MAX_ATTEMPTS'), 10);
  var delayMs = parseInt(setting_('RETRY_DELAY_SECONDS'), 10) * 1000;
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
        var message = text;
        try { message = JSON.parse(text).error || text; } catch (ignore) {}
        lastPostError_ = { code: code, message: message };
        break; // the data was rejected; retrying will not help
      }
    } catch (err) {
      lastError = String(err);
    }
    console.error('Attempt ' + attempt + ' failed for ' + what + ': ' + lastError);
    Utilities.sleep(delayMs * attempt);
  }

  console.error('Giving up on ' + what + ': ' + lastError);
  try {
    MailApp.sendEmail(
      Session.getEffectiveUser().getEmail(),
      'SecurTap form: could not save ' + what,
      'The SecurTap server did not accept this form response.\n\nReason: ' + lastError + '\n\n' +
      'Data:\n' + JSON.stringify(payload, null, 2) + '\n\n' +
      'The response is still saved in the Google Form (Responses tab).'
    );
  } catch (mailErr) {
    console.error('Could not email the owner: ' + mailErr);
  }
  return null;
}

// Runs every 5 minutes (installed by setupForms). When a guest's check-in time arrives
// (or they are checked in early in the app), the server creates a new PIN on their door
// locks, valid until check-out, and this script emails it from your Gmail. Once per guest.
var PIN_CHECK_EVERY_MINUTES_ = 5;

function pinLeadMinutes_() {
  var n = parseInt(setting_('PIN_SEND_MINUTES_BEFORE'), 10);
  return isNaN(n) || n < 0 ? 5 : n;
}

function sendDuePins() {
  if (setting_('AUTO_SEND_PINS') === 'false') return;
  // Ask a little further ahead than the lead time, because this only runs every few
  // minutes: the PIN then always arrives at least PIN_SEND_MINUTES_BEFORE early, never late.
  var result = post_('/api/internal/guest-pins/', {
    minutesBefore: pinLeadMinutes_() + PIN_CHECK_EVERY_MINUTES_
  }, 'check-in PINs');
  if (!result) return;

  (result.pins || []).forEach(function (p) {
    var place = p.propertyName || setting_('PROPERTY_NAME');
    var doors = (p.locks || []).join(', ');
    var from = formatLocal_(p.validFrom);
    var until = formatLocal_(p.validUntil);
    // Doors that had no internet get their own Tuya offline PIN (different digits per door).
    var offline = p.offlinePins || [];

    var text = 'Hi ' + (p.firstName || p.guestName) + ',\n\n' + 'Welcome to ' + place + '!\n\n';
    var html = '<p>Hi ' + escape_(p.firstName || p.guestName) + ',</p>' +
      '<p>Welcome to <b>' + escape_(place) + '</b>!</p>';

    if (p.pin) {
      text += 'Your door PIN is:\n\n    ' + p.pin + '\n\n' +
        'Door(s): ' + doors + '\n' + 'Works from: ' + from + '\n' + 'Until: ' + until + '\n\n';
      html += '<p>Your door PIN is:</p>' +
        '<p style="font-size:34px;font-weight:800;letter-spacing:8px;margin:12px 0">' + escape_(p.pin) + '</p>' +
        '<p><b>Door(s):</b> ' + escape_(doors) + '<br><b>Works from:</b> ' + escape_(from) +
        '<br><b>Until:</b> ' + escape_(until) + '</p>';
    }
    offline.forEach(function (o) {
      var oFrom = formatLocal_(o.validFrom);
      var oUntil = formatLocal_(o.validUntil);
      text += 'Your PIN for ' + o.lock + ' is:\n\n    ' + o.pin + '\n\n' +
        'Works from: ' + oFrom + '\n' + 'Until: ' + oUntil + '\n\n';
      html += '<p>Your PIN for <b>' + escape_(o.lock) + '</b> is:</p>' +
        '<p style="font-size:30px;font-weight:800;letter-spacing:6px;margin:12px 0">' + escape_(o.pin) + '</p>' +
        '<p><b>Works from:</b> ' + escape_(oFrom) + '<br><b>Until:</b> ' + escape_(oUntil) + '</p>';
    });

    text += 'Enter the PIN on the lock keypad (on most locks, press # or the lock button after the digits).\n' +
      'Please do not share this PIN. It stops working automatically when you check out.\n\n' +
      (p.bookingReference ? 'Booking reference: ' + p.bookingReference + '\n\n' : '') + place;
    html += '<p>Enter the PIN on the lock keypad (on most locks, press # or the lock button after the digits). ' +
      'Please do not share it. It stops working automatically when you check out.</p>' +
      (p.bookingReference ? '<p style="color:#666">Booking reference: ' + escape_(p.bookingReference) + '</p>' : '');

    var allPins = (p.pin ? [p.pin + ' (' + doors + ')'] : []).concat(offline.map(function (o) {
      return o.pin + ' (' + o.lock + ', offline PIN)';
    })).join(', ');
    try {
      MailApp.sendEmail({
        to: p.email,
        subject: 'Your door PIN for ' + place,
        body: text,
        htmlBody: html,
        name: setting_('PROPERTY_NAME')
      });
    } catch (err) {
      notifyOwner_('Could not email the door PIN to ' + p.guestName,
        'The PIN was created but the email to ' + p.email + ' failed: ' + err +
        '\n\nPIN(s): ' + allPins + ' (valid ' + from + ' to ' + until + ')\nPlease send it to the guest yourself.');
    }
    if (offline.length) {
      notifyOwner_('Offline PIN sent to ' + p.guestName,
        offline.map(function (o) { return o.lock; }).join(', ') + ' had no internet at PIN time, so ' + p.guestName +
        ' was emailed a Tuya offline PIN instead. It works without internet but cannot be deleted early: it stops ' +
        'at the booked check-out time (rounded up to the hour).\n\nCheck the Wi-Fi router / gateway at the property.');
    }
  });

  if ((result.problems || []).length) {
    notifyOwner_('Some check-in PINs could not be created',
      result.problems.map(function (x) {
        return x.guest + ' (' + x.email + '): ' + (x.errors || []).map(function (e) {
          return (e.lock ? e.lock + ': ' : '') + e.error;
        }).join('; ');
      }).join('\n') + '\n\nOpen the SecurTap app to create the PIN manually. The script tries again in 5 minutes.');
  }
}

// Runs every few minutes when SYNC_SECRET is set (installed by setupForms): the same
// job a cron-job.org schedule would do. It only logs problems (no emails), because a
// short outage would otherwise flood your inbox.
function runSync() {
  try {
    var res = UrlFetchApp.fetch(apiUrl_('/api/internal/sync-events/'), {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Sync-Secret': setting_('SYNC_SECRET') },
      payload: '{}',
      muteHttpExceptions: true
    });
    var code = res.getResponseCode();
    if (code === 401) console.error('runSync: WRONG SYNC_SECRET - copy it again from Render > securtap-api > Environment');
    else if (code !== 200) console.error('runSync: HTTP ' + code + ' ' + res.getContentText().slice(0, 200));
  } catch (err) {
    console.error('runSync: server not reachable (' + err + '). It may be waking up; the next run will retry.');
  }
}

function optional_(name) {
  var value = PropertiesService.getScriptProperties().getProperty(name);
  return value && value.trim() ? value.trim() : null;
}

// Apps Script timers only allow these intervals.
function syncMinutes_() {
  var wanted = parseInt(setting_('SYNC_EVERY_MINUTES'), 10);
  var allowed = [1, 5, 10, 15, 30];
  return allowed.indexOf(wanted) >= 0 ? wanted : 5;
}

function notifyOwner_(subject, body) {
  try {
    MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'SecurTap: ' + subject, body);
  } catch (err) {
    console.error('Could not email the owner: ' + err);
  }
}

function escape_(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// "2026-12-01T14:00:00+08:00" -> "Dec 1, 2026 2:00 PM" in the property's time zone.
function formatLocal_(iso) {
  if (!iso) return '';
  var date = new Date(iso);
  if (isNaN(date.getTime())) return String(iso);
  return Utilities.formatDate(date, 'GMT' + setting_('TIMEZONE_OFFSET'), 'MMM d, yyyy h:mm a');
}

function emailGuest_(to, subject, body) {
  if (setting_('SEND_GUEST_EMAIL') === 'false') return;
  try {
    MailApp.sendEmail(to, subject, body, { name: setting_('PROPERTY_NAME') });
  } catch (err) {
    console.error('Could not email ' + to + ': ' + err);
  }
}

// dateAnswer: "2026-12-01" (or an older "2026-12-01 14:30"); timeAnswer: "8:00 PM".
// Returns an ISO timestamp with the property's offset, e.g. "2026-12-01T20:00:00+08:00".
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
