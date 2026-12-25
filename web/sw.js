"use strict";
/* sw.js: the browser-mode service worker (docs/SYNC.md §3). Registered by sync.js as sw.js?v=<asset hash> (the ?v= that
 * web/Dockerfile stamps into index.html; "dev" when unstamped), scope = the app's own directory. Never registered when
 * the page is served by the Cyber-Scout Client (client mode).
 *   app shell   index.html: network-first (1.2 s), cached copy when the server can't be reached or is slow. A new index.html is
 *               kept only once its files are here too (the install of the new version sees to that).
 *               name.js?v=<hash> / name.css?v=<hash> (+ field.jpg): precached at install from the links in index.html,
 *               cache-first (immutable under their URL). Unversioned shell files (dev) are network-first; fonts/ cache-first.
 *   site JSON   api/...: stale-while-revalidate with a short network grace: the network answer is used if it arrives
 *               within 1.5 s, else the cached copy is shown at once and the cache is updated in the background. With no
 *               cached copy it waits 15 s at most (6 s when the server doesn't answer a small question either), then says "not saved on this device" (503); when the whole competition is
 *               saved here, a file that isn't in it doesn't exist on the server either (404, "not built yet").
 *               Saved events (cs-ev-<ev>, written by sync.js from /app/v1/sync/bundle) are read the same way.
 *   media       media/*.jpg|png|webp: a small LRU of posters. Videos (and every Range request) pass straight through.
 *   app/v1, client/v1   never cached; writes go through the page's outbox. Only the session check is cut short (1 s) while
 *               nobody answers, so an app opened on a dead Wi-Fi goes on with the copy.
 * A Wi-Fi that is connected but dead answers nothing and never says so. Every request here gives up by itself (a browser has
 * six connections per server, and hung ones would block the rest), and once one got no answer the next ones don't wait again
 * for files that are here (dead(): until something answers).
 * Cached responses carry x-cs-at (ms when fetched); answers served from the cache carry x-cs-src: offline | stale
 * so the page can say "as of …"; when a newer answer comes in after all, the page hears it (cs-data). Background Sync (tag cs-outbox) flushes the IndexedDB outbox shared with sync.js. */
const V = new URL(self.location.href).searchParams.get("v") || "dev";
const SCOPE = self.registration.scope;
const SHELL = "cs-shell-" + V, DATA = "cs-data", POSTERS = "cs-posters", EVP = "cs-ev-";
const GRACE = 1500, NAV_WAIT = 1200, GIVE_UP = 15000, DATA_MAX = 500, POSTER_MAX = 40;
const KNOWN = c => c === SHELL || c === DATA || c === POSTERS || c.startsWith(EVP);

// ------------------------------------------------------------------ requests that give up
let quiet = 0, skipped = false, tried = false;      // quiet: when a request last got nothing in its time, 0 = something came in since. skipped: files
                                              // shown from here without asking. tried: a file that isn't here was waited for already since then
const nobody = () => { quiet = Date.now(); }, dead = () => !!quiet && Date.now() - quiet < 60000;
let last = 0;                                 // when something last came in
function heard() { last = Date.now(); quiet = 0; tried = false; if (skipped) { skipped = false; tell({ type: "cs-data" }); } }
async function tell(m) { for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage(m); }
/** does nobody answer a small question either? (one at a time, 3 s) */
let asks = null;
const gone = () => asks || (asks = (async t => {
  try { await get(new URL("app/v1/info", SCOPE).href, 3000, { cache: "no-store" }); return false; } catch (e) { return last < t && e.name === "AbortError"; } finally { asks = null; }
})(Date.now()));
/** fetch without waiting forever: ms for the answer to start (then 15 s for each further piece). -> the whole answer.
 *  doubt: with no answer after 3 s it asks whether the server is there at all, and gives up if not */
