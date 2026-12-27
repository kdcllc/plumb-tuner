// Offline worker. The build puts two constants above this line (see vite.config.ts):
// VERSION, which changes when any file does, and FILES, every file of the app with its hash.

// The scope keeps two copies of the app on one host apart. No address holds a space,
// so one scope is never the start of another here.
const PREFIX = `plumb-tuner ${self.registration.scope} `;
const CACHE = PREFIX + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(takeCharge());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(answer(request));
});

// A new version waits until the page says so (src/pwa.ts).
self.addEventListener('message', (event) => {
  if (event.data === 'take-over') self.skipWaiting();
});

async function precache() {
  const cache = await caches.open(CACHE);
  // 'reload' skips the HTTP cache, which could hold a page from an older version.
  // 'integrity' refuses a file of another build, which a host can serve while it updates. Then
  // nothing is stored, the old version stays in charge and the next visit tries again.
  await cache.addAll(FILES.map(([file, integrity]) => new Request(file, { cache: 'reload', integrity })));
}

async function takeCharge() {
  const names = await caches.keys();
  const old = names.filter((name) => name.startsWith(PREFIX) && name !== CACHE);
  await Promise.all(old.map((name) => caches.delete(name)));
  await self.clients.claim();
}

async function answer(request) {
  const cache = await caches.open(CACHE);
  // There is one page, and it reads the query string itself.
  const isPage = request.mode === 'navigate' && request.url.startsWith(self.registration.scope);
  const cached = await cache.match(isPage ? './' : request, { ignoreVary: true });
  return cached ?? fetch(request);
}
