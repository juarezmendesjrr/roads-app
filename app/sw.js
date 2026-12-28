// Rede primeiro (para receber versões novas), cópia guardada quando não há sinal.
const CACHE = 'curvas-20';
const SHELL = ['./', 'style.css', 'mapstyle.js', 'core.js', 'catalog.js', 'cluster.js', 'loop.js', 'story.js', 'gallery.js', 'flight.js', 'app.js', 'manifest.webmanifest', 'icon-180.png',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/5.6.0/maplibre-gl.css',
  'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/5.6.0/maplibre-gl.js',
  'https://cdn.jsdelivr.net/npm/@maplibre/maplibre-gl-leaflet@0.1.4/leaflet-maplibre-gl.js'];
const HOSTS = ['cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net'];
// O GitHub manda guardar os arquivos por 10 minutos. Sem isto, uma publicação nova se misturaria com partes antigas.
const fresh = f => new Request(f, { cache: 'no-cache' });
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(f => f.startsWith('http') ? f : fresh(f))).then(() => Promise.all(['portugal.json', 'roadtrips.json', 'media.json'].map(f => c.add(fresh(f)).catch(() => {}))))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(ks => Promise.all(ks.filter(k => k.startsWith('curvas-') && k !== CACHE).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || (u.origin !== location.origin && !HOSTS.includes(u.host))) return;
  e.respondWith(fetch(u.origin === location.origin ? fresh(e.request.url) : e.request).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || Response.error())));
});
