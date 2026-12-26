// The phone trainer's service worker (#327): offline once opened online.
// Everything the app needs is stored when the worker installs — the build
// writes the list of its files and a version below (vite.trainer.config.ts);
// the first visit's page loaded them before the worker was there, so waiting
// to store them as they are fetched would leave a first visit unable to start
// offline. The page itself is fetched afresh when online (so an update
// arrives on the next start) and from the cache when not. No requests leave
// for anywhere else.

const VERSION = "f30715c6fad2"; // set by the build
const PRECACHE = ["./","./assets/buffer-D43eeO1q.js","./assets/bytewords-BiDFury8.js","./assets/cbor-CElsjZm8.js","./assets/fountainUtils--LPgYKvD.js","./assets/index-BdxkIz0f.css","./assets/index-CJOdEU37.js","./assets/utils-BKAQLRCJ.js","./icon-180.png","./icon-192.png","./icon-512.png","./index.html","./manifest.webmanifest"]; // set by the build
const CACHE = `lpdo-trainer-${VERSION}`;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === "navigate") {
    // The page: the network first, the cache offline. Past the browser's
    // own cache too ("no-cache": asked again each time, an unchanged page
    // answered cheaply) — GitHub Pages lets a page be kept 10 minutes, which
    // held a published update back. By URL: a navigation's own request
    // cannot be fetched with options.
    e.respondWith(fetch(req.url, { cache: "no-cache", credentials: "same-origin" }).then((res) => {
      const copy = res.clone();
      void caches.open(CACHE).then((c) => c.put("./", copy));
      return res;
    }).catch(() => caches.match("./")));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit ?? fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); void caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  })));
});

// The review reminder (push.rs on the server): a book with its moves to
// review over the threshold. The message comes encrypted through the
// phone's push service; shown, with the app's badge.
self.addEventListener("push", (e) => {
  let m = { title: "LPDO Trainer", body: "", badge: 0, tag: "lpdo-review" };
  try { m = { ...m, ...e.data.json() }; } catch { /* text, or nothing */ }
  e.waitUntil(Promise.all([
    self.registration.showNotification(m.title, { body: m.body, tag: m.tag, icon: "./icon-192.png", badge: "./icon-192.png", data: { url: "./" } }),
    m.badge > 0 && self.navigator.setAppBadge ? self.navigator.setAppBadge(m.badge).catch(() => {}) : Promise.resolve(),
  ]));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    const c = cs[0];
    return c ? c.focus() : self.clients.openWindow("./");
  }));
});
