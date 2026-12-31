// The phone page. Words stay on the phone. The list lives in a Google Sheet
// behind an Apps Script web app. Nothing in this file is a secret.

import { formatPlan } from "./lib/format.js";
import { ANDROID_STEPS, IPHONE_STEPS, speechCode, t } from "./lib/i18n.js";
import { parseTaskInput } from "./lib/parse.js";
import { TIME_ZONE, localDayOffset, zonedParts, zonedTimeToUtc } from "./lib/time.js";
import { localDayKey, snoozeUntil } from "./lib/schedule.js";
import { interpretVoice } from "./lib/voice.js";
import { hasDevanagari, romanizeHinglish } from "./lib/hinglish.js";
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
  taskQuery: "",
};

const screen = document.querySelector("#screen");
const sheet = document.querySelector("#sheet");
const toastBox = document.querySelector("#toast");
const params = new URLSearchParams(location.search);
if (params.get("answer") === "1") state.view = "answer";
if (params.get("task")) state.contextTaskId = params.get("task");

// The screen never shows Hindi script. If the saved language is Hindi, the app
// uses the Hinglish (Latin letters) words instead.
function lang() {
  const l = state.user.language || "en";
  return l === "hi" ? "hinglish" : l;
}

function storedLang() {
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
  text = romanizeHinglish(text);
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

function toast(message, undoId, undoAction = "undo", holdMs = 9000) {
  message = romanizeHinglish(message);
  const host = toastHost();
  if (host !== toastBox) toastBox.innerHTML = "";
  host.innerHTML = `<div class="toast"><span>${esc(message)}</span>${
    undoId ? `<button type="button" id="toast-undo" data-action="${esc(undoAction)}" data-id="${esc(undoId)}">${esc(t(lang(), "undo"))}</button>` : ""
  }</div>`;
  clearTimeout(host._timer);
  host._timer = setTimeout(() => { host.innerHTML = ""; }, holdMs);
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
  return lang() === "hinglish" ? "Save ho raha hai…" : "Saving…";
}

function connectFirstWord() {
  return lang() === "hinglish" ? "Pehle app ko apni Google Sheet se connect karo."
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
  // Hindi is no longer a choice: a saved "hi" becomes Hinglish.
  if ("language" in out && !["en", "hinglish"].includes(String(out.language))) out.language = String(out.language) === "hi" ? "hinglish" : "en";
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
    const parsed = parseTaskInput(cleanForSave(payload.text || ""), { now: new Date(), timeZone: TIME_ZONE });
    const data = await call("add", { title: parsed.title, reminders: parsed.reminders, source: payload.source || "type", text: payload.text });
    if (data.task) data.task = decorate(data.task);
    return data;
  }
  if (path === "/api/preview") {
    const split = splitWhatsApp(romanizeHinglish(payload.text || ""));
    const items = split.items.slice(0, 100).map((item) => {
      const parsed = parseTaskInput(item.text, { now: new Date(), timeZone: TIME_ZONE });
      const title = parsed.title || item.text;
      return { raw: item.text, title, whenLabel: formatPlan(parsed.reminders, lang(), new Date(), TIME_ZONE), selected: true };
    });
    return { items, skipped: split.skipped };
  }
  if (path === "/api/tasks/bulk") {
    const items = (payload.lines || []).map((line) => {
      const parsed = parseTaskInput(cleanForSave(line), { now: new Date(), timeZone: TIME_ZONE });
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
    if (verb === "edit") return call("edit", { taskId, ...payload });
    if (verb === "restore") return call("restore", { taskId, ...payload });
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
  document.documentElement.lang = lang() === "hinglish" ? "hi-Latn" : "en";
  document.documentElement.dataset.text = state.user.textSize === "extra" ? "extra" : "large";
  document.title = t(lang(), "appName");
}

function whenOf(task) {
  // Only reminders with a real time count. Never show null, undefined or Invalid Date.
  const reminders = (task.reminders || []).filter((r) => r && (r.kind === "location" ? r.locationName : (r.dueAt && !Number.isNaN(new Date(r.dueAt).getTime()))));
  if (!reminders.length) return "";
  const label = formatPlan(reminders, lang(), new Date(), TIME_ZONE) || "";
  if (/invalid date|null|undefined/i.test(label)) return "";
  return romanizeHinglish(label);
}

function statusWord(task) {
  return task.status === "done" ? t(lang(), "done") : t(lang(), "pending");
}

function taskMatchesQuery(task, query) {
  const words = String(query || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = romanizeHinglish(task.title || "").toLowerCase();
  return words.every((word) => hay.includes(word));
}

function completedStamp(task) {
  return task.completedAt || task.updatedAt || (task.reminders || []).find((item) => item.dueAt)?.dueAt || "";
}

function doneDayLabel(task) {
  const stamp = completedStamp(task);
  if (!stamp || Number.isNaN(new Date(stamp).getTime())) return t(lang(), "earlier");
  const offset = localDayOffset(new Date(), new Date(stamp), TIME_ZONE);
  if (offset === 0) return t(lang(), "today");
  if (offset === -1) return t(lang(), "yesterday");
  const p = zonedParts(new Date(stamp), TIME_ZONE);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[p.month - 1]} ${p.day}`;
}

function groupedDone(list) {
  const groups = [];
  const index = new Map();
  const sorted = [...list].sort((a, b) => String(completedStamp(b)).localeCompare(String(completedStamp(a))));
  for (const task of sorted) {
    const key = completedStamp(task) ? localDayKey(new Date(completedStamp(task)), TIME_ZONE) : "earlier";
    if (!index.has(key)) {
      const group = { key, label: doneDayLabel(task), tasks: [] };
      index.set(key, group);
      groups.push(group);
    }
    index.get(key).tasks.push(task);
  }
  return groups;
}

function taskItems(list) {
  if (!list.length) return "";
  return `<ul class="task-list">${list.map((task) => {
    const action = task.status === "done" ? "undo" : "done";
    const label = task.status === "done" ? t(lang(), "undo") : t(lang(), "done");
    const due = (task.reminders || []).find((item) => item.dueAt)?.dueAt || "";
    const btnClass = task.status === "done" ? "undo-btn" : "check";
    return `<li class="task ${task.status}" data-task-id="${esc(task.id)}" data-due="${esc(due)}" data-status="${esc(task.status)}">
      <div class="task-swipe">
      <button type="button" class="${btnClass}" data-action="${action}" data-id="${esc(task.id)}" aria-label="${esc(label)}: ${esc(romanizeHinglish(task.title))}">${esc(label)}</button>
      <button type="button" class="task-open" data-action="open" data-id="${esc(task.id)}">
        <span class="task-title">${esc(romanizeHinglish(task.title))}</span>
        <span class="when">${whenOf(task) ? esc(whenOf(task)) + " · " : ""}${esc(statusWord(task))}</span>
      </button>
      ${shareLink(task)}
      </div>
      <div class="swipe-delete" aria-hidden="true">${esc(t(lang(), "deleteShort"))}</div>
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

function noticeStillOpen(notice) {
  if (!notice) return false;
  if (!notice.taskId) return true;
  const task = state.tasks.find((item) => item.id === notice.taskId);
  return Boolean(task && task.status !== "done");
}

function openNotice() {
  return state.notices.find(noticeStillOpen) || null;
}

const DISMISSED_NOTICES_KEY = "dr-dismissed-notices";

function readDismissedNotices() {
  try {
    const list = JSON.parse(localStorage.getItem(DISMISSED_NOTICES_KEY) || "[]");
    return new Set(Array.isArray(list) ? list.filter(Boolean) : []);
  } catch {
    return new Set();
  }
}

function writeDismissedNotices(ids) {
  try { localStorage.setItem(DISMISSED_NOTICES_KEY, JSON.stringify([...ids].slice(-80))); } catch { /* ignore */ }
}

function rememberDismissedNotices(ids) {
  const set = readDismissedNotices();
  ids.forEach((id) => { if (id) set.add(id); });
  writeDismissedNotices(set);
}

function queuedAckIds() {
  const jobs = syncQueue.length ? syncQueue : readQueue();
  return new Set(jobs.filter((job) => job.action === "ack").map((job) => job.payload?.noticeId).filter(Boolean));
}

function noticeStamp(notice, index) {
  const stamp = Date.parse(notice?.createdAt || "");
  return Number.isNaN(stamp) ? index : stamp;
}

// Server lists can arrive again before an ack finishes. Keep a dismissed
// notice hidden, and keep only the newest morning summary.
function applyServerNotices(notices) {
  const incoming = Array.isArray(notices) ? notices : [];
  const dismissed = readDismissedNotices();
  const serverIds = new Set(incoming.map((notice) => notice?.id).filter(Boolean));
  for (const id of [...dismissed]) {
    if (!serverIds.has(id)) dismissed.delete(id);
  }
  writeDismissedNotices(dismissed);
  const acking = queuedAckIds();
  let kept = incoming.filter((notice) => notice?.id && !dismissed.has(notice.id) && !acking.has(notice.id));
  const taskless = kept
    .map((notice, index) => ({ notice, index }))
    .filter((row) => !row.notice.taskId)
    .sort((a, b) => noticeStamp(b.notice, b.index) - noticeStamp(a.notice, a.index));
  if (taskless.length > 1) {
    const newestId = taskless[0].notice.id;
    const older = taskless.slice(1).map((row) => row.notice);
    kept = kept.filter((notice) => notice.taskId || notice.id === newestId);
    rememberDismissedNotices(older.map((notice) => notice.id));
    older.forEach((notice) => enqueueSync({ action: "ack", payload: { noticeId: notice.id } }));
  }
  state.notices = kept;
}

function dismissNotice(noticeId) {
  if (!noticeId) return;
  rememberDismissedNotices([noticeId]);
  state.notices = state.notices.filter((notice) => notice.id !== noticeId);
  persistLocalList();
  if (state.view === "answer") state.view = "home";
  renderScreen();
  enqueueSync({ action: "ack", payload: { noticeId } });
}

function dropDoneTaskNotices() {
  const stale = state.notices.filter((notice) => notice.taskId && !noticeStillOpen(notice));
  if (!stale.length) return;
  const staleIds = new Set(stale.map((notice) => notice.id));
  rememberDismissedNotices([...staleIds]);
  state.notices = state.notices.filter((notice) => !staleIds.has(notice.id));
  persistLocalList();
  stale.forEach((notice) => enqueueSync({ action: "ack", payload: { noticeId: notice.id } }));
}

function renderHome() {
    const pending = state.tasks.filter(dueToday);
    const later = state.tasks.filter((task) => task.status === "pending" && !dueToday(task));
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const notice = openNotice();
  return `<header class="mast">
      <h1>${esc(t(lang(), "appName"))}</h1>
      <p class="tagline">${esc(t(lang(), "tagline"))}</p>
      <span class="sync-dot" aria-hidden="true"></span>
    </header>
    <div class="lang" role="radiogroup" aria-label="${esc(t(lang(), "language"))}">
      <button type="button" id="lang-en" data-lang="en" role="radio" aria-checked="${lang() === "en"}">English</button>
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
      <h2>${esc(romanizeHinglish(notice.body))}</h2>
      <button type="button" class="btn primary" data-action="done" data-id="${esc(notice.taskId || "")}" data-notice="${esc(notice.id)}">${esc(t(lang(), "done"))}</button>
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
  const query = state.taskQuery || "";
  const pending = state.tasks.filter((task) => task.status !== "done" && taskMatchesQuery(task, query));
  const done = state.tasks.filter((task) => task.status === "done" && taskMatchesQuery(task, query));
  const doneGroups = groupedDone(done);
  const doneHtml = done.length
    ? doneGroups.map((group) => `<h3 class="day-head">${esc(group.label)}</h3>${taskItems(group.tasks)}`).join("")
    : `<p class="empty">${esc(query ? t(lang(), "noMatch") : t(lang(), "nothingDone"))}</p>`;
  return `<header class="mast"><h1>${esc(t(lang(), "allTasks"))}</h1></header>
    <section class="panel search-panel">
      <label class="sr" for="task-search">${esc(t(lang(), "searchTasks"))}</label>
      <input id="task-search" type="search" value="${esc(query)}" placeholder="${esc(t(lang(), "searchTasks"))}" autocomplete="off">
      <p class="swipe-hint">${esc(t(lang(), "swipeHint"))}</p>
    </section>
    <section class="panel"><h2>${esc(t(lang(), "pending"))}</h2>${pending.length ? taskItems(pending) : `<p class="empty">${esc(query ? t(lang(), "noMatch") : t(lang(), "allCaught"))}</p>`}</section>
    <section class="panel" id="done-section"><h2>${esc(t(lang(), "doneToday"))}</h2>${doneHtml}</section>`;
}

function renderSettings() {
  const user = state.user;
  return `<header class="mast"><h1>${esc(t(lang(), "settings"))}</h1></header>
    <section class="panel">
      <h2>${esc(t(lang(), "language"))}</h2>
      <div class="lang" role="radiogroup" aria-label="${esc(t(lang(), "language"))}" style="margin:12px 0 0">
        <button type="button" id="lang-en" data-lang="en" role="radio" aria-checked="${lang() === "en"}">English</button>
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
      <p class="task-huge" id="answer-title">${esc(romanizeHinglish(title))}</p>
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
    screen.textContent = "";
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
  cancelListening();
  state.voiceReply = "";
  state.voiceOptions = [];
  if (sheet.open) sheet.close();
}

function voiceSheet(kind) {
  const hasSpeech = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const help = !hasSpeech ? unsupportedMicWord() : (kind === "ask" ? t(lang(), "sayAsk") : t(lang(), "sayTask"));
  openSheet(`<h2>${esc(kind === "ask" ? t(lang(), "ask") : t(lang(), "speak"))}</h2>
    <p id="voice-help">${esc(help)}</p>
    ${hasSpeech ? `<div class="mic-row">
      <button type="button" class="mic" id="mic">${esc(t(lang(), "tapSpeak"))}</button>
      ${micModeToggle()}
    </div>
    <p id="mic-state" class="mic-state" role="status" aria-live="polite"></p>
    <p id="live-transcript" class="live-transcript" aria-live="polite"></p>` : `<div class="mic-row">${micModeToggle()}</div>`}
    <label for="voice-fallback">${esc(hasSpeech ? "What you said (you can edit it)" : t(lang(), "orType"))}</label>
    <textarea id="voice-fallback" lang="en"></textarea>
    <div class="box-actions">
      <button type="button" class="btn secondary" id="voice-convert" data-convert="voice-fallback">Convert</button>
      <button type="button" class="btn primary" id="voice-go">${esc(t(lang(), "go"))}</button>
    </div>
    <p class="note mic-tip">${esc(keyboardMicTip())}</p>
    <div id="voice-reply" class="reply" aria-live="assertive"></div>
    <div id="voice-options"></div>
    <button type="button" class="btn ghost" id="sheet-close" style="margin-top:12px">${esc(t(lang(), "close"))}</button>`);
  sheet.dataset.kind = kind;
}

function isIos() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function isStandalone() {
  return Boolean(navigator.standalone) || Boolean(window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
}

function keyboardMicTip() {
  return isIos()
    ? "Tip: you can also tap the box and use the microphone key on the keyboard."
    : "Tip: you can also tap the box and use the mic button on the keyboard.";
}

function unsupportedMicWord() {
  if (isIos() && isStandalone()) {
    return "The microphone is not available inside the home-screen app on this iPhone. Tap the box and use the microphone key on the keyboard, or type.";
  }
  if (isIos()) return "This browser can't turn speech into text here. Tap the box and use the microphone key on the keyboard, or type.";
  return "This browser can't turn speech into text. Use the mic button on the keyboard, type, or open the app in Chrome.";
}

// Mic mode: "hinglish" (default, listens in Hindi and writes romanized Hinglish) or "english".
function micMode() {
  try { return localStorage.getItem("dr-mic-mode") === "english" ? "english" : "hinglish"; } catch { return "hinglish"; }
}

function setMicMode(mode) {
  try { localStorage.setItem("dr-mic-mode", mode === "english" ? "english" : "hinglish"); } catch { /* ignore */ }
}

function micModeToggle() {
  const mode = micMode();
  return `<div class="mic-mode" role="radiogroup" aria-label="Mic language">
      <button type="button" id="mic-mode-hinglish" data-mic-mode="hinglish" role="radio" aria-checked="${mode === "hinglish"}">Hinglish</button>
      <button type="button" id="mic-mode-english" data-mic-mode="english" role="radio" aria-checked="${mode === "english"}">English</button>
    </div>`;
}

function convertButton(targetId) {
  return `<button type="button" class="btn secondary convert-btn" data-convert="${targetId}" style="margin-top:10px">Convert</button>`;
}

function fillOptions() {
  const box = sheet.querySelector("#voice-options");
  const reply = sheet.querySelector("#voice-reply");
  if (reply) reply.textContent = romanizeHinglish(state.voiceReply || "");
  if (!box) return;
  box.innerHTML = state.voiceOptions.map((option) =>
    `<button type="button" class="btn secondary option" data-pick="${esc(option.id)}">${esc(romanizeHinglish(option.title))}</button>`,
  ).join("");
}

let recognition = null;
let listenSession = 0;
// Hidden Devanagari originals, kept only in memory, keyed by the romanized text shown.
const hiddenOriginals = new Map();
// The hidden Devanagari original that belongs to exactly what a box shows now.
const boxOriginal = new WeakMap();
const normKey = (v) => String(v || "").trim().toLowerCase().replace(/\s+/g, " ");
// Which script each box last got from Convert, so pressing Convert again goes back.
const boxScript = new WeakMap();

function rememberOriginal(shown, raw) {
  if (!shown || !raw || !hasDevanagari(raw)) return;
  hiddenOriginals.set(shown.trim().toLowerCase(), raw.trim());
  if (hiddenOriginals.size > 50) hiddenOriginals.delete(hiddenOriginals.keys().next().value);
}

function micMessage(code) {
  const ios = isIos();
  if (code === "not-allowed" || code === "service-not-allowed") {
    return ios
      ? "The microphone is blocked. Allow microphone and speech recognition for this app in iPhone Settings, or tap the box and use the microphone key on the keyboard."
      : "The microphone is blocked. Allow the microphone for this site in the browser settings, or tap the box and use the mic button on the keyboard.";
  }
  if (code === "audio-capture") return "No microphone was found or it is busy. Close other apps that use the mic, or type the words below.";
  if (code === "network") return "Speech needs internet. Check the connection, or type the words below.";
  if (code === "language-not-supported") return "This phone can't listen in that language. Switch the mic mode, or type the words below.";
  if (code === "no-speech") return "I didn't hear anything. Tap the mic and speak again, or type below.";
  if (code === "timeout") return "Listening stopped. Tap the mic and speak again, or type below.";
  return "I didn't catch that. Tap the mic and try again, or type below.";
}

function setMicState(text) {
  const el = sheet.querySelector("#mic-state");
  if (el) el.textContent = text || "";
}

function showVoiceMessage(text) {
  const live = sheet.querySelector("#live-transcript");
  const safe = romanizeHinglish(text);
  if (live) live.textContent = safe;
  setMicState("");
  toast(safe);
}

function resetMic() {
  state.listening = false;
  const mic = sheet.querySelector("#mic");
  if (mic) {
    mic.classList.remove("live");
    mic.textContent = t(lang(), "tapSpeak");
    mic.removeAttribute("aria-pressed");
  }
}

function stopListening() {
  const rec = recognition;
  if (!rec) return;
  setMicState("Stopping…");
  rec._userStop?.();
  try { rec.stop(); } catch { /* already stopped */ }
  // If the engine never answers stop(), end it ourselves.
  setTimeout(() => { if (recognition === rec && rec._finish) rec._finish(); }, 1500);
}

// Puts the recognized words in the input box. Nothing is saved until Go.
function deliverHeard(raw) {
  const text = String(raw || "").trim();
  if (!text) return;
  const shown = romanizeHinglish(text);
  rememberOriginal(shown, text);
  const box = sheet.querySelector("#voice-fallback");
  if (box) {
    box.value = shown;
    boxScript.delete(box);
    // Only this utterance's own Devanagari, tied to exactly these words.
    if (hasDevanagari(text)) boxOriginal.set(box, { shown: normKey(shown), raw: text });
    else boxOriginal.delete(box);
  }
  const live = sheet.querySelector("#live-transcript");
  if (live) live.textContent = "";
  setMicState("Heard. Check the words, tap Convert if you want, then tap " + t(lang(), "go") + ".");
}

function listen() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showVoiceMessage(unsupportedMicWord());
    return false;
  }
  if (recognition && state.listening) {
    stopListening();
    return true;
  }
  try { recognition?.abort?.(); } catch { /* already stopped */ }
  let rec;
  try { rec = new SR(); } catch {
    showVoiceMessage(unsupportedMicWord());
    return false;
  }
  const session = ++listenSession;
  recognition = rec;
  const finals = [];
  let interim = "";
  let errorCode = "";
  let finished = false;
  const mode = micMode();
  rec.lang = mode === "english" ? "en-IN" : "hi-IN";
  rec.interimResults = true;
  rec.continuous = true;
  rec.maxAlternatives = 1;
  const committed = [];
  let userStopped = false;
  let startedAt = Date.now();
  let lastHeardAt = Date.now();
  let restarts = 0;
  const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const SILENCE_MS = 2800;
  const HARD_MS = 30000;

  const joinNew = (list, piece) => {
    // Add a segment unless it repeats the previous one.
    const norm = piece.toLowerCase().replace(/\s+/g, " ");
    if (!norm) return;
    const prev = list.length ? list[list.length - 1].toLowerCase().replace(/\s+/g, " ") : "";
    if (prev === norm) return;
    // A restart sometimes repeats everything heard so far: replace instead of doubling.
    if (prev && norm.startsWith(prev + " ")) { list[list.length - 1] = piece; return; }
    list.push(piece);
  };
  const commitEngine = () => {
    // The engine ended (pause). Keep what it heard before starting it again.
    for (const piece of finals) joinNew(committed, piece);
    if (!finals.length && interim.trim()) joinNew(committed, interim.trim());
    finals.length = 0;
    interim = "";
  };
  const currentText = () => [committed.join(" "), finals.join(" "), interim].filter(Boolean).join(" ").trim();

  const collect = (event) => {
    lastHeardAt = Date.now();
    // Rebuild from the whole list each time, so Android repeats and iOS
    // interim-only results both end up as one clean sentence.
    const done = [];
    let liveText = "";
    const results = event.results || [];
    for (let i = 0; i < results.length; i += 1) {
      const piece = String(results[i]?.[0]?.transcript || "").trim();
      if (!piece) continue;
      if (results[i].isFinal) done.push(piece);
      else liveText += (liveText ? " " : "") + piece;
    }
    if (done.length) {
      finals.length = 0;
      for (const piece of done) {
        if (finals.length && finals[finals.length - 1].toLowerCase() === piece.toLowerCase()) continue;
        finals.push(piece);
      }
    }
    if (liveText) interim = liveText;
    else if (done.length) interim = "";
    const text = currentText();
    const el = sheet.querySelector("#live-transcript");
    if (el && text) el.textContent = romanizeHinglish(text);
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(rec._timer);
    clearTimeout(rec._hard);
    if (session !== listenSession) return;
    clearTimeout(rec._silence);
    recognition = null;
    resetMic();
    if (!sheet.open) return;
    commitEngine();
    let text = committed.join(" ").trim();
    if (text) {
      deliverHeard(text);
      return;
    }
    if (errorCode === "aborted") { setMicState(""); return; }
    showVoiceMessage(micMessage(errorCode || "no-speech"));
  };
  rec._finish = finish;

  rec.onstart = () => { if (!finished) setMicState(mode === "english" ? "Listening in English… Speak now." : "Listening in Hinglish… Speak now."); };
  // Do NOT stop on onspeechend or on the first final result: a short pause in
  // the middle of a sentence is normal. Only silence, the user, or 30 s ends it.
  rec.onresult = (event) => { if (!finished) collect(event); };
  rec.onerror = (event) => {
    errorCode = String(event?.error || "");
  };
  const shouldKeepGoing = () => {
    if (userStopped || finished || session !== listenSession) return false;
    if (["not-allowed", "service-not-allowed", "audio-capture"].includes(errorCode)) return false;
    if (Date.now() - startedAt >= HARD_MS) return false;
    // Restart only while the sentence may still be going: recent speech, or
    // nothing heard yet within the first few seconds.
    const sinceHeard = Date.now() - lastHeardAt;
    if (currentText()) return sinceHeard < SILENCE_MS;
    return sinceHeard < 8000;
  };
  const restart = () => {
    if (finished) return;
    commitEngine();
    if (!shouldKeepGoing() || restarts > 40) { finish(); return; }
    restarts += 1;
    const code = errorCode;
    errorCode = "";
    setTimeout(() => {
      if (finished || session !== listenSession) return;
      try { rec.start(); } catch {
        // Engine busy: try once more, then finish with what we have.
        setTimeout(() => { if (finished) return; try { rec.start(); } catch { finish(); } }, 300);
      }
    }, code === "no-speech" ? 50 : 120);
  };
  rec.onend = () => {
    // Give a late final result a moment to arrive (seen on some phones).
    setTimeout(() => { if (!finished) restart(); }, 250);
  };
  rec._userStop = () => { userStopped = true; };
  try {
    rec.start();
  } catch (error) {
    recognition = null;
    resetMic();
    showVoiceMessage(micMessage(error?.name === "NotAllowedError" ? "not-allowed" : ""));
    return false;
  }
  // After about 2.8 s of silence following the last speech, stop and use the text.
  const checkSilence = () => {
    if (finished) return;
    const quiet = Date.now() - lastHeardAt;
    const limit = currentText() ? SILENCE_MS : 8000;
    if (quiet >= limit) {
      userStopped = true;
      try { rec.stop(); } catch { /* done */ }
      setTimeout(() => { if (!finished) finish(); }, 1500);
      return;
    }
    rec._silence = setTimeout(checkSilence, Math.max(150, limit - quiet));
  };
  rec._silence = setTimeout(checkSilence, SILENCE_MS);
  // Hard stop at 30 seconds no matter what.
  rec._hard = setTimeout(() => { userStopped = true; try { rec.stop(); } catch { /* done */ } setTimeout(() => { if (!finished) finish(); }, 1200); }, HARD_MS);
  void IS_IOS;
  state.listening = true;
  const mic = sheet.querySelector("#mic");
  mic?.classList.add("live");
  if (mic) {
    mic.textContent = t(lang(), "listening") + " (tap to stop)";
    mic.setAttribute("aria-pressed", "true");
  }
  const live = sheet.querySelector("#live-transcript");
  if (live) live.textContent = "";
  setMicState(mode === "english" ? "Starting… Speak in English." : "Starting… Speak in Hinglish.");
  return true;
}

function cancelListening() {
  listenSession += 1;
  const rec = recognition;
  recognition = null;
  state.listening = false;
  if (!rec) return;
  clearTimeout(rec._timer);
  clearTimeout(rec._hard);
  clearTimeout(rec._silence);
  try { rec.abort(); } catch { /* done */ }
}

// ---------- Convert: Hinglish <-> English ----------

const HINGLISH_MARKERS = new Set([
  "kal", "aaj", "parso", "parson", "subah", "shaam", "sham", "raat", "dopahar", "baje", "karna", "karo",
  "lena", "lana", "laana", "dena", "jaana", "jana", "hai", "hain", "ko", "ka", "ki", "ke", "se", "mein",
  "nahi", "mujhe", "mera", "meri", "aur", "doodh", "paani", "dawai", "dawa", "ghar", "yaad", "dilana",
  "somvar", "mangalvar", "budhvar", "guruvar", "shukravar", "shanivar", "ravivar", "roz", "ghante", "baad",
  "abhi", "phir", "bharna", "hoga", "kya", "hua", "gaya", "mummy", "sabzi", "kapde", "jaldi",
]);

function looksHinglish(text) {
  if (hasDevanagari(text)) return true;
  const words = String(text || "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  return words.some((w) => HINGLISH_MARKERS.has(w));
}

// The hidden Devanagari must be the same sentence as the romanized box text:
// same number of words (Latin words kept as they are), otherwise it is stale.
function originalsMatch(raw, text) {
  const a = romanizeHinglish(String(raw || "")).toLowerCase().split(/\s+/).filter(Boolean);
  const b = String(text || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!a.length || !b.length) return false;
  return Math.abs(a.length - b.length) <= Math.max(1, Math.round(b.length * 0.25));
}

async function convertBox(targetId, button) {
  const box = sheet.querySelector("#" + targetId);
  if (!box) return;
  const text = String(box.value || "").trim();
  if (!text) {
    toast("Type, paste or speak something first.");
    return;
  }
  const last = boxScript.get(box);
  let to;
  if (last && last.text === text) to = last.script === "en" ? "hi" : "en";
  else to = looksHinglish(text) ? "en" : "hi";
  const before = button ? button.textContent : "";
  const done = markBusy(button, "Translating…");
  const status = sheet.querySelector("#mic-state");
  if (status) status.textContent = "Translating…";
  try {
    let hidden = "";
    if (to === "en") {
      if (hasDevanagari(text)) hidden = text;
      else {
        const own = boxOriginal.get(box);
        // Use the hidden original only if it belongs to exactly the text in the box now.
        if (own && own.shown === normKey(text)) hidden = own.raw;
        else {
          const mapped = hiddenOriginals.get(text.toLowerCase()) || "";
          if (mapped && originalsMatch(mapped, text)) hidden = mapped;
        }
        if (hidden && !originalsMatch(hidden, text)) hidden = "";
      }
    }
    const data = await call("convert", { text, to, devanagari: hidden || "" });
    let out = romanizeHinglish(String(data.text || "").trim());
    if (!out) throw new Error("Could not convert that. Try again.");
    if (to === "hi" && data.devanagari) {
      rememberOriginal(out, data.devanagari);
      boxOriginal.set(box, { shown: normKey(out), raw: data.devanagari });
    } else if (to === "en") {
      // Keep the Hinglish + its original so Convert again can go back cleanly.
      boxOriginal.set(box, { shown: normKey(text), raw: hidden, back: text });
    }
    box.value = out;
    boxScript.set(box, { text: out, script: to });
    if (status) status.textContent = to === "en" ? "Converted to English." : "Converted to Hinglish.";
  } catch (error) {
    if (error?.notConnected || error?.unauthorized) {
      sendToConnect(error.message);
      return;
    }
    const msg = /unknown action/i.test(error?.message || "")
      ? "Convert needs the updated Google script. Please try again after the update."
      : (error?.message || "Could not convert that. Try again.");
    if (status) status.textContent = "";
    toast(msg);
  } finally {
    done();
    if (button && button.isConnected && before) button.textContent = before;
  }
}

// Before using or saving text: any Devanagari is turned into romanized Hinglish.
function cleanForSave(text) {
  return romanizeHinglish(String(text ?? "")).trim();
}

// Never let a voice failure be silent.
async function runTranscript(text) {
  const reply = sheet.querySelector("#voice-reply");
  if (reply) reply.textContent = busyWord();
  const done = markBusy(sheet.querySelector("#voice-go"));
  try {
    await handleTranscript(cleanForSave(text));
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
  persistLocalList();
  if (!sheet.open) renderScreen();
}

function persistLocalList() {
  saveSnapshot({ tasks: state.tasks, notices: state.notices, user: state.user });
}

function cloneTask(task) {
  return task ? JSON.parse(JSON.stringify(task)) : null;
}

const syncQueue = [];
let syncingQueue = false;
const swipeUndo = { id: null, task: null, timer: null };

function readQueue() {
  try { return JSON.parse(localStorage.getItem("dr-queue") || "[]"); } catch { return []; }
}

function writeQueue() {
  try { localStorage.setItem("dr-queue", JSON.stringify(syncQueue)); } catch { /* ignore */ }
}

function applyLocalDone(taskId, done) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return null;
  const before = cloneTask(task);
  task.status = done ? "done" : "pending";
  task.completedAt = done ? new Date().toISOString() : "";
  task.updatedAt = new Date().toISOString();
  if (done) state.notices = state.notices.filter((notice) => notice.taskId !== taskId);
  persistLocalList();
  return before;
}

function applyLocalSnooze(taskId, body) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return null;
  const before = cloneTask(task);
  const dueAt = snoozeUntil(new Date(), { minutes: body.minutes, tomorrow: Boolean(body.tomorrow) }, TIME_ZONE);
  const reminders = [...(task.reminders || [])];
  const timed = reminders.find((item) => item.kind !== "location");
  if (timed) {
    timed.dueAt = dueAt;
    timed.status = "scheduled";
  } else {
    reminders.push({ kind: "time", dueAt, repeat: null, onlyIfPending: false, locationName: null, status: "scheduled" });
  }
  task.reminders = reminders;
  // The live snooze action changes the time only. Leave done/pending as the sheet has it.
  task.whenLabel = "";
  persistLocalList();
  return before;
}

function applyLocalDelete(taskId) {
  const at = state.tasks.findIndex((item) => item.id === taskId);
  if (at < 0) return null;
  const before = cloneTask(state.tasks[at]);
  state.tasks.splice(at, 1);
  state.notices = state.notices.filter((notice) => notice.taskId !== taskId);
  persistLocalList();
  return before;
}

function applyLocalEdit(taskId, payload) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return null;
  const before = cloneTask(task);
  task.title = payload.title;
  const reminders = [...(task.reminders || [])];
  if (payload.clearTime) {
    task.reminders = reminders.filter((item) => item.kind === "location");
  } else if (payload.dueAt) {
    const timed = reminders.find((item) => item.kind !== "location");
    if (timed) timed.dueAt = payload.dueAt;
    else reminders.push({ kind: "time", dueAt: payload.dueAt, repeat: null, onlyIfPending: false, locationName: null, status: "scheduled" });
    task.reminders = reminders;
  }
  task.whenLabel = "";
  persistLocalList();
  return before;
}

function restoreTaskLocal(task) {
  if (!task?.id) return;
  if (!state.tasks.some((item) => item.id === task.id)) state.tasks.push(decorate(task));
  persistLocalList();
}

function enqueueSync(job) {
  syncQueue.push(job);
  writeQueue();
  flushSyncQueue();
}

function isOfflineError(error) {
  return /reach your Google Sheet|offline|Failed to fetch|network/i.test(error?.message || "") || error?.name === "AbortError";
}

async function flushSyncQueue() {
  if (syncingQueue) return;
  syncingQueue = true;
  setSyncing(true);
  try {
    while (syncQueue.length) {
      const job = syncQueue[0];
      try {
        const data = await call(job.action, job.payload || {});
        if (data.task) upsertTask(data.task);
        syncQueue.shift();
        writeQueue();
      } catch (error) {
        if (error?.notConnected || error?.unauthorized) {
          sendToConnect(error.message);
          break;
        }
        if (isOfflineError(error) || !navigator.onLine) {
          toast(t(lang(), "waitingSync"));
          break;
        }
        syncQueue.shift();
        writeQueue();
        if (job.before) {
          if (job.action === "delete") restoreTaskLocal(job.before);
          else {
            const at = state.tasks.findIndex((item) => item.id === job.before.id);
            if (at >= 0) state.tasks[at] = decorate(job.before);
            else state.tasks.push(decorate(job.before));
          }
          persistLocalList();
          if (!sheet.open) renderScreen();
        }
        const editRejected = job.action === "edit" && /unknown action/i.test(error?.message || "");
        toast(editRejected ? t(lang(), "editNeedsUpdate") : t(lang(), "saveFailed"));
      }
    }
  } finally {
    syncingQueue = false;
    setSyncing(syncQueue.length > 0);
  }
}

function mergeServerTasks(serverTasks) {
  const pendingIds = new Set(syncQueue.map((job) => job.payload?.taskId).filter(Boolean));
  if (swipeUndo.task) pendingIds.add(swipeUndo.task.id);
  const localById = new Map(state.tasks.map((task) => [task.id, task]));
  const next = [];
  for (const raw of serverTasks || []) {
    const local = localById.get(raw.id);
    if (pendingIds.has(raw.id) && local) next.push(local);
    else if (pendingIds.has(raw.id) && !local) continue;
    else {
      const task = decorate(raw);
      if (!task.completedAt && local?.completedAt) task.completedAt = local.completedAt;
      next.push(task);
    }
  }
  for (const task of state.tasks) {
    if (pendingIds.has(task.id) && !next.some((item) => item.id === task.id)) next.push(task);
  }
  state.tasks = next;
}

function taskHasRepeat(task) {
  return (task.reminders || []).some((item) => item && item.repeat);
}

function purgeOldDoneLocally() {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const stale = state.tasks.filter((task) => {
    if (task.status !== "done" || taskHasRepeat(task)) return false;
    const stamp = task.completedAt;
    if (!stamp) return false;
    const at = new Date(stamp).getTime();
    return !Number.isNaN(at) && at <= cutoff;
  });
  for (const task of stale) {
    applyLocalDelete(task.id);
    enqueueSync({ action: "delete", payload: { taskId: task.id }, before: task });
  }
}

function finishSwipeDelete() {
  if (!swipeUndo.task) return;
  const task = swipeUndo.task;
  swipeUndo.id = null;
  swipeUndo.task = null;
  clearTimeout(swipeUndo.timer);
  enqueueSync({ action: "delete", payload: { taskId: task.id }, before: task });
}

function startSwipeDelete(taskId) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  if (swipeUndo.task && swipeUndo.task.id !== taskId) finishSwipeDelete();
  const before = applyLocalDelete(taskId);
  swipeUndo.id = taskId;
  swipeUndo.task = before;
  closeSheet();
  renderScreen();
  toast(t(lang(), "deleted"), taskId, "restore-delete", 6000);
  clearTimeout(swipeUndo.timer);
  swipeUndo.timer = setTimeout(() => finishSwipeDelete(), 6000);
}

function undoSwipeDelete(taskId) {
  if (!swipeUndo.task || swipeUndo.task.id !== taskId) return;
  clearTimeout(swipeUndo.timer);
  restoreTaskLocal(swipeUndo.task);
  swipeUndo.id = null;
  swipeUndo.task = null;
  renderScreen();
  toast(t(lang(), "kept"));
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
  mergeServerTasks(data.tasks || []);
  applyServerNotices(data.notices || []);
  if (data.ntfyUrl) state.ntfyUrl = data.ntfyUrl;
  if (data.user) applyUser(data.user);
  persistLocalList();
  dropDoneTaskNotices();
  purgeOldDoneLocally();
  if (!sheet.open) renderScreen();
}

async function setLanguage(next) {
  if (next === "hi") next = "hinglish";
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
let placesAllowed = false;
function watchPlaces() {
  if (!placesAllowed) return;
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

function taskTimeFields(task) {
  const timed = (task.reminders || []).find((item) => item.kind !== "location" && item.dueAt && !Number.isNaN(new Date(item.dueAt).getTime()));
  if (!timed) return { date: "", time: "" };
  const p = zonedParts(new Date(timed.dueAt), TIME_ZONE);
  const pad = (n) => String(n).padStart(2, "0");
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` };
}

function dueAtFromFields(dateValue, timeValue) {
  const date = String(dateValue || "").trim();
  const time = String(timeValue || "").trim();
  if (!date && !time) return { clearTime: true };
  const now = zonedParts(new Date(), TIME_ZONE);
  const [year, month, day] = (date || `${now.year}-${String(now.month).padStart(2, "0")}-${String(now.day).padStart(2, "0")}`).split("-").map(Number);
  const [hour, minute] = (time || "09:00").split(":").map(Number);
  if (!year || !month || !day) return { clearTime: true };
  return { dueAt: zonedTimeToUtc(year, month, day, hour || 0, minute || 0, TIME_ZONE).toISOString() };
}

function openTask(id) {
  const task = state.tasks.find((item) => item.id === id);
  if (!task) return;
  state.contextTaskId = id;
  const fields = taskTimeFields(task);
  openSheet(`<h2>${esc(romanizeHinglish(task.title))}</h2>
    <p class="when">${whenOf(task) ? esc(whenOf(task)) + " · " : ""}${esc(statusWord(task))}</p>
    <button type="button" class="btn primary" data-action="${task.status === "done" ? "undo" : "done"}" data-id="${esc(task.id)}">${esc(task.status === "done" ? t(lang(), "undo") : t(lang(), "done"))}</button>
    <button type="button" class="btn ghost" data-action="ask-delete" data-id="${esc(task.id)}" style="margin-top:10px">${esc(t(lang(), "delete"))}</button>
    <h2 style="margin-top:18px">${esc(t(lang(), "editTask"))}</h2>
    <label for="edit-title">${esc(t(lang(), "taskWords"))}</label>
    <textarea id="edit-title">${esc(romanizeHinglish(task.title))}</textarea>
    <label for="edit-date">${esc(t(lang(), "taskDate"))}</label>
    <input id="edit-date" type="date" value="${esc(fields.date)}">
    <label for="edit-time">${esc(t(lang(), "taskTime"))}</label>
    <input id="edit-time" type="time" value="${esc(fields.time)}">
    <button type="button" class="btn secondary" id="save-edit" data-id="${esc(task.id)}" style="margin-top:12px">${esc(t(lang(), "saveEdit"))}</button>
    <h2 style="margin-top:18px">${esc(t(lang(), "when"))}</h2>
    <button type="button" class="btn secondary" data-action="snooze" data-minutes="15" data-id="${esc(task.id)}">${esc(t(lang(), "in15"))}</button>
    <button type="button" class="btn secondary" data-action="snooze" data-minutes="60" data-id="${esc(task.id)}" style="margin-top:10px">${esc(t(lang(), "inHour"))}</button>
    <button type="button" class="btn secondary" data-action="snooze" data-tomorrow="1" data-id="${esc(task.id)}" style="margin-top:10px">${esc(t(lang(), "tomorrowBtn"))}</button>
    <button type="button" class="btn secondary" id="open-place" data-id="${esc(task.id)}" style="margin-top:10px">${esc(t(lang(), "place"))}</button>
    <p class="note" id="place-honesty">${esc(t(lang(), "placeHelp"))}</p>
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
          ${convertButton("task-input")}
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
        ${convertButton("paste-input")}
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
    if (button.dataset.micMode) {
      if (state.listening) stopListening();
      setMicMode(button.dataset.micMode);
      for (const b of sheet.querySelectorAll("[data-mic-mode]")) {
        b.setAttribute("aria-checked", String(b.dataset.micMode === micMode()));
      }
      setMicState(micMode() === "english" ? "Mic listens in English." : "Mic listens in Hinglish.");
      return;
    }
    if (button.dataset.convert) {
      if (state.listening) stopListening();
      await convertBox(button.dataset.convert, button);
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
      const phrase = /ho gaya|done/i.test(state.voiceReply) || sheet.dataset.kind === "add"
        ? ""
        : "";
      const task = state.tasks.find((item) => item.id === id) || state.voiceOptions.find((item) => item.id === id);
      const transcript = /done|ho gaya/i.test(state.voiceReply)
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
          `<li><button type="button" class="btn secondary preview-row" data-index="${index}" aria-pressed="true" style="margin-top:8px">${esc(romanizeHinglish(item.title))}${item.whenLabel ? ` · ${esc(item.whenLabel)}` : ""}</button></li>`,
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
    if (button.id === "save-edit" && button.dataset.id) {
      const title = cleanForSave(sheet.querySelector("#edit-title")?.value || "");
      if (!title) {
        toast(t(lang(), "needTask"));
        return;
      }
      const when = dueAtFromFields(sheet.querySelector("#edit-date")?.value, sheet.querySelector("#edit-time")?.value);
      const payload = { title, ...when };
      const before = applyLocalEdit(button.dataset.id, payload);
      closeSheet();
      renderScreen();
      toast(t(lang(), "saved"));
      enqueueSync({ action: "edit", payload: { taskId: button.dataset.id, ...payload }, before });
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
    if (button.dataset.action === "done" && !button.dataset.id && button.dataset.notice) {
      dismissNotice(button.dataset.notice);
      return;
    }
    if (button.dataset.action === "later" && !button.dataset.id && button.dataset.notice) {
      dismissNotice(button.dataset.notice);
      return;
    }
    if (button.dataset.action === "done" && button.dataset.id) {
      const before = applyLocalDone(button.dataset.id, true);
      closeSheet();
      renderScreen();
      toast(t(lang(), "marked"), button.dataset.id);
      enqueueSync({ action: "done", payload: { taskId: button.dataset.id }, before });
      return;
    }
    if (button.dataset.action === "undo" && button.dataset.id) {
      const before = applyLocalDone(button.dataset.id, false);
      closeSheet();
      renderScreen();
      toast(t(lang(), "pending"));
      enqueueSync({ action: "undo", payload: { taskId: button.dataset.id }, before });
      return;
    }
    if (button.dataset.action === "restore-delete" && button.dataset.id) {
      undoSwipeDelete(button.dataset.id);
      return;
    }
    if (button.dataset.action === "later" && button.dataset.id) {
      const before = applyLocalSnooze(button.dataset.id, { minutes: state.user.snoozeMinutes || 60 });
      state.notices = state.notices.filter((notice) => notice.taskId !== button.dataset.id);
      persistLocalList();
      closeSheet();
      state.view = "home";
      renderScreen();
      toast(t(lang(), "laterOk"));
      enqueueSync({ action: "snooze", payload: { taskId: button.dataset.id, minutes: state.user.snoozeMinutes || 60 }, before });
      return;
    }
    if (button.dataset.action === "snooze" && button.dataset.id) {
      const body = button.dataset.tomorrow ? { tomorrow: true } : { minutes: Number(button.dataset.minutes) };
      const before = applyLocalSnooze(button.dataset.id, body);
      closeSheet();
      renderScreen();
      toast(t(lang(), "saved"));
      enqueueSync({ action: "snooze", payload: { taskId: button.dataset.id, ...body }, before });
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
      const id = state.deleteId;
      state.deleteId = null;
      const before = applyLocalDelete(id);
      closeSheet();
      renderScreen();
      enqueueSync({ action: "delete", payload: { taskId: id }, before });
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
      applyServerNotices(data.notices || []);
      dropDoneTaskNotices();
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
  const text = cleanForSave(sheet.querySelector("#task-input")?.value || "");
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

document.addEventListener("input", (event) => {
  if (event.target.id !== "task-search") return;
  state.taskQuery = event.target.value || "";
  const start = event.target.selectionStart;
  renderScreen();
  const box = document.querySelector("#task-search");
  if (box) {
    box.focus();
    try { box.setSelectionRange(start, start); } catch { /* ignore */ }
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

function setSyncing(on) {
  state.syncing = Boolean(on);
  document.body.classList.toggle("syncing", state.syncing);
}

function showCachedHome() {
  const snap = readSnapshot();
  if (snap) {
    applyUser(snap.user || {});
    state.tasks = (snap.tasks || []).map(decorate);
    applyServerNotices(snap.notices || []);
    dropDoneTaskNotices();
  } else {
    applyUser({});
  }
  state.ready = true;
  state.view = "home";
  renderScreen();
}

// Push, service worker and location are not needed to show the home screen:
// start them a moment later, once the page is up.
function laterSetup() {
  setTimeout(async () => {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.register("sw.js").catch(() => null);
      if (reg) {
        const cfg = cloudConfig();
        if (cfg) reg.active?.postMessage({ type: "config", url: cfg.url, key: cfg.key });
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          const c = cloudConfig();
          if (c) navigator.serviceWorker.controller?.postMessage({ type: "config", url: c.url, key: c.key });
        });
        const sub = await reg.pushManager?.getSubscription?.().catch(() => null);
        state.pushOn = Boolean(sub);
      }
    }
  }, 1500);
  setTimeout(() => { placesAllowed = true; watchPlaces(); }, 3000);
}

async function boot() {
  const linked = takeConnectFromLink();
  if (!cloudConfig()) {
    state.ready = true;
    state.view = "setup";
    renderScreen();
    return;
  }
  // Open straight to the home screen with the last saved list. No loading text.
  syncQueue.push(...readQueue());
  showCachedHome();
  laterSetup();
  if (syncQueue.length) flushSyncQueue();
  window.addEventListener("online", () => flushSyncQueue());
  const hadCache = Boolean(readSnapshot());
  setSyncing(true);
  try {
    const data = await api("/api/session", { method: "POST", body: {} });
    saveSnapshot(data);
    const wasHi = String(data.user?.language || "") === "hi";
    applyUser(data.user || {});
    mergeServerTasks(data.tasks || []);
    applyServerNotices(data.notices || []);
    if (data.ntfyUrl) state.ntfyUrl = data.ntfyUrl;
    persistLocalList();
    dropDoneTaskNotices();
    purgeOldDoneLocally();
    setSyncing(false);
    // Update the list in place, unless the user is in the middle of something.
    if (!sheet.open) renderScreen();
    if (wasHi) api("/api/settings", { method: "PUT", body: { language: "hinglish" } }).catch(() => {});
    if (linked) toast("Connected ✓");
    setInterval(() => {
      if (sheet.open || state.view === "setup") return;
      refresh().catch(() => {});
    }, 20000);
  } catch (error) {
    setSyncing(false);
    const wrongKey = Boolean(error?.unauthorized) || /unauthorized/i.test(error?.message || "");
    if (wrongKey) {
      localStorage.removeItem("dr-cloud");
      state.view = "setup";
      renderScreen();
      toast("The sync key is not right. Check it and try again.");
      return;
    }
    if (!hadCache) toast(t(lang(), "offline"));
    setInterval(() => {
      if (sheet.open || state.view === "setup") return;
      refresh().catch(() => {});
    }, 20000);
  }
}

let swipeTrack = null;
let swipeClickLock = false;

function swipePoint(event) {
  if (event.touches && event.touches[0]) return { x: event.touches[0].clientX, y: event.touches[0].clientY };
  if (event.changedTouches && event.changedTouches[0]) return { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY };
  return { x: event.clientX, y: event.clientY };
}

function beginSwipe(event) {
  const row = event.target.closest?.(".task");
  if (!row || event.target.closest(".check, .undo-btn")) return;
  // Touch fires both pointer and touch events. Keep the first start so the
  // second one does not reset a swipe that is already underway.
  if (swipeTrack && swipeTrack.row === row) {
    if (event.type === "touchstart") swipeTrack.touch = true;
    return;
  }
  const point = swipePoint(event);
  swipeTrack = {
    id: row.dataset.taskId,
    x: point.x,
    y: point.y,
    dx: 0,
    row,
    moved: false,
    touch: event.type === "touchstart" || event.pointerType === "touch",
  };
}

function moveSwipe(event) {
  if (!swipeTrack) return;
  const point = swipePoint(event);
  const dx = point.x - swipeTrack.x;
  const dy = point.y - swipeTrack.y;
  if (!swipeTrack.moved && Math.abs(dy) > 18 && Math.abs(dy) > Math.abs(dx)) {
    const face = swipeTrack.row.querySelector(".task-swipe");
    if (face) face.style.transform = "";
    swipeTrack.row.classList.remove("swiping");
    swipeTrack = null;
    return;
  }
  if (dx > 8) return;
  swipeTrack.dx = Math.min(0, dx);
  if (Math.abs(dx) > 12) swipeTrack.moved = true;
  const face = swipeTrack.row.querySelector(".task-swipe");
  if (face) face.style.transform = `translateX(${Math.max(dx, -120)}px)`;
  swipeTrack.row.classList.toggle("swiping", dx < -24);
  if (swipeTrack.moved && event.cancelable) event.preventDefault();
}

function endSwipe(event) {
  if (!swipeTrack) return;
  // A touch swipe can cancel the pointer stream. Finish on touchend instead.
  if (event?.type === "pointercancel" && swipeTrack.touch) return;
  const track = swipeTrack;
  swipeTrack = null;
  const face = track.row.querySelector(".task-swipe");
  if (face) face.style.transform = "";
  track.row.classList.remove("swiping");
  if (track.moved) {
    swipeClickLock = true;
    setTimeout(() => { swipeClickLock = false; }, 350);
  }
  if (track.dx <= -72) startSwipeDelete(track.id);
}

document.addEventListener("pointerdown", beginSwipe);
document.addEventListener("pointermove", moveSwipe);
document.addEventListener("pointerup", endSwipe);
document.addEventListener("pointercancel", endSwipe);
document.addEventListener("touchstart", beginSwipe, { passive: true });
document.addEventListener("touchmove", moveSwipe, { passive: false });
document.addEventListener("touchend", endSwipe);
document.addEventListener("touchcancel", endSwipe);
window.addEventListener("pagehide", () => finishSwipeDelete());

document.addEventListener("click", (event) => {
  if (!swipeClickLock) return;
  // The Undo on the delete toast must still work right after a swipe.
  if (event.target.closest?.("#toast-undo, [data-action='restore-delete']")) return;
  event.preventDefault();
  event.stopPropagation();
}, true);

boot();

// ---------- WhatsApp share ----------
// "Reminder: Buy milk – Thu Dec 17, 5:00 PM". Opens WhatsApp with the text ready.
function shareTextFor(task) {
  const title = romanizeHinglish(task.title || "").trim();
  const timed = (task.reminders || []).find((r) => r && r.kind !== "location" && r.dueAt && !Number.isNaN(new Date(r.dueAt).getTime()));
  if (!timed) return `Reminder: ${title}`;
  const d = new Date(timed.dueAt);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, weekday: "short", month: "short", day: "numeric" })
    .formatToParts(d).reduce((acc, p) => ({ ...acc, [p.type]: p.value }), {});
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit", hour12: true }).format(d);
  return `Reminder: ${title} – ${day.weekday} ${day.month} ${day.day}, ${clock}`;
}

function shareLink(task) {
  const href = `https://wa.me/?text=${encodeURIComponent(shareTextFor(task))}`;
  const label = `Share on WhatsApp: ${romanizeHinglish(task.title || "")}`;
  return `<a class="share-wa" data-share="1" href="${esc(href)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(label)}" title="Share on WhatsApp"><svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-2.9-.4-4.1-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.7.3-.2.3-.9.9-.9 2.1s.9 2.4 1 2.6a9.6 9.6 0 0 0 3.8 3.4c1.4.6 2 .7 2.7.6.4-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2z"/></svg></a>`;
}

// Any Devanagari typed, dictated by the keyboard mic, or pasted into a text box is
// turned into romanized Hinglish right away, so Hindi script never appears.
document.addEventListener("input", (event) => {
  const el = event.target;
  if (!el || !(el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type !== "hidden"))) return;
  if (el.id === "setup-key") return;
  // The user changed the words: any hidden original or Convert memory for this box is stale.
  if (boxOriginal.has(el)) {
    const own = boxOriginal.get(el);
    if (!(own && own.shown === normKey(el.value))) boxOriginal.delete(el);
  }
  boxScript.delete(el);
  if (!hasDevanagari(el.value)) return;
  const before = el.value;
  const start = el.selectionStart;
  const head = start == null ? before : before.slice(0, start);
  el.value = romanizeHinglish(before);
  rememberOriginal(el.value, before);
  try {
    const pos = Math.min(el.value.length, romanizeHinglish(head).length);
    el.setSelectionRange(pos, pos);
  } catch { /* some inputs do not support selection */ }
});
