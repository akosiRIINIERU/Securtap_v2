/**
 * SecurTap Google Forms: builds and runs two forms.
 *   1. Guest registration  -> creates a "reserved" guest in the SecurTap app
 *   2. Complaints          -> creates a complaint in the app and notifies admins
 *
 * SETUP (once, about 5 minutes)
 *   1. Go to https://script.google.com > New project. Name it "SecurTap Forms".
 *   2. Delete the sample code and paste this whole file. Save.
 *   3. Project Settings (gear) > Script properties > add:
 *        API_URL       https://securtap-api.onrender.com
 *        FORM_SECRET   same value as FORM_SECRET on Render (securtap-api > Environment)
 *        PROPERTY_ID   the property's id: in the SecurTap app, Properties > tap "ID ... Copy"
 *      Optional:
 *        PROPERTY_NAME      shown on the forms, e.g. "Casa Verde Villas" (default "SecurTap")
 *        SEND_GUEST_EMAIL   "false" to stop emailing guests their reference number
 *        TIMEZONE_OFFSET    default +08:00
 *        CHECK_IN_TIME      default 14:00:00
 *        CHECK_OUT_TIME     default 11:00:00
 *   4. In the dropdown next to Run, choose "setupForms" and click Run. Approve the permissions.
 *      (It is the only function listed besides the two form handlers, which run automatically.)
 *   5. Open View > Logs (or Execution log): it prints the link of each form to share with guests.
 *
 * Running setupForms again is safe: it keeps the existing forms and only re-installs the triggers.
 * To rebuild a form from scratch, delete GUEST_FORM_ID or COMPLAINT_FORM_ID in Script properties first.
 */

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

