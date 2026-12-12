const scope = self.registration.scope;
const prefix = 'desktopagenda-tablet-shell-' + encodeURIComponent(new URL(scope).pathname) + '-';
const build = '3e2f8783faf521cb';
const cacheName = prefix + build;
const localSource = build.startsWith('__');
const shell = ['./index.html', './style.css', './app.mjs', './calendar.mjs', './drive.mjs',
  './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png'].map(path => new URL(path, scope).href);
const shellUrls = new Set(shell);
const entry = new URL('./index.html', scope).href;

function safeShell(response, url) {
  if (!response.ok || response.redirected || new URL(response.url).origin !== self.location.origin) return false;
  const type = response.headers.get('Content-Type') ?? '';
  if (/\.m?js$/.test(url)) return /(?:java|ecma)script/i.test(type);
  if (/\.css$/.test(url)) return /text\/css/i.test(type);
  if (/\.html$/.test(url)) return /text\/html/i.test(type);
  return true;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await Promise.all(shell.map(async url => {
      const response = await fetch(new Request(url, { cache: 'reload' }));
      // A private host can redirect expired sessions to its sign-in page.
      // Never cache that page in place of application code or its offline shell.
      if (!safeShell(response, url)) throw new Error('App shell unavailable');
      await cache.put(url, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(prefix) && name !== cacheName).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('Authorization')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const rootNavigation = request.mode === 'navigate' && (url.pathname === new URL(scope).pathname || url.pathname === new URL(entry).pathname);
  const asset = rootNavigation ? entry : url.href;
  if (!shellUrls.has(asset)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    if (localSource) {
      try {
        const response = await fetch(request);
        if (safeShell(response, asset)) await cache.put(asset, response.clone());
        return response;
      } catch {
        return (await cache.match(asset)) ?? Response.error();
      }
    }
    return (await cache.match(asset)) ?? fetch(request);
  })());
});
