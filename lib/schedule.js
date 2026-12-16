// When a reminder should fire again. Used by the phone page and, after
// tools/build-logic.mjs, by the Apps Script clock trigger.

import { TIME_ZONE, addDays, addMonths, pad, zonedParts, zonedTimeToUtc } from "./time.js";

export function nextRepeat(dueAt, repeat, timeZone = TIME_ZONE) {
  const local = zonedParts(new Date(dueAt), timeZone);
  let moved = null;
  if (repeat === "daily") moved = addDays(local.year, local.month, local.day, 1);
  else if (repeat === "weekly") moved = addDays(local.year, local.month, local.day, 7);
  else if (repeat === "monthly") moved = addMonths(local.year, local.month, local.day, 1);
  if (!moved) return null;
  return zonedTimeToUtc(moved.year, moved.month, moved.day, local.hour, local.minute, timeZone).toISOString();
}

export function localDayKey(date, timeZone = TIME_ZONE) {
  const parts = zonedParts(date, timeZone);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

// True once, from the chosen minute until two hours later, if not already sent today.
export function morningIsDue(now, morningTime, sentOn, timeZone = TIME_ZONE) {
  const day = localDayKey(now, timeZone);
  if (sentOn === day) return { due: false, day };
  const [hour, minute] = String(morningTime || "08:00").split(":").map(Number);
  const parts = zonedParts(now, timeZone);
  const nowMin = parts.hour * 60 + parts.minute;
  const start = (hour || 0) * 60 + (minute || 0);
  return { due: nowMin >= start && nowMin < start + 120, day };
}

export function snoozeUntil(now, { minutes = 60, tomorrow = false } = {}, timeZone = TIME_ZONE) {
  if (tomorrow) {
    const local = zonedParts(now, timeZone);
    const next = addDays(local.year, local.month, local.day, 1);
    return zonedTimeToUtc(next.year, next.month, next.day, 8, 0, timeZone).toISOString();
  }
  const wait = Math.min(Math.max(Number(minutes) || 60, 1), 24 * 60);
  return new Date(now.getTime() + wait * 60000).toISOString();
}

// Pure pass over stored reminders. Does not send anything.
export function planTick(reminders, tasksById, nowIso) {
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
