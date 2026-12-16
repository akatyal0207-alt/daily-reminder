// The phone page. Words stay on the phone. The list lives in a Google Sheet
// behind an Apps Script web app. Nothing in this file is a secret.

import { formatPlan } from "./lib/format.js";
import { ANDROID_STEPS, IPHONE_STEPS, speechCode, t } from "./lib/i18n.js";
import { parseTaskInput } from "./lib/parse.js";
import { TIME_ZONE, localDayOffset } from "./lib/time.js";
import { interpretVoice } from "./lib/voice.js";
import { splitWhatsApp } from "./lib/whatsapp.js";

const state = {
  deviceId: "",
  user: { language: "en", morningTime: "08:00", snoozeMinutes: 60, textSize: "large" },
  tasks: [],
  notices: [],
  view: "home",
  ready: false,
  pushOn: false,
  contextTaskId: null,
  placeTaskId: null,
  voiceReply: "",
  voiceOptions: [],
  listening: false,
  deleteId: null,
};

const screen = document.querySelector("#screen");
const sheet = document.querySelector("#sheet");
const toastBox = document.querySelector("#toast");
const params = new URLSearchParams(location.search);
if (params.get("answer") === "1") state.view = "answer";
if (params.get("task")) state.contextTaskId = params.get("task");

function lang() {
  return state.user.language || "en";
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function say(text) {
  const box = sheet.querySelector("#voice-reply");
  if (box) box.textContent = text || "";
  if (!text || !window.speechSynthesis) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = speechCode(lang());
  utterance.rate = 0.95;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

function toastHost() {
  if (!sheet.open) return toastBox;
  let host = sheet.querySelector("#sheet-toast");
  if (!host) {
    host = document.createElement("div");
    host.id = "sheet-toast";
    host.setAttribute("role", "alert");
    sheet.appendChild(host);
  }
  return host;
}

function toast(message, undoId) {
  const host = toastHost();
  if (host !== toastBox) toastBox.innerHTML = "";
  host.innerHTML = `<div class="toast"><span>${esc(message)}</span>${
    undoId ? `<button type="button" id="toast-undo" data-action="undo" data-id="${esc(undoId)}">${esc(t(lang(), "undo"))}</button>` : ""
  }</div>`;
  clearTimeout(host._timer);
  host._timer = setTimeout(() => { host.innerHTML = ""; }, 9000);
}

// A button shows it is working, so a slow Google Sheet never looks like nothing happened.
function markBusy(button, label) {
  if (!button) return () => {};
  const before = button.innerHTML;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  if (label) button.textContent = label;
  return () => {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    if (label && button.isConnected) button.innerHTML = before;
  };
}

function busyWord() {
  return lang() === "hi" ? "सेव हो रहा है…" : lang() === "hinglish" ? "Save ho raha hai…" : "Saving…";
}

function connectFirstWord() {
  return lang() === "hi" ? "पहले ऐप को अपनी Google Sheet से जोड़ें (Connect)।"
    : lang() === "hinglish" ? "Pehle app ko apni Google Sheet se connect karo."
    : "First connect the app to your Google Sheet. Use the Connect screen.";
}

// Google Sheets can turn "08:00" into a date like "Sat Dec 30 1899 08:00:00 GMT-0800". Always give back "HH:MM".
function normTime(value) {
  const text = String(value ?? "").trim();
  let m = text.match(/^(\d{1,2}):(\d{2})/);
  if (!m) m = text.match(/(\d{1,2}):(\d{2}):\d{2}/);
  if (!m) m = text.match(/T(\d{2}):(\d{2})/);
  if (!m) return "08:00";
  const h = Math.min(23, Number(m[1]));
  const min = Math.min(59, Number(m[2]));
  return String(h).padStart(2, "0") + ":" + String(min).padStart(2, "0");
}

function normUser(user) {
  const out = { ...(user || {}) };
  if ("morningTime" in out) out.morningTime = normTime(out.morningTime);
  if ("snoozeMinutes" in out) out.snoozeMinutes = Number(out.snoozeMinutes) || 60;
  if ("language" in out && !["en", "hi", "hinglish"].includes(String(out.language))) out.language = "en";
  if ("textSize" in out) out.textSize = String(out.textSize) === "extra" ? "extra" : "large";
  return out;
}

// The built-in web app link from config.js, or "" while it is still the placeholder.
function builtInBackendUrl() {
  const url = String(window.DAILY_REMINDER_CONFIG?.APPS_SCRIPT_URL || "").trim();
  if (!url || url.includes("__APPS_SCRIPT_EXEC_URL__")) return "";
  if (!/^https:\/\//.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(url)) return "";
  return url;
}

function cloudConfig() {
  try { return JSON.parse(localStorage.getItem("dr-cloud") || "null"); } catch { return null; }
}

function saveCloud(url, key) {
  const cfg = { url: String(url || "").trim(), key: String(key || "").trim() };
  localStorage.setItem("dr-cloud", JSON.stringify(cfg));
  if (navigator.serviceWorker?.controller) {
    navigator.serviceWorker.controller.postMessage({ type: "config", url: cfg.url, key: cfg.key });
  }
  return cfg;
}

async function call(action, extra = {}) {
  const cfg = cloudConfig();
  if (!cfg?.url || !cfg?.key) {
    const err = new Error(connectFirstWord());
    err.notConnected = true;
    throw err;
  }
  let response;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 45000) : null;
  try {
    response = await fetch(cfg.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action, key: cfg.key, ...extra }),
      redirect: "follow",
      cache: "no-store",
      signal: controller?.signal,
    });
  } catch {
    throw new Error(t(lang(), "offline"));
  } finally {
    if (timer) clearTimeout(timer);
  }
  const data = await response.json().catch(() => null);
  if (!data) throw new Error("Your Google Sheet did not answer properly. Try again in a minute.");
  if (!data.ok && /unauthorized/i.test(data.error || "")) {
    const err = new Error("The sync key is not right. Connect again.");
    err.unauthorized = true;
    throw err;
  }
  if (!data.ok) throw new Error(data.error || t(lang(), "offline"));
  if (data.ntfyUrl) state.ntfyUrl = data.ntfyUrl;
  return data;
}

function decorate(task) {
  if (!task) return task;
  return { ...task, whenLabel: task.whenLabel || formatPlan(task.reminders, lang(), new Date(), TIME_ZONE) };
}

