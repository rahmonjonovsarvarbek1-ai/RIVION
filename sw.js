// RIVION service worker — network-first, faqat GET va faqat o'z domenimiz
const cacheName = 'rivion-v3';
const assets = ['/', '/index.html', '/main.html', '/manifest.json', '/main.css', '/style.css', '/main.js', '/script.js', '/firebase-config.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(cacheName)
      // Bitta fayl topilmasa ham o'rnatish yiqilmasligi uchun alohida-alohida
      .then((cache) => Promise.all(assets.map((a) => cache.add(a).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== cacheName).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  // POST, Firebase/Supabase API va boshqa domenlarga tegmaymiz
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(cacheName).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('/main.html')))
  );
});
