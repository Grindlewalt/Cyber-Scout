"use strict";
// sync.js: the offline layer and Cyber-Scout Client mode (docs/SYNC.md §3). Loads right after setup.js.
//   CS.sync.ready   resolves to "client" when GET client/v1/status answers {client:true} (the page is served by the local
//                   Cyber-Scout Client), else "browser". setup.js waits for it before checking the session.
//   reads           api() reports every answer (CS.sync.seen / lost): the service worker (sw.js, browser mode only) marks
//                   answers it served from its cache, which drives the connection pill and the toolbar's "Saved copy · as of".
//                   CS.app GETs of scouting data (competitions, notes, picklists, robot corrections) fall back to a copy in
//                   IndexedDB when the server is slow (4 s) or unreachable.
//   writes          browser mode: notes, picklist and robot-correction writes carry an Idempotency-Key and are written to an
//                   IndexedDB outbox before they are sent, so closing the page on a dead link loses nothing. No answer in 2 s:
//                   the page goes on with {queued:true}. The rest is sent in order later (Background Sync where supported, else
//                   online / focus / visibility), back-off on failure, 409 picklist conflicts offer "keep mine / take theirs".
//                   Client mode: the Client queues them itself (202 {queued:true}).
//   offline copy    browser mode: app/v1/sync/manifest + sync/bundle (gzip tar, unpacked here) into the cache "cs-ev-<ev>" that
//                   sw.js reads. The main pages of the competition on screen (tier "core", about 1 MB) are kept without asking;
//                   "Save this event on this phone" adds match replays, plans and earlier times (tier "all").
//   signed out      a session that ended on the server (a week unused, 30 days, a password change) doesn't take the copy on this
//                   device away: CS.session.expired, one bar "Sign in to sync" (CS-1). Signing out does.
//   UI              connection pill (sidebar footer, or the toolbar on phones / Top bar / Command / hidden sidebar), toasts
//                   (CS.toast), the Connection sheet (pill click), Settings sections, the "Ready for the venue" card,
//                   #/connect (sign in with a key or an invite link; the Client's first run).
// Storage: IndexedDB "cyberscout" {outbox, reads, kv}; localStorage cs:sync:user (last signed-in user, for offline use).
// ================================================================ the outbox: changes made here, until the server has them
// This part runs in the page and in the service worker (sw.js imports this file), so both go by the same rules:
//   - a change is one entry {seq, key, uid, name, method, path, body, at, state, tries, next}, written down before it is sent and sent
//     under one key until the server has answered: a try whose answer got lost never becomes a second change
//   - it belongs to the person who made it (uid). It goes out only while they are signed in, with the token of their own session, which
//     the server refuses under anybody else's cookie
//   - once it went out (out) it is never edited. Changes to the same thing go one after the other; other things don't wait for them
//   - a picklist save carries its steps (picks.js plApply) and the list they were made on (base). What goes out is always the newest list
//     the server told us with these steps on it: after the save before it, or after somebody else's
//   - every look at the queue is one transaction, so two tabs and the worker don't take the same entry (busy), and a late answer finds
//     its entry as it was sent, or nothing
// An entry this device can't store (a private window, a full phone) is kept by the page that made it, under a broken number (12.000001).
const csUuid = () => {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = [...b].map(x => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
/** IndexedDB "cyberscout" {outbox, reads, kv} */
const csDb = () => new Promise((res, rej) => {
  const q = indexedDB.open("cyberscout", 1);
  q.onupgradeneeded = () => { for (const [n, o] of [["outbox", { keyPath: "seq", autoIncrement: true }], ["reads", { keyPath: "k" }], ["kv", { keyPath: "k" }]]) if (!q.result.objectStoreNames.contains(n)) q.result.createObjectStore(n, o); };
  q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
});
/** h: db() -> the open database; tab: who holds an entry while it is sent; uid() of the person signed in; token(uid) of their session here;
 *  ask() -> GET session; send(entry, token) -> {status (0 = no answer), d}; seen(entries) after every look; done(kind, entry, r, told) */
function csOutbox(h) {
  const LEASE = 30000, MEM = [], RUN = new Set(), WAIT = new Map(), GONE = new Set(), TRIED = new Set();
  // RUN: keys being sent from here, TRIED: ever sent (a full device can't write down `out`). WAIT: key -> the page still waiting for the answer. GONE: answered, but a full device kept the entry
  let last = [];
  const thing = x => x.path.replace(/\/(restore|approve|reject)$/, "");
  const keep = (x, l) => { x.seq = (l.length ? l[l.length - 1].seq : 0) + (1 + Math.random()) * 1e-6; MEM.push(x); };
  /** one look at the queue. all: first write down what only this page has, in its place in the line */
  async function work(fn, all) {
    let out, moved = [];
    const go = (l, s, reads) => {
      for (const x of l) if (GONE.has(x.key) && s) s.delete(x.seq);
      if (all && s) for (const x of moved = MEM.splice(0)) s.put(x);
      const list = [...l.filter(x => !GONE.has(x.key)), ...moved, ...MEM].sort((a, b) => a.seq - b.seq);
      const put = x => {
        if (x.seq == null && s) { const q = s.add(x); q.onsuccess = () => { x.seq = q.result; }; }
        else if (x.seq == null) keep(x, list);
        else if (s && !MEM.includes(x)) s.put(x);
        if (!list.includes(x)) list.push(x);
      };
      const del = x => { const i = MEM.indexOf(x); list.splice(list.indexOf(x), 1); if (i >= 0) MEM.splice(i, 1); else if (s) s.delete(x.seq); };
      out = fn(list, put, del, reads); last = list;
    };
    let d = null; try { d = await Promise.race([h.db(), new Promise((_, no) => setTimeout(() => no(new Error("no database")), 3000))]); } catch (e) { }
    if (!d) go([]);
    else await new Promise((res, rej) => {
      const t = d.transaction(["outbox", "reads"], "readwrite"), s = t.objectStore("outbox"), q = s.getAll();
      q.onsuccess = () => { try { go(q.result, s, t.objectStore("reads")); } catch (e) { rej(e); t.abort(); } };
      t.oncomplete = res; t.onerror = t.onabort = () => { MEM.unshift(...moved); moved = []; rej(Object.assign(t.error || new Error("not stored"), { out })); };      // (a full device: what was decided still holds)
    });
    h.seen(last);
    return out;
  }
  /** the entry a change ends up in. told(r | null): the page waits for the answer; null = it goes on, the change waits */
  async function add(x, told) {
    const wait = y => { if (told) { const w = WAIT.get(y.key); WAIT.set(y.key, told); if (w) w(null); } return y; };
    try {
      return await work((l, put) => {
        // a picklist save goes into the one before it, as long as that one was never sent: one save per list, however long it waits
        const y = x.steps && l.filter(z => z.uid === x.uid && z.path === x.path && z.state === "pending").pop();
        const base = y && y.steps && !y.out && ((y.base.version || 0) > (x.base.version || 0) ? y : x).base, body = base && plRedo(base, [...y.steps, ...x.steps]);
        if (body) { put(Object.assign(y, { steps: plTidy([...y.steps, ...x.steps]), base, body })); return wait(y); }
        put(x); return wait(x);
      }, true);
    } catch (e) {
      if (told && e.out && WAIT.get(e.out.key) === told) WAIT.delete(e.out.key);
      last = last.filter(z => z !== x); keep(wait(x), last); last.push(x); h.seen(last); return x;
    }
  }
  /** of everything this person changed, what is next in line: the oldest entry of each thing */
  const heads = l => { const on = new Set(), me = h.uid(); return l.filter(x => me && x.uid === me && x.state === "pending" && !on.has(thing(x)) && on.add(thing(x))); };
  const held = (x, t) => x.busy > t && x.busy <= t + LEASE && x.tab !== h.tab;      // another tab or the worker is sending it
  const take = hurry => work((l, put) => {
    const t = Date.now();
    return heads(l).filter(x => !RUN.has(x.key) && !held(x, t) && (hurry || !(x.next > t))).map(x => {
      const body = x.steps && !x.out && plRedo(x.base, x.steps);             // (the steps, and nothing else the page showed)
      put(Object.assign(x, { busy: t + LEASE, tab: h.tab, out: true }, body ? { body } : null)); RUN.add(x.key); TRIED.add(x.key); return { ...x };
    });
  }, MEM.length > 0).catch(e => e.out || []);
  async function run(x) {
    let r, t = h.token(x.uid);
    for (let i = 0; ; i++) {
      r = await h.send(x, t);
      if (r.status !== 403) break;
      // the token belongs to one session: is this another one, and whose?
      const s = await h.ask().catch(() => null);
      if (!s || i > 2) { r = { status: 0 }; break; }
      if (!s.user || String(s.user.id) !== x.uid) { r = { status: s.user ? -1 : 401 }; break; }
      if (s.csrf === t) break;                                           // the same: a real no
      t = s.csrf;
    }
    return finish(x, r);
  }
  const listOf = d => d && d.version != null ? { version: d.version, data: d.data } : null;
  async function finish(x, r) {
    const ok = r.status >= 200 && r.status < 300, d = r.d, cur = r.status === 409 && d && d.detail && d.detail.current, now = Date.now();
    let told = null;
    const kind = await work((l, put, del, reads) => {
      const list = x.steps && listOf(ok ? d : cur);
      if (ok && list && reads) reads.put({ k: x.path, uid: x.uid, d, at: now });       // (the saved copy a page starts from)
      const y = l.find(z => z.seq === x.seq && z.key === x.key), w = WAIT.get(x.key), tell = () => { told = w; WAIT.delete(x.key); };
      if (!y) { tell(); return "gone"; }                                    // (sent from two places: the other one had the answer first)
      y.busy = 0;
      // a step that isn't in the answer was made on an old list, where it changed nothing ("not starred any more" while the star was still
      // on its way): once more, on the list that came back
      const got = list && plNorm(list.data), left = ok && got && (y.turns || 0) < 5 ? y.steps.filter(o => PL_LIST[o.k] ? got[PL_LIST[o.k]].includes(o.t) !== !!o.on : o.k === "tier" && (got.tiers[o.t] || 0) !== (o.on || 0)) : [];
      if (left.length) y.steps = left;
      else if (ok) {
        tell();
        if (y.then && d && d.id != null) {                                  // a note changed while it was on its way: now that goes out, as a change of its own
          put(Object.assign(y, { key: csUuid(), method: y.then.text == null ? "DELETE" : "PATCH", path: `notes/${d.id}`, body: y.then.text == null ? undefined : y.then, then: null, out: false, tries: 0, next: 0 }));
          return "then";
        }
        del(y);
        if (list) for (const z of l) if (z.uid === y.uid && z.path === y.path && z.steps && !z.out && (z.base.version || 0) < list.version) put(Object.assign(z, { base: list }));
        return "sent";
      }
      if (r.status === -1) { put(Object.assign(y, { next: now + 60000 })); tell(); return "theirs"; }
      // (422: a full device couldn't write down that this key went out, and more steps came to it since. A step done twice is done once)
      const body = y.steps && (list ? (y.turns || 0) < 5 && plRedo(list, y.steps) : r.status === 422 && !y.turns && y.body);
      if (body) { const key = csUuid(); put(Object.assign(y, { key, base: list || y.base, body, turns: (y.turns || 0) + 1 })); if (w) { WAIT.delete(x.key); WAIT.set(key, w); } return "again"; }
      if (!r.status || r.status === 401 || r.status === 408 || r.status === 425 || r.status === 429 || r.status >= 500) {
        const tries = (y.tries || 0) + 1, soon = r.status === 429 && /in (\d+) ?s/.exec((d && d.detail) || "");       // ("try again in 17s": that long, not our own guess)
        put(Object.assign(y, { tries, error: r.why || "", next: now + (soon ? +soon[1] * 1000 + 500 : Math.min(300000, 2000 * 2 ** tries) * (0.75 + Math.random() * 0.5)) })); tell(); return "wait";
      }
      tell(); if (told || (y.then && y.then.text == null)) { del(y); return "no"; }          // its page says so itself. (Refused, and taken back meanwhile: it's gone)
      if (y.then) Object.assign(y, { body: { ...y.body, ...y.then }, then: null });
      put(Object.assign(y, { status: r.status, error: r.why || "" }, cur ? { state: "conflict", current: cur } : { state: "failed" }));
      return y.state;
    }).catch(e => { if (e.out === undefined) throw e; if (e.out === "sent" || e.out === "no") GONE.add(x.key); return e.out === "then" ? "wait" : e.out; });      // (then: not stored, so the note goes out again under its key)
    RUN.delete(x.key);
    h.done(kind, x, r, !!told);
    if (told) told(kind === "wait" || kind === "theirs" || (kind === "gone" && !ok) ? null : r);
    return kind;
  }
  /** send what is ready, one after the other per thing. hurry: also what is waiting for its next try */
  async function pump(hurry) {
    await Promise.all((await take(hurry)).map(async x => {
      let k; try { k = await run(x); } catch (e) { console.warn("outbox:", e); } finally { RUN.delete(x.key); }
      if (k && k !== "wait" && k !== "theirs") await pump();
    }));
  }
  return { add, pump,
    look: () => work(() => { }).catch(() => { }),
    /** the page stops waiting for the answer (false: the answer is just coming in) */
    quit: (key, told) => WAIT.get(key) === told && WAIT.delete(key),
    waiting: x => WAIT.has(x.key), sending: x => RUN.has(x.key),
    /** only this page has it: the device couldn't store it */
    loose: x => MEM.some(y => y.key === x.key),
    /** when the next entry is ready to go (ms), 0 = nothing waits. busy: another tab or the worker is sending it now */
    due: () => { const t = Date.now(), l = heads(last).filter(x => !RUN.has(x.key)).map(x => Math.max(1, x.next || 0, held(x, t) ? x.busy : 0)); return l.length ? Math.min(...l) : 0; },
    /** a note that still waits: its new text, or null = it goes. One that went out may have arrived, so the change to it goes out behind it
     *  (then), once the server has told its number. false: it isn't here any more, it was sent */
    amend: (key, text) => work((l, put, del) => {
      const y = l.find(x => x.key === key && x.state === "pending"); if (!y) return false;
      const out = y.out || TRIED.has(key);
      if (!out && text == null) del(y); else put(Object.assign(y, out ? { then: text === y.body.text ? null : { text } } : { body: { ...y.body, text } }, { rev: (y.rev || 0) + 1 }));
      return true;
    }),
    /** someone decides about an entry: fn(entry) -> what it becomes, sent again as a new change; null = it goes */
    edit: (seq, fn) => work((l, put, del) => {
      const y = l.find(x => x.seq === seq), z = y && fn(y); if (!y) return;
      if (z) put(Object.assign(y, { key: csUuid(), state: "pending", tries: 0, next: 0, turns: 0, busy: 0, out: false, error: null, current: null, status: null }, z)); else del(y);
    }) };
}

(function () {
  if (typeof document === "undefined") return;      // (the service worker needs only what is above)
  const ME = (document.currentScript && document.currentScript.src) || "";
  const VER = (() => { try { return new URL(ME, location.href).searchParams.get("v") || "dev"; } catch (e) { return "dev"; } })();
  const SW_OK = "serviceWorker" in navigator && window.isSecureContext;
  const CACHE_OK = "caches" in window && window.isSecureContext;
  const EVP = "cs-ev-", CHUNK = 8 << 20, EVK_RE = /^\d{4}[a-z][a-z0-9]{1,15}$/;      // (as in app.js: 9990b is a team)
  const S = CS.sync = { mode: null, status: null, ver: VER };
  const NET = { state: "online", lastFresh: 0, lastSync: 0, toastAt: 0, slow: false };
  let OB = [], SAVED = {}, SAVED_READY = false, JOB = null, asof = null, young = null;

  // ================================================================ small helpers
  const enc = encodeURIComponent;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsPut = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) { } };
  const fmtB = b => b == null || isNaN(b) ? "–" : b < 1024 ? `${b} B` : b < 1 << 20 ? `${Math.round(b / 1024)} KB`
    : b < 1 << 30 ? `${(b / 1048576).toFixed(b < 10 << 20 ? 1 : 0)} MB` : `${(b / 1073741824).toFixed(1)} GB`;
  const agoTxt = ms => {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    return s < 45 ? "just now" : s < 5400 ? `${Math.max(1, Math.round(s / 60))} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
  };
  const clock = ms => { const d = new Date(ms), t = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return new Date().toDateString() === d.toDateString() ? t : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + t; };
  const oldTxt = ms => agoTxt(ms).replace(/ ago$/, " old");
  const who = u => (u && typeof u === "object" ? u.display_name || u.username : u) || "someone";
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const curEv = () => {
    const h = location.hash.replace(/^#\/?/, "").split("/")[0];
    if (EVK_RE.test(h) && !CS.globalRoutes[h]) return h;
    const l = lsGet("cs:lastev"); return EVK_RE.test(l || "") ? l : null;
  };
  const evName = ev => { const c = CS.compInfo && CS.compInfo(ev); return (c && c.name) || (SAVED[ev] && SAVED[ev].name) || ev; };
  const errText = (d, status) => { const x = d && (d.detail || d.error || d.message); return typeof x === "string" ? x : x && x.message ? x.message : status ? `HTTP ${status}` : "no answer"; };
  async function fetchT(url, opt, ms) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms || 15000);
    if (opt && opt.signal) opt.signal.addEventListener("abort", () => ac.abort());
    try { return await fetch(url, Object.assign({}, opt, { signal: ac.signal })); } finally { clearTimeout(t); }
  }
  /** what this device is called in sentences */
  const DEV = /iPad|Tablet/i.test(navigator.userAgent) || (/Android/i.test(navigator.userAgent) && !/Mobile/i.test(navigator.userAgent)) || (/Mac/.test(navigator.platform || "") && navigator.maxTouchPoints > 1) ? "tablet"
    : /iPhone|iPod|Android/i.test(navigator.userAgent) ? "phone" : "computer";
  S.device = DEV;
  /** "scout.example.org" -> https://scout.example.org, "192.168.1.20:7560" -> http://192.168.1.20:7560; null if not an address */
  function normServer(v) {
    let s = String(v || "").trim();
    if (!s || /\s/.test(s)) return null;      // ("not a url!!" must not become http://not%20a%20url!!)
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      let host = ""; try { host = new URL("http://" + s).hostname.toLowerCase(); } catch (e) { return null; }
      // a bare address on the team network (IP, IPv6, localhost, no dot, .local / .lan / Tailscale) is plain http; names are https
      const local = /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.startsWith("[") || host === "localhost" || !host.includes(".")
        || /\.(local|lan|home|internal|home\.arpa|ts\.net)$/.test(host);
      s = (local ? "http://" : "https://") + s;
    }
    let u; try { u = new URL(s); } catch (e) { return null; }
    if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password) return null;
    if (!/^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.?)$/i.test(u.hostname)) return null;   // a host name or IP, nothing else
    const path = u.pathname.replace(/\/(index\.html|app\/v1(\/.*)?)$/, "").replace(/\/+$/, "");
    return `${u.protocol}//${u.host}${path}`;
  }
  S.normServer = normServer;
  S.host = url => { try { return new URL(url).host; } catch (e) { return url || ""; } };

  // ================================================================ IndexedDB (shared with sw.js: same name, version, stores)
  let dbP = null;
  const db = () => dbP || (dbP = csDb().then(d => { d.onversionchange = () => { d.close(); dbP = null; }; return d; }, e => { dbP = null; throw e; }));
  async function idb(store, mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), r = fn(t.objectStore(store)); let out;
      if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  }
  const kvGet = k => idb("kv", "readonly", s => s.get(k)).then(r => r ? r.v : undefined, () => undefined);
  const kvSet = (k, v) => idb("kv", "readwrite", s => v === undefined ? s.delete(k) : s.put({ k, v })).catch(() => { });

  // ================================================================ mode
  async function clientStatus(ms) {
    try {
      const r = await fetchT("client/v1/status", { cache: "no-store", credentials: "same-origin" }, ms || 6000);
      if (!r.ok || !(r.headers.get("content-type") || "").includes("json")) return null;
      const d = await r.json();
      return d && d.client === true ? d : null;
    } catch (e) { return null; }
  }
  S.ready = (async () => {
    await null;                       // let the rest of this file initialise first
    let st = null;
    if (SW_OK && navigator.serviceWorker.controller) {
      // this page was opened in browser mode before (only browser mode registers the worker): don't wait for the check
      clientStatus(4000).then(x => { if (x) navigator.serviceWorker.getRegistrations().then(rs => Promise.all(rs.map(r => r.unregister()))).then(() => location.reload()); });
    } else st = await clientStatus(2500);
    S.mode = st ? "client" : "browser";
    if (st) { S.status = st; S.statusAt = Date.now(); }
    document.documentElement.setAttribute("data-sync", S.mode);
    try { Promise.resolve(S.mode === "client" ? startClient() : startBrowser()).catch(e => console.error(e)); } catch (e) { console.error(e); }
    return S.mode;
  })();
  S.needsServer = () => S.mode === "client" && !!S.status && !S.status.server;
  const expired = () => !!(CS.session && CS.session.expired);
  S.isOffline = () => expired() || (S.mode === "client" ? !S.status || !S.status.online : NET.state !== "online");

  // ---- the signed-in user, remembered so the app still opens (read-only data + outbox) when the server can't be reached
  S.rememberUser = u => {
    if (S.mode === "browser" && lsGet(BYE)) return void S.bye().then(() => { if (!lsGet(BYE)) CS.reauth(); });      // (signed out here, the server hasn't heard it)
    if (u && u.role) lsPut("cs:sync:user", JSON.stringify({ id: u.id, username: u.username, display_name: u.display_name, role: u.role }));
  };
  S.forget = () => lsPut("cs:sync:user", null);
  S.offlineSession = () => {
    let u = null; try { u = JSON.parse(lsGet("cs:sync:user") || "null"); } catch (e) { }
    if (S.mode === "client") {
      const su = S.status && (S.status.user || S.status.local_user); if (!su) return null;
      u = Object.assign({}, u && u.display_name === su.display_name ? u : {}, su);
    }
    if (!u || !u.role) return null;
    return { user: u, configured: true, setup_required: false, offline: true, csrf: "" };
  };
  /** the server says nobody is signed in, but this device was and has a copy: the session to go on reading it with (changes
   *  wait), or null = show the sign-in page. The Client says so itself (status.local_user: not after Sign out). */
  S.expiredSession = async () => {
    if (S.mode === "client" ? !(S.status && S.status.local_user) : !CACHE_OK || !Object.keys((await kvGet("saved")) || {}).length) return null;
    const s = S.offlineSession();
    return s && Object.assign(s, { expired: true, client: S.mode === "client" });
  };
  /** signed in here just now (password, key or link): send what waited */
  S.signedIn = u => {
    let was = null; try { was = JSON.parse(lsGet("cs:sync:user") || "null"); } catch (e) { }
    if (was && u && was.id !== u.id && S.mode === "browser") S.signedOut();          // someone else now: not with the last person's pages
    S.rememberUser(u);
    if (S.mode === "browser") { markOk(true); setTimeout(() => { flush(true); keepCore(); }, 1500); }
    paint();
  };
  /** a site file from this device's own copy (setup.js api(), when the server won't give it to a signed-out device) */
  S.saved = async p => {
    if (!CACHE_OK) return undefined;
    const u = absUrl("api/" + p), m = /^(\d{4}[a-z0-9]{1,16})\//.exec(p), at = r => +(r.headers.get("x-cs-at") || 0); let best = null;
    for (const n of ["cs-data", m && EVP + m[1]]) {
      if (!n || !await caches.has(n)) continue;
      const r = await (await caches.open(n)).match(u, { ignoreVary: true }); if (r && (!best || at(r) > at(best))) best = r;
    }
    if (!best) return undefined;
    if (m && at(best)) noteAsOf(at(best));
    return best.json();
  };
  /** what the pages kept for the person who leaves: their notes and a half-typed one, the picklist, odds. (A picklist change that never
   *  got as far as the outbox stays, under their name) */
  const forgetPages = () => { try { for (const k of Object.keys(localStorage)) if (/^(cs:(note|odds|recent)|cyberscout:(picks|cmp):)/.test(k) && !/^cyberscout:picks:unsaved:/.test(k)) localStorage.removeItem(k); } catch (e) { } };
  S.signedOut = all => {      // browser mode, Sign out: forget the user, drop what was kept without asking (events someone saved stay, unless `all`)
    S.forget();
    for (const r of Object.values(SAVED)) if (all || r.tier === "core") { delete SAVED[r.ev]; caches.delete(EVP + r.ev).catch(() => { }); kvSet("files:" + r.ev, undefined); }
    kvSet("saved", SAVED); coreTry = 0;
    idb("reads", "readwrite", s => s.clear()).catch(() => { }); forgetPages();
    if (SW_OK && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: "clear-data" });
    const n = document.getElementById("csnew"), a = document.getElementById("app"); if (n) n.remove();      // no answer from the server: the page of the account that just left goes at once
    if (a && lsGet(BYE)) a.innerHTML = `<div class="empty" role="status"><b>Signed out on this device</b>The server can't be reached right now. You can sign in again when it's back.</div>`;
  };
  /** an admin closed the account this device was signed in to (the session check says `ended: "disabled"`): no team data stays here,
   *  a competition saved by hand included. Changes that still waited stay in the outbox, as after Sign out (they go out only under
   *  that account). In the Client the server's answer has done the same to its own copy already. */
  S.closed = async () => {
    const had = !!lsGet("cs:sync:user");
    if (S.mode === "browser") {
      for (let i = 0; !SAVED_READY && i < 40; i++) await sleep(50);
      if (JOB) { JOB.ac.abort(); for (let i = 0; JOB && i < 60; i++) await sleep(50); }
      S.signedOut(true);
      await idb("kv", "readwrite", s => s.delete(IDBKeyRange.bound("files:", "files;"))).catch(() => { });      // (what a stopped save had got)
      if (CACHE_OK) for (const k of await caches.keys()) if (k === "cs-data" || k === "cs-posters" || k.startsWith(EVP)) await caches.delete(k).catch(() => { });
    } else { S.forget(); forgetPages(); await idb("reads", "readwrite", s => s.clear()).catch(() => { }); await refresh(); }
    if (CS.apiFresh) CS.apiFresh();
    if (had) toast(`An admin closed this account, so its copy of the data is gone from this ${DEV}.`, { kind: "warn", ms: 20000 });
  };

  // ================================================================ connection state (browser mode)
  function setNet(st, quiet) {
    if (S.mode !== "browser" || NET.state === st) return;
    const was = NET.state; NET.state = st;
    if (st === "online") {
      probeN = 0; clearTimeout(probeT);
      const n = pendingMine().length;
      if (!quiet) toast(n ? `Back online. Sending ${plural(n, "change")}…` : "Back online.", { kind: "good" });
      if (SW_OK && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: "online" });
      if (CS.session && CS.session.offline || cantReach()) { if (window.CS && CS.reauth) CS.reauth(); } else newer();
      flush(true); setTimeout(refreshSaved, 3000);
    } else {
      const writes = !!(CS.user && CS.user.role && CS.user.role !== "viewer"), wait = writes ? "; changes you make wait on this device" : "";
      if (SW_OK && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: "lost" });
      if (!quiet && was === "online" && CS.user && !lsGet(BYE)) toast(st === "offline" ? `You're offline. Showing saved data${wait}.`
        : `Can't reach the Cyber-Scout server. Showing saved data${wait}.`, { kind: "warn" });
      probeSoon();
    }
    paint();
  }
  function markOk(fresh) {
    if (fresh) { NET.slow = false; const was = NET.lastFresh; NET.lastFresh = Date.now(); if (NET.state === "online" && Date.now() - was > 20000) paintSoon(); }
    setNet("online");
  }
  function markFail() { if (S.mode === "browser") setNet(navigator.onLine === false ? "offline" : "unreachable"); else if (S.mode === "client") refresh(); }
  let probeT = 0, probeN = 0;
  function probeSoon(ms) {
    clearTimeout(probeT);
    probeT = setTimeout(probe, ms != null ? ms : Math.min(60000, 4000 * 2 ** Math.min(probeN, 4)) * (0.8 + Math.random() * 0.4));
  }
  async function probe() {
    if (S.mode !== "browser" || NET.state === "online") return;
    if (document.hidden || navigator.onLine === false) { if (navigator.onLine === false) setNet("offline", true); return probeSoon(); }
    probeN++;
    try {
      const r = await fetchT("app/v1/info", { cache: "no-store", credentials: "same-origin" }, 8000);
      if (r.status < 500) { setNet("online"); return; }
    } catch (e) { }
    setNet(navigator.onLine === false ? "offline" : "unreachable", true);
    probeSoon();
  }
  S.seen = (p, r) => {
    if (S.mode !== "browser") return;
    const src = r.headers.get("x-cs-src"), at = +(r.headers.get("x-cs-at") || 0);
    if (src === "offline" || src === "none") { markFail(); if (at) noteAsOf(at); }
    else if (src === "stale") { if (at) noteAsOf(at, true); slowLink(); }
    else if (r.status >= 502) markFail();
    else markOk(r.status !== 401);
  };
  /** a saved copy was shown because nothing came back in time. Slow, or a Wi-Fi that is connected but dead? Ask once: no
   *  answer in 8 s means the server can't be reached, and the pill and pages say so (OFF-4) */
  let askedAt = 0, asking = 0;
  function slowLink() {
    if (!NET.slow) { NET.slow = true; paintSoon(); }
    if (S.mode !== "browser" || NET.state !== "online" || asking) return;
    asking = setTimeout(() => {
      askedAt = Date.now();
      fetchT("app/v1/info", { cache: "no-store", credentials: "same-origin" }, 8000).then(r => { if (r.status >= 502) markFail(); }, () => markFail()).finally(() => { asking = 0; });
    }, Math.max(0, 10000 - (Date.now() - askedAt)));
  }
  S.slow = slowLink;
  S.lost = () => markFail();
  /** the page on screen shows a saved copy and newer numbers are here now (the slow answer came, or the server is back): draw it
   *  again, or offer to when someone is in the middle of something (a video was started, however: a key, the headphones) */
  let newT = 0, used = false, offered = false;
  for (const t of ["click", "input", "play"]) document.addEventListener(t, e => { if (e.target.closest && e.target.closest("#app")) used = true; }, true);
  function newer() {
    clearTimeout(newT);
    newT = setTimeout(() => {
      if (!(asof || young) || expired() || (CS.session && CS.session.offline)) return;       // (a cold start without the server: reauth draws it again)
      const again = () => { NET.slow = false; if (CS.apiFresh) CS.apiFresh(); route(false); }, a = document.activeElement;
      if (!used && !document.querySelector("dialog[open]") && !document.fullscreenElement && !(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return again();
      if (!offered) { offered = true; toast("Newer numbers are here.", { action: "Show them", fn: again, ms: 15000 }); }
    }, 500);
  }

  // ---- "Saved copy · as of …" in the toolbar subtitle, per page
  function noteAsOf(at, slowOnly) {
    if (slowOnly && Date.now() - at < 120000) { if (!young || at < young) young = at; return; }      // (seconds old: only worth a word once the server is known to be gone)
    if (!asof || at < asof) { asof = at; paintAsOf(); paintSoon(); }
  }
  const narrow = matchMedia("(max-width: 760px)");
  function paintAsOf() {
    let el = document.getElementById("asof");
    if (!el) { const sub = document.getElementById("tbsub"); if (!sub) return; el = document.createElement("span"); el.id = "asof"; sub.appendChild(el); }
    // phones: the connection bar has the age (OFF-7: it was cut to "Sa…" here); only without that bar, the short form
    const inBar = narrow.matches && !/^(online|sync)$/.test(pillState().k);
    el.textContent = !asof || inBar ? "" : narrow.matches ? `Saved ${clock(asof)}` : `Saved copy · as of ${clock(asof)}`;
    el.title = asof ? `This page shows data saved on this device ${agoTxt(asof)}: the server couldn't be reached (or was slow). It refreshes by itself when the connection is back.` : "";
  }
  try { narrow.addEventListener("change", () => { if (asof) paintAsOf(); }); } catch (e) { }
  /** CS.app answers (setup.js hands each response here): in client mode an /app/v1 read the Client answered from its
   *  own cache while offline carries X-CS-Offline + X-CS-At, and gets the same "Saved copy · as of" label */
  S.seenApp = (path, r) => {
    if (S.mode !== "client" || !r || !r.headers || !r.headers.get("x-cs-offline")) return;
    const at = +(r.headers.get("x-cs-at") || 0) || +(r.headers.get("x-cs-cached-at") || 0) * 1000;
    if (!at) return;
    RINFO.set(path, { at, saved: true });
    if (/^events\/[^/?]+\//.test(path)) noteAsOf(at);
  };
  /** the offline error page (app.js): what happened and what to do, as "<b>Title</b>Text" for the .empty card ("" when
   *  online). The page shows no saved data, so the toolbar's "Saved copy · as of" goes too (CLIENT-7, CLIENT-14). */
  S.offlineHint = () => {
    if (!S.isOffline()) return "";
    asof = young = null; paintAsOf(); paintSoon();
    if (expired()) return `<b>This page isn't in this ${DEV}'s copy</b>The server signed this ${DEV} out, so only what was kept here opens. <a href="#/login">Sign in</a> to get everything again.`;
    if (S.mode === "client" && !S.status) return `<b>The Cyber-Scout Client isn't running</b>This page comes from the Cyber-Scout Client on this computer, and it stopped answering. ${CLIENT_START}`;
    if (S.mode === "client") {
      const st = S.status;
      return `<b>This page isn't on this computer yet</b>The Cyber-Scout server${st.server ? ` (${esc(S.host(st.server))})` : ""} can't be reached${st.offline_reason ? ` (${esc(st.offline_reason)})` : ""}, and this computer's copy doesn't have this page${st.last_sync ? ` (last sync ${esc(clock(st.last_sync * 1000))})` : ""}. Pages that were synced still open; this one comes with the first sync after the server is back.`;
    }
    return `<b>This page isn't saved on this device</b>${navigator.onLine === false || NET.state === "offline" ? "This device has no connection" : "The Cyber-Scout server can't be reached"}, and this page wasn't opened or saved while it could be. ${CACHE_OK
      ? `The main pages of a competition are kept by themselves. For match replays and plans too, use “Save this event on this ${DEV}” in the connection menu while you're online.` : "A browser only keeps pages on an https address."}`;
  };
  /** one phrasing per mode for "your change is queued" (toasts, notes, robot corrections; CLIENT-28) */
  S.queuedMsg = () => S.mode === "client" ? "Saved on this computer. It's sent when the server is back."
    : OB.some(Q.loose) ? `This ${DEV} couldn't store it (is it full?). Keep this page open: it's sent from here when the connection is back.`
    : "Saved on this device. It's sent when the connection to the server is back.";
  /** how the last CS.app read of `path` was answered: {at (ms), saved: true when it came from the copy on this device} */
  const RINFO = new Map();
  S.readInfo = path => RINFO.get(path) || null;
  // every page starts without one (setup.js wraps route() first; this wraps that)
  const prevRoute = route;
  route = function (scroll) { takeKeyLink(); asof = young = null; if (scroll !== false) used = offered = false; paintAsOf(); drawBar(); venueCard(); return prevRoute(scroll); };
  /** #/connect?k=<connection key> (an invite link or QR code, and what the Client installer opens): keep the key in memory for the Connect page, which
   *  uses it once, and take it out of the address bar and history before any other code sees it. Runs before the
   *  route checks (a "?k=" segment isn't a page, and the sign-in redirect would drop it). */
  let KEYLINK = null;
  function takeKeyLink() {
    const m = /^#\/?connect\?(.*)$/s.exec(location.hash); if (!m) return;
    let k = null; try { k = new URLSearchParams(m[1]).get("k"); } catch (e) { }
    try { history.replaceState(history.state, "", location.pathname + location.search + "#/connect"); } catch (e) { location.replace("#/connect"); }
    if (k) KEYLINK = k;
  }
  takeKeyLink();

  // ================================================================ CS.app: cached reads, queued writes
  const rawApp = CS.app;
  const READ_OK = /^(events|sync\/events|events\/[^/?]+\/(notes\?[^#]*|picklists(\/[\w-]+)?|overrides))$/;
  const QUEUE_OK = [/^events\/[^/]+\/notes$/, /^notes\/\d+(\/restore)?$/, /^events\/[^/]+\/picklists\/[\w-]+$/,
    /^events\/[^/]+\/overrides\/[^/]+$/, /^events\/[^/]+\/override-requests\/[^/]+\/(approve|reject)$/];
  // no answer, or the session ended there: neither says anything about the change or the data, so go on with what's here
  const away = e => netErr(e) || e.status === 401;
  const netErr = e => !e.status || e.status === 502 || e.status === 503 || e.status === 504 || !!(e.data && e.data.offline);
  const uidOf = u => u ? String(u.id ?? u.username ?? u.display_name ?? "") : "";
  /** "Sign out" without a connection: this device forgets the account at once (setup.js) and the server hears it when it can be
   *  reached again: before the next question who is signed in, so nobody is signed in again by themselves */
  const BYE = "cs:bye";
  let byeing = null;
  S.bye = () => S.mode !== "browser" || !lsGet(BYE) ? Promise.resolve() : byeing || (byeing = rawApp("POST", "auth/logout", undefined, { timeout: 2500 })
    .then(() => lsPut(BYE, null), e => { if (e.status === 401) lsPut(BYE, null); else if (netErr(e)) markFail(); }).finally(() => { byeing = null; }));
  const modeKnown = S.ready;
  Object.defineProperty(S, "ready", { get: () => modeKnown.then(m => S.bye().then(() => m)) });
  // nobody signed in and no answer: setup.js says "Can't reach the Cyber-Scout server" (#retry). Keep asking, so it turns into the
  // sign-in page by itself
  const cantReach = () => !CS.user && !!document.getElementById("retry"), askWho = CS.refreshSession;
  if (askWho) CS.refreshSession = async () => {
    const s = await askWho();
    if (!CS.session && S.mode === "browser") there(3000).then(() => { if (cantReach()) CS.reauth(); }, () => markFail());
    return s;
  };
  /** who is signed in here, asked now. The token of the session goes with it; somebody else (another tab signed in) = this page starts over */
  async function whoNow() {
    const r = await fetchT("app/v1/session", { cache: "no-store", credentials: "same-origin" }, 10000), s = r.ok && (r.headers.get("content-type") || "").includes("json") ? await r.json() : null;
    if (!s) throw new Error("no answer");
    if (s.user && CS.user && uidOf(s.user) === uidOf(CS.user)) { if (CS.session) CS.session.csrf = s.csrf; } else if (CS.user && !expired()) CS.reauth();
    return s;
  }
  /** opts: headers, timeout (setup.js); quiet: the page says itself that it waits; for a picklist save {steps, base: {version, data}}
   *  (picks.js); kept(): the change is on disk here, whatever happens next */
  CS.app = async function (method, path, body, opts) {
    if (method === "GET") return read(path, () => rawApp(method, path, body, opts));
    const web = S.mode === "browser", can = web && CS.platform && QUEUE_OK.some(r => r.test(path));
    if (can && !CS.user) throw Object.assign(new Error("Sign in first."), { status: 401 });       // (nobody's here: the cookie may be the next person's)
    if (!can) {
      const login = web && /^auth\/(login|key-login)$/.test(path);
      if (web && path === "auth/logout") { lsPut(BYE, "1"); return S.isOffline() ? null : S.bye(); }
      if (login) await S.bye();
      // with the token of the session this page belongs to: when another tab signed somebody else in, the server says no
      const as = () => web && !login && CS.user && CS.session && CS.session.csrf ? Object.assign({}, opts, { headers: Object.assign({ "X-CSRF-Token": CS.session.csrf }, opts && opts.headers) }) : opts;
      const go = () => orGone(rawApp(method, path, body, as()));
      try {
        const tok = CS.session && CS.session.csrf;
        const d = await go().catch(async e => {
          if (!web || login || e.status !== 403 || !CS.user) throw e;
          const me = uidOf(CS.user), s = await whoNow().catch(() => null);
          if (s && s.user && uidOf(s.user) !== me) throw new Error("Someone else is signed in on this device now, so that wasn't done.");
          if (!s || !s.user || s.csrf === tok) throw e;
          return go();
        });
        if (login) lsPut(BYE, null);
        if (S.mode === "client" && d && d.queued) { refresh(); if (!(opts && opts.quiet)) toast(S.queuedMsg(), { kind: "warn" }); }
        return d;
      } catch (e) { if (netErr(e) && !/^auth\//.test(path)) markFail(); throw e; }
    }
    // written down first, then sent: a page closed on a dead link loses nothing (OFF-6)
    const o = opts || {}, live = !S.isOffline() && navigator.onLine !== false; let told = null;
    const answer = live ? new Promise(res => { told = res; }) : null;
    const it = await Q.add(Object.assign({ key: csUuid(), uid: uidOf(CS.user), name: who(CS.user), method, path, body, at: Date.now(), state: "pending", tries: 0, next: 0 },
      o.steps ? { steps: o.steps, base: { version: o.base.version, data: o.base.data } } : {}), told);
    if (o.kept && !Q.loose(it)) o.kept();
    flush();
    // the page waits 2 s for the server's own answer, then it goes on
    const r = live && await Promise.race([answer, sleep(2000).then(() => Q.quit(it.key, told) ? null : answer)]);
    if (!r) { await Q.look(); askSync(); return { queued: true, id: it.seq }; }
    if (r.e) throw r.e;
    return r.d;
  };
  /** does the server answer a small question? (one at a time for everybody who wants to know) */
  let small = null;
  const there = ms => small || (small = fetchT("app/v1/info", { cache: "no-store", credentials: "same-origin" }, ms).then(r => { if (r.status >= 500) throw new Error("no server"); setNet("online"); }).finally(() => { small = null; }));
  /** something only the server can answer: waited for until it is known that the server is gone (over a dead Wi-Fi a request
   *  hangs for half a minute). After 3 s (at once when it was gone before) a small question tells; a slow answer is waited for */
  const orGone = net => S.mode !== "browser" ? net : new Promise((res, rej) => {
    let over = false; const known = NET.state !== "online";
    const t = setTimeout(() => there(known ? 2000 : 3000).catch(() => { if (over) return; markFail(); rej(Object.assign(new Error("The server can't be reached."), { data: { offline: true } })); }), known ? 0 : 3000);
    net.then(res, rej).finally(() => { over = true; clearTimeout(t); });
  });
  async function read(path, go) {
    if (!READ_OK.test(path)) {
      try { return await orGone(go()); } catch (e) { if (netErr(e)) markFail(); throw e; }
    }
    const uid = uidOf(CS.user);
    const hit = await idb("reads", "readonly", s => s.get(path)).catch(() => null);
    const ok = hit && hit.uid === uid ? hit : null;
    const net = go().then(d => { if (S.mode === "browser") markOk(); if (!(RINFO.get(path) || {}).saved || S.mode !== "client" || !S.isOffline()) RINFO.set(path, { at: Date.now(), saved: false });
      idb("reads", "readwrite", s => s.put({ k: path, uid, d, at: Date.now() })).catch(() => { }); return d; });
    if (!ok) return orGone(net).catch(e => { if (netErr(e)) markFail(); throw e; });
    const page = /^events\/[^/?]+\//.test(path);     // the competition list (sidebar) doesn't make a page "as of"
    const asOf = slow => { RINFO.set(path, { at: ok.at, saved: true }); if (page) noteAsOf(ok.at, slow); };
    if (S.isOffline()) { net.catch(() => { }); asOf(); return ok.d; }
    const r = await Promise.race([net.then(d => ({ d }), e => ({ e })), sleep(NET.slow ? 1000 : 2500).then(() => null)]);
    if (!r) { net.catch(() => { }); asOf(true); slowLink(); return ok.d; }
    if (r.e) { if (!away(r.e)) throw r.e; if (netErr(r.e)) markFail(); asOf(); return ok.d; }
    return r.d;
  }

  // ================================================================ outbox (browser mode)
  let TAB = null;
  const Q = csOutbox({ db, uid: () => uidOf(CS.user), ask: whoNow,
    token: uid => uid === uidOf(CS.user) && CS.session && CS.session.csrf || "",
    send: (x, token) => rawApp(x.method, x.path, x.body, { timeout: 25000, headers: { "Idempotency-Key": x.key, "X-CSRF-Token": token } })
      .then(d => d == null && x.method !== "DELETE" ? { status: 0, why: "no answer from Cyber-Scout" } : { status: 200, d },
        e => netErr(e) ? { status: 0, why: "Couldn't reach the server" } : { status: e.status, d: e.data, e, why: CS.writeErr ? CS.writeErr(e) : e.message }),
    /** this tab, also after a reload */
    get tab() { return S.tab; },
    seen, done });
  let obSig = "", obAll = "", obQuiet = false;
  /** the queue as it is now. A change whose page still waits for the answer isn't "waiting", as far as anyone can see */
  function seen(l) {
    OB = l.filter(x => !Q.waiting(x));
    const all = l.map(x => x.key + x.state + (x.rev || "")).join();
    if (all !== obAll && !obQuiet) lsPut("cs:ob", String(Date.now()));        // (other tabs look again: "storage" below)
    obAll = all;
    const sig = JSON.stringify(OB.map(x => [x.key, x.state, x.tries, x.rev, Q.sending(x)]));
    if (sig === obSig) return;
    obSig = sig; obChanged();
  }
  const lookAgain = async () => { obQuiet = true; try { await Q.look(); } finally { obQuiet = false; } };
  let tally = null;
  function done(kind, x, r, told) {
    if (r.status > 0 && r.status < 500) markOk(); else if (!r.status) markFail();
    if (told || kind === "again" || kind === "then" || kind === "wait" || kind === "theirs" || kind === "gone") return;
    if (!tally) { tally = { sent: 0, conflict: 0, failed: 0 }; setTimeout(function say() { if (OB.some(Q.sending)) return setTimeout(say, 300); const t = tally; tally = null; sentToast(t.sent, t.conflict, t.failed); }, 300); }
    tally[kind]++;
    if (kind === "sent") document.dispatchEvent(new CustomEvent("cs:sent", { detail: { path: x.path, method: x.method, data: r.d } }));
  }
  const mineOB = () => OB.filter(x => x.uid === uidOf(CS.user));
  const pendingMine = () => mineOB().filter(x => x.state === "pending");
  const attention = () => mineOB().filter(x => x.state !== "pending");
  /** changes by people who aren't signed in here now: [{name, n}] */
  const others = () => {
    if (S.mode === "client") return (S.status && S.status.outbox_others) || [];
    const by = {}; for (const x of OB) if (x.uid !== uidOf(CS.user)) (by[x.uid] = by[x.uid] || { name: x.name || "someone else", n: 0 }).n++;
    return Object.values(by);
  };
  /** this tab, also after a reload: who holds an outbox entry, whose a step of picks.js is */
  Object.defineProperty(S, "tab", { get() { if (!TAB) try { TAB = sessionStorage.getItem("cs:tab"); if (!TAB) sessionStorage.setItem("cs:tab", TAB = csUuid()); } catch (e) { TAB = TAB || csUuid(); } return TAB; } });
  S.pending = f => (S.mode === "browser" ? pendingMine() : COB).filter(x => !f || f(x));
  /** a waiting note (its `key` from S.pending) gets another text, or null = it goes. false: it was sent just now */
  S.amend = async (key, text) => {
    if (S.mode === "browser") {
      let ok; try { ok = await Q.amend(key, text); } catch (e) { throw Object.assign(new Error(`This ${DEV}'s storage is full, so the change isn't saved.`), { status: 400 }); }
      flush(); return ok;
    }
    try { await ctl("PATCH", "outbox/" + key, { text }); } catch (e) { if (e.status !== 404) throw e; await refresh(); return false; }
    await clientOutbox(S.status, true); return true;
  };
  // client mode: the Client's changes (GET client/v1/outbox: waiting, conflicts, rejected, held for another server).
  // COB = the ones still to be sent here, in the browser outbox's shape, so pages can draw them (S.pending)
  const CL = { items: null, at: 0, sig: "" };
  let COB = [];
  const cAddrs = () => { const st = S.status || {}; return [st.server, st.active_server, ...(st.alt_servers || [])].filter(Boolean); };
  const cHeld = x => !!x.server && !cAddrs().includes(x.server);
  async function clientOutbox(st, force) {
    const held = st ? (st.outbox_held || []).reduce((a, h) => a + (h.n || 0), 0) : 0;
    const n = st ? (st.outbox || 0) + clientAtt(st) + held : 0;
    const sig = JSON.stringify(st ? [st.outbox || 0, held, (st.errors || []).filter(e => e && e.id != null).map(e => `${e.kind}${e.id}`)] : null);
    if (!force && sig === CL.sig && !(n && Date.now() - CL.at > 30000)) return;
    CL.sig = sig; CL.at = Date.now();
    let l = [];
    if (n) { try { const r = await ctl("GET", "outbox"); l = Array.isArray(r) ? r : (r && r.items) || []; } catch (e) { return; } }
    CL.items = l;
    COB = l.filter(x => (x.state === "queued" || x.state === "sending") && !cHeld(x)).map(x => ({ id: x.id, method: x.method,
      path: String(x.path || "").replace(/^\/?app\/v1\//, "").split("?")[0], body: x.body, at: (x.created || Date.now() / 1000) * 1000, state: "pending",
      key: "then" in x ? String(x.id) : null, then: x.then }));                // (an older Client can't change what waits)
    paint();
    document.dispatchEvent(new CustomEvent("cs:outbox"));
  }
  /** every change on this device / computer that isn't accepted yet, one shape for both modes (sheet + Settings) */
  function changeList() {
    if (S.mode !== "client") return mineOB().map(x => Object.assign({}, x, { ref: "b" + x.seq }, Q.sending(x) ? { state: "sending" } : null));
    return (CL.items || []).filter(x => x.state !== "sent").map(x => { const r = x.response;
      return { ref: "c" + x.id, id: x.id, method: x.method, path: String(x.path || "").replace(/^\/?app\/v1\//, ""), body: x.body,
        then: x.then, at: (x.created || Date.now() / 1000) * 1000, state: x.state === "queued" ? "pending" : x.state, tries: x.attempts || 0, error: x.error,
        current: (r && r.detail && typeof r.detail === "object" && r.detail.current) || null, server: x.server, held: cHeld(x) }; });
  }
  function obChanged() { paint(); document.dispatchEvent(new CustomEvent("cs:outbox")); }
  const askSync = () => { if (SW_OK) navigator.serviceWorker.ready.then(r => r.sync && r.sync.register("cs-outbox")).catch(() => { }); };
  let flushT = 0;
  /** send what waits, unless it is known that nobody answers (the probe comes back here). hurry === true: also what is waiting for its next try */
  async function flush(hurry) {
    clearTimeout(flushT);
    if (S.mode !== "browser" || !CS.user || expired() || NET.state !== "online" || navigator.onLine === false) return;
    await Q.pump(hurry === true);
    const t = Q.due(); if (t) { clearTimeout(flushT); flushT = setTimeout(flush, Math.max(1500, t - Date.now())); }
  }
  /** one toast for a flush: "3 changes sent · 1 needs your choice" */
  function sentToast(sent, conflicts, failed) {
    if (!sent && !conflicts && !failed) return;
    const n = (k, w) => sent ? `${k} need${k === 1 ? "s" : ""}` : `${k === 1 ? "A change" : `${k} changes`} need${k === 1 ? "s" : ""}`;
    const parts = [sent ? `${plural(sent, "change")} sent` : "", conflicts ? `${n(conflicts)} your choice: someone else saved the picklist meanwhile` : "",
      failed ? `${failed === 1 && !sent ? "A change" : failed} couldn't be sent (what you wrote is kept)` : ""].filter(Boolean);
    const att = conflicts || failed;
    toast(parts.join(" · ") + ".", att ? { kind: conflicts ? "warn" : "bad", action: "Review", fn: openSheetFromToast } : { kind: "good" });
  }
  async function obAct(seq, act) {
    const it = OB.find(x => x.seq === seq); if (!it) return;
    if (act === "discard") {
      if (it.body && it.body.text && !confirm("Discard this change? What you wrote is deleted from this device.")) return;
      return void await Q.edit(seq, () => null);
    }
    const cur = it.current, base = cur && { version: cur.version, data: cur.data };
    // whose order (or weights) stays; the marks made here go on top of their list either way
    if (cur && it.steps) { const steps = plPick(cur, it.steps, act === "mine" ? plNorm(it.body.data) : null); await Q.edit(seq, () => steps.length ? { steps, base, body: plRedo(base, steps) } : null); }
    else if (cur && act === "theirs") {
      const m = /^events\/([^/]+)\/picklists\//.exec(it.path), ev = m && decodeURIComponent(m[1]);
      if (ev && CS.picklist) CS.picklist.adopt(ev, cur);
      await Q.edit(seq, () => null);
      toast(`Using the picklist ${who(cur.updated_by)} saved.`);
      if (ev && new RegExp(`^#/${ev}/(selection/)?picklist`).test(location.hash)) route(false);
      return;
    }
    // "mine" for a save without steps (from an older page) replaces their list: the card said what that removes
    else await Q.edit(seq, y => ({ body: cur && act === "mine" ? Object.assign({}, y.body, { base_version: cur.version }) : y.body }));
    flush(true);
  }
  /** what a queued request is, in words */
  function obLabel(it) {
    const p = String(it.path || "").replace(/^\/?app\/v1\//, "").split("?")[0], b = it.body || {}, m = p.match(/^events\/([^/]+)\/(.+)$/), sub = m ? m[2] : p;
    const team = t => t ? `team ${num(t)}` : "", match = k => k ? shortKey(k) : "";
    if (/^notes$/.test(sub) && it.method === "POST") return it.then && it.then.text == null ? { t: "Delete a note", x: b.text } : { t: `Note${b.team || b.match ? " on " + [team(b.team), match(b.match)].filter(Boolean).join(", ") : ""}`, x: (it.then || b).text };
    if (/^notes\/\d+$/.test(p)) return it.method === "PATCH" ? { t: "Note edit", x: b.text } : { t: "Delete a note" };
    if (/^notes\/\d+\/restore$/.test(p)) return { t: "Restore a note" };
    if (/^picklists\//.test(sub)) return { t: "Picklist", x: b.data ? [plural((b.data.stars || []).length, "star"), `${(b.data.dnp || []).length} do-not-pick`, (b.data.taken || []).length ? `${b.data.taken.length} taken` : "", Object.keys(b.data.tiers || {}).length ? `${plural(Object.keys(b.data.tiers).length, "first or second pick")}` : ""].filter(Boolean).join(", ") : "" };
    if (/^overrides\//.test(sub)) {      // (only what it changes: the entry names every robot it knows of)
      const x = ["red", "blue"].map(a => { const l = Object.entries(b[a] || {}).filter(([i, t]) => ((b.base && b.base[a]) || {})[i] !== t); return l.length ? `${a}: ` + l.map(([i, t]) => `robot #${i} → ${num(t)}`).join(", ") : ""; }).filter(Boolean).join("; ");
      return { t: `${x ? "Robot correction" : "Clear robot corrections"} · ${match(decodeURIComponent(sub.split("/")[1]))}`, x };
    }
    if (/^override-requests\//.test(sub)) return { t: /approve$/.test(sub) ? "Approve a robot correction" : "Reject a robot correction" };
    return { t: `${it.method} ${p}` };
  }

  // ================================================================ the copy of a competition on this device (browser mode)
  // tier "core": what the pages of a competition need (Dashboard, Teams, spec sheets, Schedule, Rankings, Defense), about 1 MB
  // to download, kept by itself. "all": match replays, plans and earlier times too. Never the ball tracks (*.fuel.json: more
  // than half of everything, only drawn over the overhead video) and never videos.
  const MORE_RE = /^(?:(?:m|mp|dash|scout)\/|defense_clips\.json$)/;
  const inTier = (p, ev, tier) => okPath(p) && !/\.fuel\.json$/.test(p) && (tier === "all" || !p.startsWith(`api/${ev}/`) || !MORE_RE.test(p.slice(ev.length + 5)));
  const WIRE = 5;                             // the files are about 5 times smaller on the wire than in the manifest (measured: 5.2-6)
  const about = b => b == null ? "" : `about ${b / WIRE < 1048576 ? "1 MB" : `${Math.round(b / WIRE / 1048576)} MB`}`;
  const absUrl = p => new URL(p, document.baseURI).href;
  const okPath = p => typeof p === "string" && /^api\/[\w\-./]+$/.test(p) && !p.includes("..");
  const ctype = p => /\.json$/.test(p) ? "application/json" : /\.jpe?g$/.test(p) ? "image/jpeg" : /\.png$/.test(p) ? "image/png" : /\.mp4$/.test(p) ? "video/mp4" : "application/octet-stream";
  async function sha256hex(buf) { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map(x => x.toString(16).padStart(2, "0")).join(""); }
  function httpErr(r, d) { const e = new Error(errText(d, r.status)); e.status = r.status; return e; }
  async function getJSON(url, signal) {
    const r = await fetchT(url, { credentials: "same-origin", cache: "no-store", signal }, 30000);
    let d = null; try { d = await r.json(); } catch (e) { }
    if (!r.ok) throw httpErr(r, d);
    return d;
  }
  /** gzip (magic 1f 8b) -> DecompressionStream; a plain tar passes through */
  async function unpackStream(body) {
    const rd = body.getReader(), first = await rd.read(), head = first.value || new Uint8Array(0);
    const s = new ReadableStream({
      start(c) { if (head.length) c.enqueue(head); if (first.done) c.close(); },
      async pull(c) { const { done, value } = await rd.read(); if (done) c.close(); else c.enqueue(value); },
      cancel(x) { return rd.cancel(x); },
    });
    if (head[0] === 0x1f && head[1] === 0x8b) {
      if (!window.DecompressionStream) throw new Error("this browser can't unpack the download (no DecompressionStream): update it");
      return s.pipeThrough(new DecompressionStream("gzip"));
    }
    return s;
  }
  /** a small tar reader: ustar / GNU long names (L) / pax (x) headers, regular files only */
  async function* untar(stream) {
    const rd = stream.getReader(), q = []; let len = 0, eof = false;
    const fill = async n => { while (len < n && !eof) { const { done, value } = await rd.read(); if (done) eof = true; else if (value.length) { q.push(value); len += value.length; } } return len >= n; };
    const take = n => {
      const out = new Uint8Array(n); let o = 0;
      while (o < n) { const c = q[0], k = Math.min(c.length, n - o); out.set(c.subarray(0, k), o); o += k; if (k === c.length) q.shift(); else q[0] = c.subarray(k); }
      len -= n; return out;
    };
    const td = new TextDecoder();
    const str = (b, o, n) => { const s = b.subarray(o, o + n), z = s.indexOf(0); return td.decode(z < 0 ? s : s.subarray(0, z)); };
    const oct = (b, o, n) => {
      if (b[o] & 0x80) { let v = 0; for (let i = o + 1; i < o + n; i++) v = v * 256 + b[i]; return v; }      // GNU base-256
      return parseInt(str(b, o, n).trim() || "0", 8) || 0;
    };
    let longName = null, pax = null;
    while (true) {
      if (!await fill(512)) return;
      const h = take(512);
      // end of the archive: read the padding that follows, so the download ends normally (not "net::ERR_ABORTED")
      if (h.every(x => x === 0)) { try { while (!(await rd.read()).done); } catch (e) { } return; }
      const size = oct(h, 124, 12), type = h[156], pad = Math.ceil(size / 512) * 512;
      if (!await fill(pad)) throw new Error("the download was cut short");
      const body = take(pad).slice(0, size);
      if (type === 76) { longName = str(body, 0, size); continue; }                                 // 'L'
      if (type === 120) { pax = {}; for (const ln of td.decode(body).split("\n")) { const m = ln.match(/^\d+ ([^=]+)=(.*)$/); if (m) pax[m[1]] = m[2]; } continue; }   // 'x'
      if (type === 103) continue;                                                                     // 'g'
      const magic = str(h, 257, 5), prefix = magic === "ustar" ? str(h, 345, 155) : "";
      const name = (pax && pax.path) || longName || (prefix ? prefix + "/" : "") + str(h, 0, 100);
      longName = null; pax = null;
      if (type === 48 || type === 0 || type === 55) yield { name: name.replace(/^\.?\//, ""), body };     // '0', NUL, '7'
    }
  }
  async function fetchBundle(ev, files, cache, have, signal) {
    const want = new Map(files.map(f => [f.path, f]));
    const r = await fetchT("app/v1/sync/bundle", { method: "POST", credentials: "same-origin", cache: "no-store", signal,
      headers: { "Content-Type": "application/json", "X-CSRF-Token": CS.csrf ? CS.csrf() : "" }, body: JSON.stringify({ ev, paths: files.map(f => f.path) }) }, 180000);
    if (!r.ok) { let d = null; try { d = await r.json(); } catch (e) { } throw httpErr(r, d); }
    for await (const ent of untar(await unpackStream(r.body))) {
      const f = want.get(ent.name); if (!f) continue;
      if (f.sha256 && await sha256hex(ent.body) !== String(f.sha256).toLowerCase()) throw new Error(`${ent.name} arrived damaged (checksum)`);
      await cache.put(absUrl(ent.name), new Response(ent.body, { headers: { "content-type": ctype(ent.name), "x-cs-at": String(Date.now()) } }));
      have[ent.name] = { sha: f.sha256 || null, size: ent.body.length };
      if (JOB) { JOB.done += f.size || ent.body.length; paintSoon(); }
      want.delete(ent.name);
    }
    if (want.size) throw new Error(`the download was missing ${plural(want.size, "file")}`);
  }
  function chunks(files) {
    const out = []; let cur = [], sz = 0;
    for (const f of files) {
      if (cur.length && (sz + (f.size || 0) > CHUNK || cur.length >= 400)) { out.push(cur); cur = []; sz = 0; }
      cur.push(f); sz += f.size || 0;
    }
    if (cur.length) out.push(cur);
    return out;
  }
  async function saveEvent(ev, tier, quiet) {
    if (!CACHE_OK) throw new Error("a browser only keeps pages on an https address");
    if (JOB && JOB.quiet && !quiet) { JOB.ac.abort(); for (let i = 0; JOB && i < 100; i++) await sleep(50); }      // asked for: the background one gives way
    if (JOB) throw new Error("already saving " + evName(JOB.ev));
    const ac = new AbortController();
    JOB = { ev, done: 0, total: 0, quiet: !!quiet, ac }; paint();
    try {
      const meta = SAVED[ev], files = (await kvGet("files:" + ev)) || {};      // also what an interrupted save already got
      // (a copy made before there were tiers, or the first full one: list everything once; what's here already isn't fetched again)
      const since = meta && meta.tier === tier && meta.cursor && await caches.has(EVP + ev) ? meta.cursor : null;
      const man = await getJSON(`app/v1/sync/manifest?ev=${enc(ev)}${since ? "&since=" + enc(since) : ""}`, ac.signal);
      const cache = await caches.open(EVP + ev), list = (man.files || []).filter(f => inTier(f.path, ev, tier));
      const have = man.full || !since ? {} : files;    // (a full listing starts over, keeping files whose sha256 still matches)
      if (man.full || !since) {           // a full listing: anything not in it is gone
        const keep = new Set(list.map(f => absUrl(f.path)));
        for (const k of await cache.keys()) if (!keep.has(k.url)) await cache.delete(k);
      }
      for (const p of man.deleted || []) { if (okPath(p)) await cache.delete(absUrl(p)); delete have[p]; }
      const need = [];
      for (const f of list) {
        const o = files[f.path];
        if (o && f.sha256 && o.sha === f.sha256 && await cache.match(absUrl(f.path))) { have[f.path] = o; continue; }
        need.push(f);
      }
      JOB.total = need.reduce((a, f) => a + (f.size || 0), 0); paint();
      for (const part of chunks(need)) {
        for (let attempt = 0; ; attempt++) {
          const left = part.filter(f => !have[f.path] || have[f.path].sha !== (f.sha256 || null));
          if (!left.length) break;
          try { await fetchBundle(ev, left, cache, have, ac.signal); break; }
          catch (e) {
            if (ac.signal.aborted) throw new Error("cancelled");
            if (attempt >= 3 || (e.status && e.status < 500 && e.status !== 408 && e.status !== 429)) throw e;
            await sleep([2000, 5000, 12000][attempt] * (0.8 + Math.random() * 0.4));
          }
        }
        await kvSet("files:" + ev, have);
      }
      const all = Object.values(have);
      SAVED[ev] = { ev, tier, name: evName(ev), cursor: man.cursor || null, bytes: all.reduce((a, f) => a + (f.size || 0), 0), count: all.length, at: Date.now() };
      await kvSet("files:" + ev, have); await kvSet("saved", SAVED);
      NET.lastSync = Date.now(); markOk(true);
      if (!quiet) {
        setTimeout(keepLists, 500, ev);
        toast(`${evName(ev)} is saved on this ${DEV}. You can lose Wi-Fi now.`, { kind: "good" });
        if (navigator.storage && navigator.storage.persist) navigator.storage.persisted().then(p => p || navigator.storage.persist()).then(() => storageLine(true)).catch(() => { });
      }
      return need.length;
    } finally { JOB = null; paint(); storageLine(true); }
  }
  async function removeSaved(ev) {
    if (JOB && JOB.ev === ev) JOB.ac.abort();
    if (CACHE_OK) await caches.delete(EVP + ev);
    delete SAVED[ev]; await kvSet("files:" + ev, undefined); await kvSet("saved", SAVED);
    lsPut("cs:nocopy", JSON.stringify([...noCopy().filter(x => x !== ev), ev].slice(-20)));       // (removed by hand: not kept again by itself)
    paint(); storageLine(true); toast(`Removed the offline copy of ${evName(ev)}.`);
  }
  const noCopy = () => { try { const l = JSON.parse(lsGet("cs:nocopy") || "[]"); return Array.isArray(l) ? l : []; } catch (e) { return []; } };
  const canKeep = () => S.mode === "browser" && CACHE_OK && !JOB && NET.state === "online" && !NET.slow && !!CS.user && !expired() && !document.hidden;
  /** the team's picklist and notes of a kept competition too (picks.js and notes.js keep what they load): someone may open those
   *  pages for the first time without a connection */
  const keepLists = ev => Promise.all([CS.picks, CS.notesAll].map(f => f && Promise.resolve(f(ev)).catch(() => { })));
  let refreshing = false;
  async function refreshSaved() {          // keep saved events current: only what changed since the last cursor
    if (!canKeep() || refreshing) return;
    refreshing = true;
    // (one kept by itself is only kept current while it's the one being looked at)
    try { for (const r of Object.values(SAVED)) if (Date.now() - (r.at || 0) > 5 * 60000 && ((r.tier || "all") === "all" || r.ev === curEv())) { try { await saveEvent(r.ev, r.tier || "all", true); await keepLists(r.ev); } catch (e) { console.warn("offline copy refresh:", r.ev, e.message); } } }
    finally { refreshing = false; }
  }
  /** the main pages of the competition on screen are kept without asking (OFF-5), unless this device saves data, or someone
   *  removed that copy. At most three competitions are kept this way. */
  let coreTry = 0;
  async function keepCore() {
    const ev = curEv();
    if (!ev || !SAVED_READY || SAVED[ev] || !canKeep() || refreshing || noCopy().includes(ev) || Date.now() - coreTry < 60000 || (navigator.connection || {}).saveData) return;
    coreTry = Date.now();
    try {
      await saveEvent(ev, "core", true); await keepLists(ev);
      const cores = Object.values(SAVED).filter(r => r.tier === "core" && r.ev !== ev).sort((a, b) => b.at - a.at).slice(2);
      for (const r of cores) { await caches.delete(EVP + r.ev); delete SAVED[r.ev]; await kvSet("files:" + r.ev, undefined); }
      if (cores.length) await kvSet("saved", SAVED);
    } catch (e) { console.warn("offline copy:", ev, e.message); }
  }
  const MAN = {};       // what a full copy would be, per event (sheet and card: "about 6 MB")
  function estimate(ev) {
    const m = MAN[ev]; if (m && (m.p || Date.now() - m.at < 300000)) return m;
    const e = MAN[ev] = { at: Date.now(), p: getJSON(`app/v1/sync/manifest?ev=${enc(ev)}`).then(d => {
      const l = (d.files || []).filter(f => inTier(f.path, ev, "all")), own = l.filter(f => f.path.startsWith(`api/${ev}/`));
      Object.assign(e, { bytes: l.reduce((a, f) => a + (f.size || 0), 0), count: l.length, own: own.length, p: null }); paint();
    }, err => { Object.assign(e, { err: err.status === 404 ? "This server can't make offline copies yet." : null, p: null }); paint(); }) };
    return e;
  }

  // ================================================================ client mode
  async function ctl(method, path, body, ms) {
    let r;
    try {
      r = await fetchT("client/v1/" + path, { method, credentials: "same-origin", cache: "no-store",
        headers: body !== undefined ? { "Content-Type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined }, ms || 15000);
    } catch (e) { throw new Error(e.name === "AbortError" ? "the Cyber-Scout Client didn't answer in time" : "the Cyber-Scout Client isn't answering"); }
    let d = null; try { d = await r.json(); } catch (e) { }
    if (!r.ok) { const e = new Error(errText(d, r.status)); e.status = r.status; e.data = d; throw e; }
    return d;
  }
  S.ctl = ctl;
  S.clientLogin = async (username, password) => { await ctl("POST", "login", { username, password }, 30000); await refresh(); };
  S.clientLogout = async () => { await ctl("POST", "logout", {}); S.forget(); forgetPages(); await refresh(); };
  let pollT = 0, lastErrs = "", GONE = false, KEYFLOW = false;      // GONE: the Client was stopped / uninstalled from this page
  async function refresh() {
    if (S.mode !== "client" || GONE) return S.status;
    const st = await clientStatus(6000), prev = S.status;
    if (st || !prev || Date.now() - (S.statusAt || 0) > 20000) { S.status = st; if (st) S.statusAt = Date.now(); }
    clientNews(prev, S.status);
    paint(); pollSoon(); clientOutbox(S.status);
    return S.status;
  }
  S.refresh = refresh;
  function pollSoon() {
    clearTimeout(pollT); if (GONE) return;
    const st = S.status, watching = (sheet && sheet.open) || /^#\/(settings|connect|login)/.test(location.hash);
    pollT = setTimeout(refresh, document.hidden ? 60000 : !st || st.connecting || (st.syncing && watching) ? 2500 : st.syncing || watching ? 5000 : 15000);
  }
  let outboxSince = 0, outboxOff = false;     // when the Client's outbox last went from empty to waiting; offline since?
  function clientNews(a, b) {
    if (!a && !b) return;
    if (a && !b) { toast("The Cyber-Scout Client on this computer stopped answering. Start it again: your data and changes stay on this computer.", { kind: "bad", ms: 15000 }); return; }
    if (!a || !b) return;
    const was = a.server && a.signed_in && a.server === b.server;      // not the first connect / sign-in
    const writes = !!(CS.user && CS.user.role && CS.user.role !== "viewer");
    if (was && a.online && !b.online) toast(`Offline. Working from this computer's copy${writes ? "; changes wait here until the server is back" : ""}.`, { kind: "warn" });
    else if (was && !a.online && b.online) toast("Back online.", { kind: "good" });
    // (not while the Connect page uses a connection key: it changes the server and signs in itself, then re-routes)
    // (a session that ended by itself leaves local_user: the pages stay, with one bar to sign in again)
    if (a.signed_in && !b.signed_in && !KEYFLOW) { if (!b.local_user) toast("Signed out of the server.", { kind: "warn" }); if (CS.user && CS.reauth) CS.reauth(); }
    if (was && !a.last_sync && b.last_sync && !document.querySelector("#csvenue .vcard")) { const l = evGot(b), late = evLate(b); toast(l.length ? `${l.length === 1 ? evLabelOf(l[0]) : `Your team's data (${plural(l.length, "competition")})`} is on this computer now. You can lose Wi-Fi.${late ? " " + late : ""}` : `Connected. ${late || "The competition is copied here once the server has built it."}`, { kind: "good", ms: late ? 9000 : undefined }); }
    if ((!a.server !== !b.server || (!a.signed_in && b.signed_in && (!CS.user || expired()))) && !KEYFLOW) { if (CS.reauth) CS.reauth(); }
    if (!a.outbox && b.outbox) { outboxSince = Date.now(); outboxOff = false; }
    if ((a.outbox && !a.online) || (b.outbox && !b.online)) outboxOff = true;
    const key = e => `${e.kind}:${e.id || ""}:${e.time || ""}:${e.message || ""}`;
    const errs = JSON.stringify((b.errors || []).map(key));
    let fresh = [];
    if (errs !== lastErrs) {
      const old = new Set((a.errors || []).map(key));
      fresh = (b.errors || []).filter(e => e && (e.kind === "conflict" || e.kind === "failed") && !old.has(key(e)));
      lastErrs = errs;
    }
    // one toast: "3 changes sent · 1 needs your choice" (a change that conflicted wasn't sent, CLIENT-8). A change the
    // page sent online and got its answer for within the 20 s wait isn't news.
    const left = a.server === b.server && a.outbox > 0 && b.outbox < a.outbox ? a.outbox - b.outbox : 0;
    const sent = left && (outboxOff || Date.now() - outboxSince > 25000) ? Math.max(0, left - fresh.length) : 0;
    if (!b.outbox) outboxOff = false;
    const nc = fresh.filter(e => e.kind === "conflict").length;
    sentToast(sent, nc, fresh.length - nc);
  }
  const evLabelOf = e => e.name || evName(e.key);
  /** the Client's competitions with something to show; the server may not have built one yet, and then nothing of it is here */
  const evNone = e => (e.own ?? e.files) === 0, evGot = st => (st.events || []).filter(e => !evNone(e));
  const evLate = st => { const l = (st.events || []).filter(evNone); return l.length ? `${l.length === 1 ? evLabelOf(l[0]) : plural(l.length, "competition")} ${l.length === 1 ? "is" : "are"} copied here once the server has built ${l.length === 1 ? "it" : "them"}.` : ""; };
  function startClient() {
    lastErrs = JSON.stringify(((S.status && S.status.errors) || []).map(e => `${e.kind}:${e.id || ""}:${e.time || ""}:${e.message || ""}`));
    mountChrome();
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
    pollSoon(); setInterval(paint, 30000);
  }

  // ================================================================ browser mode start
  async function startBrowser() {
    let coreT = 0;
    mountChrome();
    if (navigator.onLine === false) setNet("offline", false);
    addEventListener("online", () => { probeN = 0; probe(); flush(); });
    addEventListener("offline", () => setNet("offline"));
    addEventListener("pagehide", () => { if (Q.due() || OB.length) askSync(); });      // closed too soon: the service worker sends the rest
    addEventListener("storage", e => {
      if (e.key === "cs:ob") lookAgain();
      // another tab signed out, or somebody else in: this page isn't theirs
      else if (e.key === "cs:sync:user" && CS.user && !expired()) { let u = null; try { u = JSON.parse(e.newValue || "null"); } catch (x) { } if (uidOf(u) !== uidOf(CS.user)) CS.reauth(); }
    });
    addEventListener("beforeunload", e => { if (OB.some(Q.loose)) e.preventDefault(); });       // (only this page has them)
    addEventListener("focus", () => { if (NET.state !== "online") probeSoon(0); else flush(); });
    if (SW_OK) navigator.serviceWorker.addEventListener("message", e => {
      const m = e.data || {};
      if (m.type === "cs-net") m.ok ? markOk() : markFail();
      else if (m.type === "cs-data") newer();
      else if (m.type === "cs-release" && /^\w+$/.test(m.v) && m.v !== VER) navigator.serviceWorker.register("sw.js?v=" + m.v, { scope: "./" }).catch(() => { });      // it fetches the new release; the next page opens with it
      else if (m.type === "cs-outbox") lookAgain().then(() => {           // it sent some while the page was away
        for (const x of m.done || []) document.dispatchEvent(new CustomEvent("cs:sent", { detail: x }));
        sentToast((m.done || []).length, m.conflicts || 0, m.failed || 0);
      });
    });
    document.addEventListener("visibilitychange", () => { if (document.hidden) return; if (NET.state !== "online") probeSoon(0); else { flush(); refreshSaved(); } });
    setInterval(() => { paint(); refreshSaved(); }, 60000);
    await lookAgain(); SAVED = (await kvGet("saved")) || {};
    SAVED_READY = true; paint(); setTimeout(() => { flush(); refreshSaved(); }, 4000);
    const coreSoon = () => { clearTimeout(coreT); coreT = setTimeout(keepCore, 6000); };      // (the page itself loads first)
    addEventListener("cs:route", coreSoon); coreSoon();       // the first page may have come before this listener
    if (SW_OK) {
      const warm = () => {
        const c = navigator.serviceWorker.controller; if (!c) return;
        const urls = performance.getEntriesByType("resource").map(e => e.name).filter(u => /\/fonts\/[\w.-]+\.woff2?$|\/field\.jpg$|\/api\/[\w./-]+\.json$/.test(u));      // (its data too: the first page someone opens must open again offline)
        if (urls.length) c.postMessage({ type: "warm", urls });
      };
      navigator.serviceWorker.addEventListener("controllerchange", warm);
      const reg = () => navigator.serviceWorker.register("sw.js?v=" + enc(VER), { scope: "./" }).then(warm).catch(e => console.warn("service worker:", e.message));
      if (document.readyState === "complete") setTimeout(reg, 1500); else addEventListener("load", () => setTimeout(reg, 1500), { once: true });
    }
  }

  // ================================================================ UI: pill, toasts, sheet
  // byte-based when the Client reports bytes (a file count stalls on one big file over a slow link, CLIENT-20)
  const syncPct = p => !p ? null : p.total_bytes ? Math.min(99, Math.floor(p.done_bytes / p.total_bytes * 100)) : p.total ? Math.min(99, Math.floor(p.done / p.total * 100)) : null;
  // the address the Client uses right now, when it isn't the configured one (CLIENT-15)
  const altInUse = st => st && st.active_server && st.server && st.active_server !== st.server ? st.active_server : null;
  /** " · data from 7:51 PM (3 h old)": how old what's on the page is, where nobody can miss it (OFF-7) */
  const dataAt = () => asof || (NET.state !== "online" ? young : null);
  const age = ms => ms ? ` · data from ${clock(ms)}${Date.now() - ms > 60000 ? ` (${oldTxt(ms)})` : ""}` : "";
  function pillState() {
    const signedOut = CS.platform && !CS.user && !(CS.session && CS.session.setup_required);
    if (S.mode === "client") {
      const st = S.status;
      // the page is still open but the local Client process is gone (its window was closed): the data is all on this
      // computer, the user only needs to start the Client again (CLIENT-7)
      if (!st) return { k: "down", t: "Client not running", s: "Client stopped", d: "The Cyber-Scout Client on this computer isn't answering. Start it again: your data and changes stay on this computer." };
      const n = st.outbox || 0, w = n ? ` · ${plural(n, "change")} waiting` : "", alt = altInUse(st);
      if (!st.server) return { k: "signedout", t: "Not connected", s: "Not connected", d: "Pick your team's server to start." };
      if (st.connecting) return { k: "sync", t: "Connecting…", s: "Connecting", d: `Connecting to ${S.host(st.server)}.` };
      if (st.syncing) { const p = st.progress || {}, pc = syncPct(st.progress), what = p.phase === "media" ? "videos" : "data";
        return { k: "sync", t: pc != null ? `Syncing ${pc}%` : "Syncing…", s: pc != null ? `Syncing ${pc}%` : "Syncing", pc,
          d: `Downloading ${what}${p.total_bytes ? ` · ${fmtB(p.done_bytes || 0)} of ${fmtB(p.total_bytes)}` : ""}${p.ev ? ` · ${evName(p.ev)}` : ""} from ${S.host(st.active_server || st.server)}.` }; }
      if (expired()) return { k: "signedout", t: "Signed out" + w, s: "Signed out", att: clientAtt(st), d: `${S.host(st.server)} signed this computer out. Pages show its own copy${st.last_sync ? ` from ${clock(st.last_sync * 1000)}` : ""}.` };
      if (!st.online) return { k: "offline", t: "Offline" + age(asof || st.last_sync * 1000) + w, s: n ? `Offline · ${n}` : "Offline", att: clientAtt(st),
        d: `Can't reach ${S.host(st.server)}${st.offline_reason ? ` (${st.offline_reason})` : ""}. Pages show this computer's copy${st.last_sync ? ` from ${clock(st.last_sync * 1000)}` : ""}.` };
      if (!st.signed_in) return { k: "signedout", t: "Signed out", s: "Signed out", d: `Sign in to sync with ${S.host(st.server)}.` };
      return { k: "online", t: `Online · ${n ? plural(n, "change") + " waiting" : st.last_sync ? "synced " + agoTxt(st.last_sync * 1000) : "not synced yet"}`, s: "Online", att: clientAtt(st),
        d: alt ? `Connected to ${S.host(alt)}, another address of this server: ${S.host(st.server)} isn't answering.` : `Connected to ${S.host(st.server)}.` };
    }
    const n = pendingMine().length, att = attention().length, w = n ? ` · ${plural(n, "change")} waiting` : "";
    if (JOB && !JOB.quiet) { const pc = JOB.total ? Math.min(99, Math.floor(JOB.done / JOB.total * 100)) : 0; return { k: "sync", t: `Syncing ${pc}%`, s: `Syncing ${pc}%`, d: `Saving ${evName(JOB.ev)} for offline.`, pc }; }
    if (NET.state === "offline") return { k: "offline", t: "Offline" + age(dataAt()) + w, s: n ? `Offline · ${n}` : "Offline", d: "This device has no connection. Pages show saved data.", att };
    if (NET.state === "unreachable") return { k: "down", t: (narrow.matches && dataAt() ? "No server" : "Server unreachable") + age(dataAt()) + w, s: n ? `Unreachable · ${n}` : "Unreachable", d: "The Cyber-Scout server isn't answering. Pages show saved data.", att };
    if (signedOut) return { k: "signedout", t: "Signed out", s: "Signed out", d: "Sign in to see your team's data." };
    if (expired()) return { k: "signedout", t: "Signed out" + w, s: "Signed out", d: `The server signed this ${DEV} out. Pages show the copy kept here.`, att };
    if (OB.some(Q.sending)) return { k: "sync", t: `Sending ${plural(n, "change")}…`, s: `Sending ${n}`, d: "Sending what you changed while offline.", att };
    if (NET.slow && asof) return { k: "slow", t: "Slow connection" + age(asof) + w, s: "Slow", d: "The server answers slowly, so this page shows the copy kept here. It's replaced when the answer comes.", att };
    if (n) return { k: "online", t: `Online · ${plural(n, "change")} waiting`, s: "Online", d: "Changes made offline are sent in a moment (or use Send now).", att };
    const last = Math.max(NET.lastFresh, NET.lastSync);
    return { k: "online", t: `Online${last ? " · synced " + agoTxt(last) : ""}`, s: "Online", d: `Connected to ${location.host}.`, att };
  }
  S.clientDown = () => S.mode === "client" && !S.status;
  const clientAtt = st => (st.errors || []).filter(e => e && (e.kind === "conflict" || e.kind === "failed")).length;
  // a glyph per state, so the state isn't carried by colour alone (phones show only the pill's icon; CLIENT-22). Hidden
  // until style.css shows it (#tbconn on phones).
  const PILL_ICO = {
    online: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    offline: '<path d="M7 18h10a4 4 0 0 0 .5-8 6 6 0 0 0-11.3-1.5A4.5 4.5 0 0 0 7 18z"/><path d="M4 4l16 16"/>',
    down: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.2v.1"/>',
    sync: '<path d="M19.5 12a7.5 7.5 0 0 1-13.2 4.9M4.5 12a7.5 7.5 0 0 1 13.2-4.9"/><path d="M18 3.5v3.8h-3.8M6 20.5v-3.8h3.8"/>',
    slow: '<path d="M12 7v5l3 2"/><circle cx="12" cy="12" r="8"/>',
    signedout: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-4 3.5-6 7-6s6.2 2 7 6"/>',
  };
  const pillIco = k => `<span class="conn-ico" hidden><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PILL_ICO[k] || PILL_ICO.down}</svg></span>`;
  const pillHTML = st => `<i class="conn-dot" aria-hidden="true"></i>${pillIco(st.k)}<span class="conn-t">${esc(st.t)}</span><span class="conn-s">${esc(st.s)}</span>${st.att ? `<b class="conn-att" title="${plural(st.att, "change")} need${st.att === 1 ? "s" : ""} attention">${st.att}</b>` : ""}`;
  function mountChrome() {
    const sb = document.getElementById("sidebar");
    if (sb && !document.getElementById("sbconn")) {
      const f = document.createElement("div"); f.className = "sb-foot";
      f.innerHTML = `<button type="button" class="conn-pill" id="sbconn" aria-haspopup="dialog" aria-expanded="false"></button>`;
      sb.appendChild(f);
    }
    const ub = document.getElementById("userbox");
    if (ub && !document.getElementById("tbconn")) {
      const b = document.createElement("button"); b.type = "button"; b.className = "conn-pill"; b.id = "tbconn";
      b.setAttribute("aria-haspopup", "dialog"); b.setAttribute("aria-expanded", "false");
      ub.parentNode.insertBefore(b, ub);
    }
    for (const id of ["sbconn", "tbconn"]) { const b = document.getElementById(id); if (b) b.onclick = () => openSheet(b); }
    if (!document.getElementById("connlive")) {
      const l = document.createElement("div"); l.id = "connlive"; l.className = "vh"; l.setAttribute("role", "status"); l.setAttribute("aria-live", "polite");
      document.body.appendChild(l);
    }
    paint();
  }
  let lastKey = "", paintQ = 0;
  function paintSoon() { if (!paintQ) paintQ = requestAnimationFrame(() => { paintQ = 0; paint(); }); }
  function paint() {
    const st = pillState(), html = pillHTML(st);
    document.documentElement.setAttribute("data-net", S.isOffline() ? "off" : "on");
    for (const id of ["sbconn", "tbconn"]) {
      const b = document.getElementById(id); if (!b) continue;
      if (b.__h !== html) { b.innerHTML = html; b.__h = html; }
      b.dataset.st = st.k;
      b.setAttribute("aria-label", `Connection: ${st.t}. ${st.d} Open connection details.`);
      b.title = st.d;
    }
    if (st.k !== lastKey) {
      const l = document.getElementById("connlive");
      if (l && lastKey && Date.now() - NET.toastAt > 1500) l.textContent = `Connection: ${st.k === "sync" ? "syncing" : st.t}`;
      lastKey = st.k;
      document.querySelectorAll(".hlp").forEach(w => w.refill && w.refill());             // the data chip: Live or Saved
    }
    for (const u of [...UIS]) { if (!u.el.isConnected) UIS.delete(u); else u.render(); }
    if (asof) paintAsOf();
    drawBar(); venueCard();
  }
  S.paint = paint;

  // ---- toasts
  function toast(text, o = {}) {
    let box = document.getElementById("cstoasts");
    if (!box) { box = document.createElement("div"); box.id = "cstoasts"; box.className = "toasts"; box.setAttribute("role", "status"); box.setAttribute("aria-live", "polite"); document.body.appendChild(box); }
    NET.toastAt = Date.now();
    const t = document.createElement("div"); t.className = "toast" + (o.kind ? " " + o.kind : "");
    t.innerHTML = `<i class="conn-dot" aria-hidden="true"></i><span class="toast-t">${esc(text)}</span>${o.action ? `<button type="button" class="toast-a">${esc(o.action)}</button>` : ""}<button type="button" class="toast-x tb-btn" aria-label="Dismiss" title="Dismiss">${CS.icon("close")}</button>`;
    let tm = 0;
    const kill = () => { clearTimeout(tm); t.classList.add("out"); setTimeout(() => t.remove(), 200); };
    const arm = () => { clearTimeout(tm); tm = setTimeout(kill, o.ms || (o.action ? 10000 : 6000)); };
    t.querySelector(".toast-x").onclick = kill;
    const a = t.querySelector(".toast-a"); if (a) a.onclick = () => { kill(); o.fn && o.fn(); };
    t.onmouseenter = () => clearTimeout(tm); t.onmouseleave = arm; t.addEventListener("focusin", () => clearTimeout(tm)); t.addEventListener("focusout", arm);
    box.appendChild(t); while (box.children.length > 3) box.firstElementChild.remove();
    arm();
  }
  CS.toast = toast;

  // ---- the Connection sheet (pill click)
  let sheet = null, sheetTrig = null;
  function openSheetFromToast() { const b = [document.getElementById("sbconn"), document.getElementById("tbconn")].find(x => x && x.getClientRects().length); openSheet(b || null); }
  function openSheet(trig) {
    if (!sheet) {
      sheet = document.createElement("dialog"); sheet.className = "compsheet syncsheet"; sheet.setAttribute("aria-labelledby", "cxh");
      document.body.appendChild(sheet);
      sheet.addEventListener("click", e => { if (e.target === sheet || e.target.closest("[data-x]")) sheet.close(); else if (e.target.closest("a[href]")) sheet.close(); });
      sheet.addEventListener("close", () => { if (sheetTrig) { sheetTrig.setAttribute("aria-expanded", "false"); if (sheetTrig.isConnected) sheetTrig.focus(); } });
      addEventListener("resize", () => { if (sheet.open) placeSheet(); });
      if (window.ResizeObserver) { let h = 0; new ResizeObserver(() => { const n = sheet.firstElementChild ? sheet.firstElementChild.scrollHeight : 0; if (sheet.open && n !== h) { h = n; placeSheet(); } }).observe(sheet); }      // what is in it grew
    }
    sheetTrig = trig && trig.getClientRects().length ? trig : null;
    sheet.innerHTML = `<div class="cmp-in"><div class="cmp-h"><h2 id="cxh">Connection</h2><button type="button" class="tb-btn" data-x aria-label="Close" title="Close">${CS.icon("close")}</button></div>
      <div class="cmp-body cx-body"></div></div>`;
    mountPanel(sheet.querySelector(".cx-body"));
    if (!sheet.open) { try { sheet.showModal(); } catch (e) { sheet.setAttribute("open", ""); } }
    if (sheetTrig) sheetTrig.setAttribute("aria-expanded", "true");
    placeSheet();
    if (S.mode === "client") refresh();
  }
  S.openSheet = openSheetFromToast;
  function placeSheet() {
    if (!sheet || !sheet.open) return;
    const a = sheetTrig && sheetTrig.isConnected && sheetTrig.getClientRects().length ? sheetTrig : null;
    if (matchMedia("(max-width: 760px)").matches || !a) { sheet.classList.remove("anchored"); sheet.style.left = sheet.style.top = sheet.style.maxHeight = ""; return; }
    const r = a.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = innerHeight, w = Math.min(420, vw - 32);
    sheet.classList.add("anchored");
    const left = Math.max(16, Math.min(r.left, vw - w - 16));
    if (r.top > vh / 2) { sheet.style.top = ""; sheet.style.maxHeight = `${Math.round(r.top - 22)}px`; sheet.style.left = left + "px"; sheet.style.top = Math.max(16, Math.round(r.top - 6 - sheet.offsetHeight)) + "px"; }
    else { const top = Math.round(r.bottom + 6); sheet.style.left = left + "px"; sheet.style.top = top + "px"; sheet.style.maxHeight = `calc(100vh - ${top + 16}px)`; }
  }

  // ---- one line above every page: the server signed this device out (CS-1), or a browser that can't keep pages (CS-6)
  const above = id => { let el = document.getElementById(id); if (!el) { el = document.createElement("div"); el.id = id; $app.before(el); } return el; };
  const setHTML = (el, html) => { if (el.__h !== html) { el.__h = html; el.innerHTML = html; } };
  const signPage = () => /^#\/?(login|setup|connect)\b/.test(location.hash);
  let httpsAt = 0, httpsUrl = null;                    // the https address of this server, when it knows one
  function httpsAddress() {
    if (!httpsAt && CS.user && CS.addresses) {
      httpsAt = Date.now();
      CS.addresses().then(r => { const l = ((r && r.addresses) || []).filter(a => a && a.secure).map(a => a.url), u = r && l.includes(r.share) ? r.share : l[0];
        if (u && /^https:\/\/[^\s"'<>]+$/.test(u)) { httpsUrl = u.replace(/\/+$/, ""); paintSoon(); } }, () => { httpsAt = 0; });
    }
    return httpsUrl;
  }
  /** why nothing can be kept here, and what to do about it: on http a browser keeps no pages, whatever someone taps */
  function httpWhy() {
    const u = httpsAddress(), adm = CS.can && CS.can("admin");
    if (u) return { t: "Pages here need the Wi-Fi", d: `${S.host(u)} is the same app and keeps them on this ${DEV}.`, u };
    return DEV === "computer" ? { t: "This address (http) can't keep pages in a browser", d: "To work without Wi-Fi, install Cyber-Scout on this laptop.", add: true }
      : { t: `Pages only open while this ${DEV} can reach the server`, d: adm ? "Give the server an https address and phones can keep pages too (setup guide)." : "A browser keeps pages only on an https address. Notes you write do wait here." };
  }
  const httpNote = () => { const w = httpWhy(); return `<p class="cx-note"><b>${esc(w.t)}.</b> ${esc(w.d)}</p>${w.u ? `<div class="cx-acts"><button type="button" class="primary" data-act="https">Open ${esc(S.host(w.u))}</button></div>` : ""}`; };
  /** go on at the https address, signed in there too (a one-time key of this account; without one its sign-in page) */
  async function toHttps(b) {
    const u = httpsUrl; if (!u) return;
    if (b) b.disabled = true;
    let k = null; try { k = (await CS.app("POST", "auth/device-key", {}, { timeout: 8000 })).key; } catch (e) { }
    location.href = `${u}/#/${k ? "connect?k=" + enc(k) : "login"}`;
  }
  function drawBar() {
    const el = above("csbar"); let html = "";
    if (signPage() || !CS.user) html = "";
    else if (expired()) {
      const n = S.mode === "client" ? (S.status || {}).outbox || 0 : pendingMine().length, sv = curEv() && SAVED[curEv()];
      const at = asof || (S.mode === "client" ? ((S.status || {}).last_sync || 0) * 1000 : sv && sv.at);
      html = `<div class="csbar out" role="status">${CS.icon("warn")}<div><b>This ${DEV} was signed out.</b> You see the copy kept here${at ? `, from ${esc(clock(at))}` : ""}${n ? `; ${plural(n, "change")} wait${n === 1 ? "s" : ""}` : ""}.</div>
        <a class="cmp-btn primary" href="#/login" data-in>Sign in to sync</a></div>`;
    } else if (S.mode === "browser" && !CACHE_OK && !lsGet("cs:httpok")) {
      const w = httpWhy();
      html = `<div class="csbar" role="note">${CS.icon("warn")}<div><b>${esc(w.t)}.</b> ${esc(w.d)}</div>
        ${w.u ? `<button type="button" class="cmp-btn primary" data-https>Open it</button>` : w.add ? `<a class="cmp-btn" href="#/account">How</a>` : ""}<button type="button" class="tb-btn" data-x aria-label="Hide this" title="Hide this">${CS.icon("close")}</button></div>`;
    }
    setHTML(el, html);
    if (!el.onclick) el.onclick = e => {
      if (e.target.closest("[data-in]")) { e.preventDefault(); CS.goLogin ? CS.goLogin() : (location.hash = "#/login"); }
      else if (e.target.closest("[data-https]")) toHttps(e.target.closest("button"));
      else if (e.target.closest("[data-x]")) { lsPut("cs:httpok", "1"); drawBar(); }
    };
  }

  // ---- "Ready for the venue" (CS-5): on the dashboard of a competition that is on or coming up, until it's done or hidden
  const compSoon = ev => { const c = CS.compInfo && CS.compInfo(ev); if (!c || !c.start_date) return false;
    const day = 864e5, t = Date.now(); return t > new Date(c.start_date + "T00:00:00") - 14 * day && t < +new Date((c.end_date || c.start_date) + "T00:00:00") + day; };
  function venueCard() {
    const el = above("csvenue"), p = location.hash.replace(/^#\/?/, "").split("/"), ev = curEv();
    setHTML(el, !CS.user || expired() || !ev || p[0] !== ev || (p[1] && p[1] !== "dash") ? "" : S.mode === "client" ? venueClient() : venueBrowser(ev));
    if (!el.onclick) el.onclick = e => {
      if (e.target.closest("[data-x]")) { const k = e.target.closest("[data-x]").dataset.x; lsPut(k, "ok"); venueCard(); }
      else panelClick(e, el);
    };
  }
  const vcard = (o) => `<section class="vcard${o.ok ? " ok" : ""}" aria-label="Ready for the venue">${CS.icon(o.ok ? "check" : "device")}<div class="vc-t"><b>${o.t}</b><span>${o.d}</span>${o.pc != null ? `<div class="progress cx-prog" role="progressbar" aria-label="Saving" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${o.pc}"><div style="width:${o.pc}%"></div></div>` : ""}</div>${o.b || ""}${
    o.x ? `<button type="button" class="${o.ok ? "" : "tb-btn"}" data-x="${esc(o.x)}"${o.ok ? ">OK" : ` aria-label="Not now" title="Not now">${CS.icon("close")}`}</button>` : ""}</section>`;
  function venueBrowser(ev) {
    const k = "cs:venue:" + ev, st = lsGet(k); if (!CACHE_OK || !SAVED_READY || st === "ok") return "";
    const rec = SAVED[ev], full = rec && (rec.tier || "all") === "all", job = JOB && JOB.ev === ev && !JOB.quiet ? JOB : null, name = esc(evName(ev));
    if (job) { const pc = job.total ? Math.min(99, Math.floor(job.done / job.total * 100)) : 0; return vcard({ t: `Saving ${name} on this ${DEV}: ${pc}%`, d: "Keep this page open.", pc, b: `<button type="button" data-act="cancel">Cancel</button>` }); }
    if (full) return st === "saving" ? vcard({ ok: true, t: `${name} is on this ${DEV}`, d: `Every page opens without Wi-Fi (as of ${esc(clock(rec.at))}; it updates by itself when you're connected). Videos aren't included.`, x: k }) : "";
    if (!compSoon(ev) || NET.state !== "online") return "";
    const est = estimate(ev); if (!est || est.err || est.own === 0) return "";
    return vcard({ t: `Save this event on this ${DEV}${est.bytes != null ? ` (${about(est.bytes).replace("about ", "")})` : ""}`, d: "For when the venue Wi-Fi drops. No videos.",
      b: `<button type="button" class="primary" data-act="save" data-ev="${esc(ev)}">Save</button>`, x: k });
  }
  /** the Client downloads by itself: say how far it is, then that it's done (once per server) */
  function venueClient() {
    const st = S.status; if (!st || !st.server || !st.signed_in) return "";
    const k = "cs:venue:client:" + st.server, was = lsGet(k); if (was === "ok") return "";
    if (st.last_sync && was !== "new") { lsPut(k, "ok"); return ""; }        // (it was complete before this card existed)
    if (was !== "new") lsPut(k, "new");
    const ev = evGot(st), late = esc(evLate(st)), pc = syncPct(st.progress);
    if (!st.last_sync) return vcard({ t: `Copying your team's data to this computer${pc != null ? `: ${pc}%` : "…"}`, d: st.online ? "Stay on Wi-Fi until this says it's done. You can use the app meanwhile." : "The server can't be reached right now. It goes on by itself when it can.", pc: pc == null ? 0 : pc });
    if (!ev.length) return vcard({ t: "Connected to your team's server", d: late || "The competition is copied here once the server has built it." });
    return vcard({ ok: true, t: `${ev.length === 1 ? `${esc(evLabelOf(ev[0]))} is` : `${plural(ev.length, "competition")} are`} on this computer now (${fmtB(clientBytes(st).total)})`,
      d: `Every page opens without Wi-Fi, as of ${esc(clock(st.last_sync * 1000))}; it updates by itself when you're connected. ${late ? late + " " : ""}${(st.media || "none") === "none" ? `Match videos aren't included (<a href="#/settings">change that</a>).` : "Match videos follow in the background."}`, x: k });
  }

  // ---- live panels: the sheet body and the Settings sections re-render themselves on every state change
  const UIS = new Set();
  function live(el, render) { const u = { el, render }; UIS.add(u); render(); return u; }
  function mountPanel(el) {
    if (S.mode === "client") {
      el.onclick = async e => {
        const b = e.target.closest("[data-act]"); if (!b) return;
        if (b.dataset.act === "adddev") { if (sheet && sheet.open) sheet.close(); CS.addDevice(); }
        else if (b.dataset.act === "sync") { b.disabled = true; try { await ctl("POST", "sync", {}, 30000); await refresh(); } catch (x) { toast(x.message, { kind: "bad" }); } }
        else if (b.dataset.act === "updcopy") updCopy(b);
        else if (b.dataset.ref) changeAct(b.dataset.act, b.dataset.ref, b);
      };
      checkUpdate();
      live(el, () => {
        const st = S.status, p = pillState();
        if (!st) { el.innerHTML = `${stLine(p)}<p class="cx-note">${CLIENT_START}</p>`; return; }
        const ev = st.events || [], items = changeList(), att = items.filter(x => !x.held && (x.state === "conflict" || x.state === "failed")).length, alt = altInUse(st);
        // (the sheet lists conflicts with their buttons too: the pill's red count leads here, CLIENT-5)
        el.innerHTML = `${stLine(p)}
          ${st.server ? `<dl class="cx-dl"><div><dt>Server</dt><dd>${esc(S.host(alt || st.server))}${alt ? ` <span class="muted small">(another address of it: ${esc(S.host(st.server))} isn't answering)</span>` : ""}</dd></div><div><dt>Last sync</dt><dd>${st.last_sync ? `${esc(clock(st.last_sync * 1000))} (${agoTxt(st.last_sync * 1000)})` : "not yet"}</dd></div>
            <div><dt>On this computer</dt><dd>${plural(ev.length, "competition")} · ${fmtB(clientBytes(st).total)}</dd></div><div><dt>Changes waiting</dt><dd>${st.outbox || 0}${att ? ` · ${att} need${att === 1 ? "s" : ""} your choice` : ""}</dd></div></dl>` : ""}
          ${progress(p)}
          ${items.length ? `<section class="cx-sec"><h3>Changes on this computer <span class="cx-n">${items.length}</span></h3><ul class="cx-ob">${items.map(obItem).join("")}</ul></section>` : ""}${othersLine()}
          <div class="cx-acts">${st.server && st.signed_in ? `<button type="button" class="primary" data-act="sync"${st.syncing || !st.online ? " disabled" : ""}>Sync now</button>` : ""}
            <a class="cmp-btn" href="#/${st.server ? "settings" : "connect"}">${st.server ? "Connection settings" : "Connect to a server"}</a>
            ${st.signed_in && CS.addDevice ? `<button type="button" data-act="adddev">Add another device</button>` : ""}</div>${updHtml()}`;
      });
      clientOutbox(S.status, true);
      return;
    }
    el.onclick = e => panelClick(e, el);
    live(el, () => {
      if (el.contains(document.activeElement) && el.querySelector(":focus:not(button)")) return;
      const keep = document.activeElement && el.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
      el.innerHTML = browserPanel();
      if (keep) { const f = el.querySelector(`[data-focus="${keep}"]`); if (f) f.focus(); }
      storageLine();
    });
  }
  /** a failed Test connection, with "Use http://…" when the address answered in plain http */
  const testErr = r => `${CS.icon("warn", "ico")}<span>${esc(cap(errText({ error: r.error }, 0)) || "Couldn't connect.")}${r.suggest ? ` <button type="button" class="cx-link" data-sugg="${esc(r.suggest)}">Use ${esc(r.suggest)}</button>` : ""}</span>`;
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest("[data-sugg]"); if (!b) return;
    const f = b.closest("form, .cx-v"), i = f && f.querySelector("input"); if (i) { i.value = b.dataset.sugg; i.focus(); }
  });
  const CLIENT_START = `Start it again: open Cyber-Scout from its icon (or run <span class="code">python3 client/cyberscout_client.py</span> in its folder), then reload this page. Your data and the changes you made are kept on this computer.`;
  /** the server hands out a Client built from another commit than this one (CS-9): {version, lines}, else null. status.version
   *  is "1.1.0+<commit>" ("+source" = run from the source code: nobody's business), downloads.version starts with the commit. */
  let UPD = null, updAt = 0;
  const newerClient = (st, dl) => {
    const mine = String((st && st.build && st.build.sha) || /\+(.+)$/.exec((st && st.version) || "")?.[1] || "").toLowerCase(), theirs = String((dl && dl.version) || "").toLowerCase();
    return /^[0-9a-f]{7,40}$/.test(mine) && /^[0-9a-f]{7}/.test(theirs) && !!dl.url && mine.slice(0, 7) !== theirs.slice(0, 7);
  };
  S.newerClient = newerClient; S.conflictText = conflictText;
  async function checkUpdate() {
    const st = S.status; if (!st || !st.online || !st.signed_in || !CS.addresses || !CS.installLines || Date.now() - updAt < 30 * 60000) return;
    updAt = Date.now();
    const a = await CS.addresses(); if (!a) { updAt = 0; return; }
    const was = !!UPD; UPD = newerClient(st, a.downloads) ? CS.installLines(a.downloads.url) : null;
    if (!!UPD !== was) paint();
  }
  const updHtml = () => { if (!UPD) return ""; const win = /win/i.test(navigator.platform || "");
    return `<div class="cx-upd"><b>A newer Client is on the server</b><p class="cx-note">Paste this line in ${win ? "PowerShell" : "Terminal"} on this computer. It updates the program; you stay signed in and your data stays.</p>
      <div class="ad-line"><code>${esc(win ? UPD.windows : UPD.mac)}</code><button type="button" data-act="updcopy">Copy</button></div></div>`; };
  const updCopy = b => CS.copy(b.parentNode.querySelector("code").textContent, b);
  /** bytes the Client keeps (the same total in the sheet and in Settings) */
  const clientBytes = st => { const g = (st && st.storage) || {}, ev = (st && st.events) || [];
    const data = g.api_bytes != null ? g.api_bytes : ev.reduce((a, e) => a + (e.bytes || 0), 0), media = g.media_bytes != null ? g.media_bytes : ev.reduce((a, e) => a + (e.media_bytes || 0), 0);
    return { data, media, web: g.web_bytes || 0, total: data + media + (g.web_bytes || 0) }; };
  /** changes on this computer the server hasn't got: waiting, held for another server, conflicts and rejected ones, other people's */
  const unsent = st => (st.outbox || 0) + (st.outbox_held || []).reduce((a, h) => a + (h.n || 0), 0) + clientAtt(st) + others().reduce((a, o) => a + o.n, 0);
  /** the login item the Client installer made (status.install.autostart), in words */
  const AUTOSTART = {
    launchagent: { item: "the login item (LaunchAgent)", when: "when you next log in to this Mac", line: "Starts when you log in to this Mac (a LaunchAgent)." },
    systemd: { item: "the login service (systemd user unit)", when: "when you next log in", line: "Starts when you log in (a systemd user service)." },
    startup: { item: "the Startup shortcut", when: "when you next sign in to Windows", line: "Starts when you sign in to Windows (a Startup shortcut)." },
  };
  /** the Client was stopped or uninstalled from this page: nothing here can reach it any more, so the whole page says so
   *  (the app underneath is made inert, status polling stops) */
  function gonePage(title, html) {
    GONE = true; clearTimeout(pollT);
    for (const d of document.querySelectorAll("dialog[open]")) d.close();
    for (const c of document.body.children) c.inert = true;
    const logo = document.querySelector(".sb-brand .logo"), g = document.createElement("div");
    g.className = "cx-gone";
    g.innerHTML = `<div class="cx-gone-in">${logo ? logo.outerHTML : ""}<h1 tabindex="-1">${esc(title)}</h1>${html}</div>`;
    g.onclick = e => { if (e.target.closest("[data-reload]")) location.reload(); };
    document.body.appendChild(g); document.documentElement.classList.add("cx-isgone");
    document.title = `${title} · Cyber-Scout`;
    g.querySelector("h1").focus();
  }
  const MEDIA_SPARE = 2 << 30;          // the Client keeps this much disk free when downloading videos (client/csclient/sync.py)
  const cap = t => t ? String(t).charAt(0).toUpperCase() + String(t).slice(1) : "";
  const stLine = p => `<div class="cx-st" data-st="${p.k}"><i class="conn-dot" aria-hidden="true"></i><div><b>${esc(p.t)}</b><span>${esc(p.d)}</span></div></div>`;
  const progress = p => p.k === "sync" && p.pc != null ? `<div class="progress cx-prog" role="progressbar" aria-label="Sync progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p.pc}"><div style="width:${p.pc}%"></div></div>` : "";
  function browserPanel() {
    const p = pillState(), ev = curEv(), rec = ev && SAVED[ev], job = JOB && JOB.ev === ev && !JOB.quiet ? JOB : null;
    const full = !!rec && (rec.tier || "all") === "all", off = NET.state !== "online" || !CS.user || expired();
    const others = Object.values(SAVED).filter(r => r.ev !== ev);
    let copy;
    if (!CACHE_OK) copy = httpNote();
    else if (!ev) copy = `<p class="cx-note">Open a competition to save it for offline use.</p>`;
    else {
      const est = !full && !job && !off ? estimate(ev) : null;
      const pc = job && job.total ? Math.min(99, Math.floor(job.done / job.total * 100)) : 0;
      const empty = est && est.own === 0 && !est.p;          // nothing built for it yet: no pages to save (SETUP-33)
      copy = `<div class="cx-ev"><b>${esc(evName(ev))}</b>
        ${empty ? `<span class="cx-m">Nothing to save yet: this competition's pages aren't built. Save it once they are.</span>` : job ? `<span class="cx-m">Saving… ${job.total ? `${pc}% of ${about(job.total)}` : ""}</span>
          <div class="progress cx-prog" role="progressbar" aria-label="Saving for offline" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pc}"><div style="width:${pc}%"></div></div>`
        : rec ? `<span class="cx-m">${CS.icon("check", "ico")} ${full ? "All pages" : "The main pages"} are on this ${DEV} · ${fmtB(rec.bytes)} · updated ${agoTxt(rec.at)}</span>
          <span class="cx-m">${full ? "Videos aren't included." : `Not yet: match replays, match plans and earlier times. Videos are never included.`}</span>`
        : `<span class="cx-m">Save it to open every page of this competition without a connection. Videos aren't included.</span>`}
        ${est && est.err ? `<span class="cx-m warn">${esc(est.err)}</span>` : ""}
        <div class="cx-acts">${job ? `<button type="button" data-act="cancel" data-focus="cancel">Cancel</button>`
          : empty ? "" : `${full ? `<button type="button" data-act="save" data-ev="${esc(ev)}" data-focus="upd"${off ? " disabled" : ""}>Update now</button>`
            : `<button type="button" class="primary" data-act="save" data-ev="${esc(ev)}" data-focus="save"${off || (JOB && !JOB.quiet) ? " disabled" : ""}>Save this event on this ${DEV}${est && est.bytes != null ? ` (${about(est.bytes)})` : ""}</button>`}
          ${rec ? `<button type="button" class="danger" data-act="remove" data-ev="${esc(ev)}" data-focus="rm">Remove</button>` : ""}`}</div></div>`;
    }
    const oth = others.length ? `<ul class="cx-saved">${others.map(r => `<li><span><b>${esc(evName(r.ev))}</b><span class="cx-m">${fmtB(r.bytes)} · updated ${agoTxt(r.at)}</span></span>
      <button type="button" class="danger" data-act="remove" data-ev="${esc(r.ev)}" data-focus="rm-${esc(r.ev)}">Remove</button></li>`).join("")}</ul>` : "";
    const mine = changeList();
    const ob = mine.length ? `<section class="cx-sec"><h3>Changes on this device <span class="cx-n">${mine.length}</span></h3><ul class="cx-ob">${mine.map(obItem).join("")}</ul>
      ${pendingMine().length ? `<div class="cx-acts"><button type="button" data-act="send" data-focus="send"${OB.some(Q.sending) || NET.state === "offline" ? " disabled" : ""}>Send now</button></div>` : ""}</section>` : "";
    return `${stLine(p)}${p.k === "sync" && !job ? progress(p) : ""}
      <section class="cx-sec"><h3>Offline copy</h3>${copy}${oth}<p class="cx-note cx-store" data-part="storage">${STORE.html}</p></section>${ob}${othersLine()}`;
  }
  /** what other people changed here and still waits: theirs to send, so this page only says so */
  const othersLine = () => others().map(o => `<p class="cx-note">${plural(o.n, "change")} by ${esc(o.name)} ${o.n === 1 ? "waits" : "wait"} on this ${DEV}, sent when they sign in here again.</p>`).join("");
  const andList = l => l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`;
  /** what differs between my picklist and theirs ({stars, dnp, order, weights, taken, tiers}; a list from before taken / tiers has none) */
  function plDiff(mine, theirs) {
    const a = mine || {}, b = theirs || {}, arr = x => Array.isArray(x) ? x : [], srt = o => JSON.stringify(Object.entries(o || {}).sort());
    const only = (x, y) => { const h = new Set(arr(y)); return arr(x).filter(k => !h.has(k)); };
    const T = l => l.map(k => num(k)).join(", ");
    const extra = (x, y) => { const st = only(x.stars, y.stars), dn = only(x.dnp, y.dnp), out = [];
      if (st.length) out.push(`${st.length === 1 ? "star" : "stars"} on ${T(st)}`);
      if (dn.length) out.push(`do-not-pick on ${T(dn)}`);
      return out; };
    const marks = (x, y) => { const tk = only(x.taken, y.taken), ti = Object.keys(x.tiers || {}).filter(k => (y.tiers || {})[k] !== x.tiers[k]);
      return [tk.length ? `taken ${tk.length === 1 ? "mark" : "marks"} on ${T(tk)}` : "", ti.length ? `first or second pick for ${T(ti)}` : ""].filter(Boolean); };
    const W = w => srt(Object.fromEntries(Object.entries(w || {}).map(([k, v]) => [k, +v])));
    const ord = JSON.stringify(arr(a.order)) !== JSON.stringify(arr(b.order)), wts = W(a.weights) !== W(b.weights);
    const mineOnly = extra(a, b), theirsOnly = extra(b, a), myMarks = marks(a, b), theirMarks = marks(b, a);
    return { mineOnly, theirsOnly, myMarks, theirMarks, ord, wts, same: ![mineOnly, theirsOnly, myMarks, theirMarks].some(x => x.length) && !ord && !wts };
  }
  /** a picklist conflict in plain words: who saved, and what each button keeps or drops. "Save mine" replaces their list with the
   *  whole of yours (CLIENT-3); only taken teams and first / second picks are put together (the server does, from base_marks). */
  function conflictText(it) {
    const b = it.body || {}, cur = it.current || {}, d = plDiff(b.data, cur.data), when = cur.updated_at ? " " + agoTxt(cur.updated_at * 1000) : "";
    const me = !!(CS.user && cur.updated_by && cur.updated_by.id != null && cur.updated_by.id === CS.user.id), th = me ? "that version's" : "their";
    const out = [me ? `You saved a newer version of the picklist${when} (on another device or tab), after the one this change started from.`
      : `${who(cur.updated_by)} saved the picklist${when}, after the version your change started from.`];
    if (d.same) { out.push("Both lists are the same now: either choice keeps it."); return out; }
    if (it.steps) {      // (made in this browser: the stars and marks go on top of either)
      out.push(`Only the ${d.wts ? d.ord ? "order and the weights" : "weights" : "order"} can't be put together: choose yours or ${me ? "that version's" : "theirs"}. Stars, do-not-picks, taken teams and first or second picks from both stay either way.`);
      out.push(`${me ? "That version" : "Their version"} stays in the picklist's history.`);
      return out;
    }
    const both = !!b.base_marks || !(b.data && (b.data.taken || b.data.tiers)), marks = d.myMarks.length || d.theirMarks.length;
    const mine = [...d.theirsOnly, ...(both ? [] : d.theirMarks)], parts = [mine.length ? `removes ${th} ${andList(mine)}` : "", d.ord ? `replaces ${th} dragged order with yours` : "", d.wts ? `replaces ${th} weights with yours` : ""].filter(Boolean);
    const theirs = [...d.mineOnly, ...d.myMarks, d.ord ? "dragged order" : "", d.wts ? "weights" : ""].filter(Boolean);
    out.push(`Save mine over theirs: ${parts.length ? andList(parts) : `nothing of ${me ? "that version" : "theirs"} is lost (you only added to it)`}.${both && marks ? " Teams marked taken and first or second picks from both lists are kept." : ""}`);
    out.push(`Use theirs: ${theirs.length ? `drops your ${andList(theirs)}` : "nothing of yours is lost"}.`);
    out.push(`${me ? "That version" : "Their version"} stays in the picklist's history either way; yours is kept only if you save it.`);
    return out;
  }
  /** one change waiting / in conflict / rejected / held for another server, with its actions (data-ref: b<seq> | c<id>) */
  function obItem(it) {
    const L = obLabel(it), r = esc(it.ref), pick = it.state === "conflict" && it.current && /\/picklists\//.test(it.path || "");
    const cls = it.held ? "" : it.state === "conflict" ? "warn" : it.state === "failed" ? "bad" : "";
    const tag = it.held ? `For ${S.host(it.server)}` : it.state === "conflict" ? "Conflict" : it.state === "failed" ? "Not sent" : it.state === "sending" ? "Sending…" : "Waiting";
    const why = it.held ? [`Written while this computer was connected to ${S.host(it.server)}. It's sent only there, when you switch back to that server.`]
      : pick ? conflictText(it)
      : it.state === "failed" || it.state === "conflict" ? [it.error || ""]
      : S.mode === "browser" && Q.loose(it) ? [`This ${DEV} couldn't store it. Keep this page open until it's sent.`]
      : it.tries ? [S.mode === "client" ? `Tried ${plural(it.tries, "time")}${it.error ? ` (${it.error})` : ""}; it's sent when the server answers.`
        : `Tried ${plural(it.tries, "time")}; trying again ${it.next > Date.now() ? "in " + Math.max(1, Math.round((it.next - Date.now()) / 1000)) + " s" : "soon"}.`] : [];
    const del = `<button type="button" class="danger" data-act="discard" data-ref="${r}">Discard</button>`;
    const acts = it.held ? del : pick ? `<button type="button" data-act="mine" data-ref="${r}">Save mine over theirs</button><button type="button" data-act="theirs" data-ref="${r}">Use theirs</button>`
      : it.state === "failed" || it.state === "conflict" ? `<button type="button" data-act="retry" data-ref="${r}">Try again</button>${del}`
      : it.state === "sending" ? "" : del;
    return `<li class="cx-oi"><div class="cx-oh"><b>${esc(L.t)}</b><span class="cx-tag ${cls}">${esc(tag)}</span><time datetime="${esc(new Date(it.at).toISOString())}">${esc(agoTxt(it.at))}</time></div>
      ${L.x ? `<div class="cx-oc">${esc(L.x)}</div>` : ""}${why.filter(Boolean).map(w => `<div class="cx-ow ${cls}">${esc(w)}</div>`).join("")}${acts ? `<div class="cx-acts">${acts}</div>` : ""}</li>`;
  }
  /** a change's button: browser mode acts on the IndexedDB outbox, client mode through the Client's outbox API */
  async function changeAct(act, ref, b) {
    if (!ref) return;
    if (ref[0] === "b") return obAct(+ref.slice(1), act);
    const it = changeList().find(x => x.ref === ref); if (!it) return;
    const drop = () => ctl("DELETE", "outbox/" + enc(String(it.id)));
    if (act === "discard" && !confirm(it.body && it.body.text ? "Discard this change? What you wrote is deleted from this computer." : "Discard this change? It won't be sent.")) return;
    if (b) b.disabled = true;
    try {
      if (act === "discard") await drop();
      else if ((act === "mine" || act === "theirs") && it.current) {
        const m = /^events\/([^/]+)\/picklists\//.exec(it.path), ev = m && decodeURIComponent(m[1]);
        if (act === "mine") {
          const r = await CS.app("PUT", it.path, Object.assign({}, it.body, { base_version: it.current.version }));
          if (ev && CS.picklist && r && r.version != null) CS.picklist.adopt(ev, r);
        } else if (ev && CS.picklist) CS.picklist.adopt(ev, it.current);
        await drop();
        toast(act === "mine" ? "Your picklist is saved. It replaced theirs; theirs stays in the picklist's history." : `Using the picklist ${who(it.current.updated_by)} saved.`);
        if (ev && new RegExp(`^#/${ev}/(selection/)?picklist`).test(location.hash)) route(false);
      } else if (act === "retry") { await CS.app(it.method, it.path, it.body); await drop(); }
    } catch (x) {
      toast(x.status === 409 ? "The picklist changed on the server again meanwhile. Look at the newest version, then choose again." : x.message, { kind: "bad" });
    } finally { if (b && b.isConnected) b.disabled = false; await refresh(); clientOutbox(S.status, true); }
  }
  const STORE = { html: "", at: 0 };      // "Using 45 MB of about 2 GB…", refreshed at most every 10 s
  async function storageLine(force) {
    if (!navigator.storage || !navigator.storage.estimate || (!force && Date.now() - STORE.at < 10000)) return;
    STORE.at = Date.now();
    try {
      const [e, kept] = await Promise.all([navigator.storage.estimate(), navigator.storage.persisted ? navigator.storage.persisted() : false]);
      STORE.html = `Using ${fmtB(e.usage)} of about ${fmtB(e.quota)} available to this site. ${kept ? "Kept until you remove it." : Object.keys(SAVED).length
        ? `The browser may clear it if the device runs low on space. <button type="button" class="cx-link" data-act="persist">Ask to keep it</button>` : ""}`;
      for (const p of document.querySelectorAll(".cx-store[data-part=storage]")) p.innerHTML = STORE.html;
    } catch (x) { }
  }
  async function panelClick(e, el) {
    const b = e.target.closest("[data-act]"); if (!b) return;
    const act = b.dataset.act, ev = b.dataset.ev;
    if (act === "adddev") { if (sheet && sheet.open) sheet.close(); if (CS.addDevice) CS.addDevice(); }
    else if (act === "save") { if (compSoon(ev)) lsPut("cs:venue:" + ev, "saving"); saveEvent(ev, "all").catch(x => { if (x.message !== "cancelled") toast(`Couldn't save ${evName(ev)}: ${x.message}.`, { kind: "bad" }); }); paint(); }
    else if (act === "https") toHttps(b);
    else if (act === "cancel") { if (JOB) JOB.ac.abort(); }
    else if (act === "remove") { if (confirm(`Remove the offline copy of ${evName(ev)} from this device?`)) await removeSaved(ev); }
    else if (act === "send") flush(true);
    else if (act === "persist") { try { const ok = await navigator.storage.persist(); toast(ok ? "Offline data is kept until you remove it." : "The browser didn't agree to keep it (it decides based on how often you use this site). Your copy stays for now."); } catch (x) { } storageLine(true); }
    else if (b.dataset.ref) changeAct(act, b.dataset.ref, b);
  }

  // ================================================================ Settings: Connection (client mode) / Offline (browser mode)
  S.mountSettings = el => {
    if (!el) return;
    if (S.mode === "client") return clientSettings(el);
    if (CS.comps) Promise.resolve(CS.comps()).then(() => paint(), () => { });       // competition names, not raw keys
    el.innerHTML = `<fieldset class="st-sec" id="offline"><legend><h2>Offline</h2></legend>
      <p class="st-why">${CACHE_OK ? `The main pages of a competition are kept on this ${DEV} by themselves and still open when the connection drops. Save the whole event before you go to the venue.` : ""} Notes, picklist changes and robot corrections made offline are sent when the connection is back.</p>
      <div class="card cx-card"></div></fieldset>`;
    const c = el.querySelector(".cx-card"); c.onclick = e => panelClick(e, c);
    live(c, () => { if (c.contains(document.activeElement) && document.activeElement.tagName !== "BUTTON") return; c.innerHTML = browserPanel(); storageLine(); });
  };
  function clientSettings(el) {
    const st0 = S.status || {};
    const cfgMedia = () => (S.status || {}).media || "none";
    const cfgEvents = () => { const f = (S.status || {}).followed; return Array.isArray(f) ? f : null; };     // null = every followed competition
    const D = { events: null, media: null, evErr: null };
    el.innerHTML = `<fieldset class="st-sec cx-conn" id="connection"><legend><h2>Connection</h2></legend>
      <p class="st-why">This computer keeps its own copy of your team's data, so every page works without a connection. Tracking robots in video is separate: that's “Help with this computer” above.</p>
      <div class="cx-grid">
        <div class="cx-row"><div class="cx-k" id="cxk-srv">Server</div><div class="cx-v">
          <form class="cx-srv" novalidate><input id="cxsrv" class="csin" aria-labelledby="cxk-srv" value="${esc(st0.server || "")}" placeholder="scout.example.org or 192.168.1.20:7560" autocomplete="url" inputmode="url" spellcheck="false" autocapitalize="none">
            <button type="button" data-act="test">Test connection</button><button type="submit" class="primary">Save</button></form>
          <div class="cx-res" role="status" aria-live="polite"></div><div data-part="alt"></div></div></div>
        <div class="cx-row"><div class="cx-k">Account</div><div class="cx-v" data-part="acct"></div></div>
        <div class="cx-row"><div class="cx-k">Sync</div><div class="cx-v" data-part="sync"></div></div>
        <div class="cx-row"><div class="cx-k" id="cxk-media">Videos</div><div class="cx-v" data-part="media"></div></div>
        <div class="cx-row"><div class="cx-k" id="cxk-evs">Competitions</div><div class="cx-v" data-part="events"></div></div>
        <div class="cx-row"><div class="cx-k">Storage</div><div class="cx-v" data-part="storage"></div></div>
        <div class="cx-row" id="cx-changes"><div class="cx-k">Changes waiting</div><div class="cx-v" data-part="outbox"></div></div>
        <div class="cx-row" id="cx-app"><div class="cx-k">This app</div><div class="cx-v" data-part="app"></div></div>
      </div></fieldset>`;
    const $ = s => el.querySelector(s), res = $(".cx-res"), inp = $("#cxsrv");
    const say = (cls, html) => { res.className = "cx-res " + cls; res.innerHTML = html; };
    async function test() {
      const s = normServer(inp.value);
      if (!s) { say("bad", "That isn't a server address. Try something like <b>scout.example.org</b> or <b>192.168.1.20:7560</b>."); return null; }
      inp.value = s; say("", "Testing…");
      try {
        const r = await ctl("POST", "test", { server: s }, 30000) || {};
        const info = r.info || r, ms = r.latency_ms != null ? r.latency_ms : r.latency != null ? (r.latency < 20 ? r.latency * 1000 : r.latency) : null;
        if (r.ok === false || r.error) { say("bad", testErr(r)); return null; }
        say("good", `${CS.icon("check", "ico")}<span>Connected${info.name ? ` to <b>${esc(info.name)}</b>` : ""}${ms != null ? ` · ${Math.round(ms)} ms` : ""}${info.version ? ` · version ${esc(info.version)}` : ""}</span>`);
        return s;
      } catch (x) { say("bad", `${CS.icon("warn", "ico")}<span>${esc(x.message)}</span>`); return null; }
    }
    async function putConfig(patch) { await ctl("PUT", "config", patch); await refresh(); }
    $(".cx-srv").onsubmit = async e => {
      e.preventDefault();
      const s = await test(); if (!s) return;
      const st = S.status || {}, n = st.outbox || 0;
      if (st.server && s !== st.server) {
        // queued changes belong to the server they were written for: the Client keeps them for it, never sends them
        // to the new one (CLIENT-24)
        const q = n ? ` ${plural(n, "change")} still waiting for ${S.host(st.server)} ${n === 1 ? "stays" : "stay"} on this computer: ${n === 1 ? "it's" : "they're"} sent only to ${S.host(st.server)}, when you switch back to it.` : "";
        if ((st.signed_in || n) && !confirm(`Switch to ${S.host(s)}?${q}${st.signed_in ? ` You'll sign in again on ${S.host(s)}.` : ""}`)) return;
      }
      try { await putConfig({ server: s }); say("good", `${CS.icon("check", "ico")}<span>Saved. ${S.status && S.status.signed_in ? "Syncing…" : "Now sign in."}</span>`); if (S.status && !S.status.signed_in && CS.reauth) setTimeout(CS.reauth, 600); }
      catch (x) { say("bad", esc(x.message)); }
    };
    $("[data-act=test]").onclick = test;
    el.addEventListener("click", async e => {
      const b = e.target.closest("[data-act]"); if (!b || b.dataset.act === "test") return;
      const a = b.dataset.act;
      if (b.dataset.ref) return changeAct(a, b.dataset.ref, b);
      try {
        if (a === "sync") { b.disabled = true; await ctl("POST", "sync", {}, 30000); await refresh(); }
        else if (a === "logout") { if (!confirm("Sign this computer out of the server? Saved data stays; syncing stops until you sign in again.")) return; await S.clientLogout(); if (CS.reauth) CS.reauth(); }
        else if (a === "updcopy") updCopy(b);
        else if (a === "ev-rm") await removeLocal(b.dataset.ev);
        else if (a === "quit") await quitClient(b);
        else if (a === "uninstall") await uninstallClient(b);
      } catch (x) { toast(x.message, { kind: "bad" }); b.disabled = false; }
    });
    /** delete this computer's copy of a competition that isn't synced any more (CLIENT-19) */
    async function removeLocal(ev) {
      const l = ((S.status || {}).events || []).find(e => e.key === ev), sz = l ? (l.bytes || 0) + (l.media_bytes || 0) : 0, name = evLabel(ev);
      if (!confirm(`Remove ${name} from this computer? Its ${fmtB(sz)} of data${l && l.media_bytes ? " and videos" : ""} are deleted here; the server keeps everything. Tick it again to download it again.`)) return;
      const r = await ctl("DELETE", "events/" + enc(ev));
      await refresh(); drawLists();
      toast(`Removed ${name} from this computer${r && r.freed != null ? ` (${fmtB(r.freed)} freed)` : ""}.`);
    }
    const evLabel = ev => { const e = (D.events || []).find(x => x.key === ev) || ((S.status || {}).events || []).find(x => x.key === ev); return (e && e.name) || evName(ev); };
    el.addEventListener("change", async e => {
      const t = e.target;
      try {
        if (t.name === "cx-media") {
          const want = t.value, was = cfgMedia(), back = () => { const r = el.querySelector(`input[name=cx-media][value="${was}"]`); if (r) r.checked = true; };
          if (want !== "none" && want !== was) {
            // a big download: say how big against the free space first, refuse what can't fit (CLIENT-18)
            const g = (S.status || {}).storage || {}, free = g.free_bytes, have = g.media_bytes || 0;
            const size = D.media ? (want === "proxy" ? D.media.proxy : D.media.proxy + D.media.full) : null, need = size != null ? Math.max(0, size - have) : null;
            const label = want === "proxy" ? "Previews" : "Full videos";
            if (need != null && free != null && need > free - MEDIA_SPARE) {
              back(); alert(`Not enough space for ${label}: about ${fmtB(need)} more would be downloaded, and this disk has ${fmtB(free)} free (the Client keeps ${fmtB(MEDIA_SPARE)} spare). Free some space or pick fewer competitions.`); return;
            }
            if (!confirm(`Download ${label} to this computer?${need != null ? ` That's about ${fmtB(need)} more` : " The size isn't known yet (the server hasn't said)"}${free != null ? `; the disk has ${fmtB(free)} free` : ""}. It downloads in the background with each sync (on venue Wi-Fi this can take hours), and stops before the disk gets full. You can switch back to None any time.`)) { back(); return; }
          }
          await putConfig({ media: want }); drawLists();
          toast(want === "none" ? "Saved. Videos aren't downloaded any more (the ones already here stay)." : "Saved. The next sync downloads the videos in the background.");
        } else if (t.name === "cx-ev") {
          const all = [...el.querySelectorAll("input[name=cx-ev]")], l = all.filter(x => x.checked).map(x => x.value);
          await putConfig({ events: l.length === all.length ? null : l }); drawLists();
          const name = evLabel(t.value), loc = ((S.status || {}).events || []).find(x => x.key === t.value), sz = loc ? (loc.bytes || 0) + (loc.media_bytes || 0) : 0;
          if (t.checked) toast(`Saved. ${name} is synced again from the next sync.`);
          else toast(`Saved. ${name} isn't synced any more${sz ? `; its ${fmtB(sz)} already on this computer stay until you remove them` : ""}.`, sz ? { action: "Remove", fn: () => removeLocal(t.value).catch(x => toast(x.message, { kind: "bad" })) } : {});
        }
      } catch (x) { toast(`Not saved: ${x.message}`, { kind: "bad" }); }
    });
    // competitions + video sizes come from the server (through the Client); offline: what's on this computer
    async function loadLists() {
      const st = S.status || {};
      if (!st.server || !st.signed_in) { D.events = null; drawLists(); return; }
      if (Array.isArray(st.available_events) && st.available_events.length) D.events = st.available_events;
      else { try { D.events = await CS.app("GET", "sync/events"); D.evErr = null; } catch (x) { D.events = null; D.evErr = netErr(x) ? "offline" : x.message; } }
      drawLists();
      if (D.events && D.events.length) {
        const tot = { proxy: 0, full: 0 }; let ok = 0;
        await Promise.all(D.events.map(async e => {
          try { const l = await CS.app("GET", "sync/media?ev=" + enc(e.key)); ok++; for (const m of l || []) { if (m.kind === "proxy") tot.proxy += m.size || 0; else tot.full += m.size || 0; } } catch (x) { }
        }));
        D.media = ok ? tot : null; drawLists();
      }
    }
    function drawLists() {
      const st = S.status || {}, m = cfgMedia(), kf = cfgEvents(), keep = new Set(kf || []), local = Object.fromEntries((st.events || []).map(e => [e.key, e]));
      const md = $("[data-part=media]"), ed = $("[data-part=events]"), a = document.activeElement;
      // (keyboard users keep their place: the focused radio / checkbox / button is focused again after the redraw)
      const refocus = a && (md && md.contains(a) || ed && ed.contains(a)) ? `${a.tagName}[name="${a.name || ""}"][value="${a.value || ""}"], [data-act="${a.dataset.act || "-"}"][data-ev="${a.dataset.ev || ""}"]` : null;
      if (md) {
        const sz = k => D.media ? ` · ${fmtB(k === "proxy" ? D.media.proxy : D.media.proxy + D.media.full)}` : "";
        md.innerHTML = `<div class="cx-radios" role="radiogroup" aria-labelledby="cxk-media">
          ${[["none", "None", "Data only. Videos play from the server when you're online."], ["proxy", "Previews" + sz("proxy"), "A small copy of every match video (about 480p): enough to check what happened."],
            ["full", "Full videos" + sz("full"), "The original broadcast video and robot clips. Needs a lot of space."]].map(([v, t, d]) =>
            `<label class="cx-opt"><input type="radio" name="cx-media" value="${v}"${m === v ? " checked" : ""}><span><b>${esc(t)}</b><small>${esc(d)}</small></span></label>`).join("")}</div>
          ${D.media ? `<p class="cx-note">Sizes are for the competitions below${st.storage && st.storage.free_bytes != null ? `; this disk has ${fmtB(st.storage.free_bytes)} free` : ""}. You're asked before a download starts.</p>` : st.signed_in && st.online ? `<p class="cx-note">Working out video sizes…</p>` : ""}`;
      }
      if (ed) {
        const list = D.events ? [...D.events] : (st.events || []).map(e => ({ key: e.key, name: e.name || e.key }));
        for (const e of st.events || []) if (!list.some(x => x.key === e.key)) list.push({ key: e.key, name: e.name || e.key, gone: true });     // (no longer followed on the server)
        ed.innerHTML = list.length ? `<div class="cx-checks" role="group" aria-labelledby="cxk-evs">${list.map(e => {
          const l = local[e.key], on = !e.gone && (!kf || keep.has(e.key)), sz = l ? (l.bytes || 0) + (l.media_bytes || 0) : 0;
          const what = l ? `${fmtB(sz)} on this computer${on && l.synced_at ? ` · synced ${agoTxt(l.synced_at * 1000)}` : on ? "" : " · not synced any more"}` : on ? "not synced yet" : "not on this computer";
          return `<div class="cx-evr"><label class="cx-opt"><input type="checkbox" name="cx-ev" value="${esc(e.key)}"${on ? " checked" : ""}${e.gone ? " disabled" : ""}><span><b>${esc(e.name || e.key)}</b>
            <small>${what}${e.progress && e.progress.total ? ` · ${e.progress.tracked}/${e.progress.total} matches tracked` : ""}${e.gone ? " · the server doesn't follow it any more" : ""}</small></span></label>
            ${!on && sz ? `<button type="button" class="danger" data-act="ev-rm" data-ev="${esc(e.key)}">Remove from this computer</button>` : ""}</div>`; }).join("")}</div>
          <p class="cx-note">${kf ? "Only the ticked competitions are synced. An unticked one keeps what's already on this computer until you remove it." : "Every competition the server follows is synced (new ones too). Untick one to stop syncing it."}</p>
          ${D.evErr === "offline" ? `<p class="cx-note">Offline: showing what's on this computer.</p>` : D.evErr ? `<p class="cx-note warn">${esc(D.evErr)}</p>` : ""}`
          : `<p class="cx-note">${st.signed_in ? "No competitions followed on the server yet." : "Sign in to choose which competitions to keep."}</p>`;
      }
      if (refocus) { const f = el.querySelector(refocus); if (f) f.focus(); }
    }
    const errsOf = st => (st.errors || []).filter(e => typeof e === "string" || (e && e.kind !== "conflict" && e.kind !== "failed"));
    function drawStatus() {
      const st = S.status || {}, p = pillState();
      const acct = $("[data-part=acct]"), sy = $("[data-part=sync]"), sto = $("[data-part=storage]"), ob = $("[data-part=outbox]"), alt = $("[data-part=alt]");
      if (!acct) return;
      const inUse = altInUse(st);
      alt.innerHTML = (st.alt_servers || []).length ? `<p class="cx-note">${inUse ? `${CS.icon("warn", "ico")} Using <b>${esc(S.host(inUse))}</b> now: ${esc(S.host(st.server))} isn't answering. ` : ""}Other addresses of this server, used when this one can't be reached: ${(st.alt_servers || []).map(a => `<span class="code">${esc(S.host(a))}</span>`).join(", ")}.</p>` : "";
      acct.innerHTML = !st.server ? `<span class="muted">Set the server first.</span>` : st.signed_in && st.user
        ? `<span>Signed in as <b>${esc(st.user.display_name || st.user.username || "")}</b> · ${esc(st.user.role || "")}</span><button type="button" data-act="logout">Sign out</button>`
        : `<span class="muted">Not signed in.</span><a class="cmp-btn primary" href="#/login">Sign in</a>`;
      const si = st.server_info;
      sy.innerHTML = `${stLine(p)}${progress(p)}<div class="cx-acts"><button type="button" class="primary" data-act="sync"${!st.server || !st.signed_in || st.syncing || !st.online ? " disabled" : ""}>Sync now</button>
        <span class="muted small">Last sync: ${st.last_sync ? `${esc(clock(st.last_sync * 1000))} (${agoTxt(st.last_sync * 1000)})` : "not yet"}</span></div>
        ${si && si.version && st.online ? `<span class="muted small">${esc(si.name || S.host(st.server))} · version ${esc(si.version)}${si.latency_ms != null ? ` · ${Math.round(si.latency_ms)} ms` : ""}</span>` : ""}
        ${errsOf(st).length ? `<ul class="cx-errs">${errsOf(st).slice(-4).map(x => `<li>${CS.icon("warn", "ico")}<span>${esc(cap(typeof x === "string" ? x : x.message || x.error || x.detail || JSON.stringify(x)))}${x.time ? ` <span class="muted">· ${esc(agoTxt(x.time * 1000))}</span>` : ""}</span></li>`).join("")}</ul>` : ""}`;
      const ev = st.events || [], g = st.storage || {}, b = clientBytes(st);
      sto.innerHTML = `<span>${fmtB(b.total)} on this computer</span><span class="muted small">data ${fmtB(b.data)} · videos ${fmtB(b.media)} · app ${fmtB(b.web)} · ${plural(ev.length, "competition")}${g.free_bytes != null ? ` · ${fmtB(g.free_bytes)} free on the disk` : ""}</span>
        ${g.data_dir ? `<span class="muted small">Folder: <span class="code">${esc(g.data_dir)}</span></span>` : ""}`;
      const items = changeList();
      ob.innerHTML = !st.outbox && !items.length ? `<span class="muted">Nothing waiting. Changes made offline wait here until the server is back.</span>`
        : `<ul class="cx-ob">${items.map(obItem).join("")}</ul>${st.outbox && !items.length ? `<span class="muted">${plural(st.outbox, "change")} waiting.</span>` : ""}`;
      ob.innerHTML += othersLine();
    }
    // ---- This app: Stop / Uninstall (POST client/v1/quit | uninstall). Redrawn only when what it shows changes, so the
    // buttons don't move under a pointer or lose keyboard focus on every status poll.
    let appSig = "";
    function drawApp() {
      const box = $("[data-part=app]"); if (!box) return;
      const st = S.status, ins = st && st.install, sig = JSON.stringify([!!st, ins || null, st ? unsent(st) : 0, UPD]);
      if (sig === appSig) return; appSig = sig;
      const foc = box.contains(document.activeElement) ? document.activeElement.dataset.act : null;
      if (!st) { box.innerHTML = `<span class="muted">The Client isn't answering.</span>`; return; }
      const a = ins && AUTOSTART[ins.autostart];
      box.innerHTML = `<div class="cx-app"><span><b>Cyber-Scout Client</b>${st.version ? ` <span class="muted small">version ${esc(st.version)}</span>` : ""}</span>
          ${ins && ins.program ? `<span class="muted small">Program: <span class="code">${esc(ins.program)}</span></span>` : ""}
          ${ins ? `<span class="muted small">${a ? a.line : ins.frozen === false ? "Runs from the source code: it runs while you run it (python3 client/cyberscout_client.py)." : "Doesn't start by itself: open the program to start it."}</span>` : ""}</div>
        <div class="cx-acts"><button type="button" data-act="quit">${CS.icon("power", "ico")}Stop the Client</button>${ins && ins.can_uninstall ? `<button type="button" class="danger" data-act="uninstall">Uninstall…</button>` : ""}</div>
        ${ins && !ins.can_uninstall && ins.frozen === false ? `<p class="cx-note">This copy runs from the source code, so there's nothing to uninstall: stop it, then delete its folder if you don't need it.</p>` : ""}${updHtml()}`;
      if (foc) { const f = box.querySelector(`[data-act="${foc}"]`); if (f) f.focus(); }
    }
    async function quitClient(b) {
      const st = S.status || {}, ins = st.install || {}, a = AUTOSTART[ins.autostart], n = unsent(st);
      const ok = await CS.ask({ title: "Stop the Cyber-Scout Client?", ok: "Stop the Client", danger: true,
        html: `<p>Its pages stop opening on this computer until it runs again${n ? `, and the ${plural(n, "change")} waiting ${n === 1 ? "isn't" : "aren't"} sent meanwhile` : ""}. Your data stays on this computer.</p>
          <p class="cx-note">${a ? `It starts again ${a.when}` : "It doesn't start again by itself"}${ins.program ? `, or start it from <span class="code">${esc(ins.program)}</span>` : ""}.</p>` });
      if (!ok) return;
      b.disabled = true;
      try { await ctl("POST", "quit", {}, 10000); }
      catch (x) {
        // (no answer at all: it is most likely on its way out already)
        if (x.status) { b.disabled = false; toast(x.status === 404 ? "This Client is too old to be stopped from here: close it the way you started it." : CS.sentence(x.message), { kind: "bad" }); return; }
      }
      gonePage("The Client stopped", `<p>${a ? `It starts again ${a.when}` : "It doesn't start again by itself"}${ins.program ? `, or start it from <span class="code">${esc(ins.program)}</span>` : ": open Cyber-Scout from its icon to start it"}. Your data${n ? ` and the ${plural(n, "change")} waiting` : ""} stay on this computer.</p>
        <p>This page can't reach it any more. Once it runs again, reload.</p><div class="cx-acts"><button type="button" class="primary" data-reload>Reload</button></div>`);
    }
    async function uninstallClient(b) {
      const st = S.status || {}, ins = st.install || {}, a = AUTOSTART[ins.autostart], n = unsent(st), by = clientBytes(st);
      const dir = ins.data_dir || (st.storage || {}).data_dir, oth = others(), on = oth.reduce((a, o) => a + o.n, 0);
      const theirs = on ? ` ${andList(oth.map(o => `${o.n} by ${esc(o.name)}`))} only go out when ${oth.length === 1 ? "that person signs" : "they sign"} in here again.` : "";      // (Sync now sends one's own)
      const warn = del => del
        ? (n ? `<b>${plural(n, "change")} made here ${n === 1 ? "hasn't" : "haven't"} reached the server yet: ${n === 1 ? "it's" : "they're"} lost.</b> ${!st.online ? "The server can't be reached right now to send them first." : n > on ? "To keep them, Cancel and use Sync now first." : ""}${theirs}`
          : "Nothing is waiting to be sent: the server has every change made here, and keeps its copy of everything.")
        : (n ? `${plural(n, "change")} not sent yet ${n === 1 ? "stays" : "stay"} in the kept folder, but nothing sends ${n === 1 ? "it" : "them"} once the Client is gone.${st.online && n > on ? " Cancel and use Sync now first to send them." : ""}${theirs}` : "The folder stays as it is; you can delete it later.");
      const v = await CS.ask({ title: "Uninstall the Cyber-Scout Client?", ok: "Uninstall", danger: true,
        html: `<p>This removes from this computer:</p><ul class="cx-bul">${a ? `<li>${a.item}, so it stops starting ${a.when.replace(/^when you next /, "when you ")}</li>` : ""}
            <li>the program${ins.program ? `: <span class="code">${esc(ins.program)}</span>` : ""}</li></ul>
          <label class="cx-opt cx-del"><input type="checkbox" name="deldata"><span><b>Also delete this computer's data (${fmtB(by.total)})</b>
            <small>Its copy of your team's data${by.media ? ", the videos" : ""} and its settings${dir ? `, in <code class="code">${esc(dir)}</code>` : ""}.</small></span></label>
          <p class="cx-note cx-dw" aria-live="polite">${warn(false)}</p>`,
        mount: body => { const cb = body.querySelector("[name=deldata]"), w = body.querySelector(".cx-dw"), ok = body.querySelector("[data-ok]");
          cb.onchange = () => { w.innerHTML = warn(cb.checked); w.classList.toggle("bad", cb.checked && n > 0); ok.textContent = cb.checked ? "Uninstall and delete data" : "Uninstall"; }; },
        value: body => ({ delete_data: body.querySelector("[name=deldata]").checked }) });
      if (!v) return;
      b.disabled = true;
      let r;
      try { r = await ctl("POST", "uninstall", { delete_data: !!v.delete_data }, 60000); }
      catch (x) {
        if (x.status) { b.disabled = false; toast(CS.sentence(x.message), { kind: "bad" }); return; }
        gonePage("The Client stopped answering", `<p>It stopped before it said what it removed. Check whether ${ins.program ? `<span class="code">${esc(ins.program)}</span>` : "the program"} is still there.</p>`);
        return;
      }
      const item = p => `<li>${/^([/~]|[A-Za-z]:[\\/])/.test(String(p)) ? `<span class="code">${esc(p)}</span>` : esc(p)}</li>`;
      const L = k => Array.isArray(r && r[k]) ? r[k] : [];
      const srv = st.server ? S.host(st.server) : "";
      gonePage("The Client is uninstalled", `${L("removed").length ? `<h2>Removed</h2><ul class="cx-bul">${L("removed").map(item).join("")}</ul>` : ""}
        ${L("kept").length ? `<h2>Kept</h2><ul class="cx-bul">${L("kept").map(item).join("")}</ul>` : ""}
        ${L("errors").length ? `<h2>Couldn't remove</h2><ul class="cx-bul bad">${L("errors").map(e => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
        <p class="cx-note">You can close this tab.${srv ? ` Cyber-Scout still opens in a browser at <b>${esc(srv)}</b>.` : ""} To have it on this computer again, install the Client again.</p>`);
    }
    let was = JSON.stringify([st0.server, st0.signed_in, st0.online]);
    live($(".cx-grid"), () => {
      drawStatus(); drawApp();
      const st = S.status || {}, now = JSON.stringify([st.server, st.signed_in, st.online]);
      if (now !== was) { was = now; loadLists(); }
    });
    drawLists(); loadLists(); clientOutbox(S.status, true); checkUpdate();
  }

  // ================================================================ connection keys (Admin → Teammates → Connection key)
  // The admin's sheet shows "cyberscout:<server>#<KEY>". The Connect page takes that, "<server>#<KEY>", "server=<s> key=<k>"
  // (any order; spaces, ";" or new lines between) or a bare KEY (then this computer's server), also out of a pasted install
  // line. The key is 16 characters of Crockford base32; what people type is forgiven (lower case, spaces, dashes, O for 0,
  // I / L for 1), and so is the whole invite link (<server>/#/connect?k=<KEY>). It works once, until it expires (server).
  const KEY_ABC = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  /** "7kq2 m9xa-p4hd-w8ne" -> "7KQ2-M9XA-P4HD-W8NE"; null unless 16 characters of the key alphabet */
  function normKey(k) {
    const s = String(k || "").toUpperCase().replace(/[\s-]+/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
    return s.length === 16 && [...s].every(c => KEY_ABC.includes(c)) ? s.replace(/(.{4})(?=.)/g, "$1-") : null;
  }
  /** "…#m-7kq2m9xap4hdw8ne" -> "M-7KQ2-M9XA-P4HD-W8NE" (Machines → Add a machine) */
  const machineKey = t => { const m = /M-?((?:[0-9A-Z]{4}-?){3}[0-9A-Z]{4})$/i.exec(t), k = m && normKey(m[1]); return k ? "M-" + k : null; };
  /** a pasted connection key -> {server, key, bare} or {error} (a sentence; may quote what was pasted: escape it); a machine key
   *  -> {error, machine, server}: a browser shows its install line instead (connectBrowser) */
  function parseConn(text, current) {
    let t = String(text || "").trim();
    const inLine = /cyberscout:[^\s'"`]+/i.exec(t); if (inLine) t = inLine[0];
    t = t.replace(/^["'`]+|["'`]+$/g, "").replace(/\b(server|key)\s*=\s*/gi, "$1=").trim();
    const inv = /(https?:\/\/[^\s#'"<>]+)#\/?connect\?(?:[^\s#]*&)?k=([^&\s'"<>]+)/i.exec(t);        // the invite link itself
    if (inv) { let k = inv[2]; try { k = decodeURIComponent(k); } catch (e) { } t = `${inv[1]}#${k.split("#").pop()}`; }
    if (!t) return { error: "Paste the link or connection key your admin gave you." };
    if (/(^|[#=\s])M-?([0-9A-Z]{4}-?){3}[0-9A-Z]{4}$/i.test(t) && !normKey(t.split("#").pop())) return { error: "That's a machine key: it lets a computer help with tracking, but nobody signs in with it. Run its install line on that computer (Machines page).", machine: machineKey(t), server: normServer(((/^(?:cyberscout:(?:\/\/)?)?([^\s;]+)#/i.exec(t) || /\bserver=([^\s;]+)/i.exec(t)) || [])[1]) || current || null };
    let srv = null, key = null;
    const kv = t.split(/[\s;]+/).filter(x => /^(server|key)=/i.test(x));
    if (kv.length) for (const x of kv) { const i = x.indexOf("="), v = x.slice(i + 1); if (/^server/i.test(x)) srv = v; else key = v; }
    else {
      t = t.replace(/^cyberscout:(\/\/)?/i, "");
      const i = t.lastIndexOf("#");
      if (i >= 0) { srv = t.slice(0, i); key = t.slice(i + 1); } else key = t;
    }
    const k = normKey(key), given = !!(srv && srv.trim());
    if (kv.length && !key) return { error: "That has the server= part but no key= part. Copy the whole line again." };
    if (!k) {
      if (!given && !kv.length && /[.:]/.test(t) && normServer(t)) return { error: "That's a server address, not a connection key. To connect without a key, use the server address below." };
      return { error: given ? "The key after “#” isn't complete: it has 16 letters and digits (XXXX-XXXX-XXXX-XXXX). Copy the whole line again."
        : "That isn't a connection key. It looks like cyberscout:https://…#XXXX-XXXX-XXXX-XXXX (or just its XXXX-XXXX-XXXX-XXXX part)." };
    }
    if (!given) return current ? { server: current, key: k, bare: true }
      : { error: "That's only the key. Paste the whole line (it starts with cyberscout:), or set the server address below first." };
    const sv = normServer(srv);
    return sv ? { server: sv, key: k, bare: false } : { error: `The server address in it (“${srv.trim()}”) isn't an address. Ask your admin for the line again.` };
  }
  S.normKey = normKey; S.parseConn = parseConn;
  /** what went wrong with POST client/v1/login-key, and what to do about it */
  function keyErr(x) {
    const st = x.status || 0, m0 = CS.sentence ? CS.sentence(x.message || "") : x.message || "", m = m0 && !/[.!?…]$/.test(m0) ? m0 + "." : m0;
    if (st === 503 || (x.data && x.data.offline) || (!st && S.mode === "browser")) return `The server can't be reached from this ${DEV} right now, so the key wasn't used. Check the network, then try again.`;
    if (st === 400) return "Set the server address first.";
    if (st === 429) return m || "Too many tries. Wait a minute, then try again.";
    if ([401, 403, 404, 409, 410, 422].includes(st)) return /admin/i.test(m) ? m : `${m || "The server didn't accept this key."} A link or key works once and expires: ask your admin for a new one, or make one yourself where you're signed in (My account → Add another device).`;
    return m || "Couldn't sign in with the key.";
  }

  // ================================================================ #/connect in a browser: an invite link, QR code or key signs in on the spot (CS-2)
  async function connectBrowser(link) {
    const home = normServer(location.origin), logo = document.querySelector(".sb-brand .logo"), me = CS.user && !expired() ? CS.user : null;
    let busy = false;
    const p0 = link ? parseConn(link, home) : null;
    // a machine key signs nobody in: show the line it belongs to. It stays on this page; nothing is asked with it
    const machine = p => CS.machineLine(p.machine, p.server && p.server !== home ? p.server : null);
    if (p0 && p0.machine && CS.machineLine) return machine(p0);
    // someone is signed in here: a link must not quietly turn this device into another account
    if (p0 && !p0.error && me) {
      const n = pendingMine().length;
      $app.innerHTML = `<div class="card authcard cx-onb"><div class="cx-hero">${logo ? logo.outerHTML : ""}<div><h1>You're signed in as ${esc(who(me))}</h1>
        <div class="sub">This link signs this ${DEV} in as the person it was made for. Use it here?${n ? ` ${plural(n, "change")} you made ${n === 1 ? "is" : "are"} still waiting, and ${n === 1 ? "goes" : "go"} out when you sign in as ${esc(who(me))} again.` : ""}</div></div></div>
        <div class="cx-acts"><a class="cmp-btn primary" href="#/">Stay signed in</a><button type="button" data-use>Use the link</button></div><div class="cx-res" role="status" aria-live="polite"></div></div>`;
      const b = $app.querySelector("[data-use]"); b.onclick = () => { b.disabled = true; go(p0); };
      return;
    }
    $app.innerHTML = `<div class="card authcard cx-onb"><div class="cx-hero">${logo ? logo.outerHTML : ""}<div><h1>${p0 ? "Signing you in" : "Sign in with a link or key"}</h1>
        <div class="sub">Your team's scouting app: match plans, team reports and picklists.</div></div></div>
      <form class="cx-key" novalidate${p0 && !p0.error ? " hidden" : ""}><h2 id="cxkh">${CS.icon("key", "ico")}Paste it here</h2>
        <p class="cx-note" id="cxkd">Your admin makes one in Admin → Teammates. Or on a device where you're signed in: My account → Add another device.</p>
        <label class="vh" for="cxkin">Link or key</label>
        <input id="cxkin" class="csin cx-kin" name="key" aria-describedby="cxkd" placeholder="XXXX-XXXX-XXXX-XXXX" autocomplete="off" spellcheck="false" autocapitalize="characters" autocorrect="off">
        <div class="cx-kgo"><button type="submit" class="primary">Sign in</button></div></form>
      <div class="cx-res" role="status" aria-live="polite"></div>
      <p class="cx-note"><a href="#/login">Sign in with a username instead</a></p></div>`;
    const f = $app.querySelector("form"), inp = f.querySelector("input");
    inp.addEventListener("input", () => { inp.removeAttribute("aria-invalid"); say("", ""); });
    f.onsubmit = e => { e.preventDefault(); const p = parseConn(inp.value, home); if (p.machine && CS.machineLine) machine(p); else if (p.error) { say("bad", esc(p.error)); inp.setAttribute("aria-invalid", "true"); inp.focus(); } else go(p); };
    if (p0 && !p0.error) go(p0);
    else { if (p0) { inp.value = link; say("bad", esc(p0.error)); } inp.focus(); }

    function say(cls, html) { const r = $app.querySelector(".cx-res"); if (!r) return; r.className = "cx-res " + cls; r.innerHTML = html ? `${cls === "bad" ? CS.icon("warn", "ico") : ""}<span>${html}</span>` : ""; }
    async function go(p) {
      if (busy) return; busy = true; say("", "Signing in…");
      try {
        const s = await CS.app("POST", "auth/key-login", { key: p.key }, { timeout: 20000 });
        toast(`Signed in as ${who(s.user)}.`, { kind: "good" });
        CS.signedIn(s);
      } catch (x) {
        const other = p.server !== home && !p.bare ? p.server : null, h1 = $app.querySelector("h1"), a = [401, 403, 404, 410].includes(x.status);
        const u = $app.querySelector("[data-use]"); if (u && a) u.remove(); else if (u) u.disabled = false;
        // their own invite again (it sits in their chat, and is how they open the app)
        if (me && x.status === 401 && !other) { toast(`You're already signed in as ${who(me)}. A link works once: this one was used before or has expired.`, { ms: 9000 }); location.hash = "#/"; return; }
        if (f0()) { f0().hidden = false; if (h1 && !me) h1.textContent = "That didn't work"; }
        say("bad", other && a ? `This key is for ${esc(S.host(other))}. <a href="${esc(`${other}/#/connect?k=${enc(p.key)}`)}">Open it there</a>` : esc(keyErr(x)));
      } finally { busy = false; }
    }
    function f0() { return $app.querySelector(".cx-key"); }
  }

  // ================================================================ #/connect: Cyber-Scout Client, first run (or "Change server")
  // Two ways in: a connection key (connects and signs in, one step) or the server address (then the sign-in page).
  // #/connect/key is the sign-in page's "Use a connection key"; #/connect?k=… (the Client installer) fills the key in. Any web page can
  // open that address, so nothing happens with it until someone presses the button (SEC-1).
  CS.globalRoute("connect", async () => {
    crumbs([["Connect"]]); $updated.textContent = "";
    const st = S.status || {}, link = KEYLINK; KEYLINK = null;
    if (S.mode !== "client") return connectBrowser(link);
    const here = st.signed_in ? who(st.user || CS.user) : "";
    const logo = document.querySelector(".sb-brand .logo");
    $app.innerHTML = `<div class="card authcard cx-onb">
      <div class="cx-hero">${logo ? logo.outerHTML : ""}<div><h1>${link && here ? `You're signed in as ${esc(here)}` : st.server ? "Change server" : "Welcome to Cyber-Scout"}</h1>
        <div class="sub">${st.server ? `Connected to <b>${esc(S.host(st.server))}</b> now${st.signed_in && st.user && st.user.display_name ? ` as ${esc(st.user.display_name)}` : ""}.` : "This computer keeps a copy of your team's scouting data, so every page works even when the venue Wi-Fi doesn't."}</div></div></div>
      <form class="cx-key" novalidate>
        <h2 id="cxkh">${CS.icon("key", "ico")}Have a connection key?</h2>
        <p class="cx-note" id="cxkd">Your admin makes one in Admin → Teammates. Paste it (or the whole invite link) here: this computer connects to your team's server and signs you in, in one step.</p>
        <label class="vh" for="cxkin">Connection key</label>
        <input id="cxkin" class="csin cx-kin" name="key" aria-describedby="cxkd" placeholder="cyberscout:https://…#XXXX-XXXX-XXXX-XXXX" autocomplete="off" spellcheck="false" autocapitalize="none" autocorrect="off">
        <div class="cx-res cx-kp"></div>
        <div class="cx-res" role="status" aria-live="polite" data-part="kres"></div>
        <div class="cx-kgo actrow"><button type="submit" class="primary">Connect and sign in</button>${link && here ? `<a class="cmp-btn" href="#/">Stay signed in as ${esc(here)}</a>` : ""}</div>
      </form>
      <div class="cx-or"><span>or connect with the server address</span></div>
      <ol class="cx-steps"><li class="on"><span><b>Connect</b> to your team's Cyber-Scout server</span></li><li><span><b>Sign in</b> with your Cyber-Scout account</span></li><li><span><b>Sync</b>: the data downloads in the background</span></li></ol>
      <form class="csform cx-addr" novalidate><label>Server address<input name="server" value="${esc(st.server || "")}" placeholder="scout.example.org" autocomplete="url" inputmode="url" spellcheck="false" autocapitalize="none" required></label>
        <p class="cx-note">The address you use for Cyber-Scout in a browser, like <span class="code">scout.example.org</span>, <span class="code">https://scout.example.org</span> or <span class="code">192.168.1.20:7560</span>. Ask your team's admin if you don't know it.</p>
        <div class="row"><button type="button" data-act="test">Test connection</button><button type="submit" class="primary">Connect</button></div>
        <div class="cx-res" role="status" aria-live="polite"></div></form>
      <p class="cx-note">Themes and layouts are under <a href="#/settings">This device</a>.</p></div>`;
    // ---- the server address
    const f = $app.querySelector(".cx-addr"), inp = f.querySelector("input"), res = f.querySelector(".cx-res"), sub = f.querySelector("button[type=submit]");
    const say = (cls, html) => { res.className = "cx-res " + cls; res.innerHTML = html; };
    async function test() {
      const s = normServer(inp.value);
      if (!s) { say("bad", "That isn't a server address. Try something like <b>scout.example.org</b> or <b>192.168.1.20:7560</b>."); inp.focus(); return null; }
      inp.value = s; say("", "Testing…");
      try {
        const r = await ctl("POST", "test", { server: s }, 30000) || {};
        if (r.ok === false || r.error) { say("bad", testErr(r)); return null; }
        const info = r.info || r, ms = r.latency_ms != null ? r.latency_ms : r.latency != null ? (r.latency < 20 ? r.latency * 1000 : r.latency) : null;
        say("good", `${CS.icon("check", "ico")}<span>Found${info.name ? ` <b>${esc(info.name)}</b>` : " the server"}${ms != null ? ` · ${Math.round(ms)} ms` : ""}${info.version ? ` · version ${esc(info.version)}` : ""}</span>`);
        return s;
      } catch (x) { say("bad", `${CS.icon("warn", "ico")}<span>${esc(x.message)}</span>`); return null; }
    }
    f.querySelector("[data-act=test]").onclick = test;
    f.onsubmit = async e => {
      e.preventDefault(); sub.disabled = true;
      try {
        const s = await test(); if (!s) return;
        const cur = S.status || {};
        if (cur.server !== s) await ctl("PUT", "config", { server: s, confirm: true });
        await refresh();
        if (CS.reauth) CS.reauth();
      } catch (x) { say("bad", esc(x.message)); }
      finally { sub.disabled = false; }
    };
    // ---- the connection key
    const kf = $app.querySelector(".cx-key"), kin = kf.querySelector("input"), kp = kf.querySelector(".cx-kp"), kres = kf.querySelector("[data-part=kres]"), kbtn = kf.querySelector("button[type=submit]");
    const sayK = (cls, html) => { kres.className = "cx-res " + cls; kres.innerHTML = html; if (cls === "bad") kp.innerHTML = ""; };
    /** what the pasted key will do, before it's used (nothing while it doesn't parse: errors come on submit) */
    function preview() {
      const v = kin.value.trim(), cur = (S.status || {}).server, p = v ? parseConn(v, cur) : null, move = cur && p && !cAddrs().includes(p.server);
      if (!p || p.error) { kp.innerHTML = ""; return p; }
      const n = move ? ((S.status || {}).outbox || 0) : 0;
      kp.innerHTML = `${CS.icon("key", "ico")}<span>${p.bare ? `Signs in on <b>${esc(S.host(p.server))}</b>, this computer's server.`
        : `Connects to <b>${esc(S.host(p.server))}</b>${move ? ` instead of ${esc(S.host(cur))}` : ""} and signs in.`}${here && !move ? ` This computer is then used by the person the key was made for, not by ${esc(here)}.` : ""}${move ? " Do that only if you know who runs it: it gets what you type here, and this computer runs its pages." : ""}${n ? ` ${plural(n, "change")} waiting for ${esc(S.host(cur))} ${n === 1 ? "stays" : "stay"} on this computer and ${n === 1 ? "goes" : "go"} only there.` : ""}</span>`;
      return p;
    }
    kin.addEventListener("input", () => { kin.removeAttribute("aria-invalid"); if (/bad/.test(kres.className)) sayK("", ""); preview(); });
    let busy = false;
    async function useKey() {
      if (busy) return;
      const p = preview() || parseConn("", null);
      if (p.error) { sayK("bad", `${CS.icon("warn", "ico")}<span>${esc(p.error)}</span>`); kin.setAttribute("aria-invalid", "true"); kin.focus(); return; }
      busy = KEYFLOW = true; kbtn.disabled = true; kin.readOnly = true;
      const was = (S.status || {}).server;
      try {
        sayK("", `Checking ${esc(S.host(p.server))}…`);
        const r = await ctl("POST", "test", { server: p.server }, 30000) || {};
        if (r.ok === false || r.error) {        // (no "Use http://…" button here: it would fill the key field)
          sayK("bad", `${CS.icon("warn", "ico")}<span>${esc(cap(errText({ error: r.error }, 0)) || "Couldn't connect.")}${r.suggest ? ` It answers at ${esc(r.suggest)}: ask your admin for a key with that address.` : ""} The key wasn't used.</span>`);
          return;
        }
        let changed = false;
        // (another address of the server it's connected to already is no change)
        if (!cAddrs().includes(p.server)) { sayK("", `Connecting to ${esc(S.host(p.server))}…`); await ctl("PUT", "config", { server: p.server, confirm: true }); changed = true; await refresh(); }
        sayK("", "Signing in…");
        let d = null;
        for (let i = 0; ; i++) {
          try { d = await ctl("POST", "login-key", { key: p.key }, 30000); break; }
          catch (x) { if (changed && i < 2 && (x.status === 503 || (x.data && x.data.offline))) { await sleep(1500); continue; } throw x; }   // (the Client was still connecting)
        }
        if (!d || d.ok === false) { const e = new Error(errText(d, 0)); e.status = 401; throw e; }
        await refresh();
        await CS.refreshSession();
        if (!CS.user) { sayK("bad", `${CS.icon("warn", "ico")}<span>Signed in, but the server didn't confirm it. Try signing in on the sign-in page.</span>`); return; }
        toast(`Signed in as ${who(d.user || CS.user)}. The data syncs in the background.`, { kind: "good" });
        if (CS.afterAuth) CS.afterAuth(); else location.hash = "#/";
      } catch (x) {
        const cs = S.status || {}, now = cs.server;
        // the install line was run again (an update): its key is used up, but this computer is signed in there already (CS-9)
        if (link && x.status === 401 && cAddrs().includes(p.server) && cs.signed_in) {
          await CS.refreshSession();
          toast(`Cyber-Scout is up to date on this computer. Still signed in as ${who(cs.user || CS.user)}.`, { kind: "good" });
          if (CS.afterAuth) CS.afterAuth(); else location.hash = "#/";
          return;
        }
        sayK("bad", `${CS.icon("warn", "ico")}<span>${esc(keyErr(x))}${now && now !== was ? ` This computer is set to ${esc(S.host(now))} now: sign in there, or use another key.` : ""}</span>`);
      }
      finally { busy = KEYFLOW = false; if (kbtn.isConnected) { kbtn.disabled = false; kin.readOnly = false; } }
    }
    kf.onsubmit = e => { e.preventDefault(); useKey(); };
    if (link) { kin.value = link; const p = preview(); if (p.error) sayK("bad", `${CS.icon("warn", "ico")}<span>${esc(p.error)}</span>`); else if (!here && (!st.server || cAddrs().includes(p.server))) kbtn.focus(); } else kin.focus();      // (one stray Enter must not sign somebody else in here, or move a computer that has a server)
  });
})();