async function api(path, { method = "GET", body } = {}) {
  const payload = body || {};
  if (path === "/api/session") return call("get");
  if (path === "/api/tasks" && method === "GET") return call("get");
  if (path === "/api/tasks" && method === "POST") {
    const parsed = parseTaskInput(payload.text || "", { now: new Date(), timeZone: TIME_ZONE });
    const data = await call("add", { title: parsed.title, reminders: parsed.reminders, source: payload.source || "type", text: payload.text });
    if (data.task) data.task = decorate(data.task);
    return data;
  }
  if (path === "/api/preview") {
    const split = splitWhatsApp(payload.text || "");
    const items = split.items.slice(0, 100).map((item) => {
      const parsed = parseTaskInput(item.text, { now: new Date(), timeZone: TIME_ZONE });
      const title = parsed.title || item.text;
      return { raw: item.text, title, whenLabel: formatPlan(parsed.reminders, lang(), new Date(), TIME_ZONE), selected: true };
    });
    return { items, skipped: split.skipped };
  }
  if (path === "/api/tasks/bulk") {
    const items = (payload.lines || []).map((line) => {
      const parsed = parseTaskInput(String(line || ""), { now: new Date(), timeZone: TIME_ZONE });
      return { title: parsed.title || String(line || "").trim(), reminders: parsed.reminders };
    }).filter((item) => item.title);
    const data = await call("addMany", { items });
    data.tasks = (data.tasks || []).map(decorate);
    return data;
  }
  if (path === "/api/voice") return voiceLocally(payload);
  if (path === "/api/settings") {
    const data = await call("settings", payload);
    return data;
  }
  if (path === "/api/vapid-public-key") {
    const data = await call("pushConfig");
    return { publicKey: data.publicKey };
  }
  if (path === "/api/push/subscribe") return call("pushSubscribe", { subscription: payload });
  if (path === "/api/push/test") return call("testPush");
  if (path === "/api/dev/fire") return call("fire", payload);
  if (path === "/api/location") return call("location", payload);
  if (path.startsWith("/api/places")) {
    const q = decodeURIComponent((path.split("q=")[1] || "").split("&")[0]);
    return call("places", { q });
  }
  const task = path.match(/^\/api\/tasks\/([^/]+)(?:\/([^/?]+))?$/);
  if (task) {
    const taskId = decodeURIComponent(task[1]);
    const verb = task[2];
    if (method === "DELETE") return call("delete", { taskId });
    if (verb === "done") return call("done", { taskId });
    if (verb === "undo") return call("undo", { taskId });
    if (verb === "snooze") return call("snooze", { taskId, ...payload });
    if (verb === "place") return call("place", { taskId, ...payload });
  }
  const notice = path.match(/^\/api\/notices\/([^/]+)\/ack$/);
  if (notice) return call("ack", { noticeId: decodeURIComponent(notice[1]) });
  throw new Error(t(lang(), "offline"));
}

async function voiceLocally({ transcript, contextTaskId }) {
  const result = interpretVoice({
    transcript,
    tasks: state.tasks,
    language: lang(),
    now: new Date(),
    timeZone: TIME_ZONE,
    contextTaskId,
  });
  if (result.intent === "add" && result.addText) {
    const parsed = parseTaskInput(result.addText, { now: new Date(), timeZone: TIME_ZONE });
    if (!parsed.title) return { ...result, say: t(lang(), "needTask"), intent: "none" };
    const made = await call("add", { title: parsed.title, reminders: parsed.reminders, source: "voice" });
    const task = decorate(made.task);
    const say = task.whenLabel
      ? `${t(lang(), "saved")}. ${task.title}. ${task.whenLabel}.`
      : `${t(lang(), "saved")}. ${task.title}.`;
    return { ...result, say, taskId: task.id, task };
  }
  if (result.intent === "done" && result.taskId && !result.needsConfirm) await call("done", { taskId: result.taskId });
  if (result.intent === "snooze" && result.taskId && !result.needsConfirm) {
    await call("snooze", { taskId: result.taskId, minutes: result.snoozeMinutes, tomorrow: result.snoozeTomorrow });
  }
  return result;
}

function applyUser(user) {
  state.user = normUser({ ...state.user, ...normUser(user) });
  document.documentElement.lang = state.user.language === "en" ? "en" : "hi";
  document.documentElement.dataset.text = state.user.textSize === "extra" ? "extra" : "large";
  document.title = t(lang(), "appName");
}

function whenOf(task) {
  return task.whenLabel || formatPlan(task.reminders, lang(), new Date(), TIME_ZONE);
}

function statusWord(task) {
  return task.status === "done" ? t(lang(), "done") : t(lang(), "pending");
}

function taskItems(list) {
  if (!list.length) return "";
  return `<ul class="task-list">${list.map((task) => {
    const action = task.status === "done" ? "undo" : "done";
    const label = task.status === "done" ? t(lang(), "undo") : t(lang(), "done");
    const due = (task.reminders || []).find((item) => item.dueAt)?.dueAt || "";
    return `<li class="task ${task.status}" data-task-id="${esc(task.id)}" data-due="${esc(due)}" data-status="${esc(task.status)}">
      <button type="button" class="check" data-action="${action}" data-id="${esc(task.id)}" aria-label="${esc(label)}: ${esc(task.title)}">${esc(label)}</button>
      <button type="button" class="task-open" data-action="open" data-id="${esc(task.id)}">
        <span class="task-title">${esc(task.title)}</span>
        <span class="when">${esc(whenOf(task) || t(lang(), "noTime"))} · ${esc(statusWord(task))}</span>
      </button>
    </li>`;
  }).join("")}</ul>`;
}

function dueToday(task) {
  if (task.status !== "pending") return false;
  const times = (task.reminders || []).filter((item) => item.kind !== "location" && item.dueAt);
  if (!times.length) return true;
  return times.some((item) => localDayOffset(new Date(), new Date(item.dueAt), TIME_ZONE) <= 0);
}

function guideBlock(title, steps, mine) {
  return `<section id="${title === "Android" || title === t(lang(), "androidTitle") ? "guide-android" : "guide-iphone"}">
    <h3>${esc(title)}${mine ? ` · ${esc(t(lang(), "yourPhone"))}` : ""}</h3>
    <ol class="steps">${steps.map((step) => `<li>${esc(step)}</li>`).join("")}</ol>
  </section>`;
}

