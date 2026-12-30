// Offline-cache. Verhoog VERSION bij elke update zodat iPhones de nieuwe bestanden ophalen.
const VERSION = 'gymlog-v1.35.0';
const ASSETS = [
  './',
  'index.html',
  'privacy.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js',
  'js/store.js',
  'js/core.js',
  'js/i18n.js',
  'js/util.js',
  'js/ui.js',
  'js/logic.js',
  'js/library.js',
  'js/charts.js',
  'js/importer.js',
  'js/visual.js',
  'js/cloud.js',
  'js/move.js',
  'js/friends.js',
  'js/push.js',
  'js/food.js',
  'js/scanner.js',
  'js/changelog.js',
  'js/whatsnew.js',
  'js/theme.js',
  'js/device.js',
  'js/layers.js',
  'js/install.js',
  'js/feedback.js',
  'js/gymloc.js',
  'js/plan.js',
  'js/endu.js',
  'js/garmin.js',
  'js/routes.js',
  'js/watch.js',
  'js/live.js',
  'js/trash.js',
  'js/views/plan.js',
  'js/views/endu.js',
  'js/views/garmin.js',
  'js/views/routes.js',
  'js/views/watch.js',
  'js/views/live.js',
  'js/views/cardio.js',
  'js/views/colors.js',
  'js/views/food.js',
  'js/views/friends.js',
  'js/views/social.js',
  'js/views/summary.js',
  'js/views/account.js',
  'js/views/legal.js',
  'js/views/shared.js',
  'js/views/home.js',
  'js/views/workout.js',
  'js/views/template.js',
  'js/views/history.js',
  'js/views/exercises.js',
  'js/views/profile.js',
  'js/views/import.js',
  'js/views/trash.js',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/badge-96.png',
];

// Een update alleen installeren als elk bestand compleet binnenkomt. Op 2026-12-13 leverde GitHub Pages
// bestanden van 0 bytes (met status 200); dan blijft de werkende versie staan en probeert de telefoon het later opnieuw.
async function fetchAll() {
  const c = await caches.open(VERSION);
  try {
    await Promise.all(ASSETS.map(async (u) => {
      const res = await fetch(new Request(u, { cache: 'reload' })); // altijd vers van de server
      if (!res.ok) throw new Error(`${u}: ${res.status}`);
      const body = await res.clone().arrayBuffer();
      if (!body.byteLength) throw new Error(`${u}: leeg`);
      await c.put(u, res);
    }));
  } catch (err) {
    await caches.delete(VERSION); // geen halve cache laten staan
    throw err;
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil(fetchAll().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // Garmin-opdracht (garmin/…): niet via de cache, de browser handelt het zelf af (downloaden, altijd de nieuwste)
  if (/\/garmin\//.test(url.pathname)) return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok && res.headers.get('content-length') !== '0') { // nooit een leeg bestand bewaren
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req, copy));
      }
      return res;
    }).catch(() => (req.mode === 'navigate' ? caches.match('index.html') : undefined))),
  );
});

// ---------- Pushmeldingen (rust voorbij, pauze, Doomscroll, test, reacties, kudos) ----------
// iOS eist dat elke push een zichtbare melding geeft, dus altijd showNotification.
const HASH_OK = /^#\/([a-z]+(\/[A-Za-z0-9_-]{1,100}){0,4})?$/;
const TAGS = { rest: 'gymbie-workout', pause: 'gymbie-workout', doom: 'gymbie-workout', test: 'gymbie-test', update: 'gymbie-update' };
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = {}; }
  const title = typeof d.title === 'string' && d.title ? d.title.slice(0, 100) : 'Gymbie';
  const body = typeof d.body === 'string' ? d.body.slice(0, 300) : '';
  const hash = typeof d.url === 'string' && HASH_OK.test(d.url) ? d.url : '#/';
  // Een nieuwe workoutmelding vervangt de vorige; reacties en kudos blijven allemaal staan
  const tag = TAGS[d.kind] || 'gymbie-' + Date.now() + Math.random().toString(36).slice(2, 6);
  e.waitUntil(self.registration.showNotification(title, {
    body,
    tag,
    renotify: true,
    icon: 'icons/icon-192.png',
    badge: 'icons/badge-96.png', // Android: wit silhouet in de statusbalk (de iPhone gebruikt dit niet)
    data: { hash },
  }));
});

// Tik op de melding: Gymbie openen op het juiste scherm (meestal de lopende workout)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  const hash = typeof data.hash === 'string' && HASH_OK.test(data.hash) ? data.hash : '#/';
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const c = list.find((x) => x.url.startsWith(self.registration.scope)) || list[0];
    if (c) {
      c.postMessage({ type: 'open', hash });
      try { await c.focus(); return; } catch (err) { /* lukt niet altijd; dan een nieuw venster */ }
    }
    await self.clients.openWindow(new URL(hash, self.registration.scope).href);
  })());
});
