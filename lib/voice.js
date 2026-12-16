// Decides what a spoken sentence means: add a task, ask its status,
// mark it done, or snooze it. Works for English, Hindi, and Hinglish.
// Matching is fuzzy on purpose — "bank task" should find "Call the bank".

import { formatStatusSentence } from "./format.js";
import { canonicalizeToken, latinize, tokensOf } from "./text.js";
import { TIME_ZONE } from "./time.js";

const STOP = new Set([
  "a", "an", "the", "to", "of", "with", "about", "for", "me", "my", "i", "please",
  "task", "tasks", "kaam", "kam", "wala", "wale", "waale", "waala", "wali",
  "us", "is", "ye", "yeh", "this", "that", "one", "ka", "ki", "ke", "ko", "se",
  "mein", "me", "par", "hai", "hain", "tha", "thi", "kya", "hua", "hui", "what",
  "happened", "happen", "status", "did", "do", "finish", "finished", "remind",
  "again", "yaad", "dilao", "dilana", "dila", "mujhe", "bhi", "toh", "aur", "and",
  "or", "ya", "mark", "it", "its", "still", "just", "batao", "bata", "mujhko",
  "wala", "waale", "please", "abhi", "nahi", "se", "wala",
]);

function speechLang(language) {
  return language === "en" ? "en-IN" : "hi-IN";
}

function contentTokens(text) {
  return tokensOf(text).filter((token) => token && !STOP.has(token) && token.length > 1);
}

function scoreTitle(query, title) {
  const qt = contentTokens(query);
  const tt = contentTokens(title);
  if (!qt.length || !tt.length) return 0;
  let hit = 0;
  for (const q of qt) {
    if (tt.some((t) => t === q || t.includes(q) || q.includes(t))) hit += 1;
  }
  let back = 0;
  for (const t of tt) {
    if (qt.some((q) => t === q || t.includes(q) || q.includes(t))) back += 1;
  }
  return 0.7 * (hit / qt.length) + 0.3 * (back / tt.length);
}

function rank(query, tasks) {
  return tasks
    .map((task) => ({ task, score: scoreTitle(query, task.title) }))
    .sort((a, b) => b.score - a.score);
}

function pick(query, tasks, contextTaskId) {
  const meaningful = contentTokens(query);
  if (!meaningful.length) {
    if (contextTaskId) {
      const ctx = tasks.find((task) => task.id === contextTaskId);
      if (ctx) return { kind: "one", task: ctx };
    }
    const pending = tasks.filter((task) => task.status !== "done");
    if (pending.length === 1) return { kind: "one", task: pending[0] };
    if (tasks.length === 1) return { kind: "one", task: tasks[0] };
    if (pending.length > 1) return { kind: "many", options: pending.slice(0, 3) };
    return { kind: "none" };
  }
  const ranked = rank(query, tasks);
  const best = ranked[0];
  const second = ranked[1];
  if (!best || best.score < 0.45) {
    if (contextTaskId && best?.score < 0.45) {
      const ctx = tasks.find((task) => task.id === contextTaskId);
      if (ctx) return { kind: "one", task: ctx };
    }
    return { kind: "none" };
  }
  const gap = second ? best.score - second.score : best.score;
  if (best.score >= 0.72 && gap >= 0.12) return { kind: "one", task: best.task };
  const close = ranked.filter((row) => row.score >= 0.45 && best.score - row.score < 0.12).slice(0, 3);
  if (close.length > 1) return { kind: "many", options: close.map((row) => row.task) };
  return { kind: "one", task: best.task };
}

function isSnooze(latin) {
  if (/\b(remind me again|snooze|not yet|abhi nahi|phir se yaad|fir se yaad|yaad phir|dubara)\b/.test(latin)) return true;
  if (!/\byaad\b/.test(latin)) return false;
  if (!/\b(\d+\s*(?:minute|min|minutes|hour|hours|hr|hrs|ghante|ghanta)|ek\s+ghante|tomorrow|kal)\b/.test(latin)) return false;
  const leftover = contentTokens(
    latin.replace(/\b(yaad|dilana|dilao|dila|dena|do|baad|mein|me|ghante|ghanta|minute|minutes|mins|hour|hours|hr|hrs|kal|tomorrow|mujhe|please|in|after|ek|phir|fir|se|again|\d+)\b/g, " "),
  );
  return leftover.length === 0;
}

