/**
 * Daily Reminder — Google Apps Script web app.
 *
 * The phone posts text/plain JSON: { action, key, ... }.
 * Secrets stay in Script Properties. Never put SYNC_KEY in this file.
 *
 * New in this update: edit, restore, completedAt, 7-day done cleanup,
 * morning summary includes overdue tasks from earlier days.
 */

var TZ = 'America/Vancouver';
var STATE_SHEET = 'ReminderState';
var PUSH_SHEET = 'PushSubs';
var DONE_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SYNC_KEY')) {
    props.setProperty('SYNC_KEY', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  }
  readState_();
  getPushSheet_();
  Logger.log('Daily Reminder sheets are ready. SYNC_KEY was left unchanged if it already existed.');
}

function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    var name = trigger.getHandlerFunction();
    if (name === 'tickReminders' || name === 'morningSummary' || name === 'purgeOldDone') {
      ScriptApp.deleteTrigger(trigger);
    }
  });
  ScriptApp.newTrigger('tickReminders').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('morningSummary').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('purgeOldDone').timeBased().everyDays(1).atHour(3).create();
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'pending') return json_(handle_({ action: 'pending', key: p.key }));
  if (p.action === 'get') return json_(handle_({ action: 'get', key: p.key }));
  return json_({ ok: false, error: 'unauthorized' });
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'bad json' });
  }
  return json_(handle_(body));
}

function handle_(body) {
  var expected = PropertiesService.getScriptProperties().getProperty('SYNC_KEY');
  if (!expected) return { ok: false, error: 'not set up (run setup)' };
  if (!body || typeof body.key !== 'string' || body.key !== expected) return { ok: false, error: 'unauthorized' };

  var action = String(body.action || '');
  if (action === 'get' || action === 'pending') return snapshot_(action === 'pending');
  if (action === 'add') return addTask_(body);
  if (action === 'addMany') return addMany_(body);
  if (action === 'done') return setDone_(body.taskId, true);
  if (action === 'undo') return setDone_(body.taskId, false);
  if (action === 'snooze') return snooze_(body);
  if (action === 'delete') return deleteTask_(body.taskId);
  if (action === 'restore') return restoreTask_(body);
  if (action === 'edit') return editTask_(body);
  if (action === 'place') return setPlace_(body);
  if (action === 'settings') return saveSettings_(body);
  if (action === 'ack') return ack_(body.noticeId);
  if (action === 'location') return locationPing_(body);
  if (action === 'places') return searchPlaces_(body.q);
  if (action === 'convert') return convert_(body);
  if (action === 'pushConfig') return pushConfig_();
  if (action === 'pushSubscribe') return pushSubscribe_(body);
  if (action === 'testPush') return testPush_();
  if (action === 'fire') return fire_(body);
  return { ok: false, error: 'unknown action' };
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return { ok: false, error: 'busy' };
  try { return fn(); } finally { lock.releaseLock(); }
}

function defaultState_() {
  return {
    user: { language: 'en', morningTime: '08:00', snoozeMinutes: 60, textSize: 'large', morningSentOn: '' },
    tasks: [],
    notices: [],
    trash: []
  };
}

function stateSheet_() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(STATE_SHEET);
  if (!sh) {
    sh = ss.insertSheet(STATE_SHEET);
    sh.getRange(1, 1, 1, 2).setValues([['key', 'value']]);
    sh.getRange(2, 1, 1, 2).setValues([['json', JSON.stringify(defaultState_())]]);
  }
  return sh;
}

function readState_() {
  var sh = stateSheet_();
  var raw = String(sh.getRange(2, 2).getValue() || '');
  var state = defaultState_();
  if (raw) {
    try { state = JSON.parse(raw); } catch (err) { state = defaultState_(); }
  }
  if (!state.user) state.user = defaultState_().user;
  if (!Array.isArray(state.tasks)) state.tasks = [];
  if (!Array.isArray(state.notices)) state.notices = [];
  if (!Array.isArray(state.trash)) state.trash = [];
  return state;
}

