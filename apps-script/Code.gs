/**
 * Daily Reminder backend. One Google Sheet, no paid host.
 * The phone page parses words and sends the title plus reminder times.
 * A clock trigger (checkReminders) sends what is due.
 *
 * Auth: every call must carry SYNC_KEY from Script Properties. Run setup() once.
 * Never put SYNC_KEY, NTFY_TOPIC, or VAPID keys in the public repo.
 *
 * POST { action, key, ... }   also GET ?action=&key=
 *   get, add, addMany, done, undo, snooze, place, delete, edit, settings,
 *   ack, pending, pushConfig, pushSubscribe, testPush, places, location,
 *   convert
 */

var LIST_ID = 'personal';
var TASK_SHEET = 'Tasks';
var REMINDER_SHEET = 'Reminders';
var SETTINGS_SHEET = 'Settings';
var PUSH_SHEET = 'PushSubs';
var NOTICE_SHEET = 'Notices';
var REMINDER_TZ = 'America/Vancouver';
var NTFY_SERVER = 'https://ntfy.sh/';
var NTFY_TOPIC_PLACEHOLDER = 'REPLACE_WITH_TOPIC_FROM_SCRIPT_PROPERTY';

function setup() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('SYNC_KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty('SYNC_KEY', key);
  }
  ensureSheets_();
  Logger.log('SYNC_KEY: ' + key);
  Logger.log('Add NTFY_TOPIC, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, and WEB_APP_URL in Script properties. Then run installReminderTriggers.');
  return key;
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.connect === '1') return connectPage_();
  return json_(handleRequest_(p));
}

/**
 * One-tap phone connect. Only the script owner, signed in to Google, gets the key:
 * Session.getActiveUser() is empty for anonymous visitors of the public deployment,
 * so they get "Not allowed". Serve it from a second deployment with
 * "Execute as: Me" and "Who has access: Only myself".
 */
function connectPage_() {
  var owner = Session.getEffectiveUser().getEmail();
  var visitor = Session.getActiveUser().getEmail();
  if (!owner || !visitor || visitor.toLowerCase() !== owner.toLowerCase()) {
    return HtmlService.createHtmlOutput('<p style="font:20px sans-serif">Not allowed.</p>');
  }
  var props = PropertiesService.getScriptProperties();
  var api = props.getProperty('WEB_APP_URL') || '';
  var key = props.getProperty('SYNC_KEY') || '';
  var site = props.getProperty('SITE_URL') || 'https://akatyal0207-alt.github.io/daily-reminder/';
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(api) || !key) {
    return HtmlService.createHtmlOutput('<p style="font:20px sans-serif">Set WEB_APP_URL (the public /exec link) and SYNC_KEY in Script properties first.</p>');
  }
  var link = site + '#connect=' + encodeURIComponent(api) + '&key=' + encodeURIComponent(key);
  var safe = link.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  var html = '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<div style="font:20px sans-serif;padding:20px;max-width:480px;margin:auto">' +
    '<h1 style="font-size:26px">Daily Reminder</h1>' +
    '<p>Tap the big button to connect this phone to your list.</p>' +
    '<a href="' + safe + '" target="_top" style="display:block;text-align:center;background:#0B5340;color:#fff;padding:20px;border-radius:16px;text-decoration:none;font-weight:700">Open Daily Reminder</a>' +
    '<p style="margin-top:24px;font-size:16px">iPhone home-screen app: tap Copy, open the app, and paste into the Sync key box.</p>' +
    '<input id="l" readonly value="' + safe + '" style="width:100%;font-size:14px;padding:10px">' +
    '<button id="c" style="margin-top:10px;font-size:18px;padding:14px 20px;border-radius:12px">Copy</button>' +
    '<script>document.getElementById("c").onclick=function(){var i=document.getElementById("l");i.select();try{document.execCommand("copy");}catch(e){}this.textContent="Copied";};<\/script>' +
    '</div>';
  return HtmlService.createHtmlOutput(html).setTitle('Connect Daily Reminder')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse((e.postData && e.postData.contents) || '{}'); } catch (err) { body = {}; }
  var merged = {};
  var params = (e && e.parameter) || {};
  Object.keys(params).forEach(function (k) { merged[k] = params[k]; });
  Object.keys(body).forEach(function (k) { merged[k] = body[k]; });
  return json_(handleRequest_(merged));
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function handleRequest_(body) {
  try {
    if (body.action === 'ping') return { ok: true, app: 'daily-reminder' };
    var expected = PropertiesService.getScriptProperties().getProperty('SYNC_KEY');
    if (!expected || String(body.key || '') !== expected) return { ok: false, error: 'unauthorized' };
    ensureSheets_();
    if (body.action === 'get' || body.action === 'pending') return readSnapshot_(body.action === 'pending');
    if (body.action === 'add') return addTask_(body);
    if (body.action === 'addMany') return addMany_(body);
    if (body.action === 'done' || body.action === 'undo') return setStatus_(body.taskId, body.action === 'done' ? 'done' : 'pending');
    if (body.action === 'snooze') return snooze_(body);
    if (body.action === 'place') return savePlace_(body);
    if (body.action === 'delete') return deleteTask_(body.taskId);
    if (body.action === 'edit') return editTask_(body);
    if (body.action === 'settings') return saveSettings_(body);
    if (body.action === 'ack') return ack_(body.noticeId);
    if (body.action === 'pushConfig') return pushConfig_();
    if (body.action === 'pushSubscribe') return pushSubscribe_(body);
    if (body.action === 'testPush') return testPush_();
    if (body.action === 'places') return searchPlaces_(body.q);
    if (body.action === 'location') return checkLocation_(body);
    if (body.action === 'translate' || body.action === 'convert') return convertText_(body);
    return { ok: false, error: 'unknown action' };
  } catch (err) {
    return { ok: false, error: 'Something went wrong. Try again.' };
  }
}

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }

function ensureSheets_() {
  migrateTextFormat_();
  sheet_(TASK_SHEET, ['id', 'listId', 'title', 'status', 'source', 'createdAt', 'completedAt']);
  sheet_(REMINDER_SHEET, ['id', 'taskId', 'dueAt', 'repeat', 'kind', 'onlyIfPending', 'locationName', 'lat', 'lng', 'radius', 'status', 'sentAt']);
  sheet_(SETTINGS_SHEET, ['language', 'morningTime', 'snoozeMinutes', 'textSize', 'morningSentOn']);
  sheet_(PUSH_SHEET, ['endpoint', 'p256dh', 'auth', 'device', 'updatedAt']);
  sheet_(NOTICE_SHEET, ['id', 'taskId', 'title', 'body', 'createdAt', 'ackedAt']);
  if (sheet_(SETTINGS_SHEET, []).getLastRow() < 2) {
    sheet_(SETTINGS_SHEET, []).appendRow(['en', '08:00', 60, 'large', '']);
  }
}

function sheet_(name, headers) {
  var sh = ss_().getSheetByName(name);
  if (!sh) {
    sh = ss_().insertSheet(name);
    plainText_(sh);
    if (headers.length) sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  return sh;
}

// Plain text cells, so Sheets never turns "08:00" or "2026-12-16" into a date.
function plainText_(sh) {
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).setNumberFormat('@');
}

// One time on old sheets: switch every tab to plain text and repair the Settings row.
function migrateTextFormat_() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('TEXT_FORMAT_V') === '1') return;
  if (!ss_().getSheetByName(SETTINGS_SHEET)) { props.setProperty('TEXT_FORMAT_V', '1'); return; }
  [TASK_SHEET, REMINDER_SHEET, SETTINGS_SHEET, PUSH_SHEET, NOTICE_SHEET].forEach(function (name) {
    var sh = ss_().getSheetByName(name);
    if (sh) plainText_(sh);
  });
  saveSettingsRow_(settings_());
  props.setProperty('TEXT_FORMAT_V', '1');
}