function renderNav() {
  for (const id of ["home", "tasks", "settings"]) {
    const button = document.querySelector(`#nav-${id}`);
    const view = id === "tasks" ? "tasks" : id;
    button.textContent = t(lang(), id === "home" ? "home" : id === "tasks" ? "allTasks" : "settings");
    if (state.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

function renderHome() {
    const pending = state.tasks.filter(dueToday);
    const later = state.tasks.filter((task) => task.status === "pending" && !dueToday(task));
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const notice = state.notices[0];
  return `<header class="mast">
      <h1>${esc(t(lang(), "appName"))}</h1>
      <p class="tagline">${esc(t(lang(), "tagline"))}</p>
    </header>
    <div class="lang" role="radiogroup" aria-label="${esc(t(lang(), "language"))}">
      <button type="button" id="lang-en" data-lang="en" role="radio" aria-checked="${lang() === "en"}">English</button>
      <button type="button" id="lang-hi" data-lang="hi" role="radio" aria-checked="${lang() === "hi"}">हिन्दी</button>
      <button type="button" id="lang-hinglish" data-lang="hinglish" role="radio" aria-checked="${lang() === "hinglish"}">Hinglish</button>
    </div>
    <div class="actions primary-actions">
      <button type="button" class="btn primary" id="open-type">${esc(t(lang(), "type"))}</button>
      <button type="button" class="btn primary" id="open-speak">${esc(t(lang(), "speak"))}</button>
      <button type="button" class="btn secondary" id="open-paste">${esc(t(lang(), "paste"))}</button>
      <button type="button" class="btn secondary" id="open-ask">${esc(t(lang(), "ask"))}</button>
    </div>
    ${notice ? `<section class="panel" id="home-notice">
      <p class="count">${esc(t(lang(), "answerLead"))}</p>
      <h2>${esc(notice.body)}</h2>
      <button type="button" class="btn primary" data-action="done" data-id="${esc(notice.taskId || "")}">${esc(t(lang(), "done"))}</button>
      <button type="button" class="btn secondary" data-action="later" data-id="${esc(notice.taskId || "")}" data-notice="${esc(notice.id)}">${esc(t(lang(), "notYet"))}</button>
    </section>` : ""}
    <section class="panel" id="today">
      <div class="section-head">
        <h2>${esc(t(lang(), "today"))}</h2>
        <span class="count">${pending.length} ${esc(t(lang(), "toDo"))}</span>
      </div>
      ${pending.length ? taskItems(pending) : `<p class="empty">${esc(t(lang(), "nothingToday"))}</p>`}
    </section>
    ${later.length ? `<section class="panel" id="upcoming"><h2>${esc(t(lang(), "upcoming"))}</h2>${taskItems(later)}</section>` : ""}
    <div class="actions">
      <button type="button" class="btn ghost" id="open-guide">${esc(t(lang(), "guideHome"))}</button>
    </div>
    <p class="private">${esc(t(lang(), "private"))}</p>
    <div hidden id="platform">${ios ? "iphone" : "android"}</div>`;
}

function renderTasks() {
  const pending = state.tasks.filter((task) => task.status !== "done");
  const done = state.tasks.filter((task) => task.status === "done");
  return `<header class="mast"><h1>${esc(t(lang(), "allTasks"))}</h1></header>
    <section class="panel"><h2>${esc(t(lang(), "pending"))}</h2>${pending.length ? taskItems(pending) : `<p class="empty">${esc(t(lang(), "allCaught"))}</p>`}</section>
    <section class="panel"><h2>${esc(t(lang(), "doneToday"))}</h2>${done.length ? taskItems(done) : `<p class="empty">${esc(t(lang(), "nothingDone"))}</p>`}</section>`;
}

function renderSettings() {
  const user = state.user;
  return `<header class="mast"><h1>${esc(t(lang(), "settings"))}</h1></header>
    <section class="panel">
      <h2>${esc(t(lang(), "language"))}</h2>
      <div class="lang" role="radiogroup" aria-label="${esc(t(lang(), "language"))}" style="margin:12px 0 0">
        <button type="button" id="lang-en" data-lang="en" role="radio" aria-checked="${lang() === "en"}">English</button>
        <button type="button" id="lang-hi" data-lang="hi" role="radio" aria-checked="${lang() === "hi"}">हिन्दी</button>
        <button type="button" id="lang-hinglish" data-lang="hinglish" role="radio" aria-checked="${lang() === "hinglish"}">Hinglish</button>
      </div>
      <h2 style="margin-top:18px">${esc(t(lang(), "morning"))}</h2>
      <p id="morning-help">${esc(t(lang(), "morningHelp"))}</p>
      <label class="sr" for="morning-time">${esc(t(lang(), "morning"))}</label>
      <input id="morning-time" type="time" value="${esc(user.morningTime || "08:00")}">
      <div class="presets">
        <button type="button" data-time="07:00">${esc(t(lang(), "preset7"))}</button>
        <button type="button" data-time="08:00">${esc(t(lang(), "preset8"))}</button>
        <button type="button" data-time="09:00">${esc(t(lang(), "preset9"))}</button>
      </div>
      <h2 style="margin-top:18px">${esc(t(lang(), "snoozeDefault"))}</h2>
      <div class="actions" style="margin:8px 0 0">
        <button type="button" class="choice ${user.snoozeMinutes === 15 ? "on" : ""}" data-snooze="15">${esc(t(lang(), "min15"))}</button>
        <button type="button" class="choice ${user.snoozeMinutes === 60 ? "on" : ""}" data-snooze="60">${esc(t(lang(), "hour1"))}</button>
        <button type="button" class="choice ${user.snoozeMinutes === 1440 ? "on" : ""}" data-snooze="1440">${esc(t(lang(), "tomorrow"))}</button>
      </div>
      <button type="button" class="btn secondary" id="bigger-text" style="margin-top:16px">${esc(user.textSize === "extra" ? t(lang(), "biggerOn") : t(lang(), "bigger"))}</button>
    </section>
    <section class="panel" id="reminder-settings">
      <h2>${esc(t(lang(), "reminders"))}</h2>
      <p>${esc(state.pushOn ? t(lang(), "remindersOn") : t(lang(), "remindersOff"))}</p>
      <button type="button" class="btn primary" id="turn-on-reminders">${esc(t(lang(), "turnOn"))}</button>
      <button type="button" class="btn secondary" id="test-reminder" style="margin-top:12px">${esc(t(lang(), "testReminder"))}</button>
    </section>
    <section class="panel" id="cloud-panel">
      <h2>Sheet link</h2>
      <p>This list is saved in your Google Sheet. On a new phone, paste the same web app link and sync key. They are not stored in the public page.</p>
      <p id="ntfy-line">${state.ntfyUrl ? "Phone alerts also go through ntfy." : "After the script has a topic, a private ntfy link shows up here."}</p>
      ${state.ntfyUrl ? `<a class="btn secondary" id="open-ntfy" href="${esc(state.ntfyUrl)}">Open ntfy</a>` : ""}
      <button type="button" class="btn ghost" id="reconnect" style="margin-top:12px">Change the link</button>
    </section>
    <section class="panel">
      <h2>${esc(t(lang(), "install"))}</h2>
      <button type="button" class="btn ghost" id="open-guide">${esc(t(lang(), "guideHome"))}</button>
      <p class="private">${esc(t(lang(), "private"))}</p>
    </section>`;
}

function renderAnswer() {
  const task = state.tasks.find((item) => item.id === state.contextTaskId)
    || state.tasks.find((item) => item.status === "pending");
  const notice = state.notices.find((item) => item.taskId === task?.id) || state.notices[0];
  const title = task?.title || notice?.body || t(lang(), "nothingToday");
  return `<div class="lock">
    <article class="lock-card" id="notification">
      <div class="lock-top"><span>${esc(t(lang(), "appName"))}</span><span>${esc(t(lang(), "answerLead"))}</span></div>
      <h2>${esc(t(lang(), "askDone"))}</h2>
      <p class="task-huge" id="answer-title">${esc(title)}</p>
      <button type="button" class="btn primary" id="answer-done" data-action="done" data-id="${esc(task?.id || "")}">${esc(t(lang(), "done"))}</button>
      <button type="button" class="btn secondary" id="answer-later" data-action="later" data-id="${esc(task?.id || "")}">${esc(t(lang(), "notYet"))}</button>
      <button type="button" class="btn ghost" id="answer-speak">${esc(t(lang(), "sayInstead"))}</button>
    </article>
  </div>`;
}

function renderSetup() {
  return `<header class="mast"><h1>${esc(t(lang(), "appName"))}</h1><p class="tagline">${esc(t(lang(), "tagline"))}</p></header>
    <section class="panel">
      <h2>Connect your sheet</h2>
      <p>One time only. Open your private <b>Connect link</b> and tap <b>Open Daily Reminder</b>. Or paste the sync key (or the whole connect link) here. It stays on this phone only.</p>
      ${builtInBackendUrl() ? `<input id="setup-url" type="hidden" value="${esc(builtInBackendUrl())}">` : `<label for="setup-url">Web app link</label>
      <input id="setup-url" type="url" autocomplete="off" placeholder="https://script.google.com/macros/s/…/exec">`}
      <label for="setup-key">Sync key</label>
      <input id="setup-key" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
      <button type="button" class="btn primary" id="setup-save" style="margin-top:12px">Connect</button>
    </section>`;
}

function renderScreen() {
  if (!state.ready) {
    screen.textContent = t(lang(), "loading");
    return;
  }
  if (state.view === "setup") {
    screen.innerHTML = renderSetup();
    renderNav();
    return;
  }
  if (state.view === "answer") screen.innerHTML = renderAnswer();
  else if (state.view === "tasks") screen.innerHTML = renderTasks();
  else if (state.view === "settings") screen.innerHTML = renderSettings();
  else screen.innerHTML = renderHome();
  renderNav();
  watchPlaces();
}

function openSheet(html) {
  sheet.innerHTML = html;
  if (!sheet.open) sheet.showModal();
}

function closeSheet() {
  state.voiceReply = "";
  state.voiceOptions = [];
  if (sheet.open) sheet.close();
}

function voiceSheet(kind) {
  const hasSpeech = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const help = !hasSpeech ? (ios ? t(lang(), "iphoneMic") : t(lang(), "noMic")) : (kind === "ask" ? t(lang(), "sayAsk") : t(lang(), "sayTask"));
  openSheet(`<h2>${esc(kind === "ask" ? t(lang(), "ask") : t(lang(), "speak"))}</h2>
    <p>${esc(help)}</p>
    ${hasSpeech ? `<button type="button" class="mic" id="mic">${esc(t(lang(), "tapSpeak"))}</button><p id="live-transcript"></p>` : ""}
    <label for="voice-fallback">${esc(t(lang(), "orType"))}</label>
    <textarea id="voice-fallback"></textarea>
    <button type="button" class="btn primary" id="voice-go" style="margin-top:12px">${esc(t(lang(), "go"))}</button>
    <div id="voice-reply" class="reply" aria-live="assertive"></div>
    <div id="voice-options"></div>
    <button type="button" class="btn ghost" id="sheet-close" style="margin-top:12px">${esc(t(lang(), "close"))}</button>`);
  sheet.dataset.kind = kind;
}

function fillOptions() {
  const box = sheet.querySelector("#voice-options");
  const reply = sheet.querySelector("#voice-reply");
  if (reply) reply.textContent = state.voiceReply || "";
  if (!box) return;
  box.innerHTML = state.voiceOptions.map((option) =>
    `<button type="button" class="btn secondary option" data-pick="${esc(option.id)}">${esc(option.title)}</button>`,
  ).join("");
}

let recognition = null;

function micMessage(code) {
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (code === "not-allowed" || code === "service-not-allowed" || code === "audio-capture") {
    return ios ? t(lang(), "iphoneMic") : (lang() === "en"
      ? "The microphone is blocked. Allow the microphone for this site, or type the words below."
      : lang() === "hi" ? "माइक बंद है। इस साइट के लिए माइक की अनुमति दें, या नीचे टाइप करें।"
      : "Mic band hai. Is site ke liye mic allow karo, ya neeche type karo.");
  }
  if (code === "network") return t(lang(), "offline");
  return t(lang(), "hearFail");
}

function showVoiceMessage(text) {
  const live = sheet.querySelector("#live-transcript");
  if (live) live.textContent = text;
  toast(text);
}

function resetMic() {
  state.listening = false;
  const mic = sheet.querySelector("#mic");
  if (mic) {
    mic.classList.remove("live");
    mic.textContent = t(lang(), "tapSpeak");
  }
}

function listen() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showVoiceMessage(/iPhone|iPad|iPod/i.test(navigator.userAgent) ? t(lang(), "iphoneMic") : t(lang(), "noMic"));
    return false;
  }
  try { recognition?.abort?.(); } catch { /* already stopped */ }
  let rec;
  try { rec = new SR(); } catch {
    showVoiceMessage(t(lang(), "noMic"));
    return false;
  }
  recognition = rec;
  let heard = false;
  let failed = false;
  rec.lang = speechCode(lang());
  rec.interimResults = true;
  rec.continuous = false;
  rec.onresult = (event) => {
    let text = "";
    let finalText = "";
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      text += event.results[i][0].transcript;
      if (event.results[i].isFinal) finalText = text;
    }
    const live = sheet.querySelector("#live-transcript");
    if (live) live.textContent = text;
    if (finalText && !heard) {
      heard = true;
      runTranscript(finalText);
    }
  };
  rec.onerror = (event) => {
    failed = true;
    resetMic();
    if (event?.error === "aborted") return;
    showVoiceMessage(micMessage(event?.error));
  };
  rec.onend = () => {
    clearTimeout(rec._timer);
    resetMic();
    if (!heard && !failed && sheet.open) showVoiceMessage(t(lang(), "hearFail"));
  };
  try {
    rec.start();
  } catch (error) {
    resetMic();
    showVoiceMessage(micMessage(error?.name === "NotAllowedError" ? "not-allowed" : ""));
    return false;
  }
  rec._timer = setTimeout(() => { try { rec.stop(); } catch { /* done */ } }, 15000);
  state.listening = true;
  const mic = sheet.querySelector("#mic");
  mic?.classList.add("live");
  if (mic) mic.textContent = t(lang(), "listening");
  return true;
}