async function get(req, ms = GIVE_UP, opt, doubt) {
  const ac = new AbortController(); let t = setTimeout(() => ac.abort(), ms);
  const d = doubt && setTimeout(async () => { if (Date.now() - last > 2500 && await gone()) ac.abort(); }, 3000);
  const more = () => { heard(); clearTimeout(t); clearTimeout(d); t = setTimeout(() => ac.abort(), GIVE_UP); };
  try {
    const r = await fetch(req, Object.assign({}, opt, { signal: ac.signal })); more();
    if (!r.body || r.type !== "basic") return r;
    const parts = [], rd = r.body.getReader();
    for (let x; !(x = await rd.read()).done;) { parts.push(x.value); more(); }
    return new Response([204, 205, 304].includes(r.status) ? null : new Blob(parts), { status: r.status, statusText: r.statusText, headers: r.headers });
  } finally { clearTimeout(t); clearTimeout(d); }
}

// ------------------------------------------------------------------ install / activate
/** the scripts and styles an index.html loads; lazy = those only some pages need */
function filesOf(html) {
  const lazy = new Set([...html.matchAll(/<link[^>]*data-lazy[^>]*href="([^"]+)"/g)].map(m => new URL(m[1], SCOPE).href));
  return { lazy, urls: new Set([...html.matchAll(/\s(?:src|href)="([A-Za-z0-9_.-]+\.(?:js|css)(?:\?v=[A-Za-z0-9]+)?)"/g)].map(m => new URL(m[1], SCOPE).href)) };
}
self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    const r = await get(SCOPE, 30000, { cache: "reload", credentials: "same-origin" });
    if (!r.ok) throw new Error("index.html: " + r.status);
    const { urls, lazy } = filesOf(await r.clone().text());
    urls.add(new URL("field.jpg", SCOPE).href);
    // versioned files never change under their URL: reuse an older shell cache's copy when it has one
    await Promise.all([...urls].map(async u => {
      const have = /\?v=/.test(u) && await caches.match(u);
      if (!have && lazy.has(u)) return;                              // admin-side scripts: kept once a page has used them
      const res = have || await get(u, 60000, { cache: /\?v=/.test(u) ? "default" : "no-cache", credentials: "same-origin" });      // the page just loaded most of them
      if (res.ok && typeOk(u, res)) await c.put(u, res);
    }));
    await c.put(SCOPE, r);                                           // last: it is only of use with its files
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("cs-") && !KNOWN(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

// ------------------------------------------------------------------ fetch
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || !req.url.startsWith(SCOPE)) return;
  const path = req.url.slice(SCOPE.length).split("#")[0];
  if (req.mode === "navigate") { if (/^(?:index\.html)?(?:\?|$)/.test(path)) e.respondWith(navigate(req)); return; }      // (a download opened as a page: the browser's own business)
  if (path === "app/v1/session" && dead()) return e.respondWith(session(req));
  if (/^(app|client)\/v1\//.test(path)) return;                                // never cached
  if (path.startsWith("api/")) return e.respondWith(data(e, req));
  if (path.startsWith("media/")) {
    if (!req.headers.has("range") && /^[^?]+\.(?:jpe?g|png|webp)(?:\?|$)/i.test(path)) e.respondWith(poster(req));
    return;
  }
  if (path.startsWith("fonts/")) return e.respondWith(cacheFirst(req, SHELL));
  if (/^[A-Za-z0-9_.-]+\.(?:js|css|jpg|png|svg)(?:\?v=[A-Za-z0-9]+)?$/.test(path) && path.split("?")[0] !== "sw.js")
    return e.respondWith(/\?v=/.test(path) ? cacheFirst(req, SHELL) : networkFirst(req, SHELL));
});

const timeout = ms => new Promise(res => setTimeout(() => res(null), ms));
function mark(r, src) {
  const h = new Headers(r.headers); h.set("x-cs-src", src);
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}
async function stamp(r) {
  const h = new Headers(r.headers); h.set("x-cs-at", String(Date.now())); h.delete("x-cs-src");
  return new Response(await r.blob(), { status: r.status, statusText: r.statusText, headers: h });
}