// "HH:MM" from "08:00", "8:00:00", a Date, or "Sat Dec 30 1899 08:00:00 GMT-0800".
function timeText_(v) {
  var m = null;
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v)) {
    return Utilities.formatDate(v, ss_().getSpreadsheetTimeZone() || REMINDER_TZ, 'HH:mm');
  }
  var text = String(v == null ? '' : v).trim();
  m = text.match(/^(\d{1,2}):(\d{2})/) || text.match(/(\d{1,2}):(\d{2}):\d{2}/);
  if (!m) return '08:00';
  return ('0' + Math.min(23, Number(m[1]))).slice(-2) + ':' + ('0' + Math.min(59, Number(m[2]))).slice(-2);
}

// "yyyy-MM-dd" (local day key) from text or a Date.
function dayText_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v)) {
    return Utilities.formatDate(v, REMINDER_TZ, 'yyyy-MM-dd');
  }
  var text = String(v == null ? '' : v).trim();
  var m = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[0] : '';
}

// ISO text from text or a Date (for createdAt, dueAt, sentAt and similar).
function isoText_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v)) return v.toISOString();
  return v == null ? '' : String(v);
}

function rows_(name) {
  var sh = sheet_(name, []);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var width = sh.getLastColumn();
  return sh.getRange(2, 1, last - 1, width).getValues();
}

function writeBody_(name, values) {
  var sh = sheet_(name, []);
  var last = sh.getLastRow();
  var width = Math.max(sh.getLastColumn(), (values[0] || []).length, 1);
  if (last >= 2) sh.getRange(2, 1, last - 1, width).clearContent();
  if (!values.length) return;
  sh.getRange(2, 1, values.length, values[0].length).setValues(values);
}

function settings_() {
  var row = rows_(SETTINGS_SHEET)[0] || ['en', '08:00', 60, 'large', ''];
  var language = String(row[0] || 'en');
  return {
    language: ['en', 'hi', 'hinglish'].indexOf(language) === -1 ? 'en' : language,
    morningTime: timeText_(row[1] || '08:00'),
    snoozeMinutes: Number(row[2]) || 60,
    textSize: String(row[3]) === 'extra' ? 'extra' : 'large',
    morningSentOn: dayText_(row[4])
  };
}

function saveSettingsRow_(s) {
  var sh = sheet_(SETTINGS_SHEET, []);
  sh.getRange(2, 1, 1, 5).setNumberFormat('@');
  writeBody_(SETTINGS_SHEET, [[String(s.language || 'en'), timeText_(s.morningTime), String(Number(s.snoozeMinutes) || 60), String(s.textSize || 'large'), dayText_(s.morningSentOn)]]);
}

function reminderFromRow_(row) {
  return {
    id: String(row[0]), taskId: String(row[1]), dueAt: row[2] ? isoText_(row[2]) : null,
    repeat: row[3] ? String(row[3]) : null, kind: String(row[4] || 'time'),
    onlyIfPending: String(row[5]) === '1' || row[5] === true,
    locationName: row[6] ? safePlace_(String(row[6])) : null,
    lat: row[7] === '' || row[7] == null ? null : Number(row[7]),
    lng: row[8] === '' || row[8] == null ? null : Number(row[8]),
    radius: Number(row[9] || 250), status: String(row[10] || 'scheduled'),
    sentAt: row[11] ? isoText_(row[11]) : null
  };
}

function reminderToRow_(r) {
  return [r.id, r.taskId, r.dueAt || '', r.repeat || '', r.kind || 'time', r.onlyIfPending ? '1' : '0', r.locationName || '', r.lat == null ? '' : r.lat, r.lng == null ? '' : r.lng, r.radius || 250, r.status || 'scheduled', r.sentAt || ''];
}

function taskFromRow_(row) {
  return {
    id: String(row[0]), listId: String(row[1] || LIST_ID), title: safeTitle_(row[2]),
    status: String(row[3] || 'pending'), source: String(row[4] || ''),
    createdAt: isoText_(row[5] || ''), completedAt: row[6] ? isoText_(row[6]) : null
  };
}

function taskToRow_(t) {
  return [t.id, t.listId || LIST_ID, t.title, t.status, t.source || '', t.createdAt, t.completedAt || ''];
}

function allTasks_() { return rows_(TASK_SHEET).filter(function (r) { return r[0]; }).map(taskFromRow_); }
function allReminders_() { return rows_(REMINDER_SHEET).filter(function (r) { return r[0]; }).map(reminderFromRow_); }

function readSnapshot_(pendingOnly) {
  var tasks = allTasks_();
  var reminders = allReminders_().filter(function (r) { return r.status !== 'cancelled'; });
  var notices = rows_(NOTICE_SHEET).filter(function (r) { return r[0] && !r[5]; }).map(function (r) {
    return { id: String(r[0]), taskId: r[1] ? String(r[1]) : null, title: safeTitle_(r[2]), body: safeTitle_(r[3]), createdAt: isoText_(r[4]) };
  });
  var s = settings_();
  var view = tasks.map(function (task) {
    return { id: task.id, listId: task.listId, title: task.title, status: task.status, source: task.source, createdAt: task.createdAt, completedAt: task.completedAt, reminders: reminders.filter(function (r) { return r.taskId === task.id; }) };
  });
  var topic = topic_();
  if (pendingOnly) return { ok: true, notices: notices.slice(0, 3) };
  return {
    ok: true,
    tasks: view,
    user: { language: s.language, morningTime: s.morningTime, snoozeMinutes: s.snoozeMinutes, textSize: s.textSize },
    notices: notices,
    ntfyUrl: topic ? (NTFY_SERVER + topic) : ''
  };
}

// Saved task text is never in Hindi script: Devanagari becomes romanized Hinglish.
function safeTitle_(value) {
  var text = String(value || '').trim();
  if (hasDevanagari(text)) text = romanizeHinglish(text);
  return text.replace(/[\u0900-\u097F]/g, '').replace(/\s+/g, ' ').trim();
}

function safePlace_(value) {
  var text = String(value || '');
  return hasDevanagari(text) ? romanizeHinglish(text) : text;
}

function addTask_(body) {
  var title = safeTitle_(body.title);
  if (!title) return { ok: false, error: 'What should I remind you about? Type the task, then the time.' };
  var task = { id: Utilities.getUuid(), listId: LIST_ID, title: title.slice(0, 240), status: 'pending', source: String(body.source || 'type'), createdAt: new Date().toISOString(), completedAt: '' };
  sheet_(TASK_SHEET, []).appendRow(taskToRow_(task));
  (body.reminders || []).forEach(function (reminder) { appendReminder_(task.id, reminder); });
  return { ok: true, task: readSnapshot_(false).tasks.filter(function (item) { return item.id === task.id; })[0] };
}

function appendReminder_(taskId, reminder) {
  var needsPlace = reminder.kind === 'location' && (reminder.lat == null || reminder.lat === '');
  var row = {
    id: Utilities.getUuid(), taskId: taskId, dueAt: reminder.dueAt || '', repeat: reminder.repeat || '',
    kind: reminder.kind || 'time', onlyIfPending: reminder.onlyIfPending, locationName: reminder.locationName || '',
    lat: reminder.lat, lng: reminder.lng, radius: reminder.radius || 250,
    status: needsPlace ? 'needs_place' : 'scheduled', sentAt: ''
  };
  // A timed reminder with no real time is not saved (a task may have no time at all).
  if (row.kind !== 'location') {
    var due = row.dueAt ? new Date(row.dueAt) : null;
    if (!due || isNaN(due.getTime())) return;
  } else {
    row.locationName = safePlace_(row.locationName);
    if (!String(row.locationName || '').trim() && (row.lat == null || row.lat === '')) return;
  }
  sheet_(REMINDER_SHEET, []).appendRow(reminderToRow_(row));
}