// Never let a voice failure be silent.
async function runTranscript(text) {
  const reply = sheet.querySelector("#voice-reply");
  if (reply) reply.textContent = busyWord();
  const done = markBusy(sheet.querySelector("#voice-go"));
  try {
    await handleTranscript(text);
  } catch (error) {
    if (error?.notConnected || error?.unauthorized) {
      sendToConnect(error.message);
      return;
    }
    if (reply) reply.textContent = error?.message || t(lang(), "offline");
    toast(error?.message || t(lang(), "offline"));
  } finally {
    done();
  }
}

async function handleTranscript(text) {
  const data = await api("/api/voice", {
    method: "POST",
    body: { transcript: text, contextTaskId: state.contextTaskId },
  });
  state.voiceReply = data.say || "";
  state.voiceOptions = data.needsConfirm ? data.options || [] : [];
  if (data.taskId) state.contextTaskId = data.taskId;
  const box = sheet.querySelector("#voice-reply");
  if (box && box.textContent === busyWord()) box.textContent = "";
  say(data.say);
  if (data.task) upsertTask(data.task);
  fillOptions();
  refresh().then(fillOptions).catch(() => {});
}

// Last list seen from the sheet, kept on this phone so the list still shows when offline.
function saveSnapshot(data) {
  try {
    localStorage.setItem("dr-snapshot", JSON.stringify({
      tasks: data.tasks || [],
      notices: data.notices || [],
      user: data.user || state.user,
      savedAt: new Date().toISOString(),
    }));
  } catch { /* storage full or blocked: the list still works online */ }
}

