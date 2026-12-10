// Project portal offline helper, served as /projects/sw.js (see src/worker.js).
//
// Nothing project-specific is kept unless someone taps "Save for offline" on a project page
// (portal-app.js does the saving). Once a project is saved on this device:
//  - its page is refreshed in the background each time it's opened with signal, and shown from
//    the saved copy when there is no signal;
//  - its documents open from the saved copy, so they work in plant rooms and basements;
//  - if the project's password has been reset (the server shows the login page instead), the
//    saved copy is deleted the next time the page is opened with signal.
// The site's own styles, scripts and fonts are kept so saved pages still look right offline.

const STATIC = 'portal-static-v1';
const PAGES = 'portal-pages';
const filesCache = (slug) => `portal-files-${slug}`;
const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
const PAGE_RE = new RegExp(`^/projects/(${SLUG})/?$`);
const SAVED_RE = new RegExp(`^/projects/(${SLUG})/(?:files/[A-Za-z0-9_-]+|thumbs/[A-Za-z0-9_-]+|photo)$`);
const NOT_PROJECTS = new Set(['admin', 'login', 'logout', 'new']);
const FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('portal-static-') && name !== STATIC) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    const page = url.pathname.match(PAGE_RE);
    if (page && req.mode === 'navigate' && !NOT_PROJECTS.has(page[1])) {
      event.respondWith(projectPage(req, page[1]));
      return;
    }
    const saved = url.pathname.match(SAVED_RE);
    if (saved) {
      event.respondWith(savedFile(req, saved[1]));
      return;
    }
    if (url.pathname.startsWith('/assets/')) event.respondWith(staleWhileRevalidate(event, req));
    return;
  }
  if (FONT_HOSTS.has(url.hostname)) event.respondWith(staleWhileRevalidate(event, req));
});

async function forget(slug) {
  await caches.delete(filesCache(slug));
  const pages = await caches.open(PAGES);
  await pages.delete(`/projects/${slug}`);
}

async function projectPage(req, slug) {
  const key = `/projects/${slug}`;
  const isSaved = await caches.has(filesCache(slug));
  try {
    const res = await fetch(req);
    if (isSaved) {
      if (res.ok && res.headers.get('X-Portal-Page') === 'project') {
        const pages = await caches.open(PAGES);
        await pages.put(key, res.clone());
      } else if (res.status === 200) {
        // Signed out or password reset: the login page came back. Don't keep documents.
        await forget(slug);
      }
    }
    return res;
  } catch (err) {
    const cached = isSaved ? await caches.match(key, { cacheName: PAGES }) : null;
    return cached || offlinePage();
  }
}

async function savedFile(req, slug) {
  // caches.match with cacheName doesn't create the cache, so nothing is kept for unsaved projects.
  const hit = await caches.match(req, { cacheName: filesCache(slug) }).catch(() => null);
  if (hit) return hit;
  try {
    return await fetch(req);
  } catch (err) {
    return offlinePage("This document isn't saved on this device. Open it again when you have signal.");
  }
}

async function staleWhileRevalidate(event, req) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(req);
  const network = fetch(req).then((res) => {
    if (res.ok || res.type === 'opaque') cache.put(req, res.clone()).catch(() => {});
    return res;
  }).catch(() => hit || Response.error());
  if (hit) {
    event.waitUntil(network.catch(() => {}));
    return hit;
  }
  return network;
}

function offlinePage(message = "This project hasn't been saved on this device yet. Open it again when you have signal, then tap Save for offline.") {
  const body = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Offline | Inspire Project Portal</title>
<link rel="stylesheet" href="/assets/css/styles.css?v=6"><link rel="stylesheet" href="/assets/css/portal.css?v=9"></head>
<body class="portal portal--login"><main class="wrap portal-login"><div class="login-panel">
<p class="portal-kicker">Project portal</p><h1 class="portal-title">You're offline</h1>
<p class="portal-lede">${message}</p></div></main></body></html>`;
  return new Response(body, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
