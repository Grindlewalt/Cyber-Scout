"use strict";
// picks.js: the team's picklist, for every page: stars, do-not-pick, our order, taken (alliance selection), first / second pick
// tiers, and the weights of the Custom order.
//   CS.picks(ev) -> Promise<{stars:Set, dnp:Set, taken:Set, order:[], tiers:{}, reasons:{team:text}, updated_by, updated_at, version}>
//   CS.picksNow(ev)  the same at once: the last known copy, or null
//   CS.setPick(ev, team, "star"|"dnp"|"taken"|"tier", on, {reason}) -> Promise<true|false>   sets the mark, never toggles ("tier": on = 1 | 2 | 0)
//   CS.pickButtons(ev, team, {compact, only}) -> element: star / do not pick / compare (only: ["star", …]), kept up to date by itself
//   CS.compare.get / add / remove / clear (ev, team): the teams to put side by side, with a bar at the bottom of the page
//   CS.picksText(o) -> the list as text for a chat;  the pl* functions: the Picklist page (event.js)
//   CS.draftBoard(taken, ranked, {us, alliances}) -> alliance selection so far: who is captain, who picked whom, whose turn it is
// "cs:picklist" {ev} is fired when the list or its save state changes, "cs:compare" {ev} when the compared teams change.
//
// Storage: one shared picklist per event on the server (app/v1/events/<ev>/picklists/main; strategists and admins edit,
// everyone signed in reads), with the last copy in localStorage. No server (legacy static site): localStorage only.
// Every change is a small step ("star 2910 on"), done on this device at once and sent half a second later. When someone else
// saved in between, the steps are done again on their list, so nobody's stars get lost. Only when both replaced the order or
// the weights does a strategist have to choose. Until the server has a change it is kept on this device as a draft
// (cyberscout:picks:unsaved:<ev>:<user>) and the page says why it isn't saved. Every saved version stays restorable (History).
window.CS = window.CS || { routes: {}, globalRoutes: {}, navItems: [] };     // may load before app.js
const PL_NAME = "main";
// per event: what the server last said, the list as shown here, the steps it doesn't have yet, the save state
const plMeta = {}, plData = {}, plOps = {}, plSt = {}, plTimers = {}, plChain = {}, plGet = {}, plSeen = {}, plHold = {}, plTouched = {};
const plKey = ev => "cyberscout:picks:" + ev;
const plPath = ev => `events/${ev}/picklists/${PL_NAME}`;
const plShared = () => !!(CS.platform && CS.user);
const plDraftKey = ev => `cyberscout:picks:unsaved:${ev}:${CS.user ? CS.user.id ?? CS.user.username : ""}`;
const plDraft = ev => { const x = plShared() ? lsGet(plDraftKey(ev), null) : null; return x && x.data && typeof x.data === "object" ? x : null; };
const plDropDraft = ev => { try { localStorage.removeItem(plDraftKey(ev)); } catch (e) { } };
// who may change the shared list: strategists and admins; during lockdown only admins (the server checks both)
const plLocked = () => !!(CS.session && CS.session.lockdown) && !CS.can("admin");
const plCanEdit = () => !plShared() || (CS.can("strategist") && !plLocked());
const PL_RO = () => plLocked() ? "Lockdown is on: an admin made everything read-only, so the picklist can't be changed right now." : "Only strategists and admins change the team's picklist.";
// saves waiting in the offline outbox (sync.js: this browser's, or the Client's), oldest first
const plQueued = ev => CS.sync && CS.sync.pending ? CS.sync.pending(x => x.method === "PUT" && x.path === plPath(ev) && !!(x.body && x.body.data)) : [];
const plBusy = ev => !!(plTimers[ev] || plChain[ev]);
const plCur = r => ({ version: r.version, by: r.updated_by, at: r.updated_at, data: r.data });
const plMe = u => !!(u && CS.user && u.id != null && u.id === CS.user.id);
const plWho = u => plMe(u) ? "You" : (u && u.display_name) || "Someone";
const plStop = t => /[.!?]$/.test(t = String(t || "").trim()) ? t : t + ".";
function plAgo(t) {
  if (!t) return "";
  const s = Date.now() / 1000 - t, x = new Date(t * 1000);
  if (s < 45) return "just now";
  if (s < 5400) return `${Math.max(1, Math.round(s / 60))} min ago`;
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][x.getDay()] + " " + x.toTimeString().slice(0, 5);
  return s < 6 * 86400 ? day : x.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + x.toTimeString().slice(0, 5);
}

// ---------------------------------------------------------------- the list as data, and the steps that change it
const PL_TEAM = /^frc\d{1,5}[A-Z]?$/;
/** a list from anywhere (server, localStorage, an outbox) -> its known fields, checked. Fields it doesn't have stay away where
 *  that means something: weights nobody set are not "the default weights" for the server's comparison */
function plNorm(d) {
  d = d && typeof d === "object" ? d : {};
  const teams = v => Array.isArray(v) ? v.filter((t, i) => PL_TEAM.test(t) && v.indexOf(t) === i) : [];
  const o = { stars: teams(d.stars), dnp: teams(d.dnp), order: teams(d.order), taken: teams(d.taken), tiers: {} };
  for (const [t, v] of Object.entries(d.tiers || {})) if (PL_TEAM.test(t) && (v === 1 || v === 2)) o.tiers[t] = v;
  if (d.weights && typeof d.weights === "object") o.weights = { ...d.weights };
  return o;
}
const plEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const PL_LIST = { star: "stars", dnp: "dnp", taken: "taken" };
/** one step on list d (changed in place): {k: "star"|"dnp"|"taken", t, on} | {k: "tier", t, on: 1|2|0} |
 *  {k: "move", t, to, after} | {k: "order"|"weights", v, was}. false = it doesn't fit: someone else changed the order or the
 *  weights since `was`, so a strategist has to choose */