function writeState_(state) {
  stateSheet_().getRange(2, 1, 1, 2).setValues([['json', JSON.stringify(state)]]);
}

function ntfyUrl_() {
  var topic = String(PropertiesService.getScriptProperties().getProperty('NTFY_TOPIC') || '').trim();
  if (!topic) return '';
  return 'https://ntfy.sh/' + encodeURIComponent(topic);
}

function publicTask_(task) {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    reminders: task.reminders || [],
    source: task.source || '',
    createdAt: task.createdAt || '',
    completedAt: task.completedAt || '',
    updatedAt: task.updatedAt || ''
  };
}

function snapshot_(pendingOnly) {
  return withLock_(function () {
    var state = readState_();
    purgeDoneInState_(state, new Date());
    writeState_(state);
    var notices = state.notices.filter(function (n) { return !n.acked; }).slice(0, 8);
    if (pendingOnly) return { ok: true, notices: notices };
    return {
      ok: true,
      tasks: state.tasks.map(publicTask_),
      notices: notices,
      user: state.user,
      ntfyUrl: ntfyUrl_()
    };
  });
}

function findTask_(state, taskId) {
  for (var i = 0; i < state.tasks.length; i++) {
    if (state.tasks[i].id === taskId) return state.tasks[i];
  }
  return null;
}

function newId_() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 16);
}

function stampReminders_(reminders) {
  return (reminders || []).map(function (item) {
    return {
      id: item.id || newId_(),
      kind: item.kind === 'location' ? 'location' : 'time',
      dueAt: item.dueAt || null,
      repeat: item.repeat || null,
      onlyIfPending: Boolean(item.onlyIfPending),
      locationName: item.locationName || null,
      lat: item.lat == null ? null : Number(item.lat),
      lng: item.lng == null ? null : Number(item.lng),
      radius: item.radius || 250,
      status: item.status || 'scheduled'
    };
  });
}

function addTask_(body) {
  return withLock_(function () {
    var title = String(body.title || body.text || '').trim();
    if (!title) return { ok: false, error: 'need a task' };
    var state = readState_();
    var now = new Date().toISOString();
    var task = {
      id: newId_(),
      title: title,
      status: 'pending',
      reminders: stampReminders_(body.reminders),
      source: String(body.source || 'type'),
      createdAt: now,
      updatedAt: now,
      completedAt: ''
    };
    state.tasks.push(task);
    writeState_(state);
    return { ok: true, task: publicTask_(task) };
  });
}

function addMany_(body) {
  return withLock_(function () {
    var state = readState_();
    var now = new Date().toISOString();
    var made = [];
    (body.items || []).forEach(function (item) {
      var title = String(item.title || '').trim();
      if (!title) return;
      var task = {
        id: newId_(),
        title: title,
        status: 'pending',
        reminders: stampReminders_(item.reminders),
        source: 'paste',
        createdAt: now,
        updatedAt: now,
        completedAt: ''
      };
      state.tasks.push(task);
      made.push(publicTask_(task));
    });
    writeState_(state);
    return { ok: true, tasks: made };
  });
}

function setDone_(taskId, done) {
  return withLock_(function () {
    var state = readState_();
    var task = findTask_(state, taskId);
    if (!task) return { ok: false, error: 'task not found' };
    var now = new Date().toISOString();
    task.status = done ? 'done' : 'pending';
    task.completedAt = done ? now : '';
    task.updatedAt = now;
    if (done) {
      state.notices.forEach(function (n) {
        if (n.taskId === taskId) n.acked = true;
      });
    }
    writeState_(state);
    return { ok: true, task: publicTask_(task) };
  });
}