function isStatus(latin) {
  return (
    /\bwhat happened\b/.test(latin) ||
    /\bwhat(?:s| is) the status\b/.test(latin) ||
    /\bstatus of\b/.test(latin) ||
    /\bdid i (?:do|finish)\b/.test(latin) ||
    /\bkya hua\b/.test(latin) ||
    /\bho gaya kya\b/.test(latin) ||
    /\bho gayi kya\b/.test(latin) ||
    /\bka status\b/.test(latin)
  );
}

function isDone(latin) {
  return (
    /\bho gaya\b/.test(latin) ||
    /\bho gayi\b/.test(latin) ||
    /\bho gya\b/.test(latin) ||
    /\bis done\b/.test(latin) ||
    /\bmark .+ done\b/.test(latin) ||
    /\bdone with\b/.test(latin) ||
    /\bkhatam\b/.test(latin) ||
    /\bnipta diya\b/.test(latin) ||
    /\bmark .+ complete\b/.test(latin) ||
    /(?:^|\s)done$/.test(latin) ||
    /(?:^|\s)completed$/.test(latin)
  );
}

function queryAfter(latin, patterns) {
  for (const re of patterns) {
    const match = latin.match(re);
    if (match) return (match[1] || "").trim();
  }
  return latin;
}

const DONE_QUERY = [
  /^(?:please\s+)?mark\s+(.+?)\s+(?:as\s+)?done$/,
  /^done with\s+(.+)$/,
  /^(.+?)\s+is done$/,
  /^(.+?)\s+ho gaya$/,
  /^(.+?)\s+ho gayi$/,
  /^(.+?)\s+ho gya$/,
  /^(.+?)\s+khatam$/,
  /^(.+?)\s+nipta diya$/,
  /^(.+?)\s+complete(?:d)?$/,
  /^(?:this|that|it|ye|yeh)(?:\s+wala)?\s+is done$/,
];

const STATUS_QUERY = [
  /^what happened (?:with|to|about) (?:the )?(.+)$/,
  /^what(?:s| is) the status of (?:the )?(.+)$/,
  /^did i (?:do|finish) (?:the )?(.+)$/,
  /^status of (?:the )?(.+)$/,
  /^(.+?)\s+ka kya hua$/,
  /^(.+?)\s+kya hua$/,
  /^kya hua(?: tha)?(?:\s+(.+))?$/,
  /^(.+?)\s+ho gaya kya$/,
  /^(.+?)\s+ho gayi kya$/,
  /^(.+?)\s+ka status$/,
];

function snoozeAmount(latin) {
  const rel = latin.match(/\b(\d+)\s*(minute|min|minutes|hour|hours|hr|hrs|ghante|ghanta)\b/);
  if (rel) {
    const n = Number(rel[1]);
    if (/hour|hr|ghant/.test(rel[2])) return { minutes: n * 60, tomorrow: false };
    return { minutes: n, tomorrow: false };
  }
  const word = latin.match(new RegExp(`\\b(ek|do|teen)\\s+(hour|hours|ghante|ghanta)\\b`));
  if (word) {
    const n = word[1] === "do" ? 2 : word[1] === "teen" ? 3 : 1;
    return { minutes: n * 60, tomorrow: false };
  }
  if (/\b(tomorrow|kal)\b/.test(latin)) return { minutes: null, tomorrow: true };
  return { minutes: 60, tomorrow: false };
}

function names(options) {
  return options.map((task) => task.title);
}

function joinNames(list, language) {
  if (list.length === 1) return list[0];
  if (list.length === 2) {
    if (language === "hi") return `${list[0]} ya ${list[1]}`;
    if (language === "hinglish") return `${list[0]} ya ${list[1]}`;
    return `${list[0]} or ${list[1]}`;
  }
  const head = list.slice(0, -1).join(", ");
  const tail = list[list.length - 1];
  if (language === "hi") return `${head}, ya ${tail}`;
  if (language === "hinglish") return `${head}, ya ${tail}`;
  return `${head}, or ${tail}`;
}

function clarify(options, language, intent) {
  const label = joinNames(names(options), language);
  if (language === "hi") {
    return intent === "done"
      ? `Kaunsa ho gaya? ${label}?`
      : `Kaunsa kaam? ${label}?`;
  }
  if (language === "hinglish") {
    return intent === "done"
      ? `Kaunsa ho gaya? ${label}?`
      : `Kaunsa kaam? ${label}?`;
  }
  return intent === "done"
    ? `Which one is done? ${label}?`
    : `Which task? ${label}?`;
}

function missing(language) {
  if (language === "hi") return "Woh kaam nahi mila.";
  if (language === "hinglish") return "Woh kaam nahi mila.";
  return "I couldn't find that task.";
}

