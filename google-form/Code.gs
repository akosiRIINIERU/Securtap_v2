/**
 * Sends each Google Form submission to the SecurTap API.
 * Setup: Form > three dots > Script editor > paste this >
 * Project Settings (gear) > Script properties > add the properties below >
 * Triggers (clock icon) > Add trigger: onFormSubmit, From form, On form submit.
 *
 * Nothing needs editing in this file. Script properties:
 *   API_URL        required  https://YOUR-SERVICE.onrender.com/api/guest-registration/
 *   FORM_SECRET    required  same value as FORM_SECRET on Render
 *   PROPERTY_ID    required  property id (Render > securtap-db > PSQL: select id, name from properties;)
 *   TIMEZONE_OFFSET optional default +08:00
 *   CHECK_IN_TIME   optional default 14:00:00
 *   CHECK_OUT_TIME  optional default 11:00:00
 *   MAX_ATTEMPTS    optional default 4
 *   RETRY_DELAY_SECONDS optional default 15
 *   QUESTIONS_JSON  optional JSON that renames form questions, e.g.
 *                   {"firstName":"Given name","checkIn":"Arrival date"}
 */
var DEFAULTS = {
  TIMEZONE_OFFSET: '+08:00', // Philippines / Singapore
  CHECK_IN_TIME: setting('CHECK_IN_TIME'),
  CHECK_OUT_TIME: setting('CHECK_OUT_TIME'),
  MAX_ATTEMPTS: '4',
  RETRY_DELAY_SECONDS: '15'
};

var DEFAULT_QUESTIONS = {
  firstName: 'First name',
  lastName: 'Last name',
  email: 'Email',
  phone: 'Phone number',
  checkIn: 'Check-in date',
  checkOut: 'Check-out date',
  notes: 'Notes'
};

function setting(name) {
  var value = PropertiesService.getScriptProperties().getProperty(name);
  if (value !== null && value !== '') return value;
  if (DEFAULTS.hasOwnProperty(name)) return DEFAULTS[name];
  throw new Error('Missing script property: ' + name);
}

function getQuestions() {
  var questions = {};
  for (var key in DEFAULT_QUESTIONS) questions[key] = DEFAULT_QUESTIONS[key];
  var custom = PropertiesService.getScriptProperties().getProperty('QUESTIONS_JSON');
  if (custom) {
    var parsed = JSON.parse(custom);
    for (var k in parsed) questions[k] = parsed[k];
  }
  return questions;
}

function onFormSubmit(e) {
  var QUESTIONS = getQuestions();
  var maxAttempts = parseInt(setting('MAX_ATTEMPTS'), 10);
  var retryDelayMs = parseInt(setting('RETRY_DELAY_SECONDS'), 10) * 1000;
  var answers = {};
  e.response.getItemResponses().forEach(function (r) {
    answers[r.getItem().getTitle().trim()] = r.getResponse();
  });

  var payload = {
    propertyId: setting('PROPERTY_ID'),
    firstName: answers[QUESTIONS.firstName],
    lastName: answers[QUESTIONS.lastName],
    email: answers[QUESTIONS.email],
    phone: answers[QUESTIONS.phone],
    checkIn: toIso(answers[QUESTIONS.checkIn], setting('CHECK_IN_TIME')),
    checkOut: toIso(answers[QUESTIONS.checkOut], setting('CHECK_OUT_TIME')),
    notes: answers[QUESTIONS.notes]
  };

  // The free Render server may be asleep; retry a few times.
  for (var attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      var res = UrlFetchApp.fetch(setting('API_URL'), {
        method: 'post',
        contentType: 'application/json',
        headers: { 'X-Form-Secret': setting('FORM_SECRET') },
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      });
      var code = res.getResponseCode();
      if (code === 200 || code === 201) return;
      if (code >= 400 && code < 500) { // our data was rejected; retrying will not help
        console.error('Rejected (' + code + '): ' + res.getContentText());
        return;
      }
    } catch (err) {
      console.error('Attempt ' + attempt + ' failed: ' + err);
    }
    Utilities.sleep(retryDelayMs * attempt);
  }
  console.error('Giving up after ' + maxAttempts + ' attempts for ' + payload.firstName + ' ' + payload.lastName);
}

// Form date answers look like "2026-12-01". Returns an ISO timestamp.
function toIso(dateText, time) {
  if (!dateText) return null;
  return dateText + 'T' + time + setting('TIMEZONE_OFFSET');
}