function readSnapshot() {
  try { return JSON.parse(localStorage.getItem("dr-snapshot") || "null"); } catch { return null; }
}

function upsertTask(task) {
  if (!task?.id) return;
  const next = decorate(task);
  const at = state.tasks.findIndex((item) => item.id === next.id);
  if (at >= 0) state.tasks[at] = next;
  else state.tasks.push(next);
  if (!sheet.open) renderScreen();
}

function sendToConnect(message) {
  closeSheet();
  state.ready = true;
  state.view = "setup";
  renderScreen();
  toast(message || connectFirstWord());
}

async function refresh() {
  const data = await api("/api/tasks");
  saveSnapshot(data);
  state.tasks = (data.tasks || []).map(decorate);
  state.notices = data.notices || [];
  if (data.ntfyUrl) state.ntfyUrl = data.ntfyUrl;
  if (data.user) applyUser(data.user);
  renderScreen();
}

async function setLanguage(next) {
  const data = await api("/api/settings", { method: "PUT", body: { language: next } });
  applyUser(data.user);
  await refresh();
}

function urlBase64ToUint8Array(value) {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((ch) => ch.charCodeAt(0)));
}

async function enablePush() {
  if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    toast(t(lang(), "notifUnsupported"));
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    toast(t(lang(), "notifBlocked"));
    return;
  }
  const ready = await navigator.serviceWorker.ready;
  const key = await api("/api/vapid-public-key");
  const existing = await ready.pushManager.getSubscription();
  const sub = existing || await ready.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(key.publicKey),
  });
  await api("/api/push/subscribe", { method: "POST", body: sub.toJSON() });
  state.pushOn = true;
  renderScreen();
  toast(t(lang(), "remindersOn"));
}