function addMany_(body) {
  var tasks = [];
  (body.items || []).slice(0, 100).forEach(function (item) {
    var made = addTask_({ title: item.title, reminders: item.reminders || [], source: 'paste' });
    if (made.task) tasks.push(made.task);
  });
  return { ok: true, tasks: tasks };
}

function setStatus_(taskId, status) {
  var tasks = allTasks_();
  var found = false;
  tasks.forEach(function (task) {
    if (task.id !== String(taskId)) return;
    task.status = status;
    task.completedAt = status === 'done' ? new Date().toISOString() : '';
    found = true;
  });
  if (!found) return { ok: false, error: 'That task is gone.' };
  writeBody_(TASK_SHEET, tasks.map(taskToRow_));
  if (status === 'done') ackTask_(taskId);
  return { ok: true };
}

function snooze_(body) {
  var dueAt = snoozeUntil(new Date(), { minutes: Number(body.minutes || settings_().snoozeMinutes || 60), tomorrow: body.tomorrow === true || body.tomorrow === 'true' });
  var reminders = allReminders_();
  var found = null;
  reminders.forEach(function (reminder) {
    if (reminder.taskId === String(body.taskId) && reminder.kind === 'time') found = reminder;
  });
  if (!found) {
    appendReminder_(body.taskId, { kind: 'time', dueAt: dueAt, status: 'scheduled' });
  } else {
    found.dueAt = dueAt;
    found.status = 'scheduled';
    found.sentAt = '';
    writeBody_(REMINDER_SHEET, reminders.map(reminderToRow_));
  }
  ackTask_(body.taskId);
  return { ok: true };
}

function savePlace_(body) {
  var reminders = allReminders_();
  var found = null;
  reminders.forEach(function (reminder) {
    if (reminder.taskId === String(body.taskId) && reminder.kind === 'location' && reminder.status !== 'cancelled') found = reminder;
  });
  if (!found) {
    appendReminder_(body.taskId, { kind: 'location', locationName: body.name, lat: Number(body.lat), lng: Number(body.lng), radius: Number(body.radius) || 250 });
  } else {
    found.locationName = String(body.name || 'Here').slice(0, 80);
    found.lat = Number(body.lat);
    found.lng = Number(body.lng);
    found.radius = Number(body.radius) || 250;
    found.status = 'scheduled';
    writeBody_(REMINDER_SHEET, reminders.map(reminderToRow_));
  }
  return { ok: true };
}

function deleteTask_(taskId) {
  writeBody_(TASK_SHEET, allTasks_().filter(function (task) { return task.id !== String(taskId); }).map(taskToRow_));
  writeBody_(REMINDER_SHEET, allReminders_().filter(function (reminder) { return reminder.taskId !== String(taskId); }).map(reminderToRow_));
  return { ok: true };
}

// Change the words and the time. Location reminders stay. A repeating time
// reminder keeps its repeat. Clearing the time cancels only the time reminders.
function editTask_(body) {
  var title = safeTitle_(body.title);
  if (!title) return { ok: false, error: 'What should I remind you about? Type the task, then the time.' };
  var tasks = allTasks_();
  var task = null;
  tasks.forEach(function (item) { if (item.id === String(body.taskId)) task = item; });
  if (!task) return { ok: false, error: 'That task is gone.' };
  task.title = title.slice(0, 240);
  writeBody_(TASK_SHEET, tasks.map(taskToRow_));

  var reminders = allReminders_();
  var timed = null;
  reminders.forEach(function (reminder) {
    if (reminder.taskId === task.id && reminder.kind === 'time' && reminder.status !== 'cancelled' && !timed) timed = reminder;
  });
  if (body.clearTime === true || body.clearTime === 'true') {
    reminders.forEach(function (reminder) {
      if (reminder.taskId === task.id && reminder.kind === 'time' && reminder.status !== 'cancelled') reminder.status = 'cancelled';
    });
    writeBody_(REMINDER_SHEET, reminders.map(reminderToRow_));
  } else if (body.dueAt) {
    var due = new Date(body.dueAt);
    if (isNaN(due.getTime())) return { ok: false, error: 'That time is not valid.' };
    if (timed) {
      timed.dueAt = due.toISOString();
      timed.status = 'scheduled';
      timed.sentAt = '';
      writeBody_(REMINDER_SHEET, reminders.map(reminderToRow_));
    } else {
      appendReminder_(task.id, { kind: 'time', dueAt: due.toISOString() });
    }
  }
  return { ok: true, task: readSnapshot_(false).tasks.filter(function (item) { return item.id === task.id; })[0] };
}

// Morning list: overdue pending tasks first, each marked overdue, then the rest.
function morningSummaryText_(tasks, reminders, now) {
  var pending = tasks.filter(function (task) { return task.status === 'pending'; });
  var overdue = [];
  var today = [];
  pending.forEach(function (task) {
    var open = reminders.filter(function (reminder) {
      return reminder.taskId === task.id && reminder.kind !== 'location' && reminder.status !== 'cancelled' && reminder.dueAt;
    });
    var scheduled = open.filter(function (reminder) { return reminder.status === 'scheduled'; });
    var relevant = scheduled.length ? scheduled : open;
    var late = relevant.some(function (reminder) {
      var due = new Date(reminder.dueAt);
      return !isNaN(due.getTime()) && localDayOffset(now, due) < 0;
    });
    if (late) overdue.push(task.title + ' (overdue)');
    else today.push(task.title);
  });
  var parts = [];
  if (overdue.length) parts.push('Overdue: ' + overdue.join(', '));
  if (today.length) {
    var shown = today.slice(0, 5);
    var extra = today.length > 5 ? ' and ' + (today.length - 5) + ' more' : '';
    parts.push((overdue.length ? 'Today: ' : '') + shown.join(', ') + extra);
  }
  if (!parts.length) return '';
  return pending.length + ': ' + parts.join('. ');
}

function saveSettings_(body) {
  var s = settings_();
  if (['en', 'hi', 'hinglish'].indexOf(body.language) !== -1) s.language = body.language;
  if (/^\d{1,2}:\d{2}$/.test(String(body.morningTime || ''))) s.morningTime = timeText_(body.morningTime);
  if ([15, 60, 1440].indexOf(Number(body.snoozeMinutes)) !== -1) s.snoozeMinutes = Number(body.snoozeMinutes);
  if (body.textSize === 'extra' || body.textSize === 'large') s.textSize = body.textSize;
  saveSettingsRow_(s);
  return { ok: true, user: { language: s.language, morningTime: s.morningTime, snoozeMinutes: s.snoozeMinutes, textSize: s.textSize } };
}

function ack_(noticeId) {
  var rows = rows_(NOTICE_SHEET);
  rows.forEach(function (row) { if (String(row[0]) === String(noticeId)) row[5] = new Date().toISOString(); });
  if (rows.length) writeBody_(NOTICE_SHEET, rows);
  return { ok: true };
}

function ackTask_(taskId) {
  var rows = rows_(NOTICE_SHEET);
  var now = new Date().toISOString();
  rows.forEach(function (row) { if (String(row[1]) === String(taskId) && !row[5]) row[5] = now; });
  if (rows.length) writeBody_(NOTICE_SHEET, rows);
}

function pushConfig_() {
  var cfg = vapidConfig_();
  if (!cfg) return { ok: false, error: 'no_vapid' };
  return { ok: true, publicKey: cfg.publicKey };
}