function snoozeUntil_(minutes, tomorrow) {
  var now = new Date();
  if (tomorrow) {
    var local = zonedParts_(now);
    var next = addDays_(local.year, local.month, local.day, 1);
    return zonedTimeToUtc_(next.year, next.month, next.day, 8, 0).toISOString();
  }
  var wait = Math.min(Math.max(Number(minutes) || 60, 1), 24 * 60);
  return new Date(now.getTime() + wait * 60000).toISOString();
}

function snooze_(body) {
  return withLock_(function () {
    var state = readState_();
    var task = findTask_(state, body.taskId);
    if (!task) return { ok: false, error: 'task not found' };
    var dueAt = snoozeUntil_(body.minutes, body.tomorrow);
    var timed = (task.reminders || []).filter(function (r) { return r.kind !== 'location'; });
    if (timed.length) {
      timed[0].dueAt = dueAt;
      timed[0].status = 'scheduled';
    } else {
      task.reminders = (task.reminders || []).concat(stampReminders_([{ kind: 'time', dueAt: dueAt }]));
    }
    task.status = 'pending';
    task.completedAt = '';
    task.updatedAt = new Date().toISOString();
    writeState_(state);
    return { ok: true, task: publicTask_(task) };
  });
}

function deleteTask_(taskId) {
  return withLock_(function () {
    var state = readState_();
    var task = findTask_(state, taskId);
    if (!task) return { ok: false, error: 'task not found' };
    state.trash = (state.trash || []).filter(function (row) { return row.task.id !== taskId; });
    state.trash.push({ task: task, deletedAt: new Date().toISOString() });
    if (state.trash.length > 30) state.trash = state.trash.slice(-30);
    state.tasks = state.tasks.filter(function (item) { return item.id !== taskId; });
    state.notices = state.notices.filter(function (n) { return n.taskId !== taskId; });
    writeState_(state);
    return { ok: true };
  });
}

function restoreTask_(body) {
  return withLock_(function () {
    var state = readState_();
    var taskId = String(body.taskId || '');
    if (findTask_(state, taskId)) return { ok: true, task: publicTask_(findTask_(state, taskId)) };
    var found = null;
    state.trash = (state.trash || []).filter(function (row) {
      if (row.task && row.task.id === taskId) { found = row.task; return false; }
      return true;
    });
    if (!found && body.task && body.task.id === taskId) found = body.task;
    if (!found) return { ok: false, error: 'task not found' };
    state.tasks.push(found);
    writeState_(state);
    return { ok: true, task: publicTask_(found) };
  });
}

function editTask_(body) {
  return withLock_(function () {
    var state = readState_();
    var task = findTask_(state, body.taskId);
    if (!task) return { ok: false, error: 'task not found' };
    var title = String(body.title || '').trim();
    if (!title) return { ok: false, error: 'need a task' };
    task.title = title;
    var timed = (task.reminders || []).filter(function (r) { return r.kind !== 'location'; });
    if (body.clearTime) {
      task.reminders = (task.reminders || []).filter(function (r) { return r.kind === 'location'; });
    } else if (body.dueAt) {
      var due = new Date(body.dueAt);
      if (isNaN(due.getTime())) return { ok: false, error: 'bad time' };
      if (timed.length) {
        timed[0].dueAt = due.toISOString();
        timed[0].status = 'scheduled';
      } else {
        task.reminders = (task.reminders || []).concat(stampReminders_([{ kind: 'time', dueAt: due.toISOString() }]));
      }
    }
    task.updatedAt = new Date().toISOString();
    writeState_(state);
    return { ok: true, task: publicTask_(task) };
  });
}

function setPlace_(body) {
  return withLock_(function () {
    var state = readState_();
    var task = findTask_(state, body.taskId);
    if (!task) return { ok: false, error: 'task not found' };
    var place = stampReminders_([{
      kind: 'location',
      locationName: String(body.name || 'Here'),
      lat: body.lat,
      lng: body.lng,
      radius: body.radius || 250
    }])[0];
    task.reminders = (task.reminders || []).filter(function (r) { return r.kind !== 'location'; }).concat([place]);
    task.updatedAt = new Date().toISOString();
    writeState_(state);
    return { ok: true, task: publicTask_(task) };
  });
}