let watchId = null;
function watchPlaces() {
  const needs = state.tasks.some((task) => task.status === "pending" && (task.reminders || []).some((item) => item.kind === "location" && item.lat != null && item.status === "scheduled"));
  if (!needs || !navigator.geolocation) {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    return;
  }
  if (watchId != null) return;
  watchId = navigator.geolocation.watchPosition(async (pos) => {
    const data = await api("/api/location", {
      method: "POST",
      body: { lat: pos.coords.latitude, lng: pos.coords.longitude },
    }).catch(() => ({}));
    if (data.fired?.length) await refresh().catch(() => {});
  }, () => {}, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
}

function openTask(id) {
  const task = state.tasks.find((item) => item.id === id);
  if (!task) return;
  state.contextTaskId = id;
  openSheet(`<h2>${esc(task.title)}</h2>
    <p class="when">${esc(whenOf(task) || t(lang(), "noTime"))} · ${esc(statusWord(task))}</p>
    <button type="button" class="btn primary" data-action="${task.status === "done" ? "undo" : "done"}" data-id="${esc(task.id)}">${esc(task.status === "done" ? t(lang(), "undo") : t(lang(), "done"))}</button>
    <h2 style="margin-top:18px">${esc(t(lang(), "when"))}</h2>
    <button type="button" class="btn secondary" data-action="snooze" data-minutes="15" data-id="${esc(task.id)}">${esc(t(lang(), "in15"))}</button>
    <button type="button" class="btn secondary" data-action="snooze" data-minutes="60" data-id="${esc(task.id)}" style="margin-top:10px">${esc(t(lang(), "inHour"))}</button>
    <button type="button" class="btn secondary" data-action="snooze" data-tomorrow="1" data-id="${esc(task.id)}" style="margin-top:10px">${esc(t(lang(), "tomorrowBtn"))}</button>
    <button type="button" class="btn secondary" id="open-place" data-id="${esc(task.id)}" style="margin-top:10px">${esc(t(lang(), "place"))}</button>
    <p class="note" id="place-honesty">${esc(t(lang(), "placeHelp"))}</p>
    <button type="button" class="btn ghost" data-action="ask-delete" data-id="${esc(task.id)}" style="margin-top:16px">${esc(t(lang(), "delete"))}</button>
    <button type="button" class="btn ghost" id="sheet-close" style="margin-top:10px">${esc(t(lang(), "close"))}</button>`);
}

function openPlace(id) {
  state.placeTaskId = id;
  openSheet(`<h2>${esc(t(lang(), "place"))}</h2>
    <p class="note" id="place-honesty">${esc(t(lang(), "placeHelp"))}</p>
    <label for="place-query">${esc(t(lang(), "placeName"))}</label>
    <input id="place-query" type="search">
    <button type="button" class="btn secondary" id="place-search" style="margin-top:10px">${esc(t(lang(), "search"))}</button>
    <div id="place-results"></div>
    <label for="spot-name">${esc(t(lang(), "callSpot"))}</label>
    <input id="spot-name" type="text" value="Here">
    <button type="button" class="btn primary" id="use-here" style="margin-top:12px">${esc(t(lang(), "useHere"))}</button>
    <button type="button" class="btn ghost" id="sheet-close" style="margin-top:10px">${esc(t(lang(), "close"))}</button>`);
}

async function savePlace(name, lat, lng) {
  await api(`/api/tasks/${state.placeTaskId}/place`, {
    method: "POST",
    body: { name, lat, lng, radius: 250 },
  });
  closeSheet();
  await refresh();
  toast(t(lang(), "watching"));
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  try {
    if (button.dataset.lang) {
      await setLanguage(button.dataset.lang);
      return;
    }
    if (!cloudConfig() && (button.dataset.view || button.id?.startsWith("nav-") || /^(open-type|open-speak|answer-speak|open-ask|open-paste)$/.test(button.id || ""))) {
      sendToConnect(connectFirstWord());
      return;
    }
    if (button.dataset.view || button.id?.startsWith("nav-")) {
      state.view = button.dataset.view || button.id.replace("nav-", "");
      const here = new URL(document.baseURI);
      here.search = state.view === "answer" ? "?answer=1" : "";
      history.replaceState(null, "", here.pathname + here.search);
      renderScreen();
      return;
    }
    if (button.id === "open-type") {
      openSheet(`<h2>${esc(t(lang(), "type"))}</h2>
        <form id="type-form">
          <label for="task-input">${esc(t(lang(), "whatTask"))}</label>
          <textarea id="task-input" placeholder="${esc(t(lang(), "typeHint"))}"></textarea>
          <button type="submit" class="btn primary" id="add-task" style="margin-top:12px">${esc(t(lang(), "add"))}</button>
        </form>
        <button type="button" class="btn ghost" id="sheet-close" style="margin-top:10px">${esc(t(lang(), "close"))}</button>`);
      sheet.querySelector("#task-input")?.focus();
      return;
    }
    if (button.id === "open-speak" || button.id === "answer-speak") {
      voiceSheet("add");
      return;
    }
    if (button.id === "open-ask") {
      voiceSheet("ask");
      return;
    }
    if (button.id === "open-paste") {
      openSheet(`<h2>${esc(t(lang(), "paste"))}</h2>
        <p>${esc(t(lang(), "pasteHint"))}</p>
        <label class="sr" for="paste-input">${esc(t(lang(), "paste"))}</label>
        <textarea id="paste-input"></textarea>
        <button type="button" class="btn secondary" id="preview-paste" style="margin-top:12px">${esc(t(lang(), "preview"))}</button>
        <div id="paste-preview"></div>
        <button type="button" class="btn ghost" id="sheet-close" style="margin-top:10px">${esc(t(lang(), "close"))}</button>`);
      return;
    }
    if (button.id === "open-guide") {
      const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
      const android = guideBlock(t(lang(), "androidTitle"), ANDROID_STEPS[lang()] || ANDROID_STEPS.en, !ios);
      const iphone = guideBlock(t(lang(), "iphoneTitle"), IPHONE_STEPS[lang()] || IPHONE_STEPS.en, ios);
      openSheet(`<h2>${esc(t(lang(), "install"))}</h2>${ios ? iphone + android : android + iphone}
        <button type="button" class="btn primary" id="sheet-close">${esc(t(lang(), "close"))}</button>`);
      return;
    }
    if (button.id === "sheet-close") {
      closeSheet();
      return;
    }
    if (button.id === "mic") {
      listen();
      return;
    }
    if (button.id === "voice-go") {
      const text = sheet.querySelector("#voice-fallback")?.value || "";
      if (!text.trim()) {
        toast(t(lang(), "needTask"));
        return;
      }
      await runTranscript(text.trim());
      return;
    }
    if (button.dataset.pick) {
      const id = button.dataset.pick;
      const phrase = state.voiceReply.includes("हो गया") || sheet.dataset.kind === "add"
        ? ""
        : "";
      const task = state.tasks.find((item) => item.id === id) || state.voiceOptions.find((item) => item.id === id);
      const transcript = /done|हो गया|ho gaya/i.test(state.voiceReply)
        ? `${task?.title || ""} ho gaya`
        : `what happened with ${task?.title || ""}`;
      state.contextTaskId = id;
      await handleTranscript(transcript);
      return;
    }
    if (button.id === "preview-paste") {
      const text = sheet.querySelector("#paste-input")?.value || "";
      const data = await api("/api/preview", { method: "POST", body: { text } });
      const box = sheet.querySelector("#paste-preview");
      if (!data.items?.length) {
        box.innerHTML = `<p>${esc(t(lang(), "pasteEmpty"))}</p>`;
        return;
      }
      box.innerHTML = `${data.skipped ? `<p>${esc(t(lang(), "skipped"))}: ${data.skipped}</p>` : ""}
        <ul class="plain-list" id="preview-list">${data.items.map((item, index) =>
          `<li><button type="button" class="btn secondary preview-row" data-index="${index}" aria-pressed="true" style="margin-top:8px">${esc(item.title)}${item.whenLabel ? ` · ${esc(item.whenLabel)}` : ""}</button></li>`,
        ).join("")}</ul>
        <button type="button" class="btn primary" id="confirm-paste" style="margin-top:12px">${esc(t(lang(), "addSelected"))}</button>`;
      box.dataset.items = JSON.stringify(data.items);
      return;
    }
    if (button.classList.contains("preview-row")) {
      const on = button.getAttribute("aria-pressed") !== "false";
      button.setAttribute("aria-pressed", on ? "false" : "true");
      button.style.opacity = on ? "0.45" : "1";
      return;
    }
    if (button.id === "confirm-paste") {
      const box = sheet.querySelector("#paste-preview");
      const items = JSON.parse(box?.dataset.items || "[]");
      const chosen = [...sheet.querySelectorAll(".preview-row")]
        .filter((row) => row.getAttribute("aria-pressed") !== "false")
        .map((row) => items[Number(row.dataset.index)]?.raw)
        .filter(Boolean);
      if (!chosen.length) {
        toast(t(lang(), "emptyPaste"));
        return;
      }
      const doneBusy = markBusy(button, busyWord());
      let made;
      try {
        made = await api("/api/tasks/bulk", { method: "POST", body: { lines: chosen } });
      } finally {
        doneBusy();
      }
      closeSheet();
      (made?.tasks || []).forEach(upsertTask);
      renderScreen();
      toast(t(lang(), "saved") + ": " + ((made?.tasks || []).length || chosen.length));
      refresh().catch(() => {});
      return;
    }
    if (button.id === "open-place") {
      openPlace(button.dataset.id);
      return;
    }
    if (button.id === "place-search") {
      const q = sheet.querySelector("#place-query")?.value || "";
      const data = await api(`/api/places?q=${encodeURIComponent(q)}`);
      const box = sheet.querySelector("#place-results");
      if (data.error) box.innerHTML = `<p class="note">${esc(data.error)}</p>`;
      box.innerHTML += (data.places || []).map((place) =>
        `<button type="button" class="btn secondary place-hit" data-lat="${place.lat}" data-lng="${place.lng}" data-name="${esc(place.name)}" style="margin-top:8px">${esc(place.name)}</button>`,
      ).join("");
      return;
    }
    if (button.classList.contains("place-hit")) {
      await savePlace(button.dataset.name, Number(button.dataset.lat), Number(button.dataset.lng));
      return;
    }
    if (button.id === "use-here") {
      if (!navigator.geolocation) {
        toast(t(lang(), "locFail"));
        return;
      }
      navigator.geolocation.getCurrentPosition(async (pos) => {
        const name = sheet.querySelector("#spot-name")?.value || "Here";
        await savePlace(name, pos.coords.latitude, pos.coords.longitude);
      }, () => toast(t(lang(), "locFail")), { enableHighAccuracy: true, timeout: 12000 });
      return;
    }
    if (button.dataset.action === "open") {
      openTask(button.dataset.id);
      return;
    }
    if (button.dataset.action === "done" && button.dataset.id) {
      markBusy(button);
      await api(`/api/tasks/${button.dataset.id}/done`, { method: "POST" });
      if (state.notices[0]) await api(`/api/notices/${state.notices[0].id}/ack`, { method: "POST" }).catch(() => {});
      closeSheet();
      await refresh();
      toast(t(lang(), "marked"), button.dataset.id);
      return;
    }
    if (button.dataset.action === "undo" && button.dataset.id) {
      markBusy(button);
      await api(`/api/tasks/${button.dataset.id}/undo`, { method: "POST" });
      closeSheet();
      await refresh();
      toast(t(lang(), "pending"));
      return;
    }
    if (button.dataset.action === "later" && button.dataset.id) {
      await api(`/api/tasks/${button.dataset.id}/snooze`, { method: "POST", body: { minutes: state.user.snoozeMinutes || 60 } });
      closeSheet();
      state.view = "home";
      await refresh();
      toast(t(lang(), "laterOk"));
      return;
    }
    if (button.dataset.action === "snooze" && button.dataset.id) {
      const body = button.dataset.tomorrow ? { tomorrow: true } : { minutes: Number(button.dataset.minutes) };
      await api(`/api/tasks/${button.dataset.id}/snooze`, { method: "POST", body });
      closeSheet();
      await refresh();
      toast(t(lang(), "saved"));
      return;
    }
    if (button.dataset.action === "ask-delete") {
      state.deleteId = button.dataset.id;
      openSheet(`<h2>${esc(t(lang(), "reallyDelete"))}</h2>
        <button type="button" class="btn primary" id="keep-task">${esc(t(lang(), "keep"))}</button>
        <button type="button" class="btn ghost" id="confirm-delete" style="margin-top:10px">${esc(t(lang(), "delete"))}</button>`);
      return;
    }
    if (button.id === "keep-task") {
      closeSheet();
      return;
    }
    if (button.id === "confirm-delete" && state.deleteId) {
      await api(`/api/tasks/${state.deleteId}`, { method: "DELETE" });
      state.deleteId = null;
      closeSheet();
      await refresh();
      return;
    }
    if (button.dataset.time) {
      const data = await api("/api/settings", { method: "PUT", body: { morningTime: button.dataset.time } });
      applyUser(data.user);
      renderScreen();
      return;
    }
    if (button.dataset.snooze) {
      const data = await api("/api/settings", { method: "PUT", body: { snoozeMinutes: Number(button.dataset.snooze) } });
      applyUser(data.user);
      renderScreen();
      return;
    }
    if (button.id === "bigger-text") {
      const textSize = state.user.textSize === "extra" ? "large" : "extra";
      const data = await api("/api/settings", { method: "PUT", body: { textSize } });
      applyUser(data.user);
      renderScreen();
      return;
    }
    if (button.id === "turn-on-reminders") {
      await enablePush();
      return;
    }
    if (button.id === "test-reminder") {
      const data = await api("/api/push/test", { method: "POST" });
      state.notices = data.notices || [];
      state.view = "answer";
      if (state.notices[0]?.taskId) state.contextTaskId = state.notices[0].taskId;
      renderScreen();
      return;
    }
    if (button.id === "setup-save") {
      let url = (document.querySelector("#setup-url")?.value || "").trim() || builtInBackendUrl();
      let key = (document.querySelector("#setup-key")?.value || "").trim();
      const pasted = readConnectHash(key.includes("#") ? key.slice(key.indexOf("#")) : "");
      if (pasted) ({ url, key } = pasted);
      if (!/^https:\/\//.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(url)) {
        toast("Paste the full web app link.");
        return;
      }
      if (key.trim().length < 8) {
        toast("The sync key is too short.");
        return;
      }
      const doneBusy = markBusy(button, "Connecting…");
      saveCloud(url, key);
      try {
        await refresh();
      } catch (error) {
        doneBusy();
        if (error?.unauthorized) localStorage.removeItem("dr-cloud");
        toast(error?.unauthorized ? "The sync key is not right. Check it and try again." : (error?.message || t(lang(), "offline")));
        return;
      }
      state.ready = true;
      state.view = "home";
      renderScreen();
      toast("Connected ✓");
      return;
    }
    if (button.id === "reconnect") {
      localStorage.removeItem("dr-cloud");
      localStorage.removeItem("dr-snapshot");
      state.view = "setup";
      renderScreen();
      return;
    }
  } catch (error) {
    if (error?.notConnected || error?.unauthorized) {
      sendToConnect(error.message);
      return;
    }
    toast(error?.message || t(lang(), "offline"));
  }
});

