// One phone, two tabs, its service worker, two people who take turns on it, a teammate elsewhere, and a server on a bad link: runs the
// real web/sync.js, picks.js and sw.js in node with a stand-in database, network and clock (time jumps to the next timer).
//   node web_outbox.cjs <web dir> <seed> [steps] [full]     a random day; prints {lost, doubled, wrong, left, errors, …} as JSON
//   node web_outbox.cjs <web dir> script < body             an async function body with the names listed at the end
const fs = require("fs"), vm = require("vm"), path = require("path"), B = "http://x/", EV = "2026x", LIST = `events/${EV}/picklists/main`;
const [, , WEB, MODE, STEPS, FULL] = process.argv;

// ---- chance and time
let rs = (+MODE || 1) >>> 0;
const rnd = () => { rs = (rs + 0x6D2B79F5) >>> 0; let t = rs; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const between = (a, b) => a + rnd() * (b - a), pick = l => l[Math.floor(rnd() * l.length)], chance = p => rnd() < p;
let clock = 1.8e12, seq = 0, timers = [];
const setT = (f, ms = 0, who) => { const t = { at: clock + Math.max(0, +ms || 0), id: ++seq, f, who }; timers.push(t); return t.id; }, clearT = id => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); };
const sleep = ms => new Promise(r => setT(r, ms));
class Clock extends Date { constructor(...a) { a.length ? super(...a) : super(clock); } static now() { return Math.floor(clock); } }
const Dice = Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(Math), random: { value: () => rnd() } });
const copy = v => v === undefined ? undefined : structuredClone(v), json = v => JSON.parse(JSON.stringify(v));

// ---- the phone: one database, one localStorage, one set of cookies
const phone = { online: true, full: false, cookies: {}, ls: {}, tabs: [], worker: null, sync: false };
const rows = { outbox: new Map(), reads: new Map(), kv: new Map() }, keyOf = { outbox: "seq", reads: "k", kv: "k" };
let auto = 0; const waiting = []; let busy = null;
function nextTx() { if (busy || !waiting.length) return; busy = waiting.shift(); setT(() => busy.step(), between(0, 3)); }
function transaction(who, mode) {
  const reqs = [], undo = []; let wrote = false, over = false;
  const end = ok => { if (over) return; over = true; if (!ok) while (undo.length) undo.pop()(); busy = null; nextTx(); if (!who.dead) { if (ok) t.oncomplete && t.oncomplete(); else { t.error = Object.assign(new Error("full"), { name: "QuotaExceededError" }); t.onabort && t.onabort(); } } };
  const ask = f => { const r = {}; reqs.push(() => { r.result = f(); if (r.onsuccess) r.onsuccess(); }); return r; };
  const t = { abort() { end(false); }, step() {
      if (over) return; if (who.dead) return end(false);
      const q = reqs.shift(); if (!q) return end(!(wrote && phone.full));
      q(); setT(() => t.step(), between(0, 2)); },
    objectStore(n) {
      const m = rows[n], k = keyOf[n], set = (id, v) => { const had = m.has(id), old = m.get(id); undo.push(() => { had ? m.set(id, old) : m.delete(id); }); v === undefined ? m.delete(id) : m.set(id, copy(v)); };
      return { getAll: () => ask(() => [...m.values()].map(copy)), get: id => ask(() => copy(m.get(id))), delete: id => ask(() => set(id)), clear: () => ask(() => [...m.keys()].forEach(id => set(id))),
        put: v => (v = copy(v), ask(() => { wrote = true; set(v[k], v); return v[k]; })), add: v => (v = copy(v), ask(() => { wrote = true; v[k] = ++auto; set(v[k], v); return v[k]; })) }; } };
  waiting.push(t); nextTx(); return t;
}
const indexedDB = who => ({ open: () => { const q = {}; setT(() => { q.result = { transaction: (n, mode) => transaction(who, mode), close() { } }; q.onsuccess && q.onsuccess(); }, 1, who); return q; } });
const disk = () => [...rows.outbox.values()];

