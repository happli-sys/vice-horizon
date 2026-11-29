const CACHE_NAME = 'vice-horizon-v11';
const NETWORK_FALLBACK_MS = 6500;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    // Seed the navigation shell during install. Runtime assets are added after
    // the game becomes playable so installing the worker never delays boot.
    try {
      const cache = await caches.open(CACHE_NAME);
      const response = await fetch(self.registration.scope, { cache: 'reload' });
      if (response.ok) await cache.put(self.registration.scope, response.clone());
    } catch {
      // The first online navigation can still populate the cache later.
    }
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)));
  await self.clients.claim();
})()));

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

async function updateNavigationCache(request, response) {
  if (!response?.ok) return;
  const cache = await caches.open(CACHE_NAME);
  await cache.put(request, response.clone());
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    // Serve the last known shell immediately, then refresh it in the
    // background. On a first visit there is no cache, so cap the network wait
    // and fail with a useful browser error instead of hanging indefinitely.
    event.respondWith(
      caches.match(request, { ignoreVary: true }).then(async (cached) => {
        const network = fetch(request).then(async (response) => {
          await updateNavigationCache(request, response);
          return response;
        });
        if (cached) {
          event.waitUntil(network.catch(() => {}));
          return cached;
        }
        const timeout = new Promise((_, reject) => {
          setTimeout(() => reject(new Error('Navigation network timeout')), NETWORK_FALLBACK_MS);
        });
        try {
          return await Promise.race([network, timeout]);
        } catch {
          const scopeResponse = await caches.match(self.registration.scope, { ignoreVary: true });
          if (scopeResponse) return scopeResponse;
          throw new Error('Navigation unavailable');
        }
      }),
    );
    return;
  }

  // Vite output uses content-hashed asset URLs, so cache-first is safe and
  // makes repeat launches substantially faster on unstable mobile networks.
  event.respondWith(
    caches.match(request, { ignoreVary: true }).then((cached) => cached || fetch(request).then(async (response) => {
      if (response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    })),
  );
});