document.addEventListener("submit", async (event) => {
  if (event.target.id !== "type-form") return;
  event.preventDefault();
  const text = sheet.querySelector("#task-input")?.value || "";
  if (!text.trim()) {
    toast(t(lang(), "needTask"));
    return;
  }
  const button = sheet.querySelector("#add-task");
  if (button?.disabled) return;
  const doneBusy = markBusy(button, busyWord());
  try {
    const data = await api("/api/tasks", { method: "POST", body: { text, source: "type" } });
    if (!data?.task) throw new Error(t(lang(), "offline"));
    closeSheet();
    upsertTask(data.task);
    renderScreen();
    const when = data.task.whenLabel;
    toast(t(lang(), "saved") + ". " + data.task.title + (when ? ". " + when : ""), data.task.id);
    refresh().catch(() => {});
  } catch (error) {
    doneBusy();
    if (error?.notConnected || error?.unauthorized) {
      sendToConnect(error.message);
      return;
    }
    toast(error?.message || t(lang(), "needTask"));
  }
});

document.addEventListener("change", async (event) => {
  if (event.target.id !== "morning-time") return;
  try {
    const data = await api("/api/settings", { method: "PUT", body: { morningTime: normTime(event.target.value) } });
    applyUser(data.user);
    toast(t(lang(), "saved"));
  } catch (error) {
    toast(error?.message || t(lang(), "offline"));
  }
});