function taskReminders(task) {
  if (Array.isArray(task.reminders) && task.reminders.length) return task.reminders;
  if (task.dueAt) {
    return [{ kind: "time", dueAt: task.dueAt, repeat: task.repeat || null, onlyIfPending: false }];
  }
  return [];
}

export function interpretVoice({
  transcript,
  tasks = [],
  language = "en",
  now = new Date(),
  timeZone = TIME_ZONE,
  contextTaskId = null,
} = {}) {
  const latin = latinize(transcript);
  const base = { speechLang: speechLang(language), say: "", taskId: null, needsConfirm: false, options: [], addText: null, snoozeMinutes: null, snoozeTomorrow: false };

  if (!latin) {
    const say = language === "hi" ? "Kuch sunai nahi diya." : language === "hinglish" ? "Kuch sunai nahi diya." : "I didn't hear that.";
    return { ...base, intent: "none", say };
  }

  if (isSnooze(latin)) {
    const amount = snoozeAmount(latin);
    const query = latin
      .replace(/\b(remind me again|snooze|not yet|abhi nahi|in|for|please)\b/g, " ")
      .replace(/\b\d+\s*(minute|min|minutes|hour|hours|hr|hrs|ghante|ghanta)\b/g, " ")
      .replace(/\b(tomorrow|kal|yaad|dilana|dilao|phir|fir|se|again)\b/g, " ");
    const picked = pick(query, tasks, contextTaskId);
    if (picked.kind === "many") {
      return { ...base, intent: "snooze", needsConfirm: true, options: picked.options.map(brief), say: clarify(picked.options, language, "snooze"), ...amountFields(amount) };
    }
    if (picked.kind !== "one") {
      return { ...base, intent: "snooze", say: missing(language), ...amountFields(amount) };
    }
    const wait = speakWait(amount.minutes, language);
    const say = amount.tomorrow
      ? (language === "hi" ? `${picked.task.title} ki yaad kal subah dilayenge.` : language === "hinglish" ? `${picked.task.title} ki yaad kal subah dilayenge.` : `I'll remind you tomorrow morning about ${picked.task.title}.`)
      : (language === "hi"
        ? `${picked.task.title} ki yaad ${wait} dilayenge.`
        : language === "hinglish"
          ? `${picked.task.title} ki yaad ${wait} dilayenge.`
          : `I'll remind you again in ${wait} about ${picked.task.title}.`);
    return { ...base, intent: "snooze", taskId: picked.task.id, say, ...amountFields(amount) };
  }

  if (isStatus(latin)) {
    const query = queryAfter(latin, STATUS_QUERY);
    const picked = pick(query, tasks, contextTaskId);
    if (picked.kind === "many") {
      return { ...base, intent: "status", needsConfirm: true, options: picked.options.map(brief), say: clarify(picked.options, language, "status") };
    }
    if (picked.kind !== "one") return { ...base, intent: "status", say: missing(language) };
    const say = formatStatusSentence({
      title: picked.task.title,
      status: picked.task.status,
      reminders: taskReminders(picked.task),
      language,
      now,
      timeZone,
    });
    return { ...base, intent: "status", taskId: picked.task.id, say };
  }

  if (isDone(latin)) {
    const query = queryAfter(latin, DONE_QUERY);
    const picked = pick(query, tasks, contextTaskId);
    if (picked.kind === "many") {
      return { ...base, intent: "done", needsConfirm: true, options: picked.options.map(brief), say: clarify(picked.options, language, "done") };
    }
    if (picked.kind !== "one") return { ...base, intent: "done", say: missing(language) };
    const say = language === "hi"
      ? `Ho gaya: ${picked.task.title}`
      : language === "hinglish"
        ? `Ho gaya: ${picked.task.title}`
        : `Marked done: ${picked.task.title}`;
    return { ...base, intent: "done", taskId: picked.task.id, say };
  }

  return { ...base, intent: "add", addText: String(transcript ?? "").trim(), say: "" };
}

function brief(task) {
  return { id: task.id, title: task.title };
}

function amountFields(amount) {
  return { snoozeMinutes: amount.minutes, snoozeTomorrow: amount.tomorrow };
}

function speakWait(minutes, language) {
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    if (language === "hi") return hours === 1 ? "1 ghante baad" : `${hours} ghante baad`;
    if (language === "hinglish") return hours === 1 ? "1 ghante baad" : `${hours} ghante baad`;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  if (language === "hi") return `${minutes} minute baad`;
  if (language === "hinglish") return `${minutes} minute baad`;
  return `${minutes} minutes`;
}

export function canonicalToken(token) {
  return canonicalizeToken(token);
}
