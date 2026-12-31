const name = 'kakeibo-shell-v10';
const shell = ['./', './index.html', './app.js?v=10', './ledger.js?v=10', './calendar.js?v=7', './csv.js', './drive.js', './style.css?v=10',
  './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(name).then(cache => cache.addAll(shell)));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key =>
    key.startsWith('kakeibo-shell-') && key !== name).map(key => caches.delete(key)))));
});

// 家計簿のデータと認証情報はキャッシュに含めない。
self.addEventListener('fetch', event => {
  const url = event.request.url;
  if (event.request.method !== 'GET' || !shell.some(path => new URL(path, self.registration.scope).href === url)) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});