function vapidConfig_() {
  var props = PropertiesService.getScriptProperties();
  var publicKey = String(props.getProperty('VAPID_PUBLIC_KEY') || '').trim();
  var privateKey = String(props.getProperty('VAPID_PRIVATE_KEY') || '').trim();
  var subject = String(props.getProperty('VAPID_SUBJECT') || '').trim();
  if (!publicKey || !privateKey || subject.indexOf('mailto:') !== 0) return null;
  if (publicKey.indexOf('REPLACE_') === 0 || privateKey.indexOf('REPLACE_') === 0) return null;
  return { publicKey: publicKey, privateKey: privateKey, subject: subject };
}

function pushSubscribe_(body) {
  var sub = (body && body.subscription) || {};
  var endpoint = String(sub.endpoint || '');
  var keys = sub.keys || {};
  if (!/^https:\/\/[^ ]+$/.test(endpoint)) return { ok: false, error: 'bad_subscription' };
  var rows = rows_(PUSH_SHEET).filter(function (row) { return String(row[0]) && String(row[0]) !== endpoint; });
  rows.push([endpoint, String(keys.p256dh || ''), String(keys.auth || ''), '', new Date().toISOString()]);
  writeBody_(PUSH_SHEET, rows);
  return { ok: true };
}

function testPush_() {
  var task = allTasks_().filter(function (item) { return item.status === 'pending'; })[0] || { id: 'test', title: 'Test reminder' };
  addNotice_(task);
  webPushBroadcast_();
  return readSnapshot_(false);
}

function searchPlaces_(q) {
  q = String(q || '').trim();
  if (q.length < 2) return { ok: true, places: [] };
  try {
    var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=' + encodeURIComponent(q);
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'DailyReminder/1.0 (personal reminder)', 'Accept-Language': 'en' } });
    if (res.getResponseCode() !== 200) return { ok: true, places: [], error: 'Place search is not available right now. You can use your current spot.' };
    var data = JSON.parse(res.getContentText());
    return { ok: true, places: (data || []).slice(0, 5).map(function (place) { return { name: place.display_name, lat: Number(place.lat), lng: Number(place.lon) }; }) };
  } catch (err) {
    return { ok: true, places: [], error: 'Place search is not available right now. You can use your current spot.' };
  }
}

function checkLocation_(body) {
  var lat = Number(body.lat);
  var lng = Number(body.lng);
  var fired = [];
  if (!isFinite(lat) || !isFinite(lng)) return { ok: true, fired: fired };
  var reminders = allReminders_();
  var changed = false;
  reminders.forEach(function (reminder) {
    if (reminder.kind !== 'location' || reminder.status !== 'scheduled' || reminder.lat == null) return;
    var distance = haversine_(lat, lng, reminder.lat, reminder.lng);
    if (distance > (reminder.radius || 250)) return;
    var task = allTasks_().filter(function (item) { return item.id === reminder.taskId; })[0];
    if (!task || task.status === 'done') { reminder.status = 'cancelled'; changed = true; return; }
    addNotice_(task);
    reminder.status = 'sent';
    reminder.sentAt = new Date().toISOString();
    changed = true;
    fired.push({ id: task.id, title: task.title });
  });
  if (changed) writeBody_(REMINDER_SHEET, reminders.map(reminderToRow_));
  return { ok: true, fired: fired };
}

function haversine_(lat1, lng1, lat2, lng2) {
  var r = 6371000;
  var dLat = (lat2 - lat1) * Math.PI / 180;
  var dLng = (lng2 - lng1) * Math.PI / 180;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * r * Math.asin(Math.sqrt(a));
}

function topic_() {
  var topic = String(PropertiesService.getScriptProperties().getProperty('NTFY_TOPIC') || '').trim();
  if (!topic || topic === NTFY_TOPIC_PLACEHOLDER || topic.indexOf('REPLACE_') === 0) return '';
  return topic;
}

function addNotice_(task) {
  var s = settings_();
  var question = s.language === 'en' ? 'Did this get done?' : 'Kya yeh ho gaya?';
  sheet_(NOTICE_SHEET, []).appendRow([Utilities.getUuid(), task.id, 'Daily Reminder', question + ' ' + task.title, new Date().toISOString(), '']);
}

function deliver_(task) {
  addNotice_(task);
  var push = { ok: 0 };
  try { push = webPushBroadcast_(); } catch (err) { push = { ok: 0 }; }
  var fallback = String(PropertiesService.getScriptProperties().getProperty('NTFY_FALLBACK') || '').trim().toLowerCase();
  if (!(push.ok > 0 && fallback === 'off')) sendNtfy_(task);
}

function sendNtfy_(task) {
  var topic = topic_();
  if (!topic) return { ok: false, status: 0 };
  var props = PropertiesService.getScriptProperties();
  var web = String(props.getProperty('WEB_APP_URL') || '').trim();
  var key = String(props.getProperty('SYNC_KEY') || '');
  var minutes = settings_().snoozeMinutes || 60;
  var question = settings_().language === 'en' ? 'Did this get done?' : 'Kya yeh ho gaya?';
  var headers = { Title: 'Daily Reminder', Priority: 'high', Tags: 'alarm_clock' };
  if (web && key) {
    var base = web + (web.indexOf('?') === -1 ? '?' : '&');
    headers.Actions = 'http, Done, ' + base + 'action=done&taskId=' + encodeURIComponent(task.id) + '&key=' + encodeURIComponent(key) + ', method=POST; http, Not yet, ' + base + 'action=snooze&taskId=' + encodeURIComponent(task.id) + '&minutes=' + minutes + '&key=' + encodeURIComponent(key) + ', method=POST';
  }
  try {
    var res = UrlFetchApp.fetch(NTFY_SERVER + encodeURIComponent(topic), {
      method: 'post', contentType: 'text/plain; charset=utf-8', payload: question + ' ' + task.title,
      headers: headers, muteHttpExceptions: true
    });
    var status = res.getResponseCode();
    if (status === 429) {
      Utilities.sleep(2000);
      res = UrlFetchApp.fetch(NTFY_SERVER + encodeURIComponent(topic), {
        method: 'post', contentType: 'text/plain; charset=utf-8', payload: question + ' ' + task.title,
        headers: headers, muteHttpExceptions: true
      });
      status = res.getResponseCode();
    }
    return { ok: status >= 200 && status < 300, status: status };
  } catch (err) {
    return { ok: false, status: -1 };
  }
}

function webPushAuthorization_(endpoint, vapid) {
  var aud = String(endpoint).match(/^(https:\/\/[^\/]+)/);
  if (!aud || !vapid) return null;
  var exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  var jwt = es256SignJwt_(vapid.privateKey, { aud: aud[1], exp: exp, sub: vapid.subject });
  return 'vapid t=' + jwt + ',k=' + vapid.publicKey;
}

function webPushBroadcast_() {
  var vapid = vapidConfig_();
  if (!vapid) return { attempted: 0, ok: 0 };
  var rows = rows_(PUSH_SHEET).filter(function (row) { return row[0]; });
  var keep = [];
  var ok = 0;
  rows.forEach(function (row) {
    var endpoint = String(row[0]);
    var auth = webPushAuthorization_(endpoint, vapid);
    if (!auth) { keep.push(row); return; }
    try {
      var res = UrlFetchApp.fetch(endpoint, { method: 'post', headers: { Authorization: auth, TTL: '3600', Urgency: 'high' }, muteHttpExceptions: true });
      var status = res.getResponseCode();
      if (status === 404 || status === 410) return;
      keep.push(row);
      if (status === 200 || status === 201 || status === 202) ok++;
    } catch (err) { keep.push(row); }
  });
  writeBody_(PUSH_SHEET, keep);
  return { attempted: rows.length, ok: ok };
}

