// The phone trainer's service worker (#327): offline once opened online.
// Everything the app needs is stored when the worker installs — the build
// writes the list of its files and a version below (vite.trainer.config.ts);
// the first visit's page loaded them before the worker was there, so waiting
// to store them as they are fetched would leave a first visit unable to start
// offline. The page itself is fetched afresh when online (so an update
// arrives on the next start) and from the cache when not. No requests leave
// for anywhere else.

const VERSION = "3ac29720ec54"; // set by the build
const PRECACHE = ["./","./assets/buffer-BKsStQSj.js","./assets/bytewords-WcvdpG7L.js","./assets/cbor-COMBg1yD.js","./assets/fountainUtils-BOYd630I.js","./assets/index-Bkfeb8gG.css","./assets/index-DKe5RHv_.js","./assets/utils-D0G94b1r.js","./icon-180.png","./icon-192.png","./icon-512.png","./index.html","./manifest.webmanifest"]; // set by the build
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
