/* 轻账本 Service Worker：应用外壳离线缓存，账本数据走 IndexedDB + GitHub */
const CACHE = 'qing-ledger-v24.1';
const SHELL = [
  './', './index.html', './manifest.json', './icon.svg', './favicon.svg',
  './css/style.css', './js/amort.js', './js/compat.js', './js/store.js', './js/sync.js', './js/crypto.js', './js/extract.js', './js/pm.js', './js/app.js'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// 页面检测到新 SW 已 install 后发此消息，让其跳过 waiting 立即接管
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // GitHub API 永不缓存，保证同步读到最新数据
  if (url.hostname === 'api.github.com') return;
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html')))
  );
});