/** Run from the editor. Safe to run again. Does not write secrets. */
function installReminderTriggers() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'checkReminders') ScriptApp.deleteTrigger(triggers[i]);
  }
  ScriptApp.newTrigger('checkReminders').timeBased().everyMinutes(5).create();
  Logger.log('checkReminders will run about every 5 minutes. Set the project time zone to America/Vancouver. Clock triggers can be a few minutes late.');
  return 'installed';
}

function testNtfy() {
  return sendNtfy_({ id: 'test', title: 'Test reminder' });
}

function testWebPush() {
  return webPushBroadcast_();
}

/** Time-driven. Finds due reminders, sends them, and rolls repeats forward. */
function checkReminders() {
  ensureSheets_();
  var now = new Date();
  var tasks = allTasks_();
  var byId = {};
  tasks.forEach(function (task) { byId[task.id] = task; });
  var reminders = allReminders_();
  var plan = planTick(reminders, byId, now.toISOString());
  plan.cancel.forEach(function (id) {
    reminders.forEach(function (reminder) { if (reminder.id === id) reminder.status = 'cancelled'; });
  });
  plan.send.forEach(function (item) {
    var task = byId[item.reminder.taskId];
    if (item.reopen && task) { task.status = 'pending'; task.completedAt = ''; }
    item.reminder.status = 'sent';
    item.reminder.sentAt = now.toISOString();
    if (task) deliver_(task);
  });
  plan.follow.forEach(function (follow) {
    reminders.push({
      id: Utilities.getUuid(), taskId: follow.taskId, dueAt: follow.dueAt, repeat: follow.repeat,
      kind: 'time', onlyIfPending: false, locationName: '', lat: '', lng: '', radius: 250, status: 'scheduled', sentAt: ''
    });
  });
  writeBody_(TASK_SHEET, tasks.map(taskToRow_));
  writeBody_(REMINDER_SHEET, reminders.map(reminderToRow_));
  var s = settings_();
  var morning = morningIsDue(now, s.morningTime, s.morningSentOn);
  if (morning.due) {
    s.morningSentOn = morning.day;
    saveSettingsRow_(s);
    var summary = morningSummaryText_(tasks, reminders, now);
    if (summary) {
      sheet_(NOTICE_SHEET, []).appendRow([Utilities.getUuid(), '', 'Today', summary, now.toISOString(), '']);
      sendNtfy_({ id: 'morning', title: summary });
      webPushBroadcast_();
    }
  }
  return { sent: plan.send.length };
}


// Convert between Hinglish and English with the free built-in LanguageApp.
//   { action: 'convert', text, to: 'en' | 'hi', devanagari?: hidden original }
// to 'en': Hinglish/Hindi -> English. Uses the hidden Devanagari original when given.
// to 'hi': English -> Hinglish, returned romanized (Latin letters).
// The reply never contains Devanagari in `text`; `devanagari` is only returned for
// the phone to keep in memory for a more accurate convert back.
// ---- Convert helpers: keep the hidden original honest and catch bad translations ----
function wordCount_(s) {
  return String(s || '').trim().split(/\s+/).filter(String).length;
}
function sameSentence_(hidden, text) {
  if (hasDevanagari(text)) return true;
  var a = wordCount_(romanizeHinglish(hidden));
  var b = wordCount_(text);
  if (!a || !b) return false;
  return Math.abs(a - b) <= Math.max(1, Math.round(b * 0.25));
}
function looksOff_(en, src) {
  var out = String(en || '').toLowerCase();
  var input = String(src || '').toLowerCase();
  if (!out) return true;
  if (out === input) return true;
  // Known misreads of romanized Hinglish.
  if (/\b(the )?person\b/.test(out) && /\bparso(n|n ko)?\b/.test(input)) return true;
  if (/\bkal\b/.test(input) && !/\btomorrow|yesterday\b/.test(out)) return true;
  if (/\b(ticket|tikat)\b/.test(input) && !/\bticket/.test(out)) return true;
  if (hasDevanagari(en)) return true;
  return false;
}
function translateRoman_(text) {
  // Romanized Hinglish: source 'hi' tested best on the live translator; retry with
  // auto-detect when the result looks wrong, and keep the better one.
  var a = '';
  try { a = String(LanguageApp.translate(text, 'hi', 'en') || '').trim(); } catch (e1) { a = ''; }
  if (a && !looksOff_(a, text)) return a;
  var b = '';
  try { b = String(LanguageApp.translate(text, '', 'en') || '').trim(); } catch (e2) { b = ''; }
  if (b && !looksOff_(b, text)) return b;
  return a || b;
}

function convertText_(body) {
  var text = String(body.text || '').trim().slice(0, 1000);
  var to = String(body.to || 'en') === 'hi' ? 'hi' : 'en';
  if (!text) return { ok: false, error: 'Nothing to convert.' };
  try {
    if (to === 'hi') {
      var hi = String(LanguageApp.translate(text, 'en', 'hi') || '').trim();
      var roman = romanizeHinglish(hi);
      if (!roman) return { ok: false, error: 'Could not convert that. Try again.' };
      return { ok: true, text: roman, devanagari: hasDevanagari(hi) ? hi : '', to: 'hi' };
    }
    var hidden = String(body.devanagari || '').trim();
    // A hidden original that is not the same sentence as the text (stale or partial) is ignored.
    if (hidden && !sameSentence_(hidden, text)) hidden = '';
    var en = '';
    if (hasDevanagari(text)) {
      en = String(LanguageApp.translate(text, 'hi', 'en') || '').trim();
    } else if (hidden && hasDevanagari(hidden)) {
      en = String(LanguageApp.translate(hidden, 'hi', 'en') || '').trim();
      // If the Devanagari result looks off, also try the romanized text.
      if (!en || looksOff_(en, text)) {
        var alt = translateRoman_(text);
        if (alt && (!en || looksOff_(en, text))) en = alt;
      }
    } else {
      en = translateRoman_(text);
    }
    if (hasDevanagari(en)) en = romanizeHinglish(en);
    en = en.replace(/[\u0900-\u097F]/g, '').trim();
    if (!en) return { ok: false, error: 'Could not convert that. Try again.' };
    // Capitalize the first letter, like a typed task.
    en = en.charAt(0).toUpperCase() + en.slice(1);
    return { ok: true, text: en, to: 'en' };
  } catch (err) {
    return { ok: false, error: 'Translation is not available right now. Try again in a minute.' };
  }
}

// ---- Devanagari -> romanized Hinglish (same rules as site/lib/hinglish.js) ----
// Devanagari -> natural romanized Hinglish (Latin letters), for showing and saving.
// Not academic IAST: "kal subah 5 baje doodh lena". Handles schwa deletion and
// nasal marks, keeps digits, and leaves Latin words and punctuation alone.

var DEVANAGARI = /[\u0900-\u097F]/;

