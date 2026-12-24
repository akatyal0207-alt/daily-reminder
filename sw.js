// Serves the page offline and shows a lock-screen reminder when Apps Script
// sends a payload-less Web Push. The words are fetched after the ping.

const CACHE = "daily-reminder-pages-v10";
const PRECACHE = [
  "./", "index.html", "styles.css", "app.js", "config.js", "manifest.webmanifest",
  "icon-192.png", "icon-512.png", "icon-maskable-512.png",
  "lib/format.js", "lib/hinglish.js", "lib/i18n.js", "lib/notify.js", "lib/parse.js", "lib/schedule.js",
  "lib/text.js", "lib/time.js", "lib/voice.js", "lib/whatsapp.js",
];

function openConfig() {
  return new Promise((resolve) => {
    const req = indexedDB.open("daily-reminder", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("cfg");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function readConfig() {
  const db = await openConfig();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction("cfg", "readonly");
    const get = tx.objectStore("cfg").get("cloud");
    get.onsuccess = () => resolve(get.result || null);
    get.onerror = () => resolve(null);
  });
}

async function writeConfig(value) {
  const db = await openConfig();
  if (!db) return;
  const tx = db.transaction("cfg", "readwrite");
  tx.objectStore("cfg").put(value, "cloud");
}

self.addEventListener("message", (event) => {
  if (event.data?.type === "config") {
    event.waitUntil(writeConfig({ url: event.data.url, key: event.data.key }));
  }
});

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;
  if (/script\.google\.com$|googleusercontent\.com$|ntfy\.sh$/.test(url.hostname)) return;
  if (url.origin !== self.location.origin) return;
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).then((response) => {
        const copy = response.clone();
        if (response.ok) caches.open(CACHE).then((cache) => cache.put("./", copy)).catch(() => {});
        return response;
      }).catch(() => caches.match("./").then((hit) => hit || caches.match("index.html"))),
    );
    return;
  }
  event.respondWith(
    fetch(event.request).then((response) => {
      const copy = response.clone();
      if (response.ok) caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {});
      return response;
    }).catch(() => caches.match(event.request).then((hit) => hit || caches.match("./"))),
  );
});

self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    let title = "Daily Reminder";
    let body = "Did this get done?";
    let taskId = "";
    let actions = [
      { action: "done", title: "Done" },
      { action: "later", title: "Not yet" },
    ];
    try {
      const cfg = await readConfig();
      if (cfg?.url && cfg?.key) {
        const response = await fetch(`${cfg.url}?action=pending&key=${encodeURIComponent(cfg.key)}`, { cache: "no-store" });
        const data = await response.json();
        const notice = (data.notices || [])[0];
        if (notice) {
          title = notice.title || title;
          body = notice.body || body;
          taskId = notice.taskId || "";
          if (notice.actions?.length) actions = notice.actions;
        }
      }
    } catch {
      // Show the generic reminder if the sheet cannot be reached.
    }
    const icon = new URL("icon-192.png", self.registration.scope).href;
    await self.registration.showNotification(title, {
      body,
      icon,
      tag: taskId ? `task-${taskId}` : "daily-reminder",
      renotify: true,
      actions,
      data: { taskId, url: `./?answer=1&task=${encodeURIComponent(taskId)}` },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target = new URL(data.url || "./", self.registration.scope).href;
  event.waitUntil((async () => {
    const cfg = await readConfig();
    if (cfg?.url && cfg?.key && data.taskId && (event.action === "done" || event.action === "later")) {
      await fetch(cfg.url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: event.action === "done" ? "done" : "snooze",
          key: cfg.key,
          taskId: data.taskId,
          minutes: 60,
        }),
      }).catch(() => {});
    }
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of all) {
      if ("focus" in client) {
        await client.focus();
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
