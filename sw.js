/**
 * BinWise service worker.
 *
 * Strategy:
 *  - Install: precache the whole app shell (HTML, JS, vendor libs, icons).
 *  - Fetch:  cache-first for same-origin assets, network-first for navigation
 *            requests (with a cached fallback for offline use).
 *
 * All cache keys are relative paths resolved against the SW location, so the
 * app works when deployed at any base path (e.g. example.com/binwise/).
 *
 * Bump VERSION to force a refresh of every cached asset after an update.
 */
const VERSION = 'binwise-v4';
const CACHE_NAME = VERSION;

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './vendor/tailwind.js',
  './vendor/zxing.min.js',
  './js/main.js',
  './js/ui.js',
  './js/camera.js',
  './js/barcode.js',
  './js/services.js',
  './js/rules.js',
  './js/feedback.js',
  './icons/icon-32.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  // Navigations: network first, cached shell as the offline fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(() => caches.match(request).then((hit) => hit || caches.match('./index.html')))
    );
    return;
  }

  // Same-origin assets: cache-first, refreshed in the background.
  event.respondWith(
    caches.match(request).then((hit) => {
      if (hit) return hit;
      return fetch(request).then((response) => {
        if (response && response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
