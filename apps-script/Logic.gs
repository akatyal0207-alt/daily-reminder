// Built by tools/build-logic.mjs from site/lib/time.js and site/lib/schedule.js.
// The phone page and this trigger share these rules. Rebuild after editing them.

// Clock helpers fixed to America/Vancouver (Surrey, BC).
// The server may run in UTC. Wall-clock reminders still mean Vancouver time.
// The IANA rules keep this zone on UTC−7 after 1 November 2026 (no fall back).
// Before that date, winter is PST (UTC−8) and summer is PDT (UTC−7).

const TIME_ZONE = "America/Vancouver";

function zonedParts(date, timeZone = TIME_ZONE) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  const bag = {};
  for (const part of fmt.formatToParts(date)) bag[part.type] = part.value;
  let hour = Number(bag.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour,
    minute: Number(bag.minute),
    second: Number(bag.second),
    weekday: bag.weekday,
  };
}

// UTC instant whose wall clock in `timeZone` is the given date and time.
function zonedTimeToUtc(year, month, day, hour, minute, timeZone = TIME_ZONE) {
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 4; i += 1) {
    const local = zonedParts(new Date(utc), timeZone);
    const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    const desired = Date.UTC(year, month - 1, day, hour, minute, 0);
    const delta = desired - asUtc;
    utc += delta;
    if (delta === 0) break;
  }
  return new Date(utc);
}

function addDays(year, month, day, days) {
  const dt = new Date(Date.UTC(year, month - 1, day + days));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

function addMonths(year, month, day, months) {
  const index = month - 1 + months;
  const year2 = year + Math.floor(index / 12);
  const month2 = ((index % 12) + 12) % 12;
  const last = new Date(Date.UTC(year2, month2 + 1, 0)).getUTCDate();
  return { year: year2, month: month2 + 1, day: Math.min(day, last) };
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function weekdayIndex(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function sameLocalDay(a, b, timeZone = TIME_ZONE) {
  const pa = zonedParts(a, timeZone);
  const pb = zonedParts(b, timeZone);
  return pa.year === pb.year && pa.month === pb.month && pa.day === pb.day;
}

function localDayOffset(from, to, timeZone = TIME_ZONE) {
  const a = zonedParts(from, timeZone);
  const b = zonedParts(to, timeZone);
  const ua = Date.UTC(a.year, a.month - 1, a.day);
  const ub = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((ub - ua) / 86400000);
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function localStamp(date, timeZone = TIME_ZONE) {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

// When a reminder should fire again. Used by the phone page and, after
// tools/build-logic.mjs, by the Apps Script clock trigger.

function nextRepeat(dueAt, repeat, timeZone = TIME_ZONE) {
  const local = zonedParts(new Date(dueAt), timeZone);
  let moved = null;
  if (repeat === "daily") moved = addDays(local.year, local.month, local.day, 1);
  else if (repeat === "weekly") moved = addDays(local.year, local.month, local.day, 7);
  else if (repeat === "monthly") moved = addMonths(local.year, local.month, local.day, 1);
  if (!moved) return null;
  return zonedTimeToUtc(moved.year, moved.month, moved.day, local.hour, local.minute, timeZone).toISOString();
}

function localDayKey(date, timeZone = TIME_ZONE) {
  const parts = zonedParts(date, timeZone);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

// True once, from the chosen minute until two hours later, if not already sent today.
function morningIsDue(now, morningTime, sentOn, timeZone = TIME_ZONE) {
  const day = localDayKey(now, timeZone);
  if (sentOn === day) return { due: false, day };
  const [hour, minute] = String(morningTime || "08:00").split(":").map(Number);
  const parts = zonedParts(now, timeZone);
  const nowMin = parts.hour * 60 + parts.minute;
  const start = (hour || 0) * 60 + (minute || 0);
  return { due: nowMin >= start && nowMin < start + 120, day };
}

function snoozeUntil(now, { minutes = 60, tomorrow = false } = {}, timeZone = TIME_ZONE) {
  if (tomorrow) {
    const local = zonedParts(now, timeZone);
    const next = addDays(local.year, local.month, local.day, 1);
    return zonedTimeToUtc(next.year, next.month, next.day, 8, 0, timeZone).toISOString();
  }
  const wait = Math.min(Math.max(Number(minutes) || 60, 1), 24 * 60);
  return new Date(now.getTime() + wait * 60000).toISOString();
}

// Pure pass over stored reminders. Does not send anything.
function planTick(reminders, tasksById, nowIso) {
  const now = new Date(nowIso).getTime();
  const send = [];
  const cancel = [];
  const follow = [];
  for (const reminder of reminders) {
    if (reminder.kind === "location" || reminder.status !== "scheduled" || !reminder.dueAt) continue;
    if (new Date(reminder.dueAt).getTime() > now) continue;
    const task = tasksById[reminder.taskId];
    if (!task) {
      cancel.push(reminder.id);
      continue;
    }
    if (reminder.onlyIfPending && task.status === "done") {
      cancel.push(reminder.id);
      continue;
    }
    const reopen = Boolean(reminder.repeat && task.status === "done");
    send.push({ reminder, reopen });
    if (reminder.repeat) {
      const next = nextRepeat(reminder.dueAt, reminder.repeat);
      let guard = 0;
      let cursor = next;
      while (cursor && new Date(cursor).getTime() <= now && guard < 400) {
        cursor = nextRepeat(cursor, reminder.repeat);
        guard += 1;
      }
      if (cursor) follow.push({ taskId: reminder.taskId, dueAt: cursor, repeat: reminder.repeat });
    }
  }
  return { send, cancel, follow };
}
