// Clock helpers fixed to America/Vancouver (Surrey, BC).
// The server may run in UTC. Wall-clock reminders still mean Vancouver time.
// The IANA rules keep this zone on UTC−7 after 1 November 2026 (no fall back).
// Before that date, winter is PST (UTC−8) and summer is PDT (UTC−7).

export const TIME_ZONE = "America/Vancouver";

export function zonedParts(date, timeZone = TIME_ZONE) {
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
export function zonedTimeToUtc(year, month, day, hour, minute, timeZone = TIME_ZONE) {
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

export function addDays(year, month, day, days) {
  const dt = new Date(Date.UTC(year, month - 1, day + days));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

export function addMonths(year, month, day, months) {
  const index = month - 1 + months;
  const year2 = year + Math.floor(index / 12);
  const month2 = ((index % 12) + 12) % 12;
  const last = new Date(Date.UTC(year2, month2 + 1, 0)).getUTCDate();
  return { year: year2, month: month2 + 1, day: Math.min(day, last) };
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function weekdayIndex(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function sameLocalDay(a, b, timeZone = TIME_ZONE) {
  const pa = zonedParts(a, timeZone);
  const pb = zonedParts(b, timeZone);
  return pa.year === pb.year && pa.month === pb.month && pa.day === pb.day;
}

export function localDayOffset(from, to, timeZone = TIME_ZONE) {
  const a = zonedParts(from, timeZone);
  const b = zonedParts(to, timeZone);
  const ua = Date.UTC(a.year, a.month - 1, a.day);
  const ub = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((ub - ua) / 86400000);
}

export function pad(n) {
  return String(n).padStart(2, "0");
}

export function localStamp(date, timeZone = TIME_ZONE) {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}