const WORDS = {
  "\u0915\u0932": "kal", "\u0906\u091C": "aaj", "\u092A\u0930\u0938\u094B\u0902": "parson", "\u092A\u0930\u0938\u094B": "parson",
  "\u0938\u0941\u092C\u0939": "subah", "\u0926\u094B\u092A\u0939\u0930": "dopahar", "\u0936\u093E\u092E": "shaam", "\u0930\u093E\u0924": "raat", "\u092C\u091C\u0947": "baje",
  "\u0926\u0942\u0927": "doodh", "\u0932\u0947\u0928\u093E": "lena", "\u0932\u0947\u0928\u0940": "leni", "\u0932\u0947\u0928\u0947": "lene", "\u0932\u094B": "lo",
  "\u0915\u0930\u0928\u093E": "karna", "\u0915\u0930\u0928\u0940": "karni", "\u0915\u0930\u0928\u0947": "karne", "\u0915\u0930\u094B": "karo", "\u0915\u0930\u0947\u0902": "karen",
  "\u091C\u093E\u0928\u093E": "jaana", "\u091C\u093E\u0928\u0940": "jaani", "\u0906\u0928\u093E": "aana", "\u0926\u0947\u0928\u093E": "dena", "\u0926\u0947\u0928\u0940": "deni",
  "\u092D\u0930\u0928\u093E": "bharna", "\u0932\u093E\u0928\u093E": "laana", "\u092D\u0947\u091C\u0928\u093E": "bhejna", "\u092A\u0922\u093C\u0928\u093E": "padhna", "\u092A\u0922\u093C\u0928\u0940": "padhni",
  "\u0916\u093E\u0928\u093E": "khana", "\u092A\u0940\u0928\u093E": "peena", "\u0938\u094B\u0928\u093E": "sona", "\u0909\u0920\u0928\u093E": "uthna", "\u092E\u093F\u0932\u0928\u093E": "milna",
  "\u0926\u0947\u0916\u0928\u093E": "dekhna", "\u092C\u094B\u0932\u0928\u093E": "bolna", "\u092A\u0942\u091B\u0928\u093E": "poochhna", "\u0930\u0916\u0928\u093E": "rakhna", "\u0927\u094B\u0928\u093E": "dhona",
  "\u0916\u0930\u0940\u0926\u0928\u093E": "khareedna", "\u0916\u093C\u0930\u0940\u0926\u0928\u093E": "khareedna", "\u092D\u0942\u0932\u0928\u093E": "bhoolna", "\u0928\u093F\u0915\u093E\u0932\u0928\u093E": "nikaalna",
  "\u0939\u0948": "hai", "\u0939\u0948\u0902": "hain", "\u0925\u093E": "tha", "\u0925\u0940": "thi", "\u0925\u0947": "the", "\u0939\u094B\u0917\u093E": "hoga", "\u0939\u094B\u0917\u0940": "hogi",
  "\u0939\u094B": "ho", "\u0917\u092F\u093E": "gaya", "\u0917\u0908": "gayi", "\u0917\u092F\u0940": "gayi", "\u0917\u090F": "gaye", "\u0939\u0941\u0906": "hua", "\u0939\u0941\u0908": "hui",
  "\u0915\u094B": "ko", "\u0915\u093E": "ka", "\u0915\u0940": "ki", "\u0915\u0947": "ke", "\u0938\u0947": "se", "\u092E\u0947\u0902": "mein", "\u092A\u0930": "par", "\u092A\u0947": "pe",
  "\u0914\u0930": "aur", "\u092F\u093E": "ya", "\u092D\u0940": "bhi", "\u0924\u094B": "to", "\u0939\u0940": "hi", "\u0928\u0939\u0940\u0902": "nahi", "\u0928\u093E": "na", "\u092E\u0924": "mat",
  "\u092E\u0948\u0902": "main", "\u092E\u0941\u091D\u0947": "mujhe", "\u092E\u0941\u091D\u0915\u094B": "mujhko", "\u092E\u0947\u0930\u093E": "mera", "\u092E\u0947\u0930\u0940": "meri", "\u092E\u0947\u0930\u0947": "mere",
  "\u0939\u092E": "hum", "\u0939\u092E\u0947\u0902": "humein", "\u0939\u092E\u093E\u0930\u093E": "hamara", "\u0906\u092A": "aap", "\u0924\u0941\u092E": "tum", "\u092F\u0939": "yeh", "\u092F\u0947": "ye",
  "\u0935\u0939": "woh", "\u0935\u094B": "wo", "\u0907\u0938": "is", "\u0909\u0938": "us", "\u0915\u094D\u092F\u093E": "kya", "\u0915\u092C": "kab", "\u0915\u0939\u093E\u0901": "kahan",
  "\u0915\u0939\u093E\u0902": "kahan", "\u0915\u094C\u0928": "kaun", "\u0915\u0948\u0938\u0947": "kaise", "\u0915\u094D\u092F\u094B\u0902": "kyon", "\u0915\u094D\u092F\u0942\u0902": "kyun",
  "\u092C\u093E\u0926": "baad", "\u092A\u0939\u0932\u0947": "pehle", "\u092B\u093F\u0930": "phir", "\u0905\u092D\u0940": "abhi", "\u091C\u092C": "jab", "\u0924\u092C": "tab",
  "\u0939\u0930": "har", "\u0926\u093F\u0928": "din", "\u0930\u094B\u091C\u093C": "roz", "\u0930\u094B\u091C": "roz", "\u0939\u092B\u094D\u0924\u0947": "hafte", "\u0939\u092B\u093C\u094D\u0924\u0947": "hafte",
  "\u092E\u0939\u0940\u0928\u0947": "mahine", "\u092E\u0939\u0940\u0928\u093E": "mahina", "\u0918\u0902\u091F\u0947": "ghante", "\u0918\u0902\u091F\u093E": "ghanta", "\u092E\u093F\u0928\u091F": "minute",
  "\u0938\u093E\u0932": "saal", "\u0938\u092E\u092F": "samay", "\u0935\u093E\u0932\u093E": "wala", "\u0935\u093E\u0932\u0947": "wale", "\u0935\u093E\u0932\u0940": "wali",
  "\u092F\u093E\u0926": "yaad", "\u0926\u093F\u0932\u093E\u0928\u093E": "dilana", "\u0926\u093F\u0932\u093E\u0913": "dilao", "\u0915\u093E\u092E": "kaam", "\u092A\u0939\u0941\u0901\u091A\u0928\u0947": "pahunchne",
  "\u092A\u0939\u0941\u0902\u091A\u0928\u0947": "pahunchne", "\u092A\u0939\u0941\u0902\u091A\u0928\u093E": "pahunchna", "\u092A\u0939\u0941\u0901\u091A\u0928\u093E": "pahunchna",
  "\u0938\u094B\u092E\u0935\u093E\u0930": "somvar", "\u092E\u0902\u0917\u0932\u0935\u093E\u0930": "mangalvar", "\u092C\u0941\u0927\u0935\u093E\u0930": "budhvar", "\u0917\u0941\u0930\u0941\u0935\u093E\u0930": "guruvar",
  "\u092C\u0943\u0939\u0938\u094D\u092A\u0924\u093F\u0935\u093E\u0930": "brihaspativar", "\u0936\u0941\u0915\u094D\u0930\u0935\u093E\u0930": "shukravar", "\u0936\u0928\u093F\u0935\u093E\u0930": "shanivar", "\u0930\u0935\u093F\u0935\u093E\u0930": "ravivar", "\u0907\u0924\u0935\u093E\u0930": "itwar",
  "\u090F\u0915": "ek", "\u0926\u094B": "do", "\u0924\u0940\u0928": "teen", "\u091A\u093E\u0930": "char", "\u092A\u093E\u0902\u091A": "paanch", "\u092A\u093E\u0901\u091A": "paanch",
  "\u091B\u0939": "chhe", "\u091B\u0947": "chhe", "\u091B\u0903": "chhe", "\u0938\u093E\u0924": "saat", "\u0906\u0920": "aath", "\u0928\u094C": "nau", "\u0926\u0938": "das",
  "\u0938\u093E\u0922\u093C\u0947": "sadhe", "\u0938\u093E\u0922\u0947": "sadhe", "\u0938\u0935\u093E": "sava", "\u092A\u094C\u0928\u0947": "paune", "\u0906\u0927\u093E": "aadha",
  "\u092A\u093E\u0928\u0940": "paani", "\u0926\u0935\u093E\u0908": "dawai", "\u0926\u0935\u093E": "dawa", "\u0926\u0935\u093E\u0908\u092F\u093E\u0901": "dawaiyan", "\u092C\u093F\u0932": "bill",
  "\u0915\u093F\u0930\u093E\u092F\u093E": "kiraya", "\u0918\u0930": "ghar", "\u092C\u093E\u091C\u093C\u093E\u0930": "bazaar", "\u092C\u093E\u091C\u093E\u0930": "bazaar", "\u0938\u092C\u094D\u091C\u093C\u0940": "sabzi", "\u0938\u092C\u094D\u091C\u0940": "sabzi",
  "\u092C\u091A\u094D\u091A\u093E": "bachcha", "\u092C\u091A\u094D\u091A\u0947": "bachche", "\u092C\u091A\u094D\u091A\u094B\u0902": "bachchon", "\u092C\u091A\u094D\u091A\u094B": "bachcho",
  "\u092E\u093E\u0901": "maa", "\u092E\u093E\u0902": "maa", "\u092E\u092E\u094D\u092E\u0940": "mummy", "\u092A\u093E\u092A\u093E": "papa", "\u092A\u093F\u0924\u093E": "pita", "\u092D\u093E\u0908": "bhai",
  "\u092C\u0939\u0928": "behen", "\u092A\u0924\u094D\u0928\u0940": "patni", "\u092C\u0947\u091F\u093E": "beta", "\u092C\u0947\u091F\u0940": "beti", "\u0926\u094B\u0938\u094D\u0924": "dost",
  "\u0928\u092E\u0938\u094D\u0924\u0947": "namaste", "\u091C\u093C\u093F\u0902\u0926\u0917\u0940": "zindagi", "\u091C\u093F\u0902\u0926\u0917\u0940": "zindagi", "\u092A\u0902\u091C\u093E\u092C\u0940": "punjabi", "\u0939\u093F\u0928\u094D\u0926\u0940": "hindi", "\u0915\u093F\u0924\u093E\u092C": "kitaab", "\u092A\u0948\u0938\u093E": "paisa", "\u092A\u0948\u0938\u0947": "paise", "\u0916\u093E\u0928\u093E.": "khana",
  "\u0938\u0941\u092C\u0939.": "subah", "\u091C\u0932\u094D\u0926\u0940": "jaldi", "\u0926\u0947\u0930": "der", "\u0938\u093E\u092E\u093E\u0928": "saamaan", "\u0917\u093E\u0921\u093C\u0940": "gaadi", "\u0917\u093E\u0921\u0940": "gaadi",
  "\u0915\u092A\u0921\u093C\u0947": "kapde", "\u0915\u092A\u095C\u0947": "kapde", "\u0915\u091A\u0930\u093E": "kachra", "\u091A\u093E\u092F": "chai", "\u0930\u094B\u091F\u0940": "roti", "\u092B\u0932": "phal",
  "\u0905\u0938\u094D\u092A\u0924\u093E\u0932": "hospital", "\u0926\u0941\u0915\u093E\u0928": "dukaan", "\u092E\u0902\u0926\u093F\u0930": "mandir", "\u092A\u0942\u091C\u093E": "pooja", "\u0924\u094D\u092F\u094B\u0939\u093E\u0930": "tyohaar",
  "\u091C\u0928\u094D\u092E\u0926\u093F\u0928": "janamdin", "\u0936\u093E\u0926\u0940": "shaadi", "\u091B\u0941\u091F\u094D\u091F\u0940": "chhutti", "\u092A\u0930\u0940\u0915\u094D\u0937\u093E": "pariksha", "\u0915\u094D\u0932\u093E\u0938": "class",
  // English loanwords that speech recognition writes in Devanagari
  "\u0938\u094D\u0915\u0942\u0932": "school", "\u0911\u092B\u093F\u0938": "office", "\u0911\u092B\u093C\u093F\u0938": "office", "\u0906\u092B\u093F\u0938": "office", "\u092B\u093C\u094B\u0928": "phone", "\u092B\u094B\u0928": "phone",
  "\u0921\u0949\u0915\u094D\u091F\u0930": "doctor", "\u0921\u093E\u0915\u094D\u091F\u0930": "doctor", "\u092E\u0940\u091F\u093F\u0902\u0917": "meeting", "\u092C\u0948\u0902\u0915": "bank", "\u0915\u0949\u0932": "call",
  "\u092E\u0948\u0938\u0947\u091C": "message", "\u0908\u092E\u0947\u0932": "email", "\u092E\u0947\u0932": "mail", "\u0915\u094D\u0932\u093E\u0938_": "class", "\u091F\u094D\u0930\u0947\u0928": "train", "\u092C\u0938": "bus",
  "\u092B\u094D\u0932\u093E\u0907\u091F": "flight", "\u091F\u093F\u0915\u091F": "ticket", "\u092A\u093E\u0938\u092A\u094B\u0930\u094D\u091F": "passport", "\u0935\u0940\u091C\u093C\u093E": "visa", "\u0935\u0940\u091C\u093E": "visa",
  "\u0936\u0928\u093E\u092F\u093E": "Shanaya", "\u0928\u092E\u093F\u0924": "Namit", "\u0928\u0947\u0939\u093E": "Neha", "\u0906\u0926\u093F\u0924\u094D\u092F": "Aditya",
  "\u091C\u093F\u092E": "gym", "\u092A\u093E\u0930\u094D\u0915": "park", "\u092E\u0949\u0932": "mall", "\u0938\u094D\u091F\u094B\u0930": "store", "\u0936\u0949\u092A\u093F\u0902\u0917": "shopping",
  "\u0911\u0928\u0932\u093E\u0907\u0928": "online", "\u092A\u0947\u092E\u0947\u0902\u091F": "payment", "\u0915\u093E\u0930\u094D\u0921": "card", "\u0905\u0915\u093E\u0909\u0902\u091F": "account", "\u091F\u0948\u0915\u094D\u0938": "tax",
  "\u0907\u0902\u0936\u094D\u092F\u094B\u0930\u0947\u0902\u0938": "insurance", "\u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F": "appointment", "\u0905\u092A\u0949\u0907\u0902\u091F\u094D\u092E\u0947\u0902\u091F": "appointment", "\u0907\u0902\u091F\u0930\u0935\u094D\u092F\u0942": "interview",
  "\u092A\u094D\u0930\u094B\u091C\u0947\u0915\u094D\u091F": "project", "\u0930\u093F\u092A\u094B\u0930\u094D\u091F": "report", "\u092B\u0949\u0930\u094D\u092E": "form", "\u092B\u093E\u0930\u094D\u092E": "form", "\u0915\u0902\u092A\u094D\u092F\u0942\u091F\u0930": "computer",
  "\u0932\u0948\u092A\u091F\u0949\u092A": "laptop", "\u091A\u093E\u0930\u094D\u091C\u0930": "charger", "\u092C\u0948\u091F\u0930\u0940": "battery", "\u092A\u0947\u091F\u094D\u0930\u094B\u0932": "petrol", "\u0917\u0948\u0938": "gas",
  "\u092C\u093F\u091C\u0932\u0940": "bijli", "\u092A\u093E\u0930\u094D\u0938\u0932": "parcel", "\u0921\u093F\u0932\u0940\u0935\u0930\u0940": "delivery", "\u0911\u0930\u094D\u0921\u0930": "order", "\u0906\u0930\u094D\u0921\u0930": "order",
  "\u0939\u0949\u0938\u094D\u092A\u093F\u091F\u0932": "hospital", "\u0915\u094D\u0932\u093F\u0928\u093F\u0915": "clinic", "\u092E\u0947\u0921\u093F\u0938\u093F\u0928": "medicine", "\u091F\u0948\u092C\u0932\u0947\u091F": "tablet",
  "\u091F\u0940\u0935\u0940": "TV", "\u092B\u094D\u0930\u093F\u091C": "fridge", "\u0935\u093E\u0936\u093F\u0902\u0917": "washing", "\u092E\u0936\u0940\u0928": "machine", "\u0915\u093F\u091A\u0928": "kitchen",
  "\u0932\u093E\u0902\u091A": "lunch", "\u0921\u093F\u0928\u0930": "dinner", "\u092C\u094D\u0930\u0947\u0915\u092B\u093E\u0938\u094D\u091F": "breakfast", "\u0915\u0949\u092B\u0940": "coffee", "\u0915\u0947\u0915": "cake",
  "\u092A\u093E\u0930\u094D\u091F\u0940": "party", "\u0917\u093F\u092B\u094D\u091F": "gift", "\u092B\u094B\u091F\u094B": "photo", "\u0935\u0940\u0921\u093F\u092F\u094B": "video", "\u0917\u0947\u092E": "game",
  "\u091A\u0947\u0915": "check", "\u0915\u0948\u0902\u0938\u0932": "cancel", "\u092C\u0941\u0915": "book", "\u092C\u0941\u0915\u093F\u0902\u0917": "booking", "\u0930\u093F\u0928\u094D\u092F\u0942": "renew",
  "\u092A\u093F\u0915": "pick", "\u0921\u094D\u0930\u0949\u092A": "drop", "\u0905\u092A": "up", "\u092A\u094D\u0932\u0940\u091C": "please", "\u0913\u0915\u0947": "ok",
};

