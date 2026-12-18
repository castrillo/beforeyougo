// Offline support for beforeyougo.art.
// Saves every page, the audio and the images to the device so the site
// opens with no connection. Nothing here needs editing when pages are added:
// the list of what to save is found by following the site's own links.

const VERSION = 'v2';
const CACHE = 'beforeyougo-' + VERSION;
const SEEDS = ['/', '/florence/', '/botticelli/', '/michelangelo/'];
const IMAGE_HOSTS = ['commons.wikimedia.org', 'upload.wikimedia.org'];
const STATUS_KEY = '/__offline-status';
const RECRAWL_AFTER_MS = 5 * 60 * 1000;
const MATCH = { ignoreVary: true };

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Copies saved by an earlier version stay in use until this one is complete.
    await self.clients.claim();
    await crawl(true);
  })());
});

self.addEventListener('message', (event) => {
  const type = event.data && event.data.type;
  if (type === 'crawl') event.waitUntil(crawl(false));
  if (type === 'status') event.waitUntil(readStatus().then(broadcast));
});

// ---------- saving the whole site ----------

let crawling = null;

function crawl(force) {
  if (!crawling) crawling = doCrawl(force).finally(() => { crawling = null; });
  return crawling;
}

function isPage(url) {
  return url.origin === self.location.origin &&
    (url.pathname.endsWith('/') || url.pathname.endsWith('.html'));
}

function decodeEntities(s) {
  return s.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
}

