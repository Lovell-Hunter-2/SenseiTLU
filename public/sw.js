const STATIC_CACHE = 'senseitlu-static-v6';
const IMAGE_CACHE = 'senseitlu-images-v2';
const GLB_CACHE = 'senseitlu-glb-v2';
const DATA_CACHE = 'senseitlu-data-v1';

const MAX_STATIC_ENTRIES = 90;
const MAX_IMAGE_ENTRIES = 60;
const MAX_GLB_ENTRIES = 4;
const MAX_DATA_ENTRIES = 12;

const STATIC_ASSETS = [
  '/',
  '/manifest.json',
  '/senseitlu_192x192%20(removed).png',
];

const MANAGED_CACHES = new Set([STATIC_CACHE, IMAGE_CACHE, GLB_CACHE, DATA_CACHE]);

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length > maxEntries) {
      const deleteCount = keys.length - maxEntries;
      await Promise.all(keys.slice(0, deleteCount).map((req) => cache.delete(req)));
    }
  } catch (_) {}
}

async function replaceSamePathnameVersions(cacheName, requestUrl) {
  try {
    const target = new URL(requestUrl);
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    await Promise.all(
      keys
        .filter((req) => {
          try {
            const u = new URL(req.url);
            return u.origin === target.origin && u.pathname === target.pathname && req.url !== requestUrl;
          } catch (_) {
            return false;
          }
        })
        .map((req) => cache.delete(req))
    );
  } catch (_) {}
}

function isValidCacheableResponse(response) {
  if (!response || !response.ok || response.status !== 200 || response.type !== 'basic') {
    return false;
  }
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    return false;
  }
  return true;
}

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => {})
  );
});

self.addEventListener('activate', (e) => {
  self.clients.claim();
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => !MANAGED_CACHES.has(key))
          .map((key) => caches.delete(key))
      )
    )
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;

  // Never interfere with HTTP Range requests (e.g., partial PDF / media streaming)
  if (request.headers.has('range')) return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_) {
    return;
  }

  // Only handle same-origin HTTP(S) requests; bypass Firebase, Google Auth, AdSense, Drive, CDN scripts
  if (url.origin !== self.location.origin) return;

  // Never intercept service worker updates or backend API endpoints
  if (url.pathname === '/sw.js' || url.pathname.startsWith('/api/')) return;

  // 1. HTML Navigation: Network-First so users receive new deployments immediately, fallback to offline shell
  const accept = request.headers.get('accept') || '';
  if (request.mode === 'navigate' || accept.includes('text/html')) {
    e.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.status === 200) {
            const ct = (response.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('text/html')) {
              const copy = response.clone();
              caches.open(STATIC_CACHE).then((cache) => cache.put('/', copy)).catch(() => {});
            }
          }
          return response;
        })
        .catch(async () => {
          const cachedShell = (await caches.match(request)) || (await caches.match('/'));
          return cachedShell || new Response('Offline - Không có kết nối mạng', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        })
    );
    return;
  }

  const pathname = url.pathname.toLowerCase();

  // 2. 3D Models (.glb): Pure Cache-First in dedicated GLB bucket (never precached, no background refetch)
  if (pathname.endsWith('.glb')) {
    e.respondWith(
      caches.open(GLB_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached && isValidCacheableResponse(cached)) {
          return cached;
        }
        if (cached) {
          await cache.delete(request);
        }

        const networkResponse = await fetch(request);
        if (isValidCacheableResponse(networkResponse)) {
          const copy = networkResponse.clone();
          replaceSamePathnameVersions(GLB_CACHE, request.url)
            .then(() => cache.put(request, copy))
            .then(() => trimCache(GLB_CACHE, MAX_GLB_ENTRIES))
            .catch(() => {});
        }
        return networkResponse;
      })
    );
    return;
  }

  // 3. Catalog & Data JSON (/data/*.json): Network-First (relies on HTTP ETag 304) with offline fallback
  if (pathname.startsWith('/data/') && pathname.endsWith('.json')) {
    e.respondWith(
      fetch(request)
        .then((networkResponse) => {
          const ct = (networkResponse.headers.get('content-type') || '').toLowerCase();
          if (networkResponse.ok && networkResponse.status === 200 && ct.includes('json')) {
            const copy = networkResponse.clone();
            caches.open(DATA_CACHE)
              .then((cache) => cache.put(request, copy))
              .then(() => trimCache(DATA_CACHE, MAX_DATA_ENTRIES))
              .catch(() => {});
          }
          return networkResponse;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          return cached || new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } });
        })
    );
    return;
  }

  // 4. Hashed Vite Assets (/assets/*): Pure Cache-First (content hash guarantees immutability, zero refetch)
  if (pathname.startsWith('/assets/')) {
    e.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached && isValidCacheableResponse(cached)) {
          return cached;
        }
        if (cached) {
          await cache.delete(request);
        }

        const networkResponse = await fetch(request);
        if (isValidCacheableResponse(networkResponse)) {
          const copy = networkResponse.clone();
          cache.put(request, copy).then(() => trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES)).catch(() => {});
        }
        return networkResponse;
      })
    );
    return;
  }

  // 5. Static Images & Icons: Cache-First (no background refetch on cached hits)
  if (/\.(png|jpe?g|webp|avif|gif|svg|ico)$/.test(pathname)) {
    e.respondWith(
      caches.open(IMAGE_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached && isValidCacheableResponse(cached)) {
          return cached;
        }
        if (cached) {
          await cache.delete(request);
        }

        const networkResponse = await fetch(request);
        if (isValidCacheableResponse(networkResponse)) {
          const copy = networkResponse.clone();
          replaceSamePathnameVersions(IMAGE_CACHE, request.url)
            .then(() => cache.put(request, copy))
            .then(() => trimCache(IMAGE_CACHE, MAX_IMAGE_ENTRIES))
            .catch(() => {});
        }
        return networkResponse;
      })
    );
    return;
  }

  // 6. On-demand same-origin PDFs (never precached, Range requests already bypassed above)
  if (pathname.endsWith('.pdf')) {
    e.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached && isValidCacheableResponse(cached)) {
          return cached;
        }
        const networkResponse = await fetch(request);
        if (isValidCacheableResponse(networkResponse)) {
          const copy = networkResponse.clone();
          cache.put(request, copy).then(() => trimCache(DATA_CACHE, MAX_DATA_ENTRIES)).catch(() => {});
        }
        return networkResponse;
      })
    );
    return;
  }

  // 7. Other same-origin static files (manifest.json, robots.txt, etc.): Network-First with cache fallback
  e.respondWith(
    fetch(request)
      .then((networkResponse) => {
        if (isValidCacheableResponse(networkResponse)) {
          const copy = networkResponse.clone();
          caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return networkResponse;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        return cached || new Response('Network error - You are offline', { status: 503 });
      })
  );
});