const CONS = {
  "\u0915": "k", "\u0916": "kh", "\u0917": "g", "\u0918": "gh", "\u0919": "n",
  "\u091A": "ch", "\u091B": "chh", "\u091C": "j", "\u091D": "jh", "\u091E": "n",
  "\u091F": "t", "\u0920": "th", "\u0921": "d", "\u0922": "dh", "\u0923": "n",
  "\u0924": "t", "\u0925": "th", "\u0926": "d", "\u0927": "dh", "\u0928": "n",
  "\u092A": "p", "\u092B": "ph", "\u092C": "b", "\u092D": "bh", "\u092E": "m",
  "\u092F": "y", "\u0930": "r", "\u0932": "l", "\u0933": "l", "\u0935": "v",
  "\u0936": "sh", "\u0937": "sh", "\u0938": "s", "\u0939": "h",
  "\u0958": "q", "\u0916\u093C": "kh", "\u0959": "kh", "\u0917\u093C": "g", "\u095B": "z", "\u0921\u093C": "d", "\u0922\u093C": "dh", "\u092B\u093C": "f", "\u095F": "y",
};
const SIGNS = {
  "\u093E": "aa", "\u093F": "i", "\u0940": "ee", "\u0941": "u", "\u0942": "oo", "\u0943": "ri",
  "\u0947": "e", "\u0948": "ai", "\u094B": "o", "\u094C": "au", "\u0949": "o", "\u0945": "e", "\u0946": "e", "\u094A": "o",
};
const INDEP = {
  "\u0905": "a", "\u0906": "aa", "\u0907": "i", "\u0908": "ee", "\u0909": "u", "\u090A": "oo", "\u090B": "ri",
  "\u090F": "e", "\u0910": "ai", "\u0913": "o", "\u0914": "au", "\u0911": "o", "\u090D": "e",
};
const NASAL = new Set(["\u0902", "\u0901"]);
const VIRAMA = "\u094D";
const NUKTA = "\u093C";

