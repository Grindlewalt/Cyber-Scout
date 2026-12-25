// Loads the web app's shell (app.js, jump.js, …) without a browser: a stand-in DOM that accepts anything, real everything else.
// node web_shell.cjs <web dir> "<expression>" with {files: [name...], api: {path: json}} on stdin -> prints the value as JSON
const fs = require("fs"), vm = require("vm"), path = require("path");
const [, , dir, expr] = process.argv, opt = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const any = () => { const t = function () { }; const store = {};
  return new Proxy(t, { get: (o, k) => k === Symbol.toPrimitive ? () => "" : k === Symbol.iterator ? function* () { } : k === "then" ? undefined : k in store ? store[k] : k === "length" ? 0 : k === "forEach" || k === "map" ? () => [] : (store[k] = any()),
    set: (o, k, v) => { store[k] = v; return true; }, apply: () => any(), construct: () => any(), has: () => true, deleteProperty: () => true }); };
const ls = {}, fetched = [];
const storage = { getItem: k => k in ls ? ls[k] : null, setItem: (k, v) => { ls[k] = String(v); }, removeItem: k => { delete ls[k]; }, key: () => null, length: 0 };
const document = any(); document.querySelectorAll = () => []; document.createElement = () => any();
const heard = {}; document.addEventListener = (t, f) => { (heard[t] = heard[t] || []).push(f); };      // heard: {event: [the document's listeners]}
const win = { console: { log() { }, warn() { }, error() { }, info() { } }, document, navigator: { platform: "", userAgent: "" }, localStorage: storage, sessionStorage: storage, URL, URLSearchParams, AbortController, Response, Headers, Date, Math, JSON, Promise, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() { }, queueMicrotask,
  requestAnimationFrame: () => 0, performance, matchMedia: () => ({ matches: false, addEventListener() { } }), addEventListener() { }, removeEventListener() { }, dispatchEvent() { }, CustomEvent: class { }, Event: class { }, Image: class { }, MutationObserver: class { observe() { } disconnect() { } },
  ResizeObserver: class { observe() { } disconnect() { } }, IntersectionObserver: class { observe() { } disconnect() { } }, history: { replaceState() { } }, getComputedStyle: () => any(), scrollTo() { }, CSS: { escape: s => s }, innerWidth: 1280, innerHeight: 800,
  location: { hash: opt.hash || "#/", pathname: "/", href: "http://x/", origin: "http://x", protocol: "http:", host: "x", replace(h) { this.hash = h; } },
  fetch: async u => { fetched.push(String(u)); const a = (opt.api || {})[String(u).replace(/^\.?\/?api\//, "")]; const v = Array.isArray(a) && a[0] === "seq" ? a[1].shift() : a;
    return v === undefined || v === null ? new Response("{}", { status: v === null ? 500 : 404 }) : new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } }); } };
win.window = win.self = win.globalThis = win; win.fetched = fetched; win.heard = heard;
const ctx = vm.createContext(win);
for (const f of opt.files || ["app.js"]) vm.runInContext(fs.readFileSync(path.join(dir, f), "utf8"), ctx, { filename: f });
Promise.resolve(vm.runInContext(`(async () => (${expr}))()`, ctx)).then(v => { process.stdout.write(JSON.stringify(v === undefined ? null : v)); process.exit(0); }, e => { console.error(e.stack); process.exit(1); });
