// Runs web/sw.js in node with a stand-in cache, network and clock (time jumps to the next timer, so 15 s take no time).
// node web_sw.cjs <web dir> with a script on stdin: an async function body with
//   net(path => null | {ms, status, body, type})   what the server does from now on (null = never answers)
//   ask(path, {nav}) -> {ms, status, src, body}    one request of the page, how long it took on that clock
//   put(cache, path, body, type), has(cache, path), sleep(ms), said (messages to the page), asked (paths that went out), now()
const fs = require("fs"), vm = require("vm"), path = require("path"), B = "http://x/";
let clock = 1.8e12, seq = 0, timers = [];
const setT = (f, ms = 0) => { const t = { at: clock + Math.max(0, ms), id: ++seq, f }; timers.push(t); return t.id; }, clearT = id => { timers = timers.filter(t => t.id !== id); };
const sleep = ms => new Promise(r => setT(r, ms));
const abs = u => new URL(typeof u === "string" ? u : u.url, B).href, store = new Map();
const cache = name => { if (!store.has(name)) store.set(name, new Map()); const m = store.get(name);
  return { match: async u => { const r = m.get(abs(u)); return r && r.clone(); }, put: async (u, r) => { m.set(abs(u), new Response(await r.clone().arrayBuffer(), { status: r.status, headers: r.headers })); }, keys: async () => [...m.keys()].map(u => ({ url: u })), delete: async u => m.delete(abs(u)) }; };
const caches = { open: async n => cache(n), has: async n => store.has(n), keys: async () => [...store.keys()], delete: async n => store.delete(n),
  match: async (u, o) => { for (const n of o && o.cacheName ? [o.cacheName] : store.keys()) { const r = store.has(n) && store.get(n).get(abs(u)); if (r) return r.clone(); } } };
let server = () => null; const said = [], asked = [], on = {};
const fetch = (u, o = {}) => new Promise((res, rej) => {
  const p = abs(u).slice(B.length), a = server(p); asked.push(p);
  if (o.signal) o.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  if (a) setT(() => res(new Response(a.body == null ? "{}" : a.body, { status: a.status || 200, headers: { "content-type": a.type || "application/json" } })), a.ms || 50); });
const self = { location: { href: B + "sw.js?v=abc" }, registration: { scope: B }, navigator: { onLine: true }, skipWaiting: async () => { }, addEventListener: (k, f) => { on[k] = f; },
  clients: { claim: async () => { }, matchAll: async () => [{ postMessage: m => said.push(m) }] } };
class Clock extends Date { static now() { return clock; } }
const ctx = vm.createContext({ self, caches, fetch, URL, Headers, Response, Blob, AbortController, setTimeout: setT, clearTimeout: clearT, Date: Clock, Promise, JSON, Set, Map, Math, console, indexedDB: { open: () => { throw new Error("no database here"); } } });
ctx.importScripts = (...l) => { for (const u of l.map(x => x.split("?")[0])) vm.runInContext(fs.readFileSync(path.join(process.argv[2], u), "utf8"), ctx, { filename: u }); };
ctx.importScripts("sw.js");
async function ask(p, o = {}) {
  const t0 = clock, req = { url: abs(p), method: o.method || "GET", mode: o.nav ? "navigate" : "cors", headers: new Headers(), destination: o.nav ? "document" : "" }; let ans;
  on.fetch({ request: req, respondWith: r => { ans = r; }, waitUntil: x => { Promise.resolve(x).catch(() => { }); } });
  if (!ans) return { native: true };
  try { const r = await ans; return { ms: clock - t0, status: r.status, src: r.headers.get("x-cs-src"), body: await r.text() }; } catch (e) { return { ms: clock - t0, error: e.name }; }
}
const run = new (Object.getPrototypeOf(async () => { }).constructor)("net", "ask", "put", "has", "sleep", "said", "asked", "now", "message", fs.readFileSync(0, "utf8"));
let end = null;
run(f => { server = f; }, ask, (n, p, body, type) => cache(n).put(p, new Response(body, { headers: { "content-type": type || "application/json", "x-cs-at": "1" } })), async (n, p) => !!(await cache(n).match(p)), sleep, said, asked, () => clock,
  m => on.message({ data: m, waitUntil: x => Promise.resolve(x).catch(() => { }) })).then(v => { end = { v }; }, e => { end = { e }; });
(async () => {
  while (!end) {
    for (let i = 0; i < 40 && !end; i++) await new Promise(r => setImmediate(r));
    if (end || !timers.length) { if (!end) { console.error("nothing left to wait for"); process.exit(1); } break; }
    timers.sort((a, b) => a.at - b.at || a.id - b.id); const t = timers.shift(); clock = Math.max(clock, t.at); t.f();
  }
  if (end.e) { console.error(end.e.stack); process.exit(1); }
  process.stdout.write(JSON.stringify(end.v === undefined ? null : end.v)); process.exit(0);
})();
