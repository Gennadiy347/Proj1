// Service Worker: офлайн-кэш для PWA «Башня и ядро»
// Оболочка пре-кэшируется, тяжёлые WASM-движки кэшируются при первом использовании.
const VERSION = 'tower-v2.8.0';
const SHELL_CACHE = VERSION + '-shell';
const RUNTIME_CACHE = VERSION + '-runtime';

// Shell перечисляет УЖЕ версионируемые URL (совпадают с теми, что просит index.html).
// Новая версия = новые URL = ни старый HTTP-кэш, ни старый SW-кэш не могут подмешаться.
const SHELL = [
  './',
  './index.html',
  './css/style.css?v=2.7.1',
  './js/main.js?v=2.7.1',
  './js/sim.js?v=2.7.1',
  './js/sfx.js?v=2.7.1',
  './js/engines/rapier-engine.js?v=2.7.1',
  './lib/rapier.mjs',
  './lib/three.module.js',
  './lib/three.core.js',
  './lib/OrbitControls.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'GET_VERSION') {
    event.source.postMessage({ type: 'VERSION', version: VERSION });
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  // навигация: сеть прежде всего, кэш только как офлайн-фолбэк.
  // ВАЖНО: свежий HTML НЕ складываем в кэш текущей версии — раньше это
  // создавало «отравленные» комбинации (новый HTML + старый JS) = чёрный экран
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('./index.html'))
    );
    return;
  }

  if (!req.url.startsWith(self.location.origin)) return;

  // остальное: кэш-first с пополнением из сети
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(RUNTIME_CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => cached);
    })
  );
});