function unitsOf(word) {
  // Split a Devanagari word into consonant/vowel units.
  const chars = [...word.normalize("NFC")];
  const units = [];
  for (let i = 0; i < chars.length; i += 1) {
    let ch = chars[i];
    if (chars[i + 1] === NUKTA && CONS[ch + NUKTA]) { ch = ch + NUKTA; i += 1; }
    else if (chars[i + 1] === NUKTA) { i += 1; }
    if (CONS[ch]) {
      const u = { c: CONS[ch], v: "a", inherent: true, end: false, nasal: "" };
      const next = chars[i + 1];
      if (next === VIRAMA) { u.v = ""; u.inherent = false; u.end = true; i += 1; }
      else if (next && SIGNS[next] !== undefined) { u.v = SIGNS[next]; u.inherent = false; i += 1; }
      units.push(u);
      continue;
    }
    if (INDEP[ch]) { units.push({ c: "", v: INDEP[ch], inherent: false, indep: true, nasal: "" }); continue; }
    if (NASAL.has(ch)) { if (units.length) units[units.length - 1].nasal = "n"; continue; }
    if (ch === "\u0903") { if (units.length) units[units.length - 1].v += "h"; continue; }
    if (/[0-9\u0966-\u096F]/.test(ch)) { units.push({ raw: /[\u0966-\u096F]/.test(ch) ? String("\u0966\u0967\u0968\u0969\u096A\u096B\u096C\u096D\u096E\u096F".indexOf(ch)) : ch }); continue; }
    if (DEVANAGARI.test(ch)) continue; // other marks (avagraha, vedic) dropped
    units.push({ raw: ch });
  }
  return units;
}

function romanWord(word) {
  if (WORDS[word]) return WORDS[word];
  const plain = word.normalize("NFC");
  if (WORDS[plain]) return WORDS[plain];
  const u = unitsOf(word);
  const n = u.length;
  // Final inherent schwa is silent (except a one-letter word).
  if (n > 1 && u[n - 1].inherent && u[n - 1].c && !u[n - 1].nasal) u[n - 1].v = "";
  // Middle schwa deletion, right to left: schwa drops when the unit before has a vowel
  // and the unit after has a vowel.
  for (let i = n - 2; i >= 1; i -= 1) {
    const cur = u[i];
    if (!cur.inherent || cur.v !== "a" || cur.nasal) continue;
    const prev = u[i - 1];
    const next = u[i + 1];
    if (!prev || prev.raw !== undefined || !prev.v) continue;
    if (!next || next.raw !== undefined || !next.v) continue;
    cur.v = "";
  }
  let out = "";
  for (let i = 0; i < n; i += 1) {
    const cur = u[i];
    if (cur.raw !== undefined) { out += cur.raw; continue; }
    let c = cur.c;
    if (c === "v" && i > 0 && u[i - 1].c && !u[i - 1].v) c = "w";
    if (cur.indep && i > 0 && u[i - 1].v && !u[i - 1].nasal) out += "";
    out += c + cur.v;
    if (cur.nasal) {
      const next = u[i + 1];
      const nc = next && next.c ? next.c : "";
      out += nc && /^(p|b|m)/.test(nc) ? "m" : "n";
    }
  }
  // Natural Hinglish endings: final aa -> a, final ee -> i (apna, ladka, hindi).
  if (n > 1) {
    if (/[^aeiou]aa$/.test(out)) out = out.slice(0, -1);
    else if (/[^aeiou]ee$/.test(out)) out = out.slice(0, -2) + "i";
  }
  return out;
}

function hasDevanagari(text) {
  return DEVANAGARI.test(String(text ?? ""));
}

function romanizeHinglish(input) {
  const s = String(input ?? "").normalize("NFC").replace(/[\u200B-\u200D\uFEFF]/g, "");
  if (!DEVANAGARI.test(s)) return s;
  const out = s.replace(/[\u0900-\u097F\u0958-\u095F]+/g, (run) => romanWord(run));
  // Anything left in the block (shouldn't happen) is removed, never shown.
  return out.replace(/[\u0900-\u097F]/g, "").replace(/[ \t]+/g, " ").trim();
}

// Last-resort: remove Devanagari entirely.
function stripDevanagari(input) {
  return String(input ?? "").replace(/[\u0900-\u097F]/g, "").replace(/\s+/g, " ").trim();
}
