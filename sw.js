/* Counter Culture Receipts - service worker: offline app shell + background sync. */
importScripts('core.js');
const CACHE = 'cc-shell-v2';
const SHELL = ['./', 'index.html', 'style.css', 'core.js', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

// Same-origin files: show the saved copy at once, refresh it in the background (so a new version arrives on the next open).
// Requests to the Apps Script (another origin) are never touched here.
self.addEventListener('fetch', function (e) {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(caches.open(CACHE).then(function (cache) {
    return cache.match(req, { ignoreSearch: true }).then(function (hit) {
      const net = fetch(req).then(function (res) {
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      }).catch(function () { return hit || (req.mode === 'navigate' ? cache.match('index.html') : Response.error()); });
      return hit || net;
    });
  }));
});

// Android Chrome fires this when the connection returns, even if the app is closed.
self.addEventListener('sync', function (e) {
  if (e.tag !== 'cc-sync') return;
  e.waitUntil(CC.syncAll().then(function (r) {
    if (r && (r.offline)) throw new Error('still offline');   // rejecting makes the browser try again later
  }));
});