// ---- the server (server/routers/scouting.py, server/idempotency.py)
const people = { 1: "Ana", 2: "Ben", 9: "Mate" }, sessions = {}, S = { version: 0, list: null, versions: {}, notes: [], keys: {}, by: 0, log: [], got: [] };
const out = () => ({ name: "main", version: S.version, data: json(S.list), updated_by: { id: S.by, display_name: people[S.by] }, updated_at: clock / 1000 });
const own = d => JSON.stringify([[...(d.stars || [])].sort(), [...(d.dnp || [])].sort(), d.order || [], d.weights || {}]);
function marks(base, mine, cur) {
  const o = {};
  if ("taken" in mine || "taken" in cur) { const b = base.taken || [], c = cur.taken || [], m = mine.taken || b; o.taken = [...c.filter(t => m.includes(t) || !b.includes(t)), ...m.filter(t => !b.includes(t) && !c.includes(t))]; }
  if ("tiers" in mine || "tiers" in cur) { const b = base.tiers || {}, c = cur.tiers || {}, m = mine.tiers || b; o.tiers = {}; for (const t in { ...c, ...m }) if (t in m || !(t in b)) { const v = t in m && m[t] !== b[t] ? m[t] : c[t]; if (v) o.tiers[t] = v; } }
  return o;
}
function saveList(data, uid) {
  const was = S.list || {}; S.version++; S.list = json(data); S.by = uid; S.versions[S.version] = json(data);
  for (const k of ["stars", "dnp", "taken"]) { for (const t of data[k] || []) if (!(was[k] || []).includes(t)) S.log.push({ k, t, on: true, uid }); for (const t of was[k] || []) if (!(data[k] || []).includes(t)) S.log.push({ k, t, on: false, uid }); }
}
function api(uid, m, p, b) {
  if (p === LIST && m === "GET") return S.version ? [200, out()] : [404, { detail: "none" }];
  if (p === `events/${EV}/picklists`) return [200, S.version ? [out()] : []];
  if (p === LIST && m === "PUT") {
    let data = b.data; const cur = S.list, base = S.versions[b.base_version] || null;
    if (cur) {
      if (b.base_version === S.version) data = { ...data, ...marks(b.base_marks || cur, data, cur) };
      else { const mine = own(data), o = mine === own(base || {}) || mine === own(cur) ? cur : base && own(cur) === own(base) ? data : null;
        if (!o) return [409, { detail: { message: "changed by someone else", current: out() } }];
        data = { ...o, ...marks(b.base_marks || base || {}, data, cur) }; }
    }
    saveList(data, uid); return [200, out()];
  }
  if (p === `events/${EV}/notes`) { if (m === "GET") return [200, json(S.notes)]; const n = { id: S.notes.length + 1, text: b.text, author: uid, was: [] }; S.notes.push(n); return [201, json(n)]; }
  const n = /^notes\/(\d+)$/.exec(p); if (n) { const x = S.notes[n[1] - 1]; if (m === "DELETE") { x.gone = true; return [204, null]; } x.was.push(x.text); x.text = b.text; x.by = uid; return [200, json(x)]; }
  return [404, { detail: "?" }];
}
async function serve(r) {
  const s = sessions[r.cookies.cs_session];
  if (r.path === "session") return [200, s ? { user: { id: s.uid, display_name: people[s.uid], role: "strategist" }, csrf: s.csrf, configured: true } : { user: null, csrf: "anonymous-anonymous", configured: true }];
  if (r.path === "info") return [200, {}];
  if (r.path === "auth/login") { const t = "s" + ++seq, c = "c" + ++seq; sessions[t] = { uid: r.body.uid, csrf: c }; return [200, { user: { id: r.body.uid, display_name: people[r.body.uid], role: "strategist" }, csrf: c, configured: true }, { cs_session: t, cs_csrf: c }]; }
  if (r.path === "auth/logout") { delete sessions[r.cookies.cs_session]; return [204, null, { cs_session: null, cs_csrf: null }]; }
  if (!s) return [401, { detail: "sign in required" }];
  if (r.method === "GET") return api(s.uid, "GET", r.path);
  if (r.headers["X-CSRF-Token"] !== s.csrf) return [403, { detail: "missing or bad CSRF token" }];
  if (chance(phone.limits || 0)) return [429, { detail: "slow down: try again in 5s" }];
  const k = s.uid + ":" + r.headers["Idempotency-Key"], print = JSON.stringify([r.method, r.path, r.body]);
  if (S.keys[k]) {
    if (S.keys[k].print !== print) return [422, { detail: "Idempotency-Key was used for another request" }];
    for (let i = 0; i < 20 && !S.keys[k].a; i++) await sleep(500);
    return S.keys[k].a || [429, { detail: "still running" }];
  }
  const e = S.keys[k] = { print }; await sleep(between(1, 60));
  e.a = api(s.uid, r.method, r.path, r.body); S.got.push([r.method, r.path, s.uid, e.a[0]]); return e.a;
}
// what the link does with a request: {up, down} ms, or lost on the way there / back, refused, a gateway's 503, sent twice
let link = () => ({ up: 20, down: 20 });
const fetchFor = who => (u, o = {}) => new Promise((res, rej) => {
  const p = new URL(typeof u === "string" ? u : u.url, B).href.slice(B.length), fate = link(p, o.method || "GET"), ok = (st, d) => { if (!who.dead) { const t = JSON.stringify(d); res({ status: st, ok: st < 300, headers: new Headers({ "content-type": "application/json" }), json: async () => JSON.parse(t) }); } };
  if (o.signal) o.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  if (!p.startsWith("app/v1/")) return setT(() => ok(404, {}), 5);
  if (!phone.online || fate.refuse) return setT(() => who.dead || rej(new TypeError("Failed to fetch")), 10);
  setT(() => rej(new TypeError("Failed to fetch")), 120000, who);        // (the browser gives up some time)
  const go = again => setT(async () => {
    if (fate.lostUp) return; if (fate.gateway) return setT(() => ok(503, { detail: "bad gateway" }), 10);
    const [st, d, set] = await serve({ method: o.method || "GET", path: p.slice(7).split("?")[0], headers: o.headers || {}, body: o.body ? JSON.parse(o.body) : undefined, cookies: sent });
    if (again) return;
    if (set) for (const k in set) set[k] == null ? delete phone.cookies[k] : phone.cookies[k] = set[k];
    if (!fate.lostDown && phone.online) setT(() => ok(st, d), fate.down);
  }, fate.up + (again ? 700 : 0));
  let sent; setT(() => { sent = { ...phone.cookies }; }, between(0, 4)); go(false); if (fate.twice) go(true);
});