var DEFAULTS = {
  PROPERTY_NAME: 'SecurTap',
  SEND_GUEST_EMAIL: 'true',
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
var GUEST_Q = {
  firstName: 'First name',
  lastName: 'Last name',
  email: 'Email',
  phone: 'Phone number',
  address: 'Home address',
  checkIn: 'Check-in date',
  checkOut: 'Check-out date',
  guests: 'Number of guests',
  notes: 'Special requests or notes',
  consent: 'Data privacy consent'
};

var COMPLAINT_Q = {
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
  setting_('FORM_SECRET');
  setting_('PROPERTY_ID'); // fail early if anything is missing

  var guestForm = getOrCreateForm_('GUEST_FORM_ID', buildGuestForm_);
  var complaintForm = getOrCreateForm_('COMPLAINT_FORM_ID', buildComplaintForm_);

  // Remove old triggers for these handlers, then add fresh ones.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === 'onGuestSubmit' || fn === 'onComplaintSubmit' || fn === 'onFormSubmit') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('onGuestSubmit').forForm(guestForm).onFormSubmit().create();
  ScriptApp.newTrigger('onComplaintSubmit').forForm(complaintForm).onFormSubmit().create();

  Logger.log('Guest registration form (share this): ' + guestForm.getPublishedUrl());
  Logger.log('Guest registration form (edit):       ' + guestForm.getEditUrl());
  Logger.log('Complaints form (share this):         ' + complaintForm.getPublishedUrl());
  Logger.log('Complaints form (edit):               ' + complaintForm.getEditUrl());
}

// Run this if responses do not show up in the app. It checks every setting
// against the server without creating anything, and prints what is wrong.
function checkSetup() {
  var props = PropertiesService.getScriptProperties();
  ['API_URL', 'FORM_SECRET', 'PROPERTY_ID'].forEach(function (key) {
    var v = props.getProperty(key);
    Logger.log((v ? 'OK      ' : 'MISSING ') + key + (v && key !== 'FORM_SECRET' ? ' = ' + v : ''));
  });

  // Triggers: without them, form submissions never reach this script.
  var handlers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  ['onGuestSubmit', 'onComplaintSubmit'].forEach(function (fn) {
    Logger.log((handlers.indexOf(fn) >= 0 ? 'OK      ' : 'MISSING ') + 'trigger ' + fn +
      (handlers.indexOf(fn) >= 0 ? '' : '  -> run setupForms'));
  });

  // An almost-empty request: a correct secret and property give HTTP 400 ("name required"),
  // so nothing is saved. 401 = wrong FORM_SECRET, 404 = wrong PROPERTY_ID.
  [['/api/guest-registration/', 'Guest form'], ['/api/complaint/', 'Complaints form']].forEach(function (pair) {
    var res;
    try {
      res = UrlFetchApp.fetch(apiUrl_(pair[0]), {
        method: 'post',
        contentType: 'application/json',
        headers: { 'X-Form-Secret': setting_('FORM_SECRET') },
        payload: JSON.stringify({ propertyId: setting_('PROPERTY_ID') }),
        muteHttpExceptions: true
      });
    } catch (err) {
      Logger.log('FAIL    ' + pair[1] + ': cannot reach the server (' + err + '). Check API_URL.');
      return;
    }
    var code = res.getResponseCode();
    var meaning = {
      400: 'OK - secret and property are correct',
      401: 'WRONG FORM_SECRET - copy it again from Render > securtap-api > Environment',
      404: 'WRONG PROPERTY_ID (or API_URL) - copy the ID again from the app (Properties)',
      502: 'Server is waking up - wait a minute and run checkSetup again',
      503: 'Server is waking up - wait a minute and run checkSetup again'
    }[code] || ('Unexpected reply: ' + res.getContentText().slice(0, 200));
    Logger.log((code === 400 ? 'OK      ' : 'FAIL    ') + pair[1] + ' -> HTTP ' + code + ': ' + meaning);
  });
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
  form.addDateItem().setTitle(GUEST_Q.checkIn).setRequired(true)
    .setHelpText('Check-in time is ' + setting_('CHECK_IN_TIME').slice(0, 5) + '.');
  form.addDateItem().setTitle(GUEST_Q.checkOut).setRequired(true)
    .setHelpText('Check-out time is ' + setting_('CHECK_OUT_TIME').slice(0, 5) + '. Must be after check-in.');
  form.addTextItem().setTitle(GUEST_Q.guests).setRequired(false)
    .setValidation(FormApp.createTextValidation().requireNumberBetween(1, 50).build());
  form.addParagraphTextItem().setTitle(GUEST_Q.notes).setRequired(false);

  var consent = form.addCheckboxItem().setTitle(GUEST_Q.consent).setRequired(true);
  consent.setChoices([consent.createChoice(consentText_())]);
  return form;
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

  var payload = {
    propertyId: setting_('PROPERTY_ID'),
    firstName: a[GUEST_Q.firstName],
    lastName: a[GUEST_Q.lastName],
    email: a[GUEST_Q.email],
    phone: a[GUEST_Q.phone],
    address: a[GUEST_Q.address],
    checkIn: toIso_(a[GUEST_Q.checkIn], setting_('CHECK_IN_TIME')),
    checkOut: toIso_(a[GUEST_Q.checkOut], setting_('CHECK_OUT_TIME')),
    notes: notes.join('\n')
  };
  var who = payload.firstName + ' ' + payload.lastName;
  var result = post_('/api/guest-registration/', payload, 'guest registration for ' + who);
  if (!result || !result.bookingReference || !payload.email) return;

  emailGuest_(
    payload.email,
    'Your booking at ' + setting_('PROPERTY_NAME') + ' - ' + result.bookingReference,
    'Hi ' + payload.firstName + ',\n\n' +
    'Thank you for registering. Your booking reference is:\n\n    ' + result.bookingReference + '\n\n' +
    'Check-in: ' + a[GUEST_Q.checkIn] + ' at ' + setting_('CHECK_IN_TIME').slice(0, 5) + '\n' +
    'Check-out: ' + a[GUEST_Q.checkOut] + ' at ' + setting_('CHECK_OUT_TIME').slice(0, 5) + '\n\n' +
    'The host will review your booking and send your door PIN before check-in.\n\n' +
    setting_('PROPERTY_NAME')
  );
}

function onComplaintSubmit(e) {
  var a = answersOf_(e);
  var payload = {
    propertyId: setting_('PROPERTY_ID'),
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
function post_(path, payload, what) {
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
      if (code >= 400 && code < 500) break; // the data was rejected; retrying will not help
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

function emailGuest_(to, subject, body) {
  if (setting_('SEND_GUEST_EMAIL') === 'false') return;
  try {
    MailApp.sendEmail(to, subject, body, { name: setting_('PROPERTY_NAME') });
  } catch (err) {
    console.error('Could not email ' + to + ': ' + err);
  }
}

// Form date answers look like "2026-12-01". Returns an ISO timestamp with the local offset.
function toIso_(dateText, time) {
  if (!dateText) return null;
  return dateText + 'T' + time + setting_('TIMEZONE_OFFSET');
}