async function navigate(req) {
  let late = false;
  const net = get(req).then(async r => {
    if (r.ok && !late && (r.headers.get("content-type") || "").includes("html")) {
      const c = await caches.open(SHELL), f = filesOf(await r.clone().text()), have = await Promise.all([...f.urls].filter(u => !f.lazy.has(u)).map(u => caches.match(u)));
      // one that names files this device doesn't have would open as a blank page on a dead Wi-Fi: the new version's worker keeps it, with them
      if (have.every(Boolean)) await c.put(SCOPE, r.clone());
    }
    return r;
  });
  const fallback = async () => (await caches.match(SCOPE, { cacheName: SHELL })) || (await anyShell());
  try {
    const r = await Promise.race([net, timeout(NAV_WAIT)]);
    if (r && r.status < 500) return r;
    const c = await fallback();
    if (c) { if (!r) { late = true; nobody(); net.catch(() => { }); } return c; }
    return r || await net;
  } catch (err) {
    const c = await fallback(); if (c) return c;
    throw err;
  }
}
/** who is signed in, asked while nobody answers: 1 s, then the page goes on with who it remembers (setup.js, sync.js offlineSession) */
async function session(req) {
  const net = get(req), r = await Promise.race([net.catch(() => null), timeout(1000)]);
  if (r || !dead()) return r || net;
  net.catch(() => { });
  return offline();
}
async function anyShell() {      // an older version's index.html beats nothing (first offline load after a deploy)
  for (const k of (await caches.keys()).filter(k => k.startsWith("cs-shell-")).reverse()) {
    const r = await (await caches.open(k)).match(SCOPE); if (r) return r;
  }
  return null;
}
// a script / stylesheet is cached only when it is one: an error page in its place (a tunnel or proxy hiccup) would
// otherwise be served from the cache under that versioned name until the next release
const typeOk = (u, r) => { const ct = r.headers.get("content-type") || "", p = new URL(u, SCOPE).pathname;
  return p.endsWith(".js") ? ct.includes("javascript") : p.endsWith(".css") ? ct.includes("css") : true; };
async function cacheFirst(req, name) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const r = await get(req, 60000);
  if (r.ok && typeOk(req.url, r)) { const c = await caches.open(name); await c.put(req, r.clone()); }
  return r;
}
async function networkFirst(req, name) {                             // (unstamped files: a development server)
  const hit = await caches.match(req);
  try {
    const r = await get(req, hit ? GRACE : 60000);
    if (r.ok && typeOk(req.url, r)) { const c = await caches.open(name); await c.put(req, r.clone()); }
    return r;
  } catch (err) {
    if (hit) return hit;
    throw err;
  }
}

