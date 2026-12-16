// Friendly dates for the screen and for spoken answers.
// Always printed in America/Vancouver, never as a raw ISO timestamp.

import { TIME_ZONE, localDayOffset, zonedParts } from "./time.js";

const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_HI = ["जनवरी", "फरवरी", "मार्च", "अप्रैल", "मई", "जून", "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर"];

function daypart(hour, language) {
  const slot = hour < 12 ? "morning" : hour < 16 ? "afternoon" : hour < 20 ? "evening" : "night";
  const table = {
    en: { morning: "AM", afternoon: "PM", evening: "PM", night: "PM" },
    hi: { morning: "सुबह", afternoon: "दोपहर", evening: "शाम", night: "रात" },
    hinglish: { morning: "subah", afternoon: "dopahar", evening: "shaam", night: "raat" },
  };
  return { slot, word: (table[language] || table.en)[slot] };
}

function clock12(hour, minute) {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  const min = String(minute).padStart(2, "0");
  return `${h}:${min}`;
}

export function formatClock(date, language, timeZone = TIME_ZONE) {
  const p = zonedParts(date, timeZone);
  const { word } = daypart(p.hour, language);
  const hm = clock12(p.hour, p.minute);
  if (language === "en") return `${hm} ${word}`;
  if (language === "hi") return `${word} ${hm}`;
  return `${word} ${hm}`;
}

function formatDay(date, now, language, timeZone) {
  const offset = localDayOffset(now, date, timeZone);
  if (language === "hi") {
    if (offset === 0) return "आज";
    if (offset === 1) return "कल";
    if (offset === 2) return "परसों";
    const p = zonedParts(date, timeZone);
    return `${p.day} ${MONTHS_HI[p.month - 1]}`;
  }
  if (language === "hinglish") {
    if (offset === 0) return "Aaj";
    if (offset === 1) return "Kal";
    if (offset === 2) return "Parso";
    const p = zonedParts(date, timeZone);
    return `${p.day} ${MONTHS_EN[p.month - 1]}`;
  }
  if (offset === 0) return "Today";
  if (offset === 1) return "Tomorrow";
  if (offset === 2) return "Day after tomorrow";
  const p = zonedParts(date, timeZone);
  return `${MONTHS_EN[p.month - 1]} ${p.day}`;
}

const REPEAT = {
  en: { daily: "Every day", weekly: "Every week", monthly: "Every month" },
  hi: { daily: "हर दिन", weekly: "हर हफ्ते", monthly: "हर महीने" },
  hinglish: { daily: "Har din", weekly: "Har hafte", monthly: "Har mahine" },
};

export function formatPlan(reminders, language, now = new Date(), timeZone = TIME_ZONE) {
  const list = Array.isArray(reminders) ? reminders : [];
  const times = list.filter((r) => r && r.kind !== "location" && r.dueAt);
  const loc = list.find((r) => r && r.kind === "location");
  const bits = [];
  if (times[0]?.repeat && REPEAT[language]?.[times[0].repeat]) {
    bits.push(REPEAT[language][times[0].repeat]);
  } else if (times[0]?.repeat && REPEAT.en[times[0].repeat]) {
    bits.push(REPEAT.en[times[0].repeat]);
  }
  if (times[0]) {
    const when = new Date(times[0].dueAt);
    bits.push(`${formatDay(when, now, language, timeZone)}, ${formatClock(when, language, timeZone)}`);
  }
  const follow = times.find((r) => r.onlyIfPending);
  if (follow) {
    const when = new Date(follow.dueAt);
    const day = formatDay(when, now, language, timeZone);
    if (language === "hi") bits.push(`अगर बाकी हो तो ${day} फिर`);
    else if (language === "hinglish") bits.push(`agar pending ho to ${day} phir`);
    else bits.push(`again ${day} if still pending`);
  }
  if (loc) {
    const place = loc.locationName || "that place";
    if (language === "hi") bits.push(`${place} पहुँचने पर (ऐप खुला रखें)`);
    else if (language === "hinglish") bits.push(`jab aap ${place} pahuncho (app khula rakhen)`);
    else bits.push(`when you arrive at ${place} (keep the app open)`);
  }
  return bits.join(" · ");
}

export function formatStatusSentence({ title, status, reminders, language, now, timeZone = TIME_ZONE }) {
  const when = formatPlan(reminders, language, now, timeZone);
  const name = title || "That task";
  if (language === "hi") {
    if (status === "done") return `${name} हो गया है।`;
    if (when) return `${name} बाकी है। ${when}।`;
    return `${name} बाकी है। कोई समय नहीं रखा।`;
  }
  if (language === "hinglish") {
    if (status === "done") return `${name} ho gaya.`;
    if (when) return `${name} abhi pending hai. ${when}.`;
    return `${name} abhi pending hai. Koi time set nahi hai.`;
  }
  if (status === "done") return `${name} is done.`;
  if (when) return `${name} is still pending. ${when}.`;
  return `${name} is still pending. No time set.`;
}
