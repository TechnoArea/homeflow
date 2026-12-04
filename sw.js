// HomeFlow service worker: la app abre sin internet; los datos van por Supabase y la cola offline.
const VERSION = 'hf-v0.5.0';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/config.js', 'js/i18n.js', 'js/store.js', 'js/ui.js', 'js/scanner.js', 'js/meals.js', 'js/receipts.js',
  'supabase/functions/homeflow-intelligence/planner.js', 'supabase/functions/homeflow-intelligence/usda.js',
  'supabase/functions/homeflow-intelligence/food-facts.js',
  'vendor/supabase.js', 'vendor/zxing.js',
  'assets/logo.webp', 'assets/hf-logo.webp', 'assets/hf-mark.png', 'assets/icon-192.png', 'assets/icon-512.png', 'assets/apple-touch-icon.png', 'assets/favicon.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('hf-') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Datos de Supabase y Open Food Facts: siempre en vivo (la app guarda su propia copia en IndexedDB)
  if (url.hostname.endsWith('supabase.co') || url.hostname.includes('openfoodfacts')) return;

  // Archivos de la app: red primero (para recibir actualizaciones), caché si no hay internet
  if (url.origin === self.location.origin) {
    e.respondWith(fetch(req).then(async res => {
      if (res.ok) {
        try { await (await caches.open(VERSION)).put(req, res.clone()); } catch {}
      }
      return res;
    }).catch(() => caches.match(req).then(r => r || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
  }
});
