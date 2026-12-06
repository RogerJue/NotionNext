/* 离线缓存：联网时优先取最新内容，断网时回落到缓存。
   地图瓦片（跨域）不缓存，交给浏览器。 */
var CACHE = 'travel-journal-v2';

var ASSETS = [
  './',
  'index.html',
  'manifest.webmanifest',
  'assets/css/app.css',
  'assets/js/app.js',
  'assets/js/data.js',
  'assets/vendor/leaflet/leaflet.js',
  'assets/vendor/leaflet/leaflet.css',
  'assets/img/hero.jpg',
  'assets/img/photo-dali-street.jpg',
  'assets/img/photo-erhai-houses.jpg',
  'assets/img/photo-erhai-lake.jpg',
  'assets/img/photo-lijiang-roofs.jpg',
  'assets/img/photo-lijiang-dawn.jpg',
  'assets/img/photo-snow.jpg',
  'assets/img/photo-blue-moon.jpg',
  'assets/img/photo-snow-forest.jpg',
  'assets/img/photo-dali-lanterns.jpg',
  'assets/img/photo-cafe.jpg',
  'assets/img/icon-180.png',
  'assets/img/icon-192.png',
  'assets/img/icon-512.png',
  'assets/img/favicon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return Promise.all(ASSETS.map(function (url) {
        return cache.add(url).catch(function () { /* 单个资源失败不影响安装 */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== CACHE) return caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return caches.match('index.html');
        return new Response('', { status: 404, statusText: 'offline' });
      });
    })
  );
});