function saveSettings_(body) {
  return withLock_(function () {
    var state = readState_();
    var user = state.user;
    if (body.language) user.language = body.language === 'hi' ? 'hinglish' : String(body.language);
    if (body.morningTime) user.morningTime = String(body.morningTime);
    if (body.snoozeMinutes) user.snoozeMinutes = Number(body.snoozeMinutes) || 60;
    if (body.textSize) user.textSize = body.textSize === 'extra' ? 'extra' : 'large';
    writeState_(state);
    return { ok: true, user: user };
  });
}

function ack_(noticeId) {
  return withLock_(function () {
    var state = readState_();
    state.notices.forEach(function (n) {
      if (n.id === noticeId) n.acked = true;
    });
    writeState_(state);
    return { ok: true };
  });
}

function locationPing_(body) {
  return withLock_(function () {
    var state = readState_();
    var lat = Number(body.lat);
    var lng = Number(body.lng);
    var fired = [];
    state.tasks.forEach(function (task) {
      if (task.status !== 'pending') return;
      (task.reminders || []).forEach(function (reminder) {
        if (reminder.kind !== 'location' || reminder.status !== 'scheduled') return;
        if (reminder.lat == null || reminder.lng == null) return;
        if (meters_(lat, lng, reminder.lat, reminder.lng) <= (reminder.radius || 250)) {
          reminder.status = 'fired';
          fired.push(task.id);
          pushNotice_(state, task, 'When you arrive: ' + task.title);
        }
      });
    });
    if (fired.length) {
      writeState_(state);
      deliverPush_();
    }
    return { ok: true, fired: fired };
  });
}

function searchPlaces_(q) {
  var query = String(q || '').trim();
  if (!query) return { ok: true, places: [] };
  try {
    var url = 'https://nominatim.openstreetmap.org/search?format=json&limit=5&q=' + encodeURIComponent(query);
    var res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      headers: { 'User-Agent': 'DailyReminder/1.0' }
    });
    var rows = JSON.parse(res.getContentText() || '[]');
    return {
      ok: true,
      places: rows.map(function (row) {
        return { name: row.display_name, lat: Number(row.lat), lng: Number(row.lon) };
      })
    };
  } catch (err) {
    return { ok: true, places: [], error: 'Place search is not available right now. You can use your current spot.' };
  }
}

function convert_(body) {
  var text = String(body.text || '').trim();
  var to = body.to === 'hi' ? 'hi' : 'en';
  if (!text) return { ok: false, error: 'empty' };
  try {
    if (to === 'en') {
      var source = String(body.devanagari || text);
      var english = LanguageApp.translate(source, source === text ? '' : 'hi', 'en');
      return { ok: true, text: english };
    }
    var hindi = LanguageApp.translate(text, 'en', 'hi');
    return { ok: true, text: hindi, devanagari: hindi };
  } catch (err) {
    return { ok: false, error: 'Could not convert that. Try again.' };
  }
}

function testPush_() {
  return withLock_(function () {
    var state = readState_();
    var task = state.tasks.filter(function (t) { return t.status === 'pending'; })[0] || state.tasks[0];
    if (!task) return { ok: false, error: 'no tasks' };
    pushNotice_(state, task, 'Did this get done? ' + task.title);
    writeState_(state);
    deliverPush_();
    return { ok: true, notices: state.notices.filter(function (n) { return !n.acked; }) };
  });
}

function fire_(body) {
  return withLock_(function () {
    var state = readState_();
    var task = findTask_(state, body.taskId) || state.tasks[0];
    if (!task) return { ok: false, error: 'no tasks' };
    pushNotice_(state, task, 'Did this get done? ' + task.title);
    writeState_(state);
    deliverPush_();
    return { ok: true };
  });
}

