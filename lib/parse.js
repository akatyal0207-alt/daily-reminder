// Reads a task sentence and pulls out when to remind.
// Hindi and Hinglish words (aaj, kal, parso, subah, shaam, baje, har mahine)
// are translated first. A small English reader handles "January 5" and "in 3 days".
// Wall times are always America/Vancouver. No paid parser and no Node-only library,
// so the same file can run in the phone page.

import { latinize } from "./text.js";
import {
  TIME_ZONE,
  addDays,
  addMonths,
  daysInMonth,
  weekdayIndex,
  zonedParts,
  zonedTimeToUtc,
} from "./time.js";

const NUM_WORD = {
  ek: 1, do: 2, teen: 3, tin: 3, char: 4, chaar: 4, paanch: 5, panch: 5,
  chhe: 6, cheh: 6, chhah: 6, saat: 7, aath: 8, ath: 8, nau: 9, das: 10,
  gyarah: 11, gyara: 11, barah: 12, baarah: 12,
};
const NUM_ALT = Object.keys(NUM_WORD).join("|");

const WEEKDAYS = [
  ["sunday", "ravivar", "itwar", "itvaar"],
  ["monday", "somvar", "somwar"],
  ["tuesday", "mangalvar", "mangalwar"],
  ["wednesday", "budhvar", "budhwar"],
  ["thursday", "guruvar", "guruwar", "brihaspativar"],
  ["friday", "shukravar", "shukravaar"],
  ["saturday", "shanivar", "shaniwar"],
];

function wordNum(token) {
  if (/^\d{1,2}$/.test(token)) return Number(token);
  return NUM_WORD[token] ?? null;
}

