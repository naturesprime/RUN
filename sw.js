// Nature's Prime Run — service worker (PWA)
// Cache SOMENTE de páginas públicas e assets estáticos.
// NUNCA cacheia: /api/, Área do Atleta, ADM, inscrição/pagamento ou dados pessoais.
const CACHE = 'npr-publico-v1';
const PUBLIC_PAGES = [
  '', 'index.html', 'offline.html', 'circuito-anapolino.html', 'portfolio.html',
  'privacidade.html', 'termos.html',
  'resultados-etapa1.html', 'resultados-etapa2.html', 'resultados-etapa3.html',
  'resultados-etapa4.html', 'resultados-etapa5.html', 'resultados-etapa6.html',
  'resultados-etapa7.html', 'resultados-etapa8.html'
];
const PRECACHE = [
  './', 'index.html', 'offline.html', 'manifest.webmanifest', 'pwa.js',
  'assets/icons/icon.svg', 'assets/icons/icon-maskable.svg',
  'assets/img/hero.svg', 'assets/img/corrida-64eb.svg',
  'assets/img/corrida-2e9a.svg', 'assets/img/corrida-a9ed.svg',
  'assets/img/patrocinador-naturesprimeoficial.svg',
  'assets/img/patrocinador-salomaoocar.svg'
];

function relPath(url) {
  const scope = new URL(self.registration.scope);
  const u = new URL(url);
  if (u.origin !== scope.origin) return null;
  if (!u.pathname.startsWith(scope.pathname)) return null;
  return u.pathname.slice(scope.pathname.length);
}
function isPublicPage(rel) {
  return rel !== null && PUBLIC_PAGES.includes(rel);
}
function isStaticAsset(rel) {
  return rel !== null && (
    rel.startsWith('assets/') ||
    rel === 'manifest.webmanifest' || rel === 'pwa.js' || rel === 'sw.js'
  );
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.allSettled(PRECACHE.map((u) => c.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;               // POST/PUT/DELETE: rede direto
  const rel = relPath(req.url);
  if (rel === null) return;                        // outra origem: rede direto
  if (rel.startsWith('api/')) return;              // API/pagamento: nunca cachear

  if (isStaticAsset(rel)) {
    // cache-first (imagens/ícones/manifest), atualiza em segundo plano
    e.respondWith(
      caches.match(req).then((hit) => {
        const net = fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }).catch(() => hit);
        return hit || net;
      })
    );
    return;
  }

  if (req.mode === 'navigate' && isPublicPage(rel)) {
    // network-first: página pública sempre fresca; offline usa cache/offline.html
    e.respondWith(
      fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() =>
        caches.match(req, { ignoreSearch: true })
          .then((hit) => hit || caches.match('offline.html'))
      )
    );
    return;
  }
  // atleta.html, admin.html, inscricao.html e o resto: rede direto, sem cache
});