function pushNotice_(state, task, body) {
  state.notices.unshift({
    id: newId_(),
    taskId: task.id,
    title: 'Daily Reminder',
    body: body,
    acked: false,
    actions: [
      { action: 'done', title: 'Done' },
      { action: 'later', title: 'Not yet' }
    ]
  });
  state.notices = state.notices.slice(0, 20);
}

function taskRepeats_(task) {
  return (task.reminders || []).some(function (r) { return r && r.repeat; });
}

function purgeDoneInState_(state, now) {
  var cutoff = now.getTime() - DONE_KEEP_MS;
  state.tasks = state.tasks.filter(function (task) {
    if (task.status !== 'done') return true;
    if (taskRepeats_(task)) return true;
    var stamp = task.completedAt || task.updatedAt;
    if (!stamp) return true;
    var at = new Date(stamp).getTime();
    if (isNaN(at)) return true;
    return at > cutoff;
  });
  state.trash = (state.trash || []).filter(function (row) {
    var at = new Date(row.deletedAt || 0).getTime();
    return !isNaN(at) && now.getTime() - at < DONE_KEEP_MS;
  });
}

function purgeOldDone() {
  withLock_(function () {
    var state = readState_();
    purgeDoneInState_(state, new Date());
    writeState_(state);
    return { ok: true };
  });
}

function tickReminders() {
  var fired = false;
  withLock_(function () {
    var state = readState_();
    purgeDoneInState_(state, new Date());
    var now = Date.now();
    var byId = {};
    state.tasks.forEach(function (task) { byId[task.id] = task; });
    state.tasks.forEach(function (task) {
      (task.reminders || []).forEach(function (reminder) {
        if (reminder.kind === 'location' || reminder.status !== 'scheduled' || !reminder.dueAt) return;
        if (new Date(reminder.dueAt).getTime() > now) return;
        if (reminder.onlyIfPending && task.status === 'done') {
          reminder.status = 'cancelled';
          return;
        }
        if (reminder.repeat && task.status === 'done') {
          task.status = 'pending';
          task.completedAt = '';
        }
        if (task.status !== 'pending' && !reminder.repeat) {
          reminder.status = 'fired';
          return;
        }
        reminder.status = 'fired';
        pushNotice_(state, task, 'Did this get done? ' + task.title);
        fired = true;
        if (reminder.repeat) {
          var next = nextRepeat_(reminder.dueAt, reminder.repeat);
          var guard = 0;
          while (next && new Date(next).getTime() <= now && guard < 400) {
            next = nextRepeat_(next, reminder.repeat);
            guard++;
          }
          if (next) {
            task.reminders.push(stampReminders_([{ kind: 'time', dueAt: next, repeat: reminder.repeat }])[0]);
          }
        }
      });
    });
    writeState_(state);
    return { ok: true };
  });
  if (fired) deliverPush_();
}

function morningSummary() {
  var send = false;
  var message = '';
  withLock_(function () {
    var state = readState_();
    purgeDoneInState_(state, new Date());
    var now = new Date();
    var parts = zonedParts_(now);
    var day = parts.year + '-' + pad_(parts.month) + '-' + pad_(parts.day);
    if (state.user.morningSentOn === day) {
      writeState_(state);
      return { ok: true };
    }
    var bits = String(state.user.morningTime || '08:00').split(':');
    var start = (Number(bits[0]) || 0) * 60 + (Number(bits[1]) || 0);
    var nowMin = parts.hour * 60 + parts.minute;
    if (nowMin < start || nowMin >= start + 120) {
      writeState_(state);
      return { ok: true };
    }
    var today = [];
    var overdue = [];
    state.tasks.forEach(function (task) {
      if (task.status !== 'pending') return;
      var times = (task.reminders || []).filter(function (r) { return r.kind !== 'location' && r.dueAt; });
      if (!times.length) {
        today.push(task.title);
        return;
      }
      var earliest = times.map(function (r) { return new Date(r.dueAt).getTime(); }).sort(function (a, b) { return a - b; })[0];
      var offset = localDayOffset_(now, new Date(earliest));
      if (offset < 0) overdue.push(task.title);
      else if (offset === 0) today.push(task.title);
    });
    var lines = [];
    if (overdue.length) {
      lines.push('Overdue from earlier days:');
      overdue.forEach(function (title) { lines.push('- ' + title); });
    }
    if (today.length) {
      lines.push(overdue.length ? 'Today:' : 'Today:');
      today.forEach(function (title) { lines.push('- ' + title); });
    }
    if (!lines.length) lines.push('Nothing waiting today.');
    message = lines.join('\n');
    state.user.morningSentOn = day;
    writeState_(state);
    send = true;
    return { ok: true };
  });
  if (send) deliverText_(message, 'Morning summary');
}

