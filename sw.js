// Service worker Messaggi Bisesi Gianluca — cache leggera per avvio rapido dell'app installata.
// Nota: i moduli Firebase arrivano da CDN esterni e non vengono messi in cache qui.
var CACHE = "messaggi-v1";
var PAGINE = [
  "./",
  "./index.html",
  "./account.html",
  "./privacy.html",
  "./style.css",
  "./messaggi.js",
  "./installa-app.js",
  "./firebase-config.js",
  "./otp-config.js",
  "./auth.js",
  "./otp.js",
  "./gate.js",
  "./manifest.webmanifest",
  "./logo.webp",
  "./icon-192.png",
  "./icon-512.png"
];
self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) { return c.addAll(PAGINE); })
      .then(function () { return self.skipWaiting(); })
  );
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.map(function (k) { if (k !== CACHE) return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET") return;
  e.respondWith(
    fetch(e.request).then(function (r) {
      var copia = r.clone();
      caches.open(CACHE).then(function (c) { c.put(e.request, copia); });
      return r;
    }).catch(function () { return caches.match(e.request); })
  );
});