function plApply(d, o) {
  if (PL_LIST[o.k]) { const l = d[PL_LIST[o.k]], i = l.indexOf(o.t); if (o.on && i < 0) l.push(o.t); else if (!o.on && i >= 0) l.splice(i, 1); return true; }
  if (o.k === "tier") { if (o.on) d.tiers[o.t] = o.on; else delete d.tiers[o.t]; return true; }
  if (o.k === "move") {
    const l = d.order.filter(t => t !== o.t), i = l.indexOf(o.to);
    if (i < 0) return false;
    l.splice(i + (o.after ? 1 : 0), 0, o.t); d.order = l; return true;
  }
  if (o.k !== "order" && o.k !== "weights") return false;         // "all": a whole list kept by an older version of this page
  const cur = o.k === "order" ? d.order : plWeights(d.weights), was = o.k === "order" ? o.was || [] : plWeights(o.was);
  if (!plEq(cur, was) && !plEq(cur, o.k === "order" ? o.v : plWeights(o.v))) return false;
  d[o.k] = o.k === "order" ? [...o.v] : { ...o.v }; return true;
}
/** the steps from list a to list b (a page that hands over a whole list: plSave) */
function plSteps(a, b) {
  const out = [];
  for (const [k, f] of Object.entries(PL_LIST)) {
    b[f].forEach(t => { if (!a[f].includes(t)) out.push({ k, t, on: true }); });
    a[f].forEach(t => { if (!b[f].includes(t)) out.push({ k, t, on: false }); });
  }
  new Set([...Object.keys(a.tiers), ...Object.keys(b.tiers)]).forEach(t => { if (a.tiers[t] !== b.tiers[t]) out.push({ k: "tier", t, on: b.tiers[t] || 0 }); });
  if (!plEq(a.order, b.order)) out.push({ k: "order", v: b.order, was: a.order });
  if (b.weights && !plEq(plWeights(a.weights), plWeights(b.weights))) out.push({ k: "weights", v: b.weights, was: a.weights || null });
  return out;
}
/** a mark set twice counts once: the last word */
const plTidy = ops => ops.filter((o, i) => !o.t || o.k === "move" || !ops.slice(i + 1).some(x => x.k === o.k && x.t === o.t));

// a vs b: the teams only a has starred / marked do-not-pick / taken; whether tiers, the order or the weights differ
function plDiff(a, b) {
  a = plNorm(a); b = plNorm(b);
  const only = k => a[k].filter(t => !b[k].includes(t)).map(num), srt = x => Object.entries(x).sort();
  return { stars: only("stars"), dnp: only("dnp"), taken: only("taken"), tiers: !plEq(srt(a.tiers), srt(b.tiers)), order: !plEq(a.order, b.order),
    weights: !plEq(plWeights(a.weights), plWeights(b.weights)) };
}
const plSame = (a, b) => { const n = x => x.stars.length + x.dnp.length + x.taken.length, d = plDiff(a, b); return !n(d) && !n(plDiff(b, a)) && !d.order && !d.weights && !d.tiers; };
// what changed from version `prev` to `cur`, in words (History)
function plChanges(prev, cur) {
  cur = plNorm(cur);
  if (!prev) return [`started the list: ${cur.stars.length} starred, ${cur.dnp.length} do-not-pick${cur.order.length ? ", with our order" : ""}`];
  const add = plDiff(cur, prev), rem = plDiff(prev, cur), out = [];
  if (add.stars.length) out.push("starred " + add.stars.join(", "));
  if (rem.stars.length) out.push("unstarred " + rem.stars.join(", "));
  if (add.dnp.length) out.push("do-not-pick " + add.dnp.join(", "));
  if (rem.dnp.length) out.push("cleared do-not-pick " + rem.dnp.join(", "));
  if (add.taken.length) out.push("taken " + add.taken.join(", "));
  if (rem.taken.length) out.push("not taken " + rem.taken.join(", "));
  if (add.tiers) out.push("changed first / second picks");
  if (add.order) out.push(cur.order.length ? "changed our order" : "cleared our order");
  if (add.weights) out.push("changed the weights");
  return out.length ? out : ["no change"];
}
const PL_DEFAULT = { blend: 4, made: 0, acc: 0, automade: 0, cycle: 0, climb: 0, defs: 0 };
// weights come from the shared server picklist or localStorage: only the known keys, each a number in 0..5 (security
// audit: never render a stored value as markup, in value="" or as the shown number)
const plWeight = v => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(5, n)) : 0; };
const plWeights = w => { w = w && "blend" in w ? w : {}; return Object.fromEntries(Object.keys(PL_DEFAULT).map(k => [k, plWeight(k in w ? w[k] : PL_DEFAULT[k])])); };

// ---------------------------------------------------------------- loading and saving
// state of the shared list: saved | saving | queued (offline outbox) | error {why} | conflict {cur} | loaderr {why};
// pages hear about changes through the "cs:picklist" event (and an optional per-call status callback)
function plTell(ev, s, on) {
  plSt[ev] = s;
  if (on && on.status) on.status(s);
  document.dispatchEvent(new CustomEvent("cs:picklist", { detail: { ev } }));
}
const plKeep = ev => { const d = plData[ev]; if ((plMeta[ev] || {}).version != null || !plSame(d, {})) lsSet(plKey(ev), d); };      // (an empty list nobody saved leaves no trace)
/** the team's list from the server, null = there is none yet. A device that never saw one asks the list of lists: the answer to
 *  "none" is then an empty list, not an error in the console on every page */
