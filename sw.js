const CACHE_VERSION = 'sg-gerlingen-v1';
const SHELL_CACHE = `shell-${CACHE_VERSION}`;
const TILE_CACHE = `tiles-${CACHE_VERSION}`;
const MAX_TILES = 220;

const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './config.js',
  './app.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './data/gebiete.geojson',
  './data/zentrale.json',
  './data/buildings.geojson'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => {
      return Promise.allSettled(APP_SHELL.map((url) => cache.add(url)));
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== TILE_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

async function trimCache(cacheName, maxItems) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxItems) {
    const deleteCount = keys.length - maxItems;
    for (let i = 0; i < deleteCount; i++) {
      await cache.delete(keys[i]);
    }
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Datenbank-API & Adresssuche niemals cachen
  if (
    url.hostname.includes('supabase.co') ||
    url.hostname.includes('photon.komoot.io') ||
    url.hostname.includes('nominatim.openstreetmap.org')
  ) {
    return;
  }

  // Kartenkacheln sanft cachen (Stale-While-Revalidate mit Limit)
  const isTile =
    url.hostname.includes('openfreemap.org') ||
    url.hostname.includes('cartocdn.com') ||
    url.hostname.includes('openstreetmap.org');

  if (isTile) {
    event.respondWith(
      caches.open(TILE_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const fetchPromise = fetch(req)
          .then((res) => {
            if (res && (res.status === 200 || res.type === 'opaque')) {
              cache.put(req, res.clone()).then(() => trimCache(TILE_CACHE, MAX_TILES));
            }
            return res;
          })
          .catch(() => cached);
        return cached || fetchPromise;
      })
    );
    return;
  }

  // App-Shell & GeoJSON: Network-first für config/buildings/index, sonst Cache-first mit Fallback
  if (url.origin === self.location.origin) {
    const isDynamicLocal =
      url.pathname.endsWith('config.js') ||
      url.pathname.endsWith('index.html') ||
      url.pathname.endsWith('app.js') ||
      url.pathname.endsWith('styles.css') ||
      url.pathname.endsWith('buildings.geojson') ||
      url.pathname.endsWith('gebiete.geojson') ||
      url.pathname.endsWith('/');

    if (isDynamicLocal) {
      event.respondWith(
        fetch(req)
          .then((res) => {
            if (res && res.status === 200) {
              const copy = res.clone();
              caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy));
            }
            return res;
          })
          .catch(() => caches.match(req))
      );
      return;
    }

    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  // CDN-Bibliotheken (MapLibre, Supabase JS): Cache-first
  if (url.hostname.includes('unpkg.com') || url.hostname.includes('jsdelivr.net')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && (res.status === 200 || res.type === 'opaque')) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        });
      })
    );
  }
});