function deliverPush_() {
  deliverText_('Did this get done? Open Daily Reminder.', 'Daily Reminder');
}

function deliverText_(message, title) {
  try { webPushBroadcast_(); } catch (err) {}
  var fallback = String(PropertiesService.getScriptProperties().getProperty('NTFY_FALLBACK') || '').trim().toLowerCase();
  if (fallback === 'off') return;
  var topic = String(PropertiesService.getScriptProperties().getProperty('NTFY_TOPIC') || '').trim();
  if (!topic) return;
  try {
    UrlFetchApp.fetch('https://ntfy.sh/' + encodeURIComponent(topic), {
      method: 'post',
      contentType: 'text/plain; charset=utf-8',
      payload: message,
      headers: { Title: title || 'Daily Reminder', Priority: 'default' },
      muteHttpExceptions: true
    });
  } catch (err2) {}
}

function pushConfig_() {
  var props = PropertiesService.getScriptProperties();
  var publicKey = String(props.getProperty('VAPID_PUBLIC_KEY') || '').trim();
  if (!publicKey) return { ok: false, error: 'no_vapid' };
  return { ok: true, publicKey: publicKey };
}

function getPushSheet_() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(PUSH_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PUSH_SHEET);
    sh.getRange(1, 1, 1, 5).setValues([['endpoint', 'p256dh', 'auth', 'device', 'updatedAt']]);
  }
  return sh;
}

function pushSubscribe_(body) {
  var sub = (body && body.subscription) || {};
  var endpoint = String(sub.endpoint || '');
  if (!/^https:\/\/[^ ]+$/.test(endpoint)) return { ok: false, error: 'bad_subscription' };
  return withLock_(function () {
    var sh = getPushSheet_();
    var last = sh.getLastRow();
    var rows = last >= 2 ? sh.getRange(2, 1, last - 1, 5).getValues() : [];
    var next = [];
    var updated = false;
    rows.forEach(function (row) {
      if (String(row[0]) === endpoint) {
        next.push([endpoint, (sub.keys && sub.keys.p256dh) || '', (sub.keys && sub.keys.auth) || '', '', new Date().toISOString()]);
        updated = true;
      } else if (row[0]) next.push(row);
    });
    if (!updated) next.push([endpoint, (sub.keys && sub.keys.p256dh) || '', (sub.keys && sub.keys.auth) || '', '', new Date().toISOString()]);
    if (last >= 2) sh.getRange(2, 1, last - 1, 5).clearContent();
    if (next.length) sh.getRange(2, 1, next.length, 5).setValues(next);
    return { ok: true, registered: true };
  });
}

function vapidConfig_() {
  var props = PropertiesService.getScriptProperties();
  var publicKey = String(props.getProperty('VAPID_PUBLIC_KEY') || '').trim();
  var privateKey = String(props.getProperty('VAPID_PRIVATE_KEY') || '').trim();
  var subject = String(props.getProperty('VAPID_SUBJECT') || '').trim();
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey: publicKey, privateKey: privateKey, subject: subject };
}