// ---- site JSON
async function evCacheName(url) {
  const m = url.slice(SCOPE.length).match(/^api\/([0-9]{4}[a-z0-9]{1,16})\//);
  return m && (await caches.has(EVP + m[1])) ? EVP + m[1] : null;
}
/** the newest copy across the runtime cache and the event's saved copy */
async function best(req, evName) {
  const a = await (await caches.open(DATA)).match(req, { ignoreVary: true });
  const b = evName ? await (await caches.open(evName)).match(req, { ignoreVary: true }) : null;
  if (!a || !b) return a || b;
  return +(a.headers.get("x-cs-at") || 0) >= +(b.headers.get("x-cs-at") || 0) ? a : b;
}
let puts = 0;
async function store(req, r, evName) {
  const s = await stamp(r);
  await (await caches.open(DATA)).put(req, s.clone());
  if (evName) { const c = await caches.open(evName); if (await c.match(req, { ignoreVary: true })) await c.put(req, s.clone()); }
  if (++puts % 25 === 0) trim(DATA, DATA_MAX);
}
async function trim(name, max) {
  const c = await caches.open(name), keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await c.delete(k);
}
let lastNet = null, lastNetAt = 0;
function notify(ok) {
  const now = Date.now();
  if (ok === lastNet && now - lastNetAt < 5000) return;
  lastNet = ok; lastNetAt = now;
  tell({ type: "cs-net", ok, at: now });
}
const offline = () => new Response(JSON.stringify({ offline: true, detail: "not saved on this device" }),
  { status: 503, headers: { "content-type": "application/json", "x-cs-src": "none", "cache-control": "no-store" } });
/** nothing on this device for this file: 404 when the competition's full copy is here and doesn't have it, else 503.
 *  sync.js keeps the record of saved competitions in kv "saved"; tier "core" (or anything but "all") means only a part is kept.
 *  The ball tracks (*.fuel.json) are never part of a browser copy. */
async function absent(req, evName) {
  try {
    if (!evName || /\.fuel\.json$/.test(new URL(req.url).pathname)) return offline();
    const db = await idb();
    const all = await new Promise((res, rej) => { const q = db.transaction("kv").objectStore("kv").get("saved"); q.onsuccess = () => res(q.result && q.result.v); q.onerror = () => rej(q.error); });
    db.close();
    const s = all && all[evName.slice(EVP.length)];
    if (s && (s.tier || "all") === "all") return new Response(JSON.stringify({ detail: "not built" }), { status: 404, headers: { "content-type": "application/json", "x-cs-src": "offline", "cache-control": "no-store" } });
  } catch (x) { }
  return offline();
}
let asking = 0;                               // answers for files that are here already, still on their way
async function data(e, req) {
  const evName = await evCacheName(req.url), cached = await best(req, evName), was = dead();
  if (cached && was && asking > 1) { skipped = true; return mark(cached, "stale"); }                      // two are out to see whether somebody answers again
  const net = get(req, cached ? 10000 : !was ? GIVE_UP : tried ? 1000 : 3000, undefined, !cached && !was).then(async r => {
    if (r.ok) { await store(req, r.clone(), evName); notify(true); }
    else notify(r.status < 500);
    return r;
  }, err => { if (err.name === "AbortError") { nobody(); tried = tried || !cached; } notify(false); throw err; });
  if (!cached) return (await net.catch(() => null)) || absent(req, evName);
  let shown = false; asking++;
  e.waitUntil(net.then(async r => {                                                   // keep revalidating after we answer
    if (!shown || !r.ok) return;
    const now = await best(req, evName);
    if (now && await now.text() !== await shown.text()) tell({ type: "cs-data" });
  }).catch(() => { }).finally(() => { asking--; }));
  const old = src => { shown = cached.clone(); return mark(cached, src); };
  if (self.navigator && self.navigator.onLine === false) return old("offline");
  try {
    const r = was ? null : await Promise.race([net, timeout(GRACE)]);
    if (!r) { if (!was) nobody(); return old("stale"); }                                          // slow link: cached now, fresh next time
    if (r.status >= 500) return old("offline");                                         // server / API down
    return r;                                                                           // fresh (or 401 / 404: the truth)
  } catch (err) {
    return old("offline");
  }
}

// ---- posters
async function poster(req) {
  const c = await caches.open(POSTERS), hit = await c.match(req);
  if (hit) return hit;
  const r = await get(req);
  if (r.ok && +(r.headers.get("content-length") || 0) < 1.5e6) { await c.put(req, r.clone()); trim(POSTERS, POSTER_MAX); }
  return r;
}

// ------------------------------------------------------------------ messages from the page
self.addEventListener("message", e => {
  const m = e.data || {};
  if (m.type === "warm" && Array.isArray(m.urls)) {           // what the page loaded before this worker controlled it: fonts, images, its data
    e.waitUntil((async () => {
      const c = await caches.open(SHELL);
      for (const u of m.urls.slice(0, 60)) {
        const path = typeof u === "string" && u.startsWith(SCOPE) ? u.slice(SCOPE.length) : "";
        if (/^api\/(?:[\w-]+\/)*[\w.-]+\.json$/.test(path)) {       // (the first page someone opens must open again offline)
          try { const ev = await evCacheName(u); if (!(await best(u, ev))) { const r = await get(u, GIVE_UP, { cache: "no-cache", credentials: "same-origin" }); if (r.ok) await store(u, r, ev); } } catch (x) { }
          continue;
        }
        if (!/^(fonts\/[\w.-]+\.woff2?|field\.jpg)$/.test(path)) continue;
        if (await c.match(u)) continue;
        try { const r = await get(u, GIVE_UP, { credentials: "same-origin" }); if (r.ok) await c.put(u, r); } catch (x) { }
      }
    })());
  } else if (m.type === "clear-data") {                       // sign-out: drop what was cached while browsing
    e.waitUntil(Promise.all([caches.delete(DATA), caches.delete(POSTERS)]));
  } else if (m.type === "online") heard();                    // the page's own probe got an answer
  else if (m.type === "lost") nobody();                       // the page found out first: files come from here at once
  else if (m.type === "flush") {
    e.waitUntil(flush().catch(() => { }));
  }
});

// ------------------------------------------------------------------ Background Sync: send the outbox (same rules as sync.js)
self.addEventListener("sync", e => { if (e.tag === "cs-outbox") e.waitUntil(flush()); });
function idb() {
  return new Promise((res, rej) => {
    const q = indexedDB.open("cyberscout", 1);
    q.onupgradeneeded = () => {
      const db = q.result;
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true });
      if (!db.objectStoreNames.contains("reads")) db.createObjectStore("reads", { keyPath: "k" });
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv", { keyPath: "k" });
    };
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  });
}
const tx = (db, mode, fn) => new Promise((res, rej) => {
  const t = db.transaction("outbox", mode), s = t.objectStore("outbox"); let out;
  const r = fn(s); if (r) r.onsuccess = () => { out = r.result; };
  t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
});
// what a picklist save decides as a whole (stars, do-not-pick, order, weights): sync.js plOwn
const plOwn = x => { x = x || {}; return JSON.stringify([[...(x.stars || [])].sort(), [...(x.dnp || [])].sort(), x.order || [], Object.entries(x.weights || {}).sort()]); };
async function flush() {
  const run = async () => {
    const db = await idb();
    try {
      const all = ((await tx(db, "readonly", s => s.getAll())) || []).sort((a, b) => a.seq - b.seq);
      let retry = false, conflicts = 0, failed = 0;
      const keys = [];
      for (const it of all) {
        if (it.state !== "pending") continue;
        let r;
        try {
          r = await get(new URL("app/v1/" + it.path, SCOPE).href, 25000, {
            method: it.method, credentials: "same-origin", cache: "no-store",
            headers: Object.assign({ "Idempotency-Key": it.key, "X-CSRF-Token": it.csrf || "" }, it.body !== undefined ? { "Content-Type": "application/json" } : {}),
            body: it.body !== undefined ? JSON.stringify(it.body) : undefined,
          });
        } catch (err) { retry = true; break; }
        if (r.ok || r.status === 202) {
          let d = null; if (r.status !== 204) { try { d = await r.json(); } catch (x) { } }
          await tx(db, "readwrite", s => s.delete(it.seq)); keys.push(it.key);
          // like sync.js: later saves of the same picklist made on top of this one now build on the version it created (not when
          // the server put it together with someone else's list)
          if (it.method === "PUT" && /\/picklists\//.test(it.path) && d && d.version != null && plOwn(d.data) === plOwn(it.body && it.body.data)) {
            const base = it.body && it.body.base_version;
            for (const x of all) if (x.seq > it.seq && x.path === it.path && x.state === "pending" && x.body && x.body.base_version === base) {
              x.body = Object.assign({}, x.body, { base_version: d.version });
              if (x.tries) x.key = self.crypto.randomUUID ? self.crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
              await tx(db, "readwrite", s => s.put(x));
            }
          }
          continue;
        }
        if (r.status === 401 || r.status === 403 || r.status === 429 || r.status >= 500) { retry = r.status !== 401 && r.status !== 403; break; }   // the page sorts these out
        let d = null; try { d = await r.json(); } catch (x) { }
        const cur = r.status === 409 && d && d.detail && d.detail.current;
        Object.assign(it, cur ? { state: "conflict", current: cur } : { state: "failed" }, { status: r.status, error: (d && typeof d.detail === "string" && d.detail) || "HTTP " + r.status });
        if (cur) conflicts++; else failed++;
        await tx(db, "readwrite", s => s.put(it));
      }
      // keys: the page counts each sent change once, also when it sent the same change itself (one toast, CLIENT-8)
      tell({ type: "cs-outbox", sent: keys.length, keys, conflicts, failed });
      if (retry) throw new Error("server unreachable: retry later");
    } finally { db.close(); }
  };
  return run();     // the page may send the same change at the same time: same Idempotency-Key, so the server replays
}