// ---- a tab: the real files on a page that accepts anything
const any = () => { const st = {}; return new Proxy(function () { }, { get: (o, k) => k === Symbol.toPrimitive ? () => "" : k === Symbol.iterator ? function* () { } : k === "then" ? undefined : k in st ? st[k] : k === "length" ? 0 : k === "forEach" || k === "map" ? () => [] : (st[k] = any()),
  set: (o, k, v) => { st[k] = v; return true; }, apply: () => any(), construct: () => any(), has: () => true, deleteProperty: () => true }); };
const load = (ctx, f) => vm.runInContext(fs.readFileSync(path.join(WEB, f), "utf8"), ctx, { filename: f });
const timersOf = who => ({ setTimeout: (f, ms) => setT(f, ms, who), clearTimeout: clearT, setInterval: (f, ms) => { let id = 0; const go = () => { id = setT(() => { f(); go(); }, ms, who); }; go(); return () => clearT(id); }, clearInterval() { } });
const events = () => { const l = {}; return { on: (k, f) => { (l[k] = l[k] || []).push(f); }, say: (k, e) => (l[k] || []).forEach(f => f(e || {})) }; };
class Ev { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }
const base = who => ({ URL, URLSearchParams, Response, Headers, Blob, AbortController, Math: Dice, JSON, Promise, console: { log() { }, info() { }, error: console.error, warn() { } }, Date: Clock, structuredClone, queueMicrotask, crypto: { randomUUID: () => `k${++seq}`, getRandomValues: a => a }, indexedDB: indexedDB(who), fetch: fetchFor(who), ...timersOf(who) });
function openTab(ss = {}) {
  const who = { ss }, win = events(), doc = events(), sw = events();
  const document = any(); Object.assign(document, { hidden: false, baseURI: B, cookie: "", readyState: "complete", addEventListener: doc.on, removeEventListener() { }, dispatchEvent: e => doc.say(e.type, e), querySelectorAll: () => [], querySelector: () => null, getElementById: () => null });
  const store = (o, tell) => ({ getItem: k => k in o ? o[k] : null, setItem: (k, v) => { o[k] = String(v); tell && tell(k, String(v)); }, removeItem: k => { if (k in o) { delete o[k]; tell && tell(k, null); } } });
  const others = (key, newValue) => { for (const t of phone.tabs) if (t.who !== who) setT(() => t.win.say("storage", { key, newValue }), 5, t.who); };
  const w = { ...base(who), document, location: { hash: `#/${EV}/teams`, pathname: "/", search: "", href: B, origin: "http://x", host: "x", protocol: "http:", replace() { }, reload() { } }, localStorage: new Proxy(store(phone.ls, others), { ownKeys: () => Object.keys(phone.ls), getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }), sessionStorage: store(ss),
    isSecureContext: true, addEventListener: win.on, removeEventListener() { }, dispatchEvent() { }, history: { replaceState() { } }, performance: { getEntriesByType: () => [] }, matchMedia: () => ({ matches: false, addEventListener() { } }), requestAnimationFrame: () => 0, getComputedStyle: () => any(), confirm: () => true, CustomEvent: Ev, Event: Ev, CSS: { escape: s => s },
    navigator: { get onLine() { return phone.online; }, userAgent: "test", platform: "", serviceWorker: { controller: { postMessage() { } }, ready: Promise.resolve({ sync: { register: async () => { phone.sync = true; } } }), addEventListener: sw.on, register: async () => { }, getRegistrations: async () => [] } } };
  w.window = w.self = w.globalThis = w; const ctx = vm.createContext(w);
  vm.runInContext(`globalThis.CS = { routes: {}, globalRoutes: {}, navItems: [], user: null, session: null, platform: true, can: () => !!CS.user, route() {}, nav() {}, globalRoute() {}, icon: () => "", help: () => "", toast() {} };
    const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, lsSet = (k, v) => { localStorage.setItem(k, JSON.stringify(v)); };
    const num = k => String(k || "").replace("frc", ""), esc = s => String(s ?? ""), shortKey = k => k, $app = document, cleanup = []; var api = async () => ({}), route = () => {};`, ctx);
  const CS = ctx.CS, take = s => { CS.session = s; CS.user = s.user; };
  // setup.js, without its pages
  CS.csrf = () => phone.cookies.cs_csrf || (CS.session && CS.session.csrf) || "";
  CS.app = async (method, p, body, o) => {
    const h = method === "GET" ? {} : { "X-CSRF-Token": CS.csrf() }, ac = new AbortController(); if (o && o.headers) Object.assign(h, o.headers);
    const max = (o && o.timeout) || (method === "GET" ? 30000 : 0), tm = max && setT(() => ac.abort(), max, who);
    let r; try { r = await w.fetch("app/v1/" + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal }); } finally { clearT(tm); }
    const d = r.status === 204 ? null : await r.json();
    if (!r.ok) { if (r.status === 401 && CS.user) setT(CS.reauth, 0, who); throw Object.assign(new Error((d && typeof d.detail === "string" && d.detail) || "HTTP " + r.status), { status: r.status, data: d }); }
    return d;
  };
  let asking = null;
  CS.refreshSession = async () => {
    await CS.sync.ready;
    try { const r = await w.fetch("app/v1/session"); if (!r.ok) throw 0; const s = await r.json(); take(s); if (s.user) CS.sync.rememberUser(s.user); else CS.sync.forget(); }
    catch (e) { const off = CS.sync.offlineSession(); if (off) { take(off); CS.sync.lost(); } }
  };
  CS.reauth = () => asking || (asking = CS.refreshSession().finally(() => { asking = null; }));
  load(ctx, "sync.js"); load(ctx, "picks.js");
  const t = { who, win, doc, sw, CS, ctx, run: x => vm.runInContext(x, ctx),
    async signIn(uid) { const s = await CS.app("POST", "auth/login", { uid }); take(s); CS.sync.signedIn(CS.user); },
    async signOut() { try { await CS.app("POST", "auth/logout"); } catch (e) { } CS.sync.signedOut(); CS.user = null; CS.session = null; },
    close() { win.say("pagehide"); who.dead = true; phone.tabs = phone.tabs.filter(x => x !== t); timers = timers.filter(x => x.who !== who); } };
  phone.tabs.push(t); CS.reauth(); return t;
}
function worker() {
  const who = {}, on = {}, self = { ...base(who), location: { href: B + "sw.js?v=abc" }, registration: { scope: B }, navigator: { onLine: true }, skipWaiting: async () => { }, addEventListener: (k, f) => { on[k] = f; }, caches: { open: async () => ({ match: async () => null, put: async () => { } }), keys: async () => [], has: async () => false, match: async () => null },
    clients: { claim: async () => { }, matchAll: async () => phone.tabs.map(t => ({ postMessage: data => setT(() => t.sw.say("message", { data: json(data) }), 3, t.who) })) } };
  self.self = self.globalThis = self; const ctx = vm.createContext(self); self.importScripts = (...l) => l.forEach(u => load(ctx, u.split("?")[0])); load(ctx, "sw.js");
  return { who, sync: () => new Promise((res, rej) => on.sync({ tag: "cs-outbox", waitUntil: p => p.then(res, rej) })) };
}
/** the browser's own Background Sync: some time after it was asked for, again later when it failed; the worker may be stopped half way */
let syncs = 0;
(function background() { setT(async () => {
  if (phone.sync && phone.online) {
    phone.sync = false; syncs++; if (!phone.worker || chance(0.5)) phone.worker = worker(); const w = phone.worker;
    if (chance(0.15)) setT(() => { w.who.dead = true; phone.worker = null; phone.sync = true; }, between(10, 6000));
    w.sync().catch(() => { setT(() => { phone.sync = true; }, 60000); });
  }
  background(); }, between(500, 9000)); })();

