// Panda Chinese: keeps the app, the fonts and the voice on the device, so it works without internet.
// Opening the app: the saved copy opens at once, and the newest version is checked for at the same time.
// If there is a new one, the page is told ("downloading", then "ready"), so it can show it and switch.
// Emergency: replace this file with sw-off.js (renamed to sw.js) to switch all of this off for everyone.
// 1.3.0: the stroke data is a file of its own (strokes-<hash>.json): kept like the page, fetched together with a new
// version, old ones removed; other pages of the site (privacy.html) open as themselves.
const CORE = 'pc-core-1', AUDIO = 'pc-audio-1', KEEP = [CORE, AUDIO];
const SHELL = ['./', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
const SHARED = /^(fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net)$/;

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CORE).then(c => c.addAll(SHELL).then(() => c.match('./')).then(r => r && r.blob()).then(b => b && saveStrokes(c, b, self.registration.scope))).catch(() => {}));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('pc-') && !KEEP.includes(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const keep = (name, key, r) => { if (r && (r.ok || r.type === 'opaque')) { const c = r.clone(); caches.open(name).then(x => x.put(key, c)).catch(() => {}); } return r; };

// online first; after `ms` without an answer (or offline) the saved copy
function fresh(url, key, ms) {
  return new Promise(res => {
    let done = false; const fin = r => { if (!done && r) { done = true; res(r); } };
    const net = fetch(url, { cache: 'no-cache' }).then(r => keep(CORE, key, r));
    const t = setTimeout(() => caches.match(key).then(fin), ms);
    net.then(r => { clearTimeout(t); fin(r); })
      .catch(() => { clearTimeout(t); caches.match(key).then(r => fin(r || Response.error())); });
  });
}

// the newest version of the page: what happened last time (for a page that asks after it has loaded)
let UPD = { st: 'none', t: 0 };
async function tell(msg) { UPD = { ...msg, t: Date.now() }; for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ pc: 'upd', ...msg }); }
const sig = r => r && (r.headers.get('etag') || r.headers.get('last-modified') || r.headers.get('content-length') || '');
const sizeOf = r => ((r.headers.get('etag') || '').match(/^(?:W\/)?"[0-9a-f]+-([0-9a-f]+)"$/) || [])[1];
async function same(a, b) {
  if (a.size !== b.size) return false;
  const [x, y] = (await Promise.all([a.arrayBuffer(), b.arrayBuffer()])).map(d => new Uint8Array(d));
  return x.every((v, i) => v === y[i]);
}
async function checkNew(url, key) {
  try {
    const c = await caches.open(CORE), old = await c.match(key);
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) return tell({ st: 'none' });
    if (old && sig(old) && sig(old) === sig(r)) return tell({ st: 'none' });
    // GitHub's servers can give the very same page different etags ("time-size"): with the same size, look quietly first
    const quiet = !!old && !!sizeOf(old) && sizeOf(old) === sizeOf(r);
    if (!quiet) await tell({ st: 'downloading', p: 0 });
    // read it piece by piece, so the page can show how far it is
    // (the size of the saved version is the best guess: the server may send the page compressed)
    const total = (old ? (await old.clone().blob()).size : 0) || +r.headers.get('content-length') || 0, parts = []; let got = 0, last = 0;
    const rd = r.body && r.body.getReader ? r.body.getReader() : null;
    if (rd) for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; const pc = total ? Math.floor(got * 100 / total) : 0; if (!quiet && pc >= last + 5) { last = pc; tell({ st: 'downloading', p: Math.min(99, pc) }); } }
    const body = rd ? new Blob(parts) : await r.blob();
    // the same page after all: nothing to tell, only remember the new etag
    if (old && await same(await old.clone().blob(), body)) { await c.put(key, new Response(body, { status: 200, headers: r.headers })); return tell({ st: 'none' }); }
    if (quiet) await tell({ st: 'downloading', p: 99 });
    // the stroke data the new version needs, before it is called ready (so it also works offline)
    await saveStrokes(c, body, url);
    await c.put(key, new Response(body, { status: 200, headers: r.headers }));
    await tell({ st: 'ready' });
  } catch (e) { tell({ st: 'offline' }); }
}
// the stroke data a version of the page needs (named in the page), saved, and the files of older versions removed
async function saveStrokes(c, body, base) {
  const sn = ((await body.slice(0, 800000).text()).match(/const STROKES_URL = '(strokes-[0-9a-f]+\.json)'/) || [])[1]; if (!sn) return;
  const su = new URL(sn, base).href;
  if (!(await c.match(su))) { const sr = await fetch(su, { cache: 'no-cache' }); if (!sr.ok) throw new Error('strokes ' + sr.status); await c.put(su, sr); }
  await dropStrokes(c, su);
}
async function dropStrokes(c, keepUrl) { for (const k of await c.keys()) if (/\/strokes-[0-9a-f]+\.json$/.test(k.url) && k.url !== keepUrl) await c.delete(k); }
self.addEventListener('message', e => { if (e.data && e.data.pc === 'status' && e.source) e.source.postMessage({ pc: 'upd', ...UPD }); });

self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin === location.origin) {
    const p = u.pathname, scope = new URL(self.registration.scope).pathname;
    if (p === scope || p === scope + 'index.html') {
      // the saved copy at once, and a check for a newer one; the very first time straight from the internet
      e.respondWith(caches.match(scope).then(r => {
        if (!r) return fresh(u.origin + p, scope, 10000);
        UPD = { st: 'checking', t: Date.now() };
        e.waitUntil(checkNew(u.origin + p, scope));
        return r;
      }));
      return;
    }
    // the stroke data: named by its content, so the saved copy is always right
    if (/\/strokes-[0-9a-f]+\.json$/.test(p)) return e.respondWith(caches.open(CORE).then(c => c.match(u.origin + p).then(r => r || fetch(req).then(n => { if (n.ok) c.put(u.origin + p, n.clone()); return n; }))));
    if (p.endsWith('/audio/index.json')) return e.respondWith(fresh(u.origin + p, p, 3000));
    if (/\/audio\/[^/]+\.mp3$/.test(p)) return e.respondWith(caches.open(AUDIO).then(c => c.match(u.origin + p).then(r => r || fetch(req).then(n => { if (n.ok) c.put(u.origin + p, n.clone()); return n; }))));
    // the manifest and the icons: online first too, so a new name or icon reaches everyone (saved copy without internet)
    if (SHELL.some(s => s !== './' && p === scope + s)) return e.respondWith(fresh(u.origin + p, u.origin + p, 3000));
    return;
  }
  // fonts and the stroke-order library: the saved copy at once, refreshed in the background
  if (SHARED.test(u.hostname)) {
    e.respondWith(caches.match(req).then(r => {
      const net = fetch(req).then(n => keep(CORE, req, n)).catch(() => r || Response.error());
      return r || net;
    }));
  }
});