function linksIn(html, base) {
  const found = [];
  const re = /\b(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let m;
  while ((m = re.exec(html))) {
    let url;
    try { url = new URL(decodeEntities(m[2] != null ? m[2] : m[3]), base); } catch (e) { continue; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    url.hash = '';
    if (url.origin === self.location.origin) {
      url.search = '';
      if (url.pathname === '/sw.js' || url.pathname.startsWith('/__')) continue;
      found.push(url.href);
    } else if (m[1].toLowerCase() === 'src' && IMAGE_HOSTS.includes(url.hostname)) {
      found.push(url.href);
    }
  }
  return found;
}

function clean(res) {
  // A response that followed a redirect cannot be used to answer a page load.
  if (!res.redirected) return res;
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function fetchImage(href) {
  // Wikimedia images: ask with CORS so a failed download can be detected,
  // and fall back to a plain request if that is refused.
  try {
    const res = await fetch(href, { mode: 'cors', credentials: 'omit' });
    if (res.ok) return res;
    throw new Error('status ' + res.status);
  } catch (e) {
    return fetch(href, { mode: 'no-cors', credentials: 'omit' });
  }
}

async function doCrawl(force) {
  const cache = await caches.open(CACHE);
  const previous = await readStatus();
  if (!force && previous && previous.complete && Date.now() - previous.at < RECRAWL_AFTER_MS) {
    await broadcast(previous);
    return;
  }

  const origin = self.location.origin;
  const pages = SEEDS.map((p) => origin + p);
  const assets = [];
  const seen = new Set(pages);
  let saved = 0;
  const failed = [];

  // Pages first: refresh each one, and read it to find more pages and files.
  for (let i = 0; i < pages.length; i++) {
    const href = pages[i];
    let html = null;
    try {
      const res = await fetch(href, { cache: 'no-cache' });
      if (!res.ok) throw new Error('status ' + res.status);
      const copy = clean(res);
      html = await copy.clone().text();
      await cache.put(href, copy);
    } catch (e) {
      const hit = await lookup(cache, href);
      if (hit) html = await hit.text();
    }
    if (html == null) { failed.push(href); continue; }
    saved++;
    for (const link of linksIn(html, href)) {
      if (seen.has(link)) continue;
      seen.add(link);
      (isPage(new URL(link)) ? pages : assets).push(link);
    }
    await broadcast({ complete: false, saved, total: seen.size });
  }

  // Then images, audio and other files. Already-saved ones are kept as they are.
  let next = 0;
  async function worker() {
    while (next < assets.length) {
      const href = assets[next++];
      try {
        if (!(await cache.match(href, MATCH))) {
          const older = await caches.match(href, MATCH);
          if (older) { await cache.put(href, older); saved++; continue; }
          const sameOrigin = href.startsWith(origin + '/');
          const res = sameOrigin ? await fetch(href) : await fetchImage(href);
          if (!res.ok && res.type !== 'opaque') throw new Error('status ' + res.status);
          await cache.put(href, clean(res));
        }
        saved++;
      } catch (e) {
        failed.push(href);
      }
      if (saved % 5 === 0) await broadcast({ complete: false, saved, total: seen.size });
    }
  }
  await Promise.all([worker(), worker(), worker()]);

  const status = {
    complete: failed.length === 0,
    saved,
    total: seen.size,
    pages: pages.length,
    failed: failed.slice(0, 20),
    at: Date.now(),
  };
  // Keep a good earlier result if this run failed only because the device is offline.
  if (status.complete || !previous || !previous.complete || saved >= previous.saved) {
    await cache.put(STATUS_KEY, new Response(JSON.stringify(status), { headers: { 'Content-Type': 'application/json' } }));
    await broadcast(status);
    if (status.complete) {
      for (const name of await caches.keys()) {
        if (name.startsWith('beforeyougo-') && name !== CACHE) await caches.delete(name);
      }
    }
  } else {
    await broadcast(previous);
  }
}

// Look in the current saved copy first, then in one left by an earlier version.
async function lookup(cache, key) {
  return (await cache.match(key, MATCH)) || (await caches.match(key, MATCH));
}

async function readStatus() {
  try {
    const cache = await caches.open(CACHE);
    const res = await cache.match(STATUS_KEY);
    return res ? await res.json() : null;
  } catch (e) { return null; }
}

async function broadcast(status) {
  if (!status) return;
  const all = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  for (const client of all) client.postMessage({ type: 'offline-status', status });
}

// ---------- answering requests ----------

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  if (!sameOrigin) {
    if (IMAGE_HOSTS.includes(url.hostname) && req.destination === 'image') {
      event.respondWith(cacheFirst(req, url.href.split('#')[0]));
    }
    return;
  }
  if (url.pathname === '/sw.js' || url.pathname.startsWith('/__')) return;

  const key = url.origin + url.pathname;
  if (req.headers.has('range')) event.respondWith(ranged(req, key));
  else if (req.mode === 'navigate' || isPage(url)) event.respondWith(pageFirstFromNetwork(req, key));
  else event.respondWith(cacheFirst(req, key));
});

// Pages: the live version when online, the saved one when not (or when the
// connection is too slow to answer within a few seconds).
async function pageFirstFromNetwork(req, key) {
  const cache = await caches.open(CACHE);
  const hit = await lookup(cache, key);
  const live = fetch(req).then((res) => {
    if (res.ok) cache.put(key, clean(res.clone())).catch(() => {});
    return res;
  });
  if (!hit) {
    try { return await live; } catch (e) { return offlineNotice(); }
  }
  live.catch(() => {});
  const slow = new Promise((resolve) => setTimeout(() => resolve(null), 4000));
  try {
    const res = await Promise.race([live, slow]);
    return res && (res.ok || res.type === 'opaqueredirect') ? res : hit;
  } catch (e) {
    return hit;
  }
}

async function cacheFirst(req, key) {
  const cache = await caches.open(CACHE);
  const hit = await lookup(cache, key);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') cache.put(key, clean(res.clone())).catch(() => {});
  return res;
}

// Audio players ask for a file in byte ranges; answer those from the saved copy.
async function ranged(req, key) {
  const cache = await caches.open(CACHE);
  let full = await lookup(cache, key);
  if (!full) {
    try {
      const res = await fetch(key);
      if (!res.ok) return res;
      await cache.put(key, clean(res.clone()));
      full = res;
    } catch (e) {
      return fetch(req);
    }
  }
  const data = await full.arrayBuffer();
  const size = data.byteLength;
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || '');
  let start = 0, end = size - 1;
  if (m && m[1] !== '') {
    start = Number(m[1]);
    if (m[2] !== '') end = Math.min(Number(m[2]), size - 1);
  } else if (m && m[2] !== '') {
    start = Math.max(size - Number(m[2]), 0);
  }
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  }
  return new Response(data.slice(start, end + 1), {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': full.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}

function offlineNotice() {
  return new Response(
    '<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Offline · Before You Go</title>' +
    '<body style="font-family:Georgia,serif;background:#f4efe6;color:#1d1b18;padding:2rem;line-height:1.5">' +
    '<p>This page has not been saved for offline reading yet.</p><p><a href="/" style="color:inherit">Back to the start</a></p>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}