async function plAsk(ev) {
  if ((plMeta[ev] || {}).version == null && lsGet(plKey(ev), null) == null) return ((await CS.app("GET", `events/${ev}/picklists`)) || []).find(x => x.name === PL_NAME) || null;
  try { return await CS.app("GET", plPath(ev)); } catch (e) { if (e.status === 404) return null; throw e; }
}
/** the server's copy is the list now, with the steps it doesn't have yet done again on top. false = they don't fit any more */
function plRebase(ev, cur) {
  const d = plNorm(cur.data);
  if (plData[ev] && (plOps[ev] || []).length && plSame(cur.data, plData[ev])) plOps[ev] = [];         // it already has them
  if (!(plOps[ev] || []).every(o => plApply(d, o))) return false;
  plMeta[ev] = cur; plData[ev] = d; plKeep(ev); return true;
}
function plStore(ev, why) {      // the draft: what this device still has to get to the server
  const dr = plDraft(ev), m = plMeta[ev] || {};
  if (!(plOps[ev] || []).length) return plDropDraft(ev);
  lsSet(plDraftKey(ev), { data: plData[ev], ops: plOps[ev], base: m.version ?? null, at: Date.now(), why: why || (dr && dr.why) });
}
/** -> the list as {stars, dnp, order, taken, tiers, weights} (a copy), fresh from the server; plSt[ev] says how that went */
async function plLoad(ev) {
  const mine = () => plNorm(plData[ev] = plNorm(plData[ev] || lsGet(plKey(ev), {})));
  if (!plShared()) { plData[ev] = null; plSt[ev] = { k: "saved" }; return mine(); }
  let cur;
  try { const r = await plAsk(ev); cur = r ? plCur(r) : { version: null, data: lsGet(plKey(ev), {}) }; }       // none yet: the first change creates it from this browser's list
  catch (e) {      // can't tell what the team's list is: show this device's copy, and send nothing until it loads
    if (!plMeta[ev]) plMeta[ev] = { version: null, data: null };
    if (plMeta[ev].version == null && !plBusy(ev)) plTell(ev, { k: "loaderr", why: CS.writeErr ? CS.writeErr(e) : e.message });
    return mine();
  }
  plSeen[ev] = Date.now();
  const m = plMeta[ev], q = plQueued(ev), dr = plDraft(ev);
  if (m && m.version != null && (cur.version == null || cur.version < m.version)) cur = m;        // a saved copy older than what this page already had
  if (!plCanEdit()) { plOps[ev] = []; plRebase(ev, cur); plSt[ev] = { k: "saved" }; }           // read-only: the team's list as it is
  else if (plBusy(ev)) { if (!plRebase(ev, cur)) plSt[ev] = { k: "conflict", cur }; }                // a save from this page is on its way
  else if (q.length) { plOps[ev] = []; plMeta[ev] = cur; plData[ev] = plNorm(q[q.length - 1].body.data); plKeep(ev); plSt[ev] = { k: "queued" }; }    // made offline, not sent yet
  else if (dr) {        // a change that never reached the server: an error, or the page closed mid-save
    // (a draft from before the steps were kept: work them out, when nobody saved since)
    plOps[ev] = Array.isArray(dr.ops) ? dr.ops : (dr.base ?? null) === cur.version ? plSteps(plNorm(cur.version == null ? {} : cur.data), plNorm(dr.data)) : [{ k: "all" }];
    if (!plRebase(ev, cur)) { plMeta[ev] = m || cur; plData[ev] = plNorm(dr.data); plSt[ev] = plSame(dr.data, cur.data) ? { k: "saved" } : { k: "conflict", cur }; }
    else plSt[ev] = plOps[ev].length ? { k: "error", why: dr.why || "It wasn't sent before the page was closed." } : { k: "saved" };
    if (plSt[ev].k === "saved") { plOps[ev] = []; plMeta[ev] = cur; plDropDraft(ev); }
  } else { plOps[ev] = []; plRebase(ev, cur); plSt[ev] = { k: "saved" }; }
  return plNorm(plData[ev]);
}
/** plLoad, one at a time: ten buttons on a page ask once */
const plFirst = ev => plGet[ev] || (plGet[ev] = plLoad(ev).finally(() => { plGet[ev] = null; }));
const plNeed = ev => !plMeta[ev] || (plShared() && (plSt[ev] || {}).k === "loaderr" && !plBusy(ev));
/** do these steps on the list and send them. on = {status(s)}: called whenever the save state changes */
function plEdit(ev, ops, on) {
  if (!plCanEdit()) return false;
  const d = plData[ev] = plNorm(plData[ev] || lsGet(plKey(ev), {}));
  const has = o => PL_LIST[o.k] ? d[PL_LIST[o.k]].includes(o.t) === !!o.on : o.k === "tier" && (d.tiers[o.t] || 0) === (o.on || 0);
  ops = ops.filter(o => !has(o) && plApply(d, o));
  if (!ops.length) return true;                                   // it was like that already
  plKeep(ev);
  if (!plShared()) { plTell(ev, { k: "saved" }, on); return true; }
  plOps[ev] = plTidy([...(plOps[ev] || []), ...ops]); plStore(ev);
  const s = plSt[ev] || {};
  if (s.k === "conflict" || s.k === "loaderr") { plTell(ev, s, on); return s.k !== "loaderr"; }      // held until the strategist picks a version / the list loads
  plTell(ev, { k: "saving" }, on);
  clearTimeout(plTimers[ev]);
  plTimers[ev] = setTimeout(() => { plTimers[ev] = 0; plSend(ev, on); }, 500);
  return true;
}
/** a whole list at once: what changed in it becomes steps */
const plSave = (ev, st, on) => plEdit(ev, plSteps(plNorm(plData[ev] || {}), plNorm(st)), on);
function plBody(ev) {
  const d = plData[ev], m = plMeta[ev] || {}, was = m.data || {}, data = { stars: d.stars, dnp: d.dnp, order: d.order };
  if (d.weights) data.weights = d.weights;
  if (d.taken.length || was.taken) data.taken = d.taken;                 // sent once somebody uses them
  if (Object.keys(d.tiers).length || was.tiers) data.tiers = d.tiers;
  const b = { data, base_version: m.version ?? 0 };                    // 0 = there was no list: never replaces one made meanwhile
  // what this device last saw of the per-team marks, so the server can tell what changed here even if the save waits in an outbox
  if (m.version != null && (data.taken || data.tiers)) b.base_marks = { taken: was.taken || [], tiers: was.tiers || {} };
  return b;
}
// one PUT at a time per event: the next one is based on the version the previous one created
function plSend(ev, on) {
  const run = async () => {
    if (!(plOps[ev] || []).length) { if ((plSt[ev] || {}).k === "saving") plTell(ev, { k: "saved" }, on); return; }
    for (let i = 0; ; i++) {
      const sent = new Set(plOps[ev]);
      try {
        const r = await CS.app("PUT", plPath(ev), plBody(ev));
        plOps[ev] = (plOps[ev] || []).filter(o => !sent.has(o)); plStore(ev);
        if (r && r.queued) return plTell(ev, { k: "queued" }, on);           // offline: kept in the outbox (sync.js), sent when the server is back
        plSeen[ev] = Date.now();
        if (!plRebase(ev, plCur(r))) return plTell(ev, { k: "conflict", cur: plCur(r) }, on);
        plStore(ev);
        if (!plTimers[ev]) plTell(ev, { k: "saved" }, on);
        return;
      } catch (e) {
        const cur = e.status === 409 && e.data && e.data.detail && e.data.detail.current;
        if (cur && i < 4 && plRebase(ev, plCur(cur))) { plStore(ev); continue; }     // someone saved first: our steps go on top of theirs
        clearTimeout(plTimers[ev]); plTimers[ev] = 0;
        if (cur) return plTell(ev, { k: "conflict", cur: plCur(cur) }, on);
        const why = CS.writeErr ? CS.writeErr(e) : e.message; plStore(ev, why);
        return plTell(ev, { k: "error", why, status: e.status }, on);
      }
    }
  };
  const p = (plChain[ev] || Promise.resolve()).then(run);
  plChain[ev] = p; p.finally(() => { if (plChain[ev] === p) plChain[ev] = null; });
  return p;
}
// adopt a server copy as the list (take theirs, restore, a newer save seen by polling): drops this device's draft
function plAdopt(ev, cur, more) {
  clearTimeout(plTimers[ev]); plTimers[ev] = 0;
  plOps[ev] = []; plDropDraft(ev); plRebase(ev, plCur(cur));
  plTell(ev, { k: "saved", ...more });
}
/** a conflict decided: whose order (and weights) stays. The other steps made here (stars, marks) go on top either way */
function plChoose(ev, mine) {
  const cur = (plSt[ev] || {}).cur; if (!cur) return;
  const own = plData[ev]; let d = plNorm(cur.data);
  for (const o of plOps[ev] || []) {
    if (plApply(d, o) || !mine) continue;
    if (o.k === "all") d = plNorm(own); else if (o.k === "weights") d.weights = { ...own.weights }; else d.order = [...own.order];
  }
  plMeta[ev] = cur; plOps[ev] = plSteps(plNorm(cur.data), d); plData[ev] = d; plKeep(ev); plStore(ev);
  plTell(ev, { k: "saving" }); return plSend(ev);
}
/** drop what this device didn't get to the server: back to the team's list */
function plDiscard(ev) { const m = plMeta[ev] || {}; plOps[ev] = []; plDropDraft(ev); plRebase(ev, { ...m, data: m.version == null ? {} : m.data }); plTell(ev, { k: "saved" }); }
/** send again after an error */
function plRetry(ev) { plTell(ev, { k: "saving" }); return plSend(ev); }
// another strategist's change shows up without a reload: every 20 s, and when the tab comes back. plHold[ev] = the Picklist
// page's "not now" (a row is being dragged, someone is typing)
async function plPoll(ev) {
  const quiet = () => (plSt[ev] || {}).k === "saved" && !plBusy(ev) && !(plHold[ev] && plHold[ev]());
  if (!plShared() || document.hidden || !plMeta[ev]) return;
  if ((plSt[ev] || {}).k === "loaderr") {
    await plFirst(ev); const k = plSt[ev].k;
    if (k === "error" && plTouched[ev]) plRetry(ev); else if (k !== "loaderr") plTell(ev, plSt[ev]);       // changed here while it was out of reach: send it now
    return;
  }
  if (!quiet()) return;
  const m = plMeta[ev];
  let r; try { r = await plAsk(ev); } catch (e) { return; }
  plSeen[ev] = Date.now();
  if (r && r.version != null && r.version > (m.version ?? -1) && plMeta[ev] === m && quiet()) plAdopt(ev, r, { fresh: !plMe(r.updated_by) });
}
CS.picklist = {
  /** sync.js: the user chose a side of a conflict */
  adopt(ev, cur) { plAdopt(ev, cur); },
};
(function () {
  const evNow = () => (location.hash.replace(/^#\/?/, "").split("/")[0]) || "";
  const tick = () => { if (!document.hidden) plPoll(evNow()); };
  setInterval(tick, 20000); addEventListener("focus", tick);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return tick();
    for (const ev in plTimers) if (plTimers[ev]) { clearTimeout(plTimers[ev]); plTimers[ev] = 0; plSend(ev); }        // a phone may close the page now: don't wait for the half second
  });
  // a queued save was sent (sync.js)
  document.addEventListener("cs:sent", e => {
    const d = e.detail || {}, m = /^events\/([^/]+)\/picklists\/main$/.exec(d.path || "");
    if (!m || !d.data || d.data.version == null) return;
    const ev = decodeURIComponent(m[1]);
    if (!plData[ev] || plQueued(ev).length) { plMeta[ev] = plCur(d.data); return; }
    if (plRebase(ev, plCur(d.data)) && (plSt[ev] || {}).k === "queued") plTell(ev, { k: "saved" });
  });
  // offline changes (CLIENT-4): the Client's outbox arrives a moment after the page; show what's waiting on top of the server copy
  document.addEventListener("cs:outbox", () => {
    for (const ev in plMeta) {
      const q = plQueued(ev), s = (plSt[ev] || {}).k;
      if (q.length && (s === "saved" || s === "queued") && !plBusy(ev)) {
        const d = plNorm(q[q.length - 1].body.data), same = plData[ev] && plSame(d, plData[ev]);
        plData[ev] = d; plKeep(ev); if (!same || s !== "queued") plTell(ev, { k: "queued" });
      } else if (!q.length && s === "queued") { plTell(ev, { k: "saved" }); plPoll(ev); }
    }
  });
  // a change made on another page that couldn't be saved says so there (the Picklist page shows it itself)
  const told = {};
  document.addEventListener("cs:picklist", e => {
    const ev = e.detail.ev, s = plSt[ev] || {}, bad = s.k === "error" || s.k === "conflict" || s.k === "loaderr";
    if (!bad) { if (s.k === "saved") told[ev] = ""; return; }
    if (!plTouched[ev] || told[ev] === s.k || !CS.toast || document.getElementById("plalert")) return;
    told[ev] = s.k;
    CS.toast(s.k === "conflict" ? `Not saved: ${plWho(s.cur && s.cur.by)} changed the picklist's order meanwhile. Choose which one to keep.` : `Picklist change not saved: ${plStop(s.why)} It's kept on this device.`,
      { kind: s.k === "conflict" ? "warn" : "bad", action: "Open picklist", fn: () => { location.hash = `#/${ev}/selection/picklist`; } });
  });

  // ---------------------------------------------------------------- the list for other pages
  const WHY = /^do not pick:\s*(\S.*)/i;
  /** why a team is on the do-not-pick list: its newest note that starts with "Do not pick:" */
  const reasons = ev => {
    const N = CS.notesNow ? CS.notesNow(ev) : null, out = {};
    if (N) for (const t of plData[ev].dnp) for (const n of N.byTeam[t] || []) { const m = WHY.exec(String(n.text || "").split("\n")[0]); if (m) { out[t] = m[1].trim(); break; } }
    return out;
  };
  CS.picksNow = ev => {
    if (!plData[ev]) { const x = lsGet(plKey(ev), null); if (!x) return null; plData[ev] = plNorm(x); }
    const d = plData[ev], m = plMeta[ev] || {};
    return { stars: new Set(d.stars), dnp: new Set(d.dnp), taken: new Set(d.taken), order: [...d.order], tiers: { ...d.tiers }, reasons: reasons(ev),
      updated_by: m.by || null, updated_at: m.at || null, version: m.version ?? null };
  };
  CS.picks = async ev => {
    if (plNeed(ev)) await plFirst(ev); else if (Date.now() - (plSeen[ev] || 0) > 20000) plPoll(ev);
    // the reasons are notes: worth a short wait, not worth holding the page (cs:notes says when they arrive)
    if (plData[ev].dnp.length && CS.notesAll) await Promise.race([CS.notesAll(ev).catch(() => null), new Promise(r => setTimeout(r, 1500))]);
    return CS.picksNow(ev);
  };
  const addNote = (ev, body) => CS.notesAdd ? CS.notesAdd(ev, body) : CS.app("POST", `events/${ev}/notes`, body);
  CS.setPick = async (ev, team, kind, on, o = {}) => {
    if (!PL_TEAM.test(team)) return false;
    if (!plCanEdit()) { if (CS.toast) CS.toast(PL_RO()); return false; }
    if (plNeed(ev)) await plFirst(ev);            // on top of the team's newest list, not of an old copy in this browser
    plTouched[ev] = 1;
    const ok = plEdit(ev, [{ k: kind, t: team, on: kind === "tier" ? on || 0 : !!on }]);
    const why = String(o.reason || "").replace(/\s+/g, " ").trim();
    if (ok && kind === "dnp" && on && why && plShared())
      await addNote(ev, { team, text: `Do not pick: ${why}` }).catch(e => { if (CS.toast) CS.toast(`The reason isn't saved: ${CS.writeErr ? CS.writeErr(e) : e.message}`, { kind: "bad" }); });
    return ok;
  };
  /** after a team was marked: why? One line, optional; it becomes a normal note on the team */
  CS.askPickReason = async (ev, team) => {
    if (!CS.ask || !plShared()) return "";
    style();
    const p = CS.picksNow(ev), old = p && p.reasons[team] || "";
    const why = await CS.ask({ title: `${esc(num(team))}: why not?`, ok: "Save reason", cancel: "Skip",
      html: `<p class="small muted" style="margin-top:0">Marked do not pick. A reason is optional: it's saved as a note on the team and goes with the copied list.</p>
        <div class="pk-why" role="group" aria-label="Common reasons">${["Breaks down", "Tips over", "Penalties", "Doesn't fit our plan"].map(x => `<button type="button" class="chip">${x}</button>`).join("")}</div>
        <input class="csin" autofocus maxlength="200" aria-label="Reason (optional)" placeholder="One line" value="${esc(old)}" autocomplete="off" enterkeyhint="done">`,
      mount: b => { const i = b.querySelector("input"), ok = b.querySelector("[data-ok]");
        b.querySelectorAll(".pk-why button").forEach(x => x.onclick = () => { i.value = i.value.trim() ? `${i.value.trim()}, ${x.textContent.toLowerCase()}` : x.textContent; i.focus(); });
        i.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); ok.click(); } }; },
      value: b => b.querySelector("input").value });
    if (typeof why === "string" && why.trim() && why.trim() !== old) await CS.setPick(ev, team, "dnp", true, { reason: why });
    return typeof why === "string" ? why.trim() : "";
  };

  // ---------------------------------------------------------------- star / do not pick / compare, next to any team
  const css = `
  .pk-btns { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .pk-btns button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
  .pk-btns svg { width: 17px; height: 17px; flex: none; }
  .pk-btns.pk-c { gap: 0; flex-wrap: nowrap; }
  .pk-btns.pk-c button { width: 34px; height: 34px; min-height: 0; padding: 0; border-color: transparent; background: none; color: var(--ink-3); }
  .pk-btns.pk-c button:hover { background: var(--hover); color: var(--ink); }
  .pk-btns .pk-star.on { color: var(--caution); } .pk-btns:not(.pk-c) .pk-star.on { border-color: var(--caution-line); background: var(--caution-tint); }
  .pk-btns .pk-dnp.on { color: var(--bad); } .pk-btns:not(.pk-c) .pk-dnp.on { border-color: color-mix(in srgb, var(--bad) 45%, var(--line)); }
  .pk-btns .pk-cmp.on { color: var(--accent); } .pk-btns:not(.pk-c) .pk-cmp.on { border-color: var(--accent); background: var(--accent-tint); color: var(--ink); }
  .pk-mk { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-foot); font-weight: 600; } .pk-mk.star { color: var(--caution); } .pk-mk.dnp { color: var(--bad); }
  .pk-r { flex-basis: 100%; font-size: var(--fs-foot); color: var(--ink-2); overflow-wrap: anywhere; }
  .pk-why { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: var(--sp-3); } .cs-ask .pk-why + input { width: 100%; font-size: 16px; min-height: 44px; }
  .pk-tray { position: fixed; z-index: 28; left: 50%; bottom: 16px; transform: translateX(-50%); max-width: calc(100vw - 24px); display: flex; align-items: center; gap: 6px;
    padding: 6px 6px 6px 14px; border: 1px solid var(--line-strong); border-radius: var(--r-p); background: var(--surface); color: var(--ink); box-shadow: var(--shadow-pop); }
  .pk-tray[hidden] { display: none; }
  .pk-xs { display: flex; gap: 6px; min-width: 0; overflow-x: auto; scrollbar-width: none; } .pk-xs button { flex: none; }
  .pk-tray .pk-l { font-size: var(--fs-foot); color: var(--ink-2); }
  .pk-tray button.pk-x { display: inline-flex; align-items: center; gap: 4px; padding: 0 8px; min-height: 36px; font-weight: 600; font-variant-numeric: tabular-nums; } .pk-tray button.pk-x svg { width: 13px; height: 13px; color: var(--ink-3); }
  .pk-tray a.pk-go { display: inline-flex; align-items: center; min-height: 36px; padding: 0 14px; border-radius: var(--r-s); background: var(--accent-fill); color: var(--on-accent); font-weight: 600; white-space: nowrap; }
  .pk-tray a.pk-go[aria-disabled] { background: none; color: var(--ink-3); font-weight: 500; padding: 0 6px; }
  .pk-tray .pk-clr { border: 0; background: none; color: var(--ink-2); min-height: 36px; padding: 0 8px; }
  body.pk-pad #app { padding-bottom: 84px; }
  @media (pointer: coarse) { .pk-btns.pk-c button { width: 44px; height: 44px; } .pk-btns:not(.pk-c) button, .pk-tray button.pk-x, .pk-tray a.pk-go, .pk-tray .pk-clr { min-height: 44px; } .pk-why .chip { min-height: 40px; } }
  @media (max-width: 760px) { .pk-tray { left: 12px; right: 12px; transform: none; bottom: calc(72px + env(safe-area-inset-bottom)); padding-left: 10px; } .pk-tray .pk-l { display: none; } .pk-tray .pk-go { margin-left: auto; } }
  @media (max-width: 480px) { .pk-tray .pk-clr { display: none; } .pk-tray button.pk-x { padding: 0 6px; } .pk-tray a.pk-go { padding: 0 10px; } }
  @media print { .pk-tray { display: none !important; } }`;
  const style = () => { if (document.getElementById("pk-css")) return; const s = document.createElement("style"); s.id = "pk-css"; s.textContent = css; document.head.appendChild(s); };

  const B = { star: { icon: "star", name: "Star", on: "Starred", tip: n => `Star ${n}`, tipOn: n => `${n} is starred. Tap to remove the star` },
    dnp: { icon: "ban", name: "Do not pick", on: "Do not pick", tip: n => `Mark ${n} do not pick`, tipOn: n => `${n} is marked do not pick. Tap to clear it` },
    cmp: { icon: "compare", name: "Compare", on: "Comparing", tip: n => `Add ${n} to the comparison`, tipOn: n => `Take ${n} out of the comparison` } };
  const isOn = (ev, t, k) => k === "cmp" ? CS.compare.get(ev).includes(t) : !!plData[ev] && plData[ev][PL_LIST[k]].includes(t);
  function paint(el) {
    const ev = el.dataset.ev, t = el.dataset.team, n = num(t), small = el.classList.contains("pk-c"), edit = plCanEdit();
    if (!plData[ev]) CS.picksNow(ev);
    el.querySelectorAll("[data-pk]").forEach(b => {
      const k = b.dataset.pk, on = isOn(ev, t, k), d = B[k];
      if (b.tagName === "SPAN") { b.hidden = !on; return; }                       // read-only: a mark, not a button
      if (b.getAttribute("aria-pressed") === String(on) && b.firstChild) return;
      b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); b.title = on ? d.tipOn(n) : d.tip(n); b.setAttribute("aria-label", `${d.name} ${n}`);
      b.innerHTML = CS.icon(k === "star" && on ? "starOn" : d.icon) + (small ? "" : `<span>${on ? d.on : d.name}</span>`);
    });
    const r = el.querySelector(".pk-r");
    if (r) { const why = !edit || isOn(ev, t, "dnp") ? (CS.picksNow(ev) || { reasons: {} }).reasons[t] || "" : ""; r.hidden = !why; r.textContent = why ? `Do not pick: ${why}` : ""; }
  }
  const paintAll = ev => document.querySelectorAll(".pk-btns").forEach(el => { if (!ev || el.dataset.ev === ev) paint(el); });
  CS.pickButtons = (ev, team, o = {}) => {
    style();
    const el = document.createElement("span"), edit = plCanEdit(); el.className = `pk-btns${o.compact ? " pk-c" : ""}`; el.dataset.ev = ev; el.dataset.team = team;
    if (!PL_TEAM.test(team)) return el;
    el.setAttribute("role", "group"); el.setAttribute("aria-label", `Picklist marks for ${num(team)}`);
    const btn = k => edit || k === "cmp" ? `<button type="button" class="pk-${k}" data-pk="${k}"></button>`
      : `<span class="pk-mk ${k}" data-pk="${k}" hidden title="${B[k].on}">${CS.icon(k === "star" ? "starOn" : "ban")}<span class="${o.compact ? "vh" : ""}">${B[k].on}</span></span>`;
    el.innerHTML = (o.only || ["star", "dnp", "cmp"]).map(btn).join("") + (o.compact ? "" : `<span class="pk-r" hidden></span>`);
    el.onclick = async e => {
      const b = e.target.closest("button[data-pk]"); if (!b) return;
      e.preventDefault(); e.stopPropagation();                                 // the row or card around it has its own click
      const k = b.dataset.pk, on = b.getAttribute("aria-pressed") !== "true";
      if (k === "cmp") { if (on) await CS.compare.add(ev, team); else CS.compare.remove(ev, team); return; }
      // what the button showed is what the tap means: on or off, whatever a teammate did meanwhile
      b.setAttribute("aria-pressed", on); b.classList.toggle("on", on);
      const ok = await CS.setPick(ev, team, k, on);
      b.removeAttribute("aria-pressed"); paint(el);
      if (ok && k === "dnp" && on) CS.askPickReason(ev, team);
    };
    paint(el);
    if (plNeed(ev)) CS.picks(ev).then(() => paintAll(ev), () => { });
    return el;
  };

  // ---------------------------------------------------------------- compare: up to four teams, on this device
  const CMP = 4, cmpKey = ev => "cyberscout:cmp:" + ev;
  const cmpGet = ev => { const l = lsGet(cmpKey(ev), []); return (Array.isArray(l) ? l : []).filter(t => PL_TEAM.test(t)).slice(0, CMP); };
  const cmpSet = (ev, l) => { lsSet(cmpKey(ev), l.slice(0, CMP)); document.dispatchEvent(new CustomEvent("cs:compare", { detail: { ev } })); return l; };
  CS.compare = { max: CMP, get: cmpGet,
    async add(ev, team) {
      const l = cmpGet(ev); if (l.includes(team) || !PL_TEAM.test(team)) return true;
      if (l.length < CMP) { cmpSet(ev, [...l, team]); return true; }
      const out = CS.ask ? await CS.ask({ title: "Four teams fit side by side", ok: "Swap", html: `<p style="margin-top:0">Which one should ${esc(num(team))} replace?</p><div class="chips pk-why" role="radiogroup" aria-label="Replace">${l.map((t, i) => `<label class="chip"><input type="radio" name="pkout" value="${esc(t)}"${i ? "" : " checked"}> ${esc(num(t))}</label>`).join("")}</div>`,
        value: b => (b.querySelector("input:checked") || {}).value }) : l[0];
      if (!out) return false;
      cmpSet(ev, cmpGet(ev).map(t => t === out ? team : t)); return true;
    },
    remove(ev, team) { cmpSet(ev, cmpGet(ev).filter(t => t !== team)); },
    clear(ev) { cmpSet(ev, []); },
    set(ev, l) { cmpSet(ev, l.filter((t, i) => PL_TEAM.test(t) && l.indexOf(t) === i)); },
    /** the address of these teams side by side (the address checker in app.js may take fewer teams: then the page reads them from this device) */
    href(ev, l = cmpGet(ev)) { const a = l.slice(0, CMP).map(num).join(","); return `#/${ev}/selection/compare${a && (!CS.routeOk || CS.routeOk([ev, "selection", "compare", a])) ? "/" + a : ""}`; } };
  /** the bar at the bottom of Teams, a team's page, Picklist and Defense while teams are picked to compare */
  let tray = null;
  function trayPaint() {
    const p = location.hash.replace(/^#\/?/, "").split("/"), ev = p[0], page = p[1] === "selection" ? p[2] || "picklist" : p[1], l = ev && ["teams", "t", "picklist", "defense"].includes(page) ? cmpGet(ev) : [];
    if (l.length && !tray) {
      style(); tray = document.createElement("div"); tray.className = "pk-tray"; tray.setAttribute("role", "region"); tray.setAttribute("aria-label", "Teams to compare"); document.body.appendChild(tray);
      tray.onclick = e => { const b = e.target.closest("[data-x]"); if (!b) return; const ev2 = tray.dataset.ev; if (b.dataset.x) CS.compare.remove(ev2, b.dataset.x); else CS.compare.clear(ev2); };
    }
    document.body.classList.toggle("pk-pad", !!l.length);
    if (!tray) return;
    tray.hidden = !l.length; tray.dataset.ev = ev;
    if (l.length) tray.innerHTML = `<span class="pk-l">Compare</span><span class="pk-xs">${l.map(t => `<button type="button" class="pk-x" data-x="${t}" aria-label="Remove ${num(t)}">${num(t)}${CS.icon("close")}</button>`).join("")}</span>
      ${l.length > 1 ? `<a class="pk-go" href="${esc(CS.compare.href(ev, l))}">Compare</a>` : `<a class="pk-go" aria-disabled="true">Pick one more</a>`}<button type="button" class="pk-clr" data-x="">Clear</button>`;
  }
  document.addEventListener("cs:picklist", e => paintAll(e.detail.ev));
  document.addEventListener("cs:notes", e => paintAll(e.detail && e.detail.ev));
  document.addEventListener("cs:compare", () => { paintAll(); trayPaint(); });
  addEventListener("hashchange", trayPaint); addEventListener("DOMContentLoaded", trayPaint);

  // ---------------------------------------------------------------- alliance selection
  /** The draft as it stands. Nothing is stored besides the taken marks, in the order they were made: each is the next pick.
   *  ranked: team keys, best rank first. Round 1 goes from alliance 1 to the last, round 2 back; a captain is the best-ranked team
   *  nobody has picked when its alliance's turn comes, so when a top team gets picked the ones below move up by themselves.
   *  A captain who was marked too isn't a pick. Marks after the last pick (backup robots) go to `extra`.
   *  -> {alliances: [{n, captain, likely, picks}], turn: {pick, round, n} | null, of, last, ours: the number of our alliance, next: [pick numbers of ours to come], gone: Set, extra} */
  CS.draftBoard = (taken, ranked, o = {}) => {
    const n = o.alliances || Math.max(1, Math.min(8, Math.floor(ranked.length / 3))), al = Array.from({ length: n }, (_, i) => ({ n: i + 1, captain: null, likely: null, picks: [] }));
    const gone = new Set(), extra = [], seat = k => { const i = k % n; return Math.floor(k / n) % 2 ? n - 1 - i : i; };
    const captain = i => { if (!al[i].captain) { const t = ranked.find(x => !gone.has(x)); if (t) { al[i].captain = t; gone.add(t); } } };
    let k = 0, last = null;
    for (const t of taken) {
      if (k >= 2 * n) { if (!gone.has(t)) { extra.push(t); gone.add(t); } continue; }
      captain(seat(k));
      if (gone.has(t)) continue;
      al[seat(k)].picks.push(t); gone.add(t); last = { team: t, n: seat(k) + 1, pick: k + 1 }; k++;
    }
    const open = k < 2 * n; if (open) captain(seat(k));
    const soon = new Set(gone); for (const a of al) if (!a.captain) { a.likely = ranked.find(x => !soon.has(x)) || null; soon.add(a.likely); }       // if nobody picks them first
    const mine = o.us ? al.find(a => a.captain === o.us || a.likely === o.us || a.picks.includes(o.us)) : null, next = [];
    if (mine) for (let i = k; i < 2 * n; i++) if (seat(i) === mine.n - 1) next.push(i + 1);
    return { alliances: al, turn: open ? { pick: k + 1, round: Math.floor(k / n) + 1, n: seat(k) + 1 } : null, of: 2 * n, last, ours: mine ? mine.n : null, next, gone, extra };
  };

  // ---------------------------------------------------------------- the list as text, for a chat or a message
  /** o = {title, event, order, by, at, data, list: [{key, name, rating, sd, n, of, rest}] in order, us, picks, url};
   *  rest: nobody placed this team in our order, it's sorted in by our rating */
  CS.picksText = o => {
    const p = o.picks || { stars: new Set(), dnp: new Set(), taken: new Set(), tiers: {}, reasons: {} }, on = k => t => p[k] && p[k].has(t);
    const out = o.list.filter(x => x.key !== o.us && !on("dnp")(x.key) && !on("taken")(x.key)), team = t => num(t);
    const row = (x, i) => `${i + 1}. ${team(x.key)}${x.name ? " " + x.name : ""}${on("stars")(x.key) ? " (star)" : ""}${p.tiers && p.tiers[x.key] ? ` (${p.tiers[x.key] === 1 ? "1st" : "2nd"} pick)` : ""}${
      x.rating == null ? "" : ` · ${Math.round(x.rating)}${x.sd == null ? "" : ` ± ${Math.round(x.sd)}`}`}${x.of ? ` · video ${x.n || 0}/${x.of}` : ""}`;
    const dnp = [...p.dnp].map(t => team(t) + (p.reasons && p.reasons[t] ? ` (${p.reasons[t]})` : "")), taken = [...p.taken].map(team);
    return [`${o.title || "Picklist"}${o.event ? ` · ${o.event}` : ""}`, [o.order, o.by && `set by ${o.by}`, o.at && CS.fmtWhen(o.at, { day: true })].filter(Boolean).join(" · "), o.data, "",
      ...out.flatMap((x, i) => x.rest && i && !out[i - 1].rest ? ["Not placed yet, by our rating:", row(x, i)] : [row(x, i)]), "", dnp.length ? `Do not pick: ${dnp.join(", ")}` : "Do not pick: nobody marked", taken.length ? `Taken: ${taken.join(", ")}` : null,
      `Number = our rating: points a match we expect from the robot, ± how unsure. Video = matches we tracked / played.`, o.url]
      .filter(x => x != null).join("\n");
  };
})();
