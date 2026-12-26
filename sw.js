/* Offline support: network first so a deploy shows up right away, cache when there is no connection. */
var CACHE = "time-planner";
var FILES = ["./", "index.html", "manifest.webmanifest", "icon.svg", "frontend/styles.css", "frontend/scheduler.js", "frontend/store.js", "frontend/library.js", "frontend/autosave.js",
  "frontend/importer.js", "frontend/calendar.js", "frontend/app.js"];

self.addEventListener("install", function (e) {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }));
});
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(function (res) {
    if (res.ok) {
      var copy = res.clone();
      e.waitUntil(caches.open(CACHE).then(function (c) { return c.put(e.request, copy); }));
    }
    return res;
  }).catch(function () {
    return caches.match(e.request, { ignoreSearch: true }).then(function (hit) { return hit || Response.error(); });
  }));
});
