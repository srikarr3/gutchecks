const CACHE_NAME = 'gutcheck-cache-v13';

const APP_ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './assets/icon.svg',
  './js/app.js',
  './js/engine.js',
  './js/storage.js',
  './js/random.js',
  './js/share.js',
  './js/calibration.js',
  './js/audio.js',
  './js/celebrate.js',
  './js/challenge.js',
  './js/invite.js',
  './js/toast.js',
  './js/sprint.js',
  './js/games/feel-the-time.js',
  './js/games/beat-keeper.js',
  './js/games/quick-count.js',
  './js/games/split-it.js',
  './js/games/hold-the-hue.js',
  './js/games/blind-drop.js',
  './js/games/balance-point.js',
  './js/games/which-is-bigger.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        APP_ASSETS.map((url) =>
          fetch(new Request(url, { cache: 'no-cache' })).then((resp) => {
            if (resp && resp.ok) return cache.put(url, resp);
          }).catch(() => {})
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Network-first (revalidating HTTP cache) with offline Cache Storage fallback
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((resp) => {
        if (resp && resp.ok && resp.type === 'basic') {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return resp;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => cached || caches.match('./index.html'))
      )
  );
});
