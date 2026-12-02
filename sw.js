// Minimal service worker: makes the portal installable. It never caches data or API calls
// (those go to Supabase, a different origin). Pages are network-first so deploys show up at once.
const CACHE = 'kh-shell-v1';
const SHELL = ['icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return; // Supabase, CDN: untouched
  if (r.mode === 'navigate') { e.respondWith(fetch(r).catch(() => caches.match(r))); return; }
  e.respondWith(fetch(r).then(res => { if (res.ok && SHELL.some(s => r.url.endsWith(s))) { const c = res.clone(); caches.open(CACHE).then(x => x.put(r, c)); } return res; }).catch(() => caches.match(r)));
});
