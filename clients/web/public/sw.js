const CACHE = 'memorymap-shell-v4-runtime';
const SHELL = ['/', '/index.html', '/icon.svg', '/manifest.webmanifest', '/whale-avatar.svg', '/deep-sea.svg'];
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    const html = await (await cache.match('/index.html')).text();
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"/g)].map(match => match[1]);
    await cache.addAll(assets);
  })());
  self.skipWaiting();
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.search || event.request.headers.has('Authorization')) return;
  // Only the public app shell and fingerprinted Vite static assets are cacheable.
  if (!SHELL.includes(url.pathname) && !/^\/assets\/[\w.-]+\.(js|css|woff2)$/.test(url.pathname)) return;
  event.respondWith(fetch(event.request).then(response => {
    if (response.ok) caches.open(CACHE).then(cache => cache.put(event.request, response.clone()));
    return response;
  }).catch(() => caches.match(event.request)));
});