// ---- a random day
async function day(steps, full) {
  const did = [], notes = [], tiers = [], errors = []; let team = 100, note = 0, uid = 1, amends = 0;
  phone.limits = 0.04;
  let weather = 0; link = () => { const w = weather, slow = chance([0.1, 0.5, 0.7][w]); const f = { up: slow ? between(200, 6000) : between(5, 60), down: slow ? between(200, 6000) : between(5, 60) };
    if (w === 2 || chance([0.02, 0.12, 0][w])) f[pick(["lostUp", "lostDown", "lostDown", "refuse", "gateway"])] = true; f.twice = chance(0.05); return f; };
  openTab(); await sleep(3000); const sun = link; link = () => ({ up: 20, down: 20 }); await phone.tabs[0].signIn(1); link = sun; openTab(); await sleep(3000);
  const mate = () => { const t = "frc" + ++team, l = json(S.list || { stars: [], dnp: [], order: [] }); (l.stars = l.stars || []).push(t); saveList(l, 9); did.push({ k: "stars", t, uid: 9, on: true, tab: "mate" }); };
  const act = async (tab, i) => {
    const me = tab.CS.user && tab.CS.user.id; if (!me) return;
    const r = rnd(), w = r < 0.08 && pick(tab.CS.sync.pending(x => x.method === "POST" && /notes$/.test(x.path) && !(x.then && x.then.text == null)));
    if (w) { const n = notes.find(z => z.text === (w.then || w.body).text), to = chance(0.5) ? n.text.replace(/d*$/, "d") + (n.text.endsWith("d") ? "d" : "") : null; amends++;      // corrected or taken back while it waits
      tab.CS.sync.amend(w.key, to).then(ok => { if (!ok) return; if (to) n.text = to; else n.gone = true; }, e => phone.full || errors.push("amend " + e.message)); }
    else if (r < 0.3) { const text = `note ${++note} by ${me}`; notes.push({ text, uid: me }); const x = tab.CS.app("POST", `events/${EV}/notes`, { team: "frc1", text }, { quiet: true }).then(async n => {
        if (n && n.id && !n.queued && chance(0.5) && !tab.who.dead && tab.CS.user && tab.CS.user.id === me) for (const v of ["b", "c"]) { const y = notes.find(z => z.text === text || z.was === text); if (!y || y.gone) break; y.was = text; y.text = text + v; tab.CS.app("PATCH", `notes/${n.id}`, { text: text + v }).catch(e => errors.push("patch " + e.message)); } });
      x.catch(e => errors.push(`${text}: ${e.message}`)); }
    else if (r < 0.45) {      // first or second pick, changed or taken back later
      const old = pick(tiers.filter(x => x.tab === tab && x.uid === me && x.told)), again = old && chance(0.6) && tab.CS.picksNow(EV) && (tab.CS.picksNow(EV).tiers[old.t] || 0) === old.v;
      const a = again ? old : { t: "frc" + ++team, uid: me, tab }; if (!again) tiers.push(a); a.v = again ? pick([0, 1, 2].filter(v => v !== old.v)) : pick([1, 2]); a.told = false;
      tab.CS.setPick(EV, a.t, "tier", a.v).then(ok => { a.told = ok; }, e => errors.push("tier " + e.message)); }
    else if (r < 0.75) { const k = pick(["star", "star", "taken", "dnp"]), t = "frc" + ++team, a = { k: { star: "stars", taken: "taken", dnp: "dnp" }[k], t, uid: me, on: true, tab, kind: k };
      did.push(a); tab.CS.setPick(EV, t, k, true).then(ok => { a.told = ok; }, e => errors.push("mark " + e.message)); }
    else { const a = pick(did.filter(x => x.tab === tab && x.uid === me && x.on && x.told)); if (a && tab.CS.picksNow(EV) && tab.CS.picksNow(EV)[a.k].has(a.t)) { a.on = false; tab.CS.setPick(EV, a.t, a.kind, false).then(ok => { a.told = ok; }, e => errors.push("unmark " + e.message)); } }
  };
  for (let i = 0; i < steps; i++) {
    const tab = pick(phone.tabs), r = rnd();
    if (r < 0.72) act(tab, i);
    else if (r < 0.80) weather = pick([0, 0, 1, 1, 2]);
    else if (r < 0.84) { phone.online = !phone.online; const k = phone.online ? "online" : "offline"; phone.tabs.forEach(t => t.win.say(k)); }
    else if (r < 0.88) mate();
    else if (r < 0.92 && !full) { const ss = tab.who.ss; await sleep(50); tab.close(); await sleep(between(0, 3000)); openTab(chance(0.5) ? ss : {}); }
    else if (r < 0.95 && phone.online) { uid = 3 - uid; await tab.signOut(); await sleep(between(0, 2500)); for (let j = 0; j < 40 && !(tab.CS.user && tab.CS.user.id === uid) && !tab.who.dead; j++) { try { await tab.signIn(uid); } catch (e) { await sleep(3000); weather = 0; } } }
    else if (full) phone.full = !phone.full;
    await sleep(chance(0.4) ? between(0, 900) : between(500, 9000));
  }
  // the evening: a good link, and each of them signs in once more
  weather = 0; phone.online = true; phone.limits = 0; phone.full = false; link = () => ({ up: 20, down: 20 }); phone.tabs.forEach(t => t.win.say("online"));
  for (const u of [uid, 3 - uid, uid]) {
    const t = phone.tabs[0]; if (!t.CS.user || t.CS.user.id !== u) { await t.signOut(); await t.signIn(u); }
    await sleep(500); for (const x of phone.tabs) if (!x.CS.user || x.CS.user.id !== u) await x.CS.reauth();
    await sleep(130000);
    for (const x of phone.tabs) { await x.run(`plFirst("${EV}")`); if (x.run(`(plSt["${EV}"] || {}).k`) === "error") { x.run(`plRetry("${EV}")`); await sleep(5000); } }
    for (const x of phone.tabs) x.win.say("focus"); await sleep(400000);
  }
  const L = S.list || {}, has = a => (L[a.k] || []).includes(a.t), said = did.filter(a => a.told);
  const adds = a => S.log.filter(x => x.k === a.k && x.t === a.t && x.on), text = n => S.notes.filter(x => x.text === n.text && !x.gone);
  return { seed: +MODE, marks: said.length, tiers: tiers.length, notes: notes.length, amends, versions: S.version, syncs,
    lost: [...tiers.filter(x => x.told && ((L.tiers || {})[x.t] || 0) !== x.v).map(x => `tier ${x.v} ${x.t} by ${x.uid}`), ...said.filter(a => a.on && !has(a)).map(a => `${a.k} ${a.t} by ${a.uid}`), ...said.filter(a => !a.on && has(a)).map(a => `undo ${a.k} ${a.t} by ${a.uid}`), ...notes.filter(n => !n.gone && !text(n).length).map(n => n.text), ...notes.filter(n => n.gone && text(n).length).map(n => "deleted " + n.text)],
    doubled: [...notes.filter(n => text(n).length > 1).map(n => n.text), ...said.filter(a => adds(a).length > 1).map(a => `${a.k} ${a.t}`)],
    wrong: [...S.log.filter(x => x.uid !== (did.find(a => a.t === x.t) || {}).uid), ...S.notes.filter(n => !n.text.replace(/([bc]|d+)$/, "").endsWith(`by ${n.author}`) || (n.by && n.by !== n.author))].map(x => JSON.stringify(x)),
    left: [...disk(), ...phone.tabs.flatMap(t => t.CS.sync.pending())].map(x => [x.uid, x.state, x.tries, x.error, x.path, x.status]), errors,
    shown: phone.tabs.map(t => { const p = t.CS.picksNow(EV); return p ? { st: t.run(`(plSt["${EV}"] || {}).k`) || "", ok: p.stars.size === (L.stars || []).length } : null; }) };
}

const NAMES = { S, EV, LIST, phone, openTab, worker, sleep, disk, saveList, json, sessions, setLink: f => { link = f; }, now: () => clock, eq: (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m || ""}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); } };
const Async = Object.getPrototypeOf(async () => { }).constructor;
let end = null;
(MODE === "script" ? new Async(...Object.keys(NAMES), fs.readFileSync(0, "utf8"))(...Object.values(NAMES)) : day(+STEPS || 60, FULL === "full")).then(v => { end = { v }; }, e => { end = { e }; });
(async () => {
  while (!end) {
    for (let i = 0; i < 2 && !end; i++) await new Promise(r => setImmediate(r));
    if (end) break; if (!timers.length) { console.error("nothing left to wait for"); process.exit(1); }
    let k = 0; for (let i = 1; i < timers.length; i++) if (timers[i].at < timers[k].at || (timers[i].at === timers[k].at && timers[i].id < timers[k].id)) k = i;
    const t = timers.splice(k, 1)[0]; clock = Math.max(clock, t.at); if (!t.who || !t.who.dead) t.f();
  }
  if (end.e) { console.error(end.e.stack || end.e); process.exit(1); }
  process.stdout.write(JSON.stringify(end.v === undefined ? null : end.v)); process.exit(0);
})();