function registerWorker() {
  if (!("serviceWorker" in navigator)) return Promise.resolve(null);
  return navigator.serviceWorker.register("sw.js").catch(() => null);
}

// Reads "#connect=<web app link>&key=<sync key>" (from the private connect page).
function readConnectHash(hash) {
  const raw = String(hash || "").replace(/^#/, "");
  if (!raw.includes("connect=")) return null;
  const q = new URLSearchParams(raw);
  const url = String(q.get("connect") || "").trim();
  const key = String(q.get("key") || "").trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url) || key.length < 8) return null;
  return { url, key };
}

function takeConnectFromLink() {
  const found = readConnectHash(location.hash);
  if (location.hash.includes("connect=")) {
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (!found) return false;
  saveCloud(found.url, found.key);
  return true;
}

// The connect link opened while the app is already open (only the #hash changes).
window.addEventListener("hashchange", async () => {
  if (!takeConnectFromLink()) return;
  try {
    await refresh();
    state.ready = true;
    state.view = "home";
    renderScreen();
    toast("Connected ✓");
  } catch (error) {
    sendToConnect(error?.message);
  }
});

window.addEventListener("unhandledrejection", (event) => {
  const message = event.reason?.message;
  if (message) toast(message);
});

async function boot() {
  registerWorker();
  const linked = takeConnectFromLink();
  try {
    if (!cloudConfig()) {
      state.ready = true;
      state.view = "setup";
      renderScreen();
      return;
    }
    const data = await api("/api/session", { method: "POST", body: {} });
    saveSnapshot(data);
    applyUser(data.user || {});
    state.tasks = (data.tasks || []).map(decorate);
    state.notices = data.notices || [];
    if (data.ntfyUrl) state.ntfyUrl = data.ntfyUrl;
    state.ready = true;
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.register("sw.js").catch(() => null);
      if (reg) {
        const cfg = cloudConfig();
        reg.active?.postMessage({ type: "config", url: cfg.url, key: cfg.key });
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          navigator.serviceWorker.controller?.postMessage({ type: "config", url: cfg.url, key: cfg.key });
        });
        const sub = await reg.pushManager?.getSubscription?.().catch(() => null);
        state.pushOn = Boolean(sub);
      }
    }
    renderScreen();
    if (linked) toast("Connected ✓");
    setInterval(() => {
      if (sheet.open || state.view === "setup") return;
      refresh().catch(() => {});
    }, 20000);
  } catch (error) {
    state.ready = true;
    const wrongKey = Boolean(error?.unauthorized) || /unauthorized/i.test(error?.message || "");
    if (wrongKey) localStorage.removeItem("dr-cloud");
    if (cloudConfig() && !wrongKey) {
      // Offline, or the sheet is briefly unreachable: keep the connection and show the last list.
      const snap = readSnapshot();
      if (snap) {
        applyUser(snap.user || {});
        state.tasks = (snap.tasks || []).map(decorate);
        state.notices = snap.notices || [];
      }
      state.view = "home";
      renderScreen();
      toast(t(lang(), "offline"));
      return;
    }
    state.view = "setup";
    renderScreen();
    toast(wrongKey ? "The sync key is not right. Check it and try again." : (error.message || t(lang(), "offline")));
  }
}

boot();