function consume(text, re) {
  const match = re.exec(text);
  if (!match) return null;
  return { match, rest: `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.replace(/\s+/g, " ").trim() };
}

function pullRepeat(text) {
  const rules = [
    [/\b(every\s+day|daily|har\s+din|roz|roj)\b/i, "daily"],
    [/\b(every\s+week|weekly|har\s+hafte|har\s+week)\b/i, "weekly"],
    [/\b(every\s+month|monthly|har\s+mahine|har\s+mahina|har\s+month)\b/i, "monthly"],
  ];
  let rest = text;
  let kind = null;
  for (const [re, name] of rules) {
    const found = consume(rest, re);
    if (found) {
      kind = name;
      rest = found.rest;
    }
  }
  return { kind, rest };
}

function pullLocation(text) {
  const patterns = [
    /\bremind me when i (?:reach|get to|arrive at|am at)\s+([a-z0-9][a-z0-9 '&._-]{0,40}?)(?=\s+to\b|$)/i,
    /\bwhen i (?:reach|get to|arrive at|am at)\s+([a-z0-9][a-z0-9 '&._-]{0,40}?)(?=\s+to\b|$)/i,
    /\bjab (?:main|mein)\s+([a-z0-9][a-z0-9 '&._-]{0,40}?)\s+pahunch\w*/i,
    /\bjab\s+([a-z0-9][a-z0-9 '&._-]{0,40}?)\s+pahunch\w*/i,
    /\b([a-z0-9][a-z0-9 '&._-]{0,40}?)\s+pahunchne par\b/i,
  ];
  for (const re of patterns) {
    const found = consume(text, re);
    if (!found) continue;
    const query = found.match[1].replace(/\b(main|mein|the|a|an)\b/gi, " ").replace(/\s+/g, " ").trim();
    if (!query) continue;
    return { query, rest: found.rest };
  }
  // "pick up Shanaya from school" / "Shanaya ko school se lena": the place is kept in the title too.
  const from = /\bfrom\s+(?:the\s+)?([a-z][a-z0-9'&.-]*(?:\s+[a-z][a-z0-9'&.-]*){0,2}?)(?=\s+(?:tomorrow|today|tonight|kal|aaj|parso|parson|at|on|every|in|by|before|after|next|this|monday|tuesday|wednesday|thursday|friday|saturday|sunday|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar|subah|shaam|raat|dopahar|morning|evening|night|afternoon|\d)\b|\s*$)/i.exec(text);
  if (from && !TIME_WORDS.has(from[1].toLowerCase())) return { query: from[1].trim(), rest: text, keep: true };
  const se = /\b([a-z][a-z0-9'&.-]*)\s+se\s+(?:lena|laana|lana|pick|uthana|le\s+aana)\b/i.exec(text);
  if (se && !TIME_WORDS.has(se[1].toLowerCase())) return { query: se[1].trim(), rest: text, keep: true };
  return { query: null, rest: text };
}

const TIME_WORDS = new Set(["now", "here", "there", "tomorrow", "today", "tonight", "kal", "aaj", "abhi", "then", "morning", "evening", "scratch", "memory", "the", "him", "her", "them", "me", "us", "you", "it", "where", "far", "outside", "inside", "away"]);

function pullRelative(text) {
  const named = consume(text, /\b(?:aadha|adha|half)\s+(?:an?\s+)?(?:ghanta|ghante|hour)\b/i);
  if (named) return { ms: 30 * 60 * 1000, rest: named.rest };
  const patterns = [
    new RegExp(`\\b(?:in|after)\\s+(${NUM_ALT}|\\d{1,3})\\s*(minutes?|mins?|hours?|hrs?|ghante|ghanta)\\b`, "i"),
    new RegExp(`\\b(${NUM_ALT}|\\d{1,3})\\s*(minutes?|mins?|hours?|hrs?|ghante|ghanta|ghanton)\\s*(?:baad|mein|me|later|bad)\\b`, "i"),
  ];
  for (const re of patterns) {
    const found = consume(text, re);
    if (!found) continue;
    const n = wordNum(found.match[1].toLowerCase());
    if (!n) continue;
    const unit = found.match[2].toLowerCase();
    const ms = /hour|hr|ghant/.test(unit) ? n * 3600000 : n * 60000;
    return { ms, rest: found.rest };
  }
  return { ms: null, rest: text };
}

function pullOrDays(text) {
  const re = /\b(?:on\s+the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s*(?:ya|or)\s*(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s*ko)?\b/i;
  const found = consume(text, re);
  if (!found) return { days: null, rest: text };
  const a = Number(found.match[1]);
  const b = Number(found.match[2]);
  if (a < 1 || a > 31 || b < 1 || b > 31) return { days: null, rest: text };
  return { days: [a, b].sort((x, y) => x - y), rest: found.rest };
}

function pullDayOfMonth(text) {
  const patterns = [
    /\bon\s+the\s+(\d{1,2})(?:st|nd|rd|th)?\b/i,
    /\b(\d{1,2})(?:st|nd|rd|th)\b/i,
    /\b(\d{1,2})\s*ko\b/i,
  ];
  for (const re of patterns) {
    const found = consume(text, re);
    if (!found) continue;
    const day = Number(found.match[1]);
    if (day < 1 || day > 31) continue;
    return { day, rest: found.rest };
  }
  return null;
}

function pullRelativeDay(text) {
  const rules = [
    [/\b(day after tomorrow|parso|parson)\b/i, 2],
    [/\b(tomorrow|kal)\b/i, 1],
    [/\b(today|aaj|tonight)\b/i, 0],
  ];
  for (const [re, days] of rules) {
    const found = consume(text, re);
    if (found) return { days, rest: found.rest, tonight: /tonight/.test(found.match[0]) };
  }
  return null;
}

function pullWeekday(text) {
  for (let dow = 0; dow < WEEKDAYS.length; dow += 1) {
    const names = WEEKDAYS[dow].join("|");
    const re = new RegExp(`\\b(?:(next|this)\\s+)?(?:${names})(?:\\s+ko)?\\b`, "i");
    const found = consume(text, re);
    if (found) return { dow, rest: found.rest };
  }
  return null;
}

function pullDaypart(text) {
  const rules = [
    [/\b(subah|morning)\b/i, "morning"],
    [/\b(dopahar|afternoon)\b/i, "afternoon"],
    [/\b(shaam|sham|evening)\b/i, "evening"],
    [/\b(raat|night|tonight)\b/i, "night"],
  ];
  for (const [re, name] of rules) {
    const found = consume(text, re);
    if (found) return { name, rest: found.rest };
  }
  return null;
}

function pullClock(text) {
  const frac = consume(text, new RegExp(`\\b(sava|sadhe|saade|paune)\\s+(${NUM_ALT}|\\d{1,2})\\b`, "i"));
  if (frac) {
    const n = wordNum(frac.match[2].toLowerCase());
    if (n) {
      let hour = n;
      let minute = 0;
      const kind = frac.match[1].toLowerCase();
      if (kind === "sava") minute = 15;
      else if (kind === "sadhe" || kind === "saade") minute = 30;
      else if (kind === "paune") {
        hour = n - 1;
        minute = 45;
        if (hour <= 0) hour = 12;
      }
      return { hour, minute, meridiem: null, rest: frac.rest };
    }
  }
  const ampm = consume(text, /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b/i);
  if (ampm) {
    let hour = Number(ampm.match[1]);
    const minute = Number(ampm.match[2] || 0);
    const pm = /p/i.test(ampm.match[3]);
    if (hour === 12) hour = pm ? 12 : 0;
    else if (pm) hour += 12;
    return { hour, minute, meridiem: pm ? "pm" : "am", rest: ampm.rest };
  }
  const baje = consume(text, new RegExp(`\\b(?:at\\s+)?(${NUM_ALT}|\\d{1,2})(?::(\\d{2}))?\\s*(?:baje|o.?clock)\\b`, "i"));
  if (baje) {
    const hour = wordNum(baje.match[1].toLowerCase());
    if (hour) return { hour, minute: Number(baje.match[2] || 0), meridiem: null, rest: baje.rest };
  }
  const at = consume(text, /\bat\s+(\d{1,2})(?::(\d{2}))?\b/i);
  if (at) {
    return { hour: Number(at.match[1]), minute: Number(at.match[2] || 0), meridiem: null, rest: at.rest };
  }
  return null;
}

function defaultTime(daypart, repeat) {
  if (daypart === "morning") return { hour: 8, minute: 0 };
  if (daypart === "afternoon") return { hour: 13, minute: 0 };
  if (daypart === "evening") return { hour: 18, minute: 0 };
  if (daypart === "night") return { hour: 21, minute: 0 };
  if (repeat === "daily") return { hour: 8, minute: 0 };
  return { hour: 9, minute: 0 };
}

function applyDaypart(hour, minute, daypart) {
  if (hour >= 13) return { hour, minute };
  if (daypart === "morning") return { hour: hour === 12 ? 8 : hour % 12, minute };
  if (daypart === "afternoon") {
    if (hour === 12) return { hour: 12, minute };
    if (hour >= 1 && hour <= 7) return { hour: hour + 12, minute };
    return { hour, minute };
  }
  if (daypart === "evening") {
    if (hour >= 1 && hour <= 11) return { hour: hour + 12, minute };
    return { hour: hour === 0 ? 18 : hour, minute };
  }
  if (daypart === "night") {
    if (hour >= 6 && hour <= 11) return { hour: hour + 12, minute };
    if (hour === 12) return { hour: 0, minute, roll: 1 };
    if (hour >= 1 && hour <= 5) return { hour, minute, roll: 1 };
    return { hour: 21, minute: 0 };
  }
  return { hour, minute };
}

function chooseLooseHour(hour, minute, local, dateIsToday) {
  if (hour >= 13) return { hour, minute };
  const hour12 = hour === 0 ? 12 : hour;
  const preferPm = hour12 >= 1 && hour12 <= 6;
  const am = hour12 === 12 ? 0 : hour12;
  const pm = hour12 === 12 ? 12 : hour12 + 12;
  const order = preferPm ? [pm, am] : [am, pm];
  if (!dateIsToday) return { hour: order[0], minute };
  const nowMin = local.hour * 60 + local.minute;
  for (const h of order) {
    if (h * 60 + minute > nowMin) return { hour: h, minute };
  }
  return { hour: order[0], minute, roll: 1 };
}

function atLocal(year, month, day, hour, minute, timeZone) {
  const d = Math.min(day, daysInMonth(year, month));
  return zonedTimeToUtc(year, month, d, hour, minute, timeZone);
}

function upcomingPair(d1, d2, hour, minute, now, timeZone, local) {
  const make = (year, month, day) => atLocal(year, month, day, hour, minute, timeZone);
  let { year, month } = local;
  let first = make(year, month, d1);
  let second = make(year, month, d2);
  if (second.getTime() <= now.getTime()) {
    const next = addMonths(year, month, 1, 1);
    year = next.year;
    month = next.month;
    first = make(year, month, d1);
    second = make(year, month, d2);
    return [first, second];
  }
  if (first.getTime() <= now.getTime()) return [second, null];
  return [first, second];
}

function resolveCalendar({ local, now, timeZone, rel, weekday, dayOfMonth, hour, minute, repeat }) {
  let { year, month, day } = local;
  if (rel) {
    ({ year, month, day } = addDays(year, month, day, rel.days));
  } else if (weekday) {
    const current = weekdayIndex(year, month, day);
    let delta = (weekday.dow - current + 7) % 7;
    const candidate = atLocal(year, month, day, hour, minute, timeZone);
    if (delta === 0 && candidate.getTime() <= now.getTime()) delta = 7;
    ({ year, month, day } = addDays(year, month, day, delta));
  } else if (dayOfMonth) {
    day = dayOfMonth.day;
    let instant = atLocal(year, month, day, hour, minute, timeZone);
    if (instant.getTime() <= now.getTime()) {
      const next = addMonths(year, month, day, 1);
      year = next.year;
      month = next.month;
      day = next.day;
    }
  } else if (repeat === "weekly") {
    let instant = atLocal(year, month, day, hour, minute, timeZone);
    if (instant.getTime() <= now.getTime()) ({ year, month, day } = addDays(year, month, day, 7));
  } else if (repeat === "monthly") {
    let instant = atLocal(year, month, day, hour, minute, timeZone);
    if (instant.getTime() <= now.getTime()) ({ year, month, day } = addMonths(year, month, day, 1));
  } else {
    let instant = atLocal(year, month, day, hour, minute, timeZone);
    if (instant.getTime() <= now.getTime()) ({ year, month, day } = addDays(year, month, day, 1));
  }
  return atLocal(year, month, day, hour, minute, timeZone);
}

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

function fromEnglishDates(text, now, timeZone) {
  if (!text) return null;
  const local = zonedParts(now, timeZone);
  const relative = text.match(/\bin\s+(\d+)\s+(day|days|week|weeks)\b/i);
  if (relative) {
    const count = Number(relative[1]);
    const days = /week/i.test(relative[2]) ? count * 7 : count;
    const date = addDays(local.year, local.month, local.day, days);
    return { dueAt: atLocal(date.year, date.month, date.day, 9, 0, timeZone).toISOString() };
  }
  const named = text.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})\b/i);
  if (!named) return null;
  const month = MONTHS[named[1].toLowerCase()];
  const day = Number(named[2]);
  if (!month || day < 1 || day > 31) return null;
  let instant = atLocal(local.year, month, day, 9, 0, timeZone);
  if (instant.getTime() <= now.getTime()) instant = atLocal(local.year + 1, month, day, 9, 0, timeZone);
  return { dueAt: instant.toISOString() };
}

const TITLE_STRIPS = [
  /\bremind me when i (?:reach|get to|arrive at|am at)\s+.+?\s+to\b/gi,
  /\bwhen i (?:reach|get to|arrive at|am at)\s+.+?(?=\s+to\b|$)/gi,
  /\bjab (?:main|mein)?\s*.+?\s*pahunch\w*/gi,
  /\bremind me to\b/gi,
  /\bremind me\b/gi,
  /\bwhether (?:this|it) (?:got|gets|is) done\b/gi,
  /\bplease\b/gi,
  /\bmujhe\b/gi,
  /\byaad dila(?:na|o| dena|do)?\b/gi,
  /\bday after tomorrow\b/gi,
  /\bparso\b/gi,
  /\bparson\b/gi,
  /\btomorrow\b/gi,
  /\btoday\b/gi,
  /\btonight\b/gi,
  /\baaj\b/gi,
  /\bkal\b/gi,
  /\bsubah\b/gi,
  /\bdopahar\b/gi,
  /\bshaam\b/gi,
  /\bsham\b/gi,
  /\braat\b/gi,
  /\bmorning\b/gi,
  /\bafternoon\b/gi,
  /\bevening\b/gi,
  /\bnight\b/gi,
  /\bevery\s+(?:day|week|month)\b/gi,
  /\bdaily\b/gi,
  /\bweekly\b/gi,
  /\bmonthly\b/gi,
  /\bhar\s+(?:din|hafte|mahine|mahina|month|week)\b/gi,
  /\broz\b/gi,
  /\broj\b/gi,
  /\b(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b/gi,
  /\b(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:baje|o.?clock)\b/gi,
  /\bat\s+\d{1,2}(?::\d{2})?\b/gi,
  /\b(?:sava|sadhe|saade|paune)\s+\S+\b/gi,
  /\bon\s+the\s+\d{1,2}(?:st|nd|rd|th)?(?:\s+or\s+(?:the\s+)?\d{1,2}(?:st|nd|rd|th)?)?/gi,
  /\b\d{1,2}(?:st|nd|rd|th)?\s*(?:ya|or)\s*(?:the\s+)?\d{1,2}(?:st|nd|rd|th)?(?:\s*ko)?\b/gi,
  /\b\d{1,2}(?:st|nd|rd|th)\b/gi,
  /\b\d{1,2}\s*ko\b/gi,
  /\b(?:in|after)\s+\d+\s*(?:minutes?|mins?|hours?|hrs?|ghante|ghanta)\b/gi,
  /\b\d+\s*(?:minutes?|mins?|hours?|hrs?|ghante|ghanta)\s*(?:baad|mein|me|later)\b/gi,
  /\b(?:next|this)\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi,
  /\b(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi,
  /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}\b/gi,
  /\bin\s+\d+\s+(?:days?|weeks?)\b/gi,
  /आज/g,
  /परसों/g,
  /कल/g,
  /सुबह/g,
  /दोपहर/g,
  /शाम/g,
  /रात/g,
  /बजे/g,
  /हर महीने/g,
  /हर दिन/g,
  /रोज़/g,
  /रोज/g,
  /याद दिलाओ/g,
  /याद दिलाना/g,
  /मुझे/g,
];

function cleanupTitle(original) {
  let s = String(original ?? "");
  for (const re of TITLE_STRIPS) s = s.replace(re, " ");
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, "");
  s = s.replace(/[०-९0-9]+\s*को/g, " ");
  s = s.replace(/^[\s,.:;\-–—]+|[\s,.:;\-–—]+$/g, "");
  s = s.replace(/^\s*to\s+/i, "");
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

function finish(title, reminders, locationQuery) {
  let name = title;
  if (!name && locationQuery) {
    name = locationQuery.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
  }
  return { title: name, reminders, locationQuery };
}

function reminder(dueAt, extra = {}) {
  return {
    kind: "time",
    dueAt,
    repeat: extra.repeat || null,
    onlyIfPending: Boolean(extra.onlyIfPending),
    locationName: null,
  };
}

export function parseTaskInput(raw, options = {}) {
  const timeZone = options.timeZone || TIME_ZONE;
  const now = options.now ? new Date(options.now) : new Date();
  const original = String(raw ?? "").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/g, " ").trim();
  const title = cleanupTitle(original);
  if (!original) return finish("", [], null);

  let text = latinize(original);
  const location = pullLocation(text);
  text = location.rest;
  const repeat = pullRepeat(text);
  text = repeat.rest;
  const relative = pullRelative(text);
  text = relative.rest;
  const orDays = pullOrDays(text);
  text = orDays.rest;

  const reminders = [];
  if (location.query) {
    reminders.push({
      kind: "location",
      dueAt: null,
      repeat: null,
      onlyIfPending: false,
      locationName: location.query,
    });
  }

  const local = zonedParts(now, timeZone);

  if (relative.ms) {
    reminders.push(reminder(new Date(now.getTime() + relative.ms).toISOString(), { repeat: repeat.kind }));
    return finish(title, reminders, location.query);
  }

  const daypartHit = pullDaypart(text);
  if (daypartHit) text = daypartHit.rest;
  const clockHit = pullClock(text);
  if (clockHit) text = clockHit.rest;
  const relHit = pullRelativeDay(text);
  if (relHit) text = relHit.rest;
  const weekdayHit = !relHit ? pullWeekday(text) : null;
  if (weekdayHit) text = weekdayHit.rest;
  const domHit = !orDays.days && !relHit && !weekdayHit ? pullDayOfMonth(text) : null;

  let daypart = daypartHit?.name || (relHit?.tonight ? "night" : null);
  if (domHit) text = domHit.rest;

  const hasOwnSignal = Boolean(orDays.days || relHit || weekdayHit || domHit || clockHit || daypart || repeat.kind);

  if (orDays.days) {
    let hour;
    let minute;
    if (clockHit && clockHit.meridiem) {
      hour = clockHit.hour;
      minute = clockHit.minute;
    } else if (clockHit && daypart) {
      ({ hour, minute } = applyDaypart(clockHit.hour, clockHit.minute, daypart));
    } else if (clockHit) {
      ({ hour, minute } = chooseLooseHour(clockHit.hour, clockHit.minute, local, false));
    } else {
      ({ hour, minute } = defaultTime(daypart, null));
    }
    const [first, second] = upcomingPair(orDays.days[0], orDays.days[1], hour, minute, now, timeZone, local);
    if (first) reminders.push(reminder(first.toISOString()));
    if (second) reminders.push(reminder(second.toISOString(), { onlyIfPending: true }));
    return finish(title, reminders, location.query);
  }

  if (hasOwnSignal) {
    let hour;
    let minute;
    let roll = 0;
    const dateIsToday = !relHit && !weekdayHit && !domHit && repeat.kind !== "weekly" && repeat.kind !== "monthly";
    if (clockHit && clockHit.meridiem) {
      hour = clockHit.hour;
      minute = clockHit.minute;
    } else if (clockHit && daypart) {
      const applied = applyDaypart(clockHit.hour, clockHit.minute, daypart);
      hour = applied.hour;
      minute = applied.minute;
      roll = applied.roll || 0;
    } else if (clockHit) {
      const chosen = chooseLooseHour(clockHit.hour, clockHit.minute, local, dateIsToday && !repeat.kind);
      hour = chosen.hour;
      minute = chosen.minute;
      roll = chosen.roll || 0;
    } else {
      ({ hour, minute } = defaultTime(daypart, repeat.kind));
    }
    let rel = relHit;
    if (roll && !rel && !weekdayHit && !domHit) rel = { days: 1 };
    const due = resolveCalendar({
      local, now, timeZone, rel, weekday: weekdayHit, dayOfMonth: domHit, hour, minute, repeat: repeat.kind,
    });
    reminders.push(reminder(due.toISOString(), { repeat: repeat.kind }));
    return finish(title, reminders, location.query);
  }

  const englishHit = fromEnglishDates(text, now, timeZone);
  if (englishHit) {
    reminders.push(reminder(englishHit.dueAt, { repeat: repeat.kind }));
  }
  return finish(title, reminders, location.query);
}