function webPushBroadcast_() {
  var vapid = vapidConfig_();
  if (!vapid) return;
  var sh = getPushSheet_();
  var last = sh.getLastRow();
  if (last < 2) return;
  var rows = sh.getRange(2, 1, last - 1, 5).getValues();
  var keep = [];
  rows.forEach(function (row) {
    var endpoint = String(row[0] || '');
    if (!endpoint) return;
    var aud = endpoint.match(/^(https:\/\/[^\/]+)/);
    if (!aud) { keep.push(row); return; }
    var jwt = es256SignJwt_(vapid.privateKey, {
      aud: aud[1],
      exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
      sub: vapid.subject
    });
    var status = 0;
    try {
      var res = UrlFetchApp.fetch(endpoint, {
        method: 'post',
        headers: {
          Authorization: 'vapid t=' + jwt + ',k=' + vapid.publicKey,
          TTL: '86400',
          Urgency: 'high'
        },
        muteHttpExceptions: true
      });
      status = res.getResponseCode();
    } catch (err) { status = -1; }
    if (status !== 404 && status !== 410) keep.push(row);
  });
  if (last >= 2) sh.getRange(2, 1, last - 1, 5).clearContent();
  if (keep.length) sh.getRange(2, 1, keep.length, 5).setValues(keep);
}

function meters_(lat1, lng1, lat2, lng2) {
  var r = 6371000;
  var p1 = lat1 * Math.PI / 180;
  var p2 = lat2 * Math.PI / 180;
  var dp = (lat2 - lat1) * Math.PI / 180;
  var dl = (lng2 - lng1) * Math.PI / 180;
  var a = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function pad_(n) { return String(n).padStart(2, '0'); }

function zonedParts_(date) {
  var fmt = Utilities.formatDate(date, TZ, 'yyyy-MM-dd HH:mm:ss');
  return {
    year: Number(fmt.slice(0, 4)),
    month: Number(fmt.slice(5, 7)),
    day: Number(fmt.slice(8, 10)),
    hour: Number(fmt.slice(11, 13)),
    minute: Number(fmt.slice(14, 16)),
    second: Number(fmt.slice(17, 19))
  };
}

function zonedTimeToUtc_(year, month, day, hour, minute) {
  var guess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  for (var i = 0; i < 4; i++) {
    var local = zonedParts_(guess);
    var asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    var desired = Date.UTC(year, month - 1, day, hour, minute, 0);
    var delta = desired - asUtc;
    guess = new Date(guess.getTime() + delta);
    if (delta === 0) break;
  }
  return guess;
}

function addDays_(year, month, day, days) {
  var dt = new Date(Date.UTC(year, month - 1, day + days));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

function addMonths_(year, month, day, months) {
  var index = month - 1 + months;
  var year2 = year + Math.floor(index / 12);
  var month2 = ((index % 12) + 12) % 12;
  var last = new Date(Date.UTC(year2, month2 + 1, 0)).getUTCDate();
  return { year: year2, month: month2 + 1, day: Math.min(day, last) };
}

function nextRepeat_(dueAt, repeat) {
  var local = zonedParts_(new Date(dueAt));
  var moved = null;
  if (repeat === 'daily') moved = addDays_(local.year, local.month, local.day, 1);
  else if (repeat === 'weekly') moved = addDays_(local.year, local.month, local.day, 7);
  else if (repeat === 'monthly') moved = addMonths_(local.year, local.month, local.day, 1);
  if (!moved) return null;
  return zonedTimeToUtc_(moved.year, moved.month, moved.day, local.hour, local.minute).toISOString();
}

function localDayOffset_(from, to) {
  var a = zonedParts_(from);
  var b = zonedParts_(to);
  var ua = Date.UTC(a.year, a.month - 1, a.day);
  var ub = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((ub - ua) / 86400000);
}
