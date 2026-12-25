"use strict";
// notes.js: scouting notes: the Notes page (#/<ev>/notes), and the same list on a team's and a match's page (CS.notes.mount);
// and saying which robot is really which on the match page ("Wrong team?"). Both talk to server/routers/scouting.py through CS.app (session + CSRF):
//   notes   GET/POST events/<ev>/notes, PATCH/DELETE notes/<id>, POST notes/<id>/restore
//   fixes   GET events/<ev>/overrides, PUT/DELETE events/<ev>/overrides/<match>, POST events/<ev>/override-requests/<id>/approve|reject
// Roles (the server enforces them; these checks only hide controls): viewers read; scouts add notes, edit / delete their
// own and propose fixes (queued for approval unless Activity says "apply right away"); strategists and admins also hide /
// restore anyone's note and apply fixes directly. Notes are plain text: always esc() + white-space: pre-wrap, never HTML.
(function () {
  const NOTE_MAX = 4000;
  const H = s => esc(s);
  const css = `
  .nt-card h2 { margin: 0; }
  .nt-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
  .nt-ta { width: 100%; min-height: 76px; resize: vertical; background: var(--surface); color: var(--ink); border: 1px solid var(--line-strong);
    border-radius: var(--r-s); padding: var(--sp-2) 10px; font: inherit; font-size: 16px; line-height: 1.45; }
  .nt-ta:focus-visible, .idfx select:focus-visible { outline: 2px solid var(--accent); outline-offset: 0; border-color: var(--accent); }
  .nt-row { display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; }
  .nt-row .nt-grow { flex: 1; min-width: 0; }
  .nt-cnt { font-size: var(--fs-cap); color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .nt-cnt.warn { color: var(--caution); } .nt-cnt.over { color: var(--bad); font-weight: 600; }
  .nt-nh { margin: 0; font-size: var(--fs-callout); }
  .nt-about { display: flex; flex-wrap: wrap; gap: var(--sp-2) var(--sp-3); align-items: center; } .nt-about:empty { display: none; }
  .nt-about label { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; } .nt-about select { min-height: 34px; min-width: 0; max-width: 100%; font-size: 16px; text-overflow: ellipsis; }
  .nt-step { display: inline-flex; } .nt-step button { width: 40px; min-height: 40px; padding: 0; display: grid; place-items: center; } .nt-step button svg { width: 18px; height: 18px; } .nt-step button:first-child { border-radius: var(--r-s) 0 0 var(--r-s); border-right: 0; } .nt-step button:last-child { border-radius: 0 var(--r-s) var(--r-s) 0; border-left: 0; } .nt-step select { border-radius: 0; min-height: 40px; font-weight: 600; }
  .nt-about #ntTeam { flex: 1 1 8em; width: 9em; min-width: 0; min-height: 40px; font-size: 16px; } .nt-about .nt-hint { flex: 1 1 100%; margin: 0; font-size: var(--fs-foot); color: var(--ink-2); }
  .nt-all .nt-who { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); flex: 1 1 100%; } .nt-all .nt-who .chip { min-height: 48px; border-radius: var(--r-s); font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 19px; font-weight: 700; justify-content: center; text-align: center; } .nt-about > .chip { min-height: 40px; border-radius: var(--r-s); }
  .nt-all .nt-who .chip.red { border-color: var(--red); } .nt-all .nt-who .chip.blue { border-color: var(--blue); } .nt-all .nt-who .chip.red.on { background: var(--red-fill); color: #fff; } .nt-all .nt-who .chip.blue.on { background: var(--blue-fill); color: #fff; } .nt-all .nt-who .chip.on::before { background: #fff; }
  @media (max-width: 999px) { .nt-all .nt-nh { display: none; } .nt-all #ntAdd { flex: 1 1 100%; min-height: 48px; } .nt-all .nt-form { margin-top: 0; } .nt-all .nt-cnt:empty { display: none; } }
  .nt-who, .nt-tags { display: flex; flex-wrap: wrap; gap: 6px; } .nt-who .chip { font-variant-numeric: tabular-nums; }
  .nt-who .chip.red::before, .nt-who .chip.blue::before { content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; background: var(--red); } .nt-who .chip.blue::before { background: var(--blue); }
  .nt-qt { display: inline-block; margin-right: 6px; padding: 0 7px; border-radius: var(--r-tag); border: 1px solid var(--line-strong); font-size: var(--fs-foot); font-weight: 600; color: var(--ink); }
  .nt-qt.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 45%, var(--line)); } .nt-qt.good { color: var(--good); border-color: color-mix(in srgb, var(--good) 45%, var(--line)); }
  .nt-find { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-bottom: var(--sp-2); } .nt-find #ntQ { flex: 1 1 220px; min-width: 0; font-size: 16px; } .nt-all .nt-tools { margin-left: 0; }
  @media (min-width: 700px) { .nt-i { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: var(--sp-3); } .nt-i > .nt-t, .nt-i > .nt-m { grid-column: 1; } .nt-i > .nt-a { grid-area: 1 / 2 / 3; align-self: start; margin-top: 0; flex-wrap: nowrap; } .nt-i > form { grid-column: 1 / -1; } }
  @media (min-width: 1000px) { .nt-all { display: grid; grid-template-columns: minmax(300px, 380px) minmax(0, 1fr); column-gap: var(--sp-5); align-items: start; }
    .nt-all > .nt-new { position: sticky; top: calc(var(--tb-h) + 12px); } .nt-all .nt-find { margin-top: 2px; } }
  @media (pointer: coarse) { .nt-about select, .nt-step button, .nt-about #ntTeam, .nt-find #ntQ, .nt-new button[type=submit] { min-height: 44px; } .nt-step button { width: 44px; } .nt-a button { min-height: 44px; padding: 2px 14px; } .nt-tools { min-height: 44px; } }
  .nt-list { list-style: none; margin: 0; padding: 0; display: grid; }
  .nt-i { padding: var(--sp-3) 0; border-top: 1px solid var(--line); min-width: 0; }
  .nt-i:first-child { border-top: 0; padding-top: var(--sp-1); }
  .nt-m { font-size: var(--fs-foot); color: var(--ink-2); display: flex; gap: 6px; flex-wrap: wrap; align-items: baseline; }
  .nt-m b { color: var(--ink); font-weight: 600; }
  .nt-t { white-space: pre-wrap; overflow-wrap: anywhere; margin-top: 2px; line-height: 1.5; }
  .nt-a { display: flex; gap: var(--sp-1); margin-top: var(--sp-1); flex-wrap: wrap; }
  .nt-a button, .idfx .acts button, .idfx-p button { padding: 2px 10px; font-size: var(--fs-foot); }
  .nt-q .nt-t { color: var(--ink-2); }
  .nt-rm .nt-t { color: var(--ink-3); text-decoration: line-through; text-decoration-color: var(--line-strong); }
  .nt-tag { font-size: var(--fs-cap); padding: 0 6px; border-radius: var(--r-tag); border: 1px dashed var(--line-strong); color: var(--ink-2); white-space: nowrap; }
  .nt-tag.warn { border-style: solid; color: var(--caution); border-color: var(--caution-line); background: var(--caution-tint); }
  .nt-chip { font-size: var(--fs-cap); }
  .nt-msg { display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; font-size: var(--fs-foot); min-height: 0; margin-bottom: var(--sp-2); }
  .nt-msg:empty { display: none; }
  .nt-msg.err { color: var(--bad); } .nt-msg.ok { color: var(--ink-2); }
  .nt-msg button { padding: 2px 10px; font-size: var(--fs-foot); }
  .nt-ro { font-size: var(--fs-foot); color: var(--ink-2); margin: var(--sp-1) 0 var(--sp-3); }
  .nt-tools { margin-left: auto; font-size: var(--fs-foot); color: var(--ink-2); display: inline-flex; gap: 6px; align-items: center; }
  .mv-fixb { margin-left: auto; padding: 2px 10px; font-size: var(--fs-foot); }
  .idfx { border-top: 1px solid var(--line); margin-top: var(--sp-3); padding-top: var(--sp-3); display: grid; gap: var(--sp-3); }
  .idfx h3 { margin: 0; font-size: var(--fs-callout); }
  .idfx-g { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-3); }
  .idfx fieldset { border: 1px solid var(--line); border-radius: var(--r-s); padding: var(--sp-2) var(--sp-3) var(--sp-3); margin: 0; min-width: 0; display: grid; gap: var(--sp-2); }
  .idfx legend { font-weight: 600; font-size: var(--fs-foot); padding: 0 4px; }
  .idfx fieldset.red legend { color: var(--red); } .idfx fieldset.blue legend { color: var(--blue); }
  .idfx-r { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--sp-2); align-items: center; font-size: var(--fs-foot); }
  .idfx-r .sw { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 6px; vertical-align: 0; }
  .idfx-r select { min-height: 32px; font-size: var(--fs-body); }
  .idfx-r.chg select { border-color: var(--accent); background: var(--accent-tint); }
  .idfx-p { font-size: var(--fs-foot); display: grid; gap: var(--sp-2); }
  .idfx-p > div { display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; }
  .idfx .acts { display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; }
  .idfx .acts a { font-size: var(--fs-foot); margin-left: auto; }
  @media (max-width: 760px) { .idfx-g { grid-template-columns: 1fr; } .nt-tools { margin-left: 0; } }`;
  function style() {
    if (document.getElementById("nt-css")) return;
    const s = document.createElement("style"); s.id = "nt-css"; s.textContent = css; document.head.appendChild(s);
  }
  const on = () => CS.platform && !!CS.user;
  const locked = () => !!(CS.session && CS.session.lockdown) && !CS.can("admin");
  const me = () => (CS.user && CS.user.id) || null;
  /** API error -> one friendly sentence (lockdown 423, write budget 429, the server's text otherwise) */
  function errMsg(e) {
    if (e && e.status === 423) return "Read-only right now: an admin turned on lockdown, so nobody but admins can change anything.";
    if (e && e.status === 429) {
      if (/waiting for approval/.test(e.message || "")) return e.message;
      const w = (e.message || "").match(/in (\d+)s/);
      return `Slow down: too many changes in a short time. Try again in ${w ? w[1] + " s" : "a minute"}.`;
    }
    if (e && e.status === 403) return "Your role can't do that.";
    if (e && (!e.status || e.status >= 502 || (e.data && e.data.offline))) return "Not connected to the server. Try again once the connection is back.";
    const m = ((e && e.message) || "Something went wrong.").replace(/^(\w+: )?Value error, /, "");
    if (/must be plain text/.test(m)) return "Only plain text can be saved: leave out < and > tags.";
    return m.charAt(0).toUpperCase() + m.slice(1);
  }
  CS.writeErr = errMsg;
  const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  function when(ts) {
    if (!ts) return "";
    const d = new Date(ts * 1000), s = Date.now() / 1000 - ts;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    const hm = d.toTimeString().slice(0, 5);
    if (new Date().toDateString() === d.toDateString()) return hm;
    if (s < 6 * 86400) return `${DAY[d.getDay()]} ${hm}`;
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + hm;
  }
  const full = ts => ts ? new Date(ts * 1000).toLocaleString() : "";
  const name = u => (u && u.display_name) || "someone";
  const counter = (n) => `${n} / ${NOTE_MAX}`;
  // one phrasing per mode for "your change waits in the outbox" (sync.js); the inline message replaces sync.js's toast
  const QMSG = () => (CS.sync && CS.sync.queuedMsg) ? CS.sync.queuedMsg() : "Saved on this device. It's sent when the connection to the server is back.";
  const QUIET = { quiet: true };
  // processing paused on the server (app.js CS.processing): the worker won't re-label anything until it's back on
  const paused = () => !!(CS.processing && CS.processing.paused);
  const relabel = () => paused() ? "Processing is paused on the server, so this match gets the right numbers once an admin turns processing back on."
    : "The server puts the right numbers on this match within a few minutes.";
  const cntCls = n => n > NOTE_MAX ? "nt-cnt over" : n > NOTE_MAX - 200 ? "nt-cnt warn" : "nt-cnt";

  // ================================================================ every note of an event: one request, shared by every page
  // Kept on this device too (localStorage cs:notes:<ev>, for the same account only), so notes read without a connection. What
  // waits in the offline outbox (sync.js) is part of the list: new notes with queued: true, edits with their new text.
  //   CS.notesAll(ev, {fresh}) -> Promise<{list, byTeam, byMatch, saved_at}>   newest first; saved_at: this is a saved copy from then
  //   CS.notesNow(ev) -> the same at once, or null;  CS.notesAdd(ev, {team, match, text});  "cs:notes" {ev} when something changed
  const NS = {}, FRESH = 20000, KEEP = 800;
  const npath = ev => `events/${encodeURIComponent(ev)}/notes`, nkey = ev => "cs:notes:" + ev;
  const uid = () => CS.user ? String(CS.user.id ?? CS.user.username ?? "") : "";
  const pend = f => CS.sync && CS.sync.pending ? CS.sync.pending(f) : [];
  const isNew = ev => it => it.method === "POST" && !!it.body && (ev ? it.path === npath(ev) : /^events\/[^/]+\/notes$/.test(it.path || ""));
  function slot(ev) {
    if (NS[ev] && NS[ev].uid === uid()) return NS[ev];
    const c = lsGet(nkey(ev), null), ok = c && c.uid === uid() && Array.isArray(c.list);
    return NS[ev] = { uid: uid(), list: ok ? c.list : null, got: ok ? c.at : 0, saved: ok ? c.at : null, at: 0, asked: 0, done: 0, p: null, err: null, sig: "" };
  }
  /** the server's list with this device's waiting changes on top; a note whose delete waits has pending: "delete". q: a new one can still be
   *  changed here (amend) */
  function rows(ev) {
    const ed = new Map();
    for (const it of pend(x => /^notes\/\d+$/.test(x.path || "") && (x.method === "PATCH" || x.method === "DELETE"))) ed.set(+it.path.split("/")[1], it);
    const mine = pend(isNew(ev)).map(it => ({ id: null, event: ev, team: it.body.team || null, match: it.body.match || null, text: String((it.then && it.then.text) || it.body.text || ""),
      author: CS.user ? { id: CS.user.id, display_name: CS.user.display_name } : null, created_at: it.at / 1000, updated_at: it.at / 1000, queued: true, q: it.key || null, ...(it.then && it.then.text == null ? { pending: "delete" } : null) })).reverse();
    return [...mine, ...(slot(ev).list || []).map(n => { const it = ed.get(n.id); return !it ? n : it.method === "DELETE" ? { ...n, pending: "delete" } : { ...n, text: (it.body && it.body.text) || n.text, pending: "edit" }; })];
  }
  function pub(ev) {
    const list = rows(ev).filter(n => n.pending !== "delete"), byTeam = {}, byMatch = {};
    for (const n of list) { if (n.team) (byTeam[n.team] = byTeam[n.team] || []).push(n); if (n.match) (byMatch[n.match] = byMatch[n.match] || []).push(n); }
    return { list, byTeam, byMatch, saved_at: slot(ev).saved };
  }
  function tell(ev) {
    const s = slot(ev), sig = JSON.stringify([s.saved ? 1 : 0, s.err && !s.list ? 1 : 0, rows(ev).map(n => [n.id, n.text, n.pending, n.queued ? n.created_at : 0])]);
    if (sig === s.sig) return;
    s.sig = sig; document.dispatchEvent(new CustomEvent("cs:notes", { detail: { ev } }));
  }
  function fetchNotes(ev) {
    const s = slot(ev), n = ++s.asked;
    const p = CS.app("GET", npath(ev), undefined, { timeout: 8000 }).then(l => {
      if (n < s.done) return;                                  // a newer answer was faster
      const ri = CS.sync && CS.sync.mode === "client" && CS.sync.readInfo ? CS.sync.readInfo(npath(ev)) : null;       // the Client answers from its copy when the server is away
      s.done = n; s.list = l || []; s.at = Date.now(); s.err = null; s.saved = ri && ri.saved ? ri.at / 1000 : null; s.got = s.saved || s.at / 1000;
      lsSet(nkey(ev), { uid: s.uid, at: s.got, list: s.list.slice(0, KEEP) });
    }, e => {
      if (n < s.done) return;
      s.err = e; if (s.list) { s.at = Date.now(); s.saved = s.got || s.at / 1000; }       // the copy from before; asked again later
      throw e;
    }).finally(() => { if (s.p === p) s.p = null; tell(ev); });
    return s.p = p;
  }
  const nid = n => n.id != null ? String(n.id) : n.q ? "q" + n.q : "";
  /** a note that waits here gets another text, or null = it goes. It may have been sent a moment ago: then it's one of the server's notes */
  async function amend(ev, n, text) {
    if (await CS.sync.amend(n.q, text)) { tell(ev); return { queued: true }; }
    await CS.notesAll(ev, { fresh: true });
    const s = (slot(ev).list || []).find(x => x.text === n.text && x.author && x.author.id === me() && (x.team || null) === n.team && (x.match || null) === n.match);
    if (!s) throw Object.assign(new Error("It was sent just now: look for it in the list."), { status: 409 });
    return text == null ? CS.app("DELETE", `notes/${s.id}`, undefined, QUIET) : CS.app("PATCH", `notes/${s.id}`, { text }, QUIET);
  }
  const nobody = { list: [], byTeam: {}, byMatch: {}, saved_at: null };
  CS.notesAll = async (ev, o = {}) => {
    if (!on()) return nobody;
    const s = slot(ev);
    if (!o.fresh && s.list && s.at && Date.now() - s.at < FRESH) return pub(ev);
    try { await (!o.fresh && s.p || fetchNotes(ev)); } catch (e) { if (!slot(ev).list) throw e; }
    return pub(ev);
  };
  CS.notesNow = ev => on() && (slot(ev).list || pend(isNew(ev)).length) ? pub(ev) : null;
  CS.notesAdd = async (ev, body) => {
    const r = await CS.app("POST", npath(ev), body, QUIET);
    if (r && r.queued) tell(ev); else await CS.notesAll(ev, { fresh: true }).catch(() => { });
    return r;
  };
  // other people's notes: once a minute and when the tab comes back, for the competition on screen
  const evNow = () => location.hash.replace(/^#\/?/, "").split("/")[0];
  const look = () => { const ev = evNow(); if (!document.hidden && on() && NS[ev] && Date.now() - NS[ev].at > FRESH) CS.notesAll(ev).catch(() => { }); };
  setInterval(look, 60000); addEventListener("focus", look); document.addEventListener("visibilitychange", look);
  let nq = 0;      // waiting notes went out: read the list again, now with their ids
  document.addEventListener("cs:outbox", () => { const n = pend(isNew()).length, sent = n < nq; nq = n; for (const ev in NS) { if (sent) CS.notesAll(ev, { fresh: true }).catch(() => { }); else tell(ev); } });
  document.addEventListener("cs:sent", e => { if (/^notes\/|\/notes$/.test((e.detail || {}).path || "")) for (const ev in NS) CS.notesAll(ev, { fresh: true }).catch(() => { }); });

  // ---- quick tags: words at the start of a note ("Broke, Tippy: chain came off"), so they stay plain text everywhere
  const TAGS = ["Broke", "Fixed", "Defends", "Fast", "Tippy", "Good driver", "No show"], TAG_CLS = { Broke: "bad", Tippy: "bad", "No show": "bad", Fixed: "good" };
  const TAG_RE = new RegExp(`^((?:${TAGS.join("|")})(?:, (?:${TAGS.join("|")}))*)(?:: |:?$)`);
  const parseTags = t => { const m = TAG_RE.exec(String(t || "").split("\n")[0]); return m ? { tags: m[1].split(", "), text: t.slice(m[0].length) } : { tags: [], text: t || "" }; };
  CS.noteTags = parseTags;
  const joinTags = (tags, text) => [TAGS.filter(t => tags.includes(t)).join(", "), text.trim()].filter(Boolean).join(": ");

  /** the event's matches and teams, for the pickers. t: when it starts, as on the Schedule (the newest estimate, else the planned time) */
  async function field(ev) {
    const [e, s] = await Promise.all([api(`${ev}/event.json`).catch(() => null), api(`${ev}/schedule.json`).catch(() => null)]);
    const est = Object.fromEntries(((e && e.matches) || []).map(m => [m.key, m.pred])), start = m => est[m.key] && m.time && Math.abs(est[m.key] - m.time) < 4 * 3600 ? est[m.key] : m.time;
    const ms = s && s.matches && s.matches.length ? s.matches.map(m => ({ key: m.key, short: m.short || shortKey(m.key), t: start(m), played: !!m.played, red: m.red || [], blue: m.blue || [] }))
      : ((e && e.matches) || []).map(m => ({ key: m.key, short: m.short || shortKey(m.key), t: start(m), played: !!m.winner || m.state === "done", red: (m.red && m.red.teams) || [], blue: (m.blue && m.blue.teams) || [] }));
    return { ms, by: Object.fromEntries(ms.map(m => [m.key, m])), names: Object.fromEntries(((e && e.teams) || []).map(t => [t.key, t.nickname || ""])), name: (e && (e.short_name || e.name)) || ev };
  }
  /** the match a scout in the stands is watching: the one on the field (results can be late: the last one that started), else the one that
   *  just ended, else the next one soon; "" = none */
  function matchNow(ms, now = Date.now() / 1000) {
    const l = ms.filter(m => m.t).sort((a, b) => a.t - b.t), ago = m => m ? now - m.t : 9e9, last = l.filter(m => m.played).pop(), open = l.filter(m => !m.played && !(last && m.t < last.t));
    const on = open.filter(m => ago(m) > -90).pop(), next = open.find(m => ago(m) <= -90);
    return ago(on) < 1800 ? on.key : ago(last) < 1800 ? last.key : next && ago(next) > -3600 ? next.key : "";
  }
  CS.matchNow = matchNow;
  // what was typed and not added yet, also over a reload (a note must not get lost in the seconds a dead connection takes)
  const dkey = k => "cs:notedraft:" + k;
  function draft(k, o) { const c = lsGet(dkey(k), null); return c && c.uid === uid() && Date.now() - c.at < 2 * 86400000 ? { ...o, text: String(c.text || ""), tags: (c.tags || []).filter(t => TAGS.includes(t)), ...(o.team ? {} : { team: c.team || "" }), ...(o.match ? {} : { match: c.match || "", auto: !!c.auto }) } : o; }
  const keepDraft = (k, D) => { if (D.text || D.tags.length) lsSet(dkey(k), { ...D, uid: uid(), at: Date.now() }); else try { localStorage.removeItem(dkey(k)); } catch (e) { } };

  // ================================================================ notes on a page
  /** CS.notes.mount(el, ev, {team} | {match} | {all: true, q})  el: an empty <section> on the page. Any match, played or not */
  function mount(el, ev, opt) {
    if (!el) return;
    if (!on()) { el.remove(); return; }                       // static site / signed out: no notes
    style();
    const team = opt.team || null, match = opt.match || null, all = !team && !match;
    el.classList.add("card", "nt-card"); if (all) el.classList.add("nt-all");
    const S = { removed: null, showRemoved: false, editing: null, busy: false, q: opt.q || "", mine: false, n: 60, F: null };
    const dk = `${ev}|${team || ""}|${match || ""}`, D = draft(dk, { text: "", tags: [], team: team || "", match: match || "", auto: false });
    const hid = "ntH" + Math.random().toString(36).slice(2, 7);
    el.setAttribute("aria-labelledby", hid);
    const help = `<span class="hl">Plain-text notes for everyone on the team: what you saw that the numbers don't show.</span>`
      + `<span class="hl">${team ? "Notes about this team, including the ones about one of its matches." : match ? "Notes about this match; pick a team to make a note also show on that team's page." : "Every note of this competition. Pick a match, a team or both, so the note also shows on their pages."}</span>`
      + `<span class="hl">Scouts and up can write; you can edit or delete your own. Strategists and admins can hide anyone's note and bring hidden or deleted notes back. Every change is in the Activity log.</span>`;
    const scope = n => all || (team ? n.team === team : n.match === match);
    const short = k => S.F && S.F.by[k] ? S.F.by[k].short : shortKey(k), nick = t => (S.F && S.F.names[t]) || "";

    const removedBox = CS.can("strategist") ? `<label class="nt-tools"><input type="checkbox" id="ntRm"> show hidden and deleted</label>` : "";
    const head = `<div class="mv-sh nt-head"><h2 id="${hid}">${all ? "All notes" : "Notes"}</h2><span class="muted small nt-n" role="status"></span>${CS.help(help, "About notes")}${all ? "" : removedBox}</div>`;
    el.innerHTML = `${all ? "" : head}
      ${!CS.can("scout") ? `<div class="nt-ro nt-new">Read-only: scouts, strategists and admins can write notes.</div>` : locked() ? `<div class="nt-ro nt-new">Read-only right now: an admin turned on lockdown.</div>`
        : `<form class="nt-form nt-new" id="ntNew">${all ? `<h3 class="nt-nh">New note</h3>` : ""}<div class="nt-about"></div>
          <div class="nt-tags" role="group" aria-label="Quick tags">${TAGS.map(t => `<button type="button" class="chip" data-tag="${t}" aria-pressed="false">${t}</button>`).join("")}</div>
          <label class="vh" for="ntText">New note</label>
          <textarea class="nt-ta" id="ntText" maxlength="${NOTE_MAX}" placeholder="${match ? "What happened in this match that the numbers don't show?" : "What did you see? Drive, intake, defense, breakdowns…"}"></textarea>
          <div class="nt-row"><span class="nt-cnt nt-grow" id="ntCnt" aria-live="polite"></span><button type="submit" class="primary" id="ntAdd">Add note</button></div>${all ? `<div class="nt-msg" role="status" aria-live="polite"></div>` : ""}</form>`}
      ${all ? "" : `<div class="nt-msg" role="status" aria-live="polite"></div>`}<div class="nt-list-w">${all ? head : ""}
        ${all ? `<div class="nt-find"><input class="csin" type="search" id="ntQ" placeholder="Search: a team, Q12, a word, a name" aria-label="Search notes" autocomplete="off" spellcheck="false" enterkeyhint="search" value="${H(S.q)}">${CS.can("scout") ? `<button type="button" class="chip" id="ntMine" aria-pressed="false">Mine</button>` : ""}</div>` : ""}<div class="nt-body"></div>
        ${all ? `${CS.can("scout") && !locked() ? "" : `<div class="nt-msg" role="status" aria-live="polite"></div>`}<div class="actrow"><button type="button" id="ntCopy">${CS.icon("copy")}Copy all</button><button type="button" id="ntCsv">Spreadsheet</button>${removedBox}</div>` : ""}</div>`;
    const $ = q => el.querySelector(q);

    // ---- writing
    const f = $("#ntNew"), ta = $("#ntText");
    /** "Broke" about a whole match helps nobody: which robot? (D.whole: "Whole match" was pressed) */
    const which = () => D.tags.length > 0 && !team && !D.team && !D.whole && !!$(".nt-who");
    function drawAbout() {
      if (!f) return;
      const ms = S.F ? S.F.ms.filter(m => !team || m.red.includes(team) || m.blue.includes(team)) : [];
      const T = Date.now() / 1000, onNow = Object.fromEntries(ms.map(m => [m.key, m.t && !m.played && T - m.t > -30 && T - m.t < 360]));      // (about now: as on the Schedule)
      const opts = l => l.map(m => `<option value="${H(m.key)}"${D.match === m.key ? " selected" : ""}>${H([m.short, CS.fmtWhen(m.t), onNow[m.key] ? "about now" : ""].filter(Boolean).join(" · "))}</option>`).join("");
      const done = ms.filter(m => m.played).sort((a, b) => (b.t || 0) - (a.t || 0)), next = ms.filter(m => !m.played).sort((a, b) => (a.t || 0) - (b.t || 0));
      const sel = `<select id="ntMatch" aria-label="Which match"><option value="">No match</option>${next.length && done.length && all && D.match && !S.F.by[D.match].played ? `<optgroup label="Coming up">${opts(next)}</optgroup><optgroup label="Played">${opts(done)}</optgroup>` : `${done.length ? `<optgroup label="Played">${opts(done)}</optgroup>` : ""}${next.length ? `<optgroup label="Coming up">${opts(next)}</optgroup>` : ""}`}</select>`;
      const pickM = match || !ms.length ? "" : all ? `<span class="nt-step"><button type="button" data-step="-1" aria-label="The match before">${CS.icon("chevL")}</button>${sel}<button type="button" data-step="1" aria-label="The next match">${CS.icon("chevR")}</button></span>` : `<label>${sel}</label>`;
      // a match: its six robots are one tap away; no match: any team of the event
      const WHOLE = `<button type="button" class="chip" data-who="">Whole match</button>`, m = !team && S.F && S.F.by[D.match], six = m ? [...m.red.map(t => [t, "red"]), ...m.blue.map(t => [t, "blue"])] : (opt.teams || []).map(t => [t, ""]);
      const pickT = team ? "" : six.length && (match || m) ? `${all ? WHOLE : ""}<div class="nt-who" role="group" aria-label="About which robot">${all ? "" : WHOLE}${six.map(([t, a]) => `<button type="button" class="chip ${a}" data-who="${H(t)}" title="${H(nick(t))}">${H(num(t))}</button>`).join("")}</div><p class="nt-hint" id="ntAsk" role="status"></p>`
        : all && S.F ? `<input id="ntTeam" class="csin"${Object.keys(S.F.names).some(t => /[A-Z]$/.test(t)) ? ` autocapitalize="characters"` : ` inputmode="numeric"`} list="ntTl" autocomplete="off" placeholder="Team number" aria-label="Which team" value="${H(num(D.team))}"><datalist id="ntTl">${Object.keys(S.F.names).map(t => `<option value="${H(num(t))}">${H(nick(t))}</option>`).join("")}</datalist><p class="nt-hint" id="ntTn">${H(nick(D.team))}</p>` : "";
      $(".nt-about").innerHTML = pickM + pickT;
      const sm = $("#ntMatch"); if (sm) sm.onchange = () => { D.match = sm.value; D.auto = false; if (!team && D.match && !(S.F.by[D.match].red.concat(S.F.by[D.match].blue)).includes(D.team)) D.team = ""; drawAbout(); keepDraft(dk, D); const x = $("#ntMatch"); if (x) x.focus(); };
      const st = $("#ntTeam"); if (st) st.oninput = () => { const k = CS.teamKeyOf(st.value.trim().split(/\s/)[0]) || ""; D.team = k in S.F.names ? k : ""; $("#ntTn").textContent = D.team ? nick(k) : k.length > 6 ? `${num(k)} isn't at this event` : ""; paintForm(); };
      // one match earlier or later, in playing order; from "No match": the newest one
      el.querySelectorAll("[data-step]").forEach(b => { const l = [...ms].sort((x, y) => (x.t || 0) - (y.t || 0)), i = l.findIndex(x => x.key === D.match), j = i < 0 ? Math.max(0, done.length ? l.indexOf(done[0]) : 0) : i + +b.dataset.step; b.disabled = i >= 0 && !l[j];
        b.onclick = () => { D.match = l[j].key; D.auto = false; if (!l[j].red.concat(l[j].blue).includes(D.team)) D.team = ""; drawAbout(); keepDraft(dk, D); const x = el.querySelector(`[data-step="${b.dataset.step}"]`); if (x) x.focus({ preventScroll: true }); }; });
      el.querySelectorAll("[data-who]").forEach(b => b.onclick = () => { D.team = b.dataset.who; D.whole = !D.team; paintForm(); }); paintWho();
    }
    function paintWho() {
      const ask = which(), h = $("#ntAsk"); if (h) h.textContent = ask ? "Which robot? Tap its number, or Whole match." : "";
      el.querySelectorAll("[data-who]").forEach(b => { const on = D.team === b.dataset.who && !ask; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
    }
    function paintForm() {
      if (!f) return;
      paintWho();
      const n = joinTags(D.tags, D.text).length, c = $("#ntCnt"); keepDraft(dk, D);
      c.textContent = n > NOTE_MAX - 500 ? counter(n) : ""; c.className = cntCls(n) + " nt-grow";
      $("#ntAdd").disabled = S.busy || !n || n > NOTE_MAX;
      el.querySelectorAll("[data-tag]").forEach(b => { const on = D.tags.includes(b.dataset.tag); b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
    }
    if (f) {
      ta.value = D.text;
      ta.oninput = () => {
        D.text = ta.value;
        // "Q12" typed in a note about no match yet: that's the match
        const m = !match && S.F && (!D.match || D.auto) && /\b(?:q|qm|qual|match)\s?#?(\d{1,3})\b/i.exec(ta.value), k = m && `${ev}_qm${+m[1]}`, x = k && S.F.by[k];
        if (x && k !== D.match && (!team || x.red.includes(team) || x.blue.includes(team))) { D.match = k; D.auto = true; if (!team && !x.red.concat(x.blue).includes(D.team)) D.team = ""; drawAbout(); }
        paintForm();
      };
      el.querySelectorAll("[data-tag]").forEach(b => b.onclick = () => { const t = b.dataset.tag; D.tags = D.tags.includes(t) ? D.tags.filter(x => x !== t) : [...D.tags, t]; paintForm(); });
      ta.onkeydown = e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); f.requestSubmit(); } };
      f.onsubmit = async e => {
        e.preventDefault(); const text = joinTags(D.tags, D.text); if (S.busy || !text) return;
        if (which()) { $(".nt-who .chip[data-who^=frc]").focus(); return; }
        const was = { ...D };
        S.busy = true; paintForm(); const slow = setTimeout(() => msg("ok", "Sending…"), 800);
        const body = { text }; if (team || D.team) body.team = team || D.team; if (match || D.match) body.match = match || D.match;
        try {
          const r = await CS.notesAdd(ev, body);
          const what = all ? [num(was.team), was.match && short(was.match)].filter(Boolean).join(" in ") : "";
          // what was written while it was being sent is the next note: only what went out goes
          if (D.text.startsWith(was.text)) D.text = D.text.slice(was.text.length).replace(/^\s+/, "");
          D.tags = D.tags.filter(t => !was.tags.includes(t));
          if (!D.text && !D.tags.length && D.team === was.team && D.match === was.match) { D.team = team || (D.match ? "" : D.team); if (D.auto) D.match = match || ""; D.auto = D.whole = false; }
          if (ta.value !== D.text) ta.value = D.text;
          drawAbout(); msg("ok", r && r.queued ? QMSG() : what ? `Added: ${what}.` : "Note added.");
        } catch (x) { msg("err", errMsg(x)); }
        clearTimeout(slow); S.busy = false; paintForm();
      };
      paintForm(); drawAbout();
    }
    if (f || all) field(ev).then(F => { S.F = F; if (!el.isConnected) return;
      const asked = CS.teamKeyOf(S.q);                        // #/<ev>/notes/<team>: a new note is about that team; else the match on the field, its robots one tap away
      if (all && f && !D.text && !D.tags.length && !D.team && !D.match) { if (asked in F.names) D.team = asked; else D.match = matchNow(F.ms); }
      drawAbout(); drawList(); });

    // ---- reading
    function msg(kind, text, undo) {
      const m = $(".nt-msg"); if (!m) return;
      m.className = "nt-msg " + kind; m.innerHTML = text ? `<span>${H(text)}</span>${undo ? `<button type="button" data-undo>Undo</button>` : ""}` : "";
      const b = m.querySelector("[data-undo]");
      if (b) b.onclick = typeof undo === "function" ? undo : () => act("restore", undo, "Restored.");
    }
    /** what's listed: this page's notes, or with "show hidden and deleted" the server's list of those too; then the search */
    function listed() {
      const l = S.showRemoved && S.removed ? [...rows(ev).filter(n => n.queued), ...S.removed] : rows(ev);
      const words = S.q.toLowerCase().split(/\s+/).filter(Boolean);
      return l.filter(n => { if (!scope(n) || (S.mine && !(n.author && n.author.id === me()))) return false; if (!words.length) return true;
        const hay = `${n.text} ${num(n.team)} ${nick(n.team)} ${n.match ? short(n.match) : ""} ${name(n.author)}`.toLowerCase(), hw = hay.split(/[^\p{L}\p{N}]+/u);
        return words.every(w => hw.some(x => x.startsWith(w)) || (w.length > 3 && hay.includes(w))); });
    }
    function item(n) {
      const mine = n.queued || (n.author && n.author.id === me()), rm = n.removed, chips = [], acts = [];
      if (n.queued || n.pending) chips.push(`<span class="nt-tag warn" title="${H(QMSG())}">${n.pending ? n.pending + " " : ""}waiting to send</span>`);
      if (n.match && !match) chips.push(`<a class="nt-chip" href="#/${H(ev)}/match/${H(n.match)}">${H(short(n.match))}</a>`);
      if (n.team && !team) chips.unshift(`<a class="nt-chip team" href="#/${H(ev)}/t/${H(n.team)}">${H(num(n.team))}</a>${all && nick(n.team) ? `<span>${H(nick(n.team))}</span>` : ""}`);
      if (n.updated_at && n.updated_at - n.created_at > 5 && !rm) chips.push(`<span class="nt-tag" title="edited ${H(full(n.updated_at))}">edited${n.edited_by ? " by " + H(name(n.edited_by)) : ""}</span>`);
      if (rm) chips.push(`<span class="nt-tag warn" title="${H(full(n.removed_at))}">${rm === "hidden" ? `hidden by ${H(name(n.removed_by))}` : rm === "deleted" ? "deleted by its author" : "removed (undone)"}</span>`);
      const id = H(nid(n));
      if (id && S.editing === nid(n)) {
        return `<li class="nt-i" data-id="${id}"><div class="nt-m"><b>${H(name(n.author))}</b><span>editing</span></div>
          <form class="nt-form" data-edit="${id}"><label class="vh" for="nted${id}">Edit note</label>
          <textarea class="nt-ta" id="nted${id}" maxlength="${NOTE_MAX}" required>${H(n.text)}</textarea>
          <div class="nt-row"><span class="nt-grow"></span><button type="button" data-cancel>Cancel</button><button type="submit" class="primary">Save</button></div></form></li>`;
      }
      if (!rm && !locked() && id && n.pending !== "delete") {
        if (mine) acts.push(`<button type="button" data-act="edit">Edit</button>`, `<button type="button" data-act="delete" class="danger">Delete</button>`);
        else if (CS.can("strategist")) acts.push(`<button type="button" data-act="hide">Hide</button>`);
      }
      if (rm && !locked() && CS.can("strategist")) acts.push(`<button type="button" data-act="restore">Restore</button>`);
      const p = parseTags(n.text), who = `<span><b>${H(name(n.author))}</b> <time datetime="${H(new Date(n.created_at * 1000).toISOString())}" title="${H(full(n.created_at))}">${H(when(n.created_at))}</time></span>`;
      return `<li class="nt-i${rm || n.pending === "delete" ? " nt-rm" : ""}${n.queued || n.pending ? " nt-q" : ""}"${id ? ` data-id="${id}"` : ""}><div class="nt-m">${all ? chips.join("") + who : who + chips.join("")}</div>
        <div class="nt-t">${p.tags.map(t => `<span class="nt-qt ${TAG_CLS[t] || ""}">${t}</span>`).join("")}${H(p.text)}</div>${acts.length ? `<div class="nt-a">${acts.join("")}</div>` : ""}</li>`;
    }
    function drawList() {
      const s = slot(ev), l = listed(), wait = l.filter(n => n.queued || n.pending).length, have = !!s.list || l.length;
      const err = s.err && !s.list ? (s.err.status === 404 ? "Notes aren't available on this server." : !s.err.status || (s.err.data && s.err.data.offline) || s.err.status >= 502
        ? "Not connected: everyone's notes show here once the server can be reached." : errMsg(s.err)) : "";
      $(".nt-n").textContent = err ? "not connected" : !have ? "" : [l.length ? `${l.length}${S.q ? " found" : ""}` : S.q ? "none found" : S.mine ? "none by you yet" : "none yet", wait ? `${wait} waiting to send` : ""].filter(Boolean).join(" · ");
      if (S.editing != null && $(`#nted${S.editing}`)) return;        // someone is editing one of them: the list waits
      $(".nt-body").innerHTML = `${err ? `<div class="nt-ro">${H(err)}</div>` : ""}${s.saved && !err ? `<div class="nt-ro">Saved copy from ${H(when(s.saved))}: notes written since then show once the server can be reached.</div>` : ""}
        ${l.length ? `<ul class="nt-list">${l.slice(0, S.n).map(item).join("")}</ul>${l.length > S.n ? `<button type="button" data-more>Show ${Math.min(60, l.length - S.n)} more</button>` : ""}`
          : err ? "" : !have ? `<div class="muted small">Loading…</div>` : `<div class="muted small nt-none">${S.q ? "No note matches that." : S.mine ? "You haven't written one here yet." : s.saved ? "No notes in the saved copy." : all ? "No notes yet. The first one shows here for the whole team." : "No notes yet."}</div>`}`;
      const more = $("[data-more]"); if (more) more.onclick = () => { S.n += 60; drawList(); };
      el.querySelectorAll(".nt-i [data-act]").forEach(b => b.onclick = async () => {
        const id = b.closest(".nt-i").dataset.id, a = b.dataset.act;
        if (a === "edit") { S.editing = null; drawList(); S.editing = id; const li = $(`.nt-i[data-id="${id}"]`), n = listed().find(x => nid(x) === id); if (!li || !n) return; li.outerHTML = item(n); wireEdit(id, n); return; }
        act(a, id);
      });
    }
    function wireEdit(id, n) {
      const fe = $(`form[data-edit="${id}"]`), t = fe.querySelector("textarea"), stop = () => { S.editing = null; drawList(); };
      t.focus(); t.setSelectionRange(t.value.length, t.value.length);
      fe.querySelector("[data-cancel]").onclick = stop;
      fe.onsubmit = async e => {
        e.preventDefault(); const text = t.value.trim(); if (!text) return t.focus();
        try { const r = n.queued ? await amend(ev, n, text) : await CS.app("PATCH", `notes/${id}`, { text }, QUIET); S.editing = null; if (!n.queued) await reload(); else drawList();
          msg("ok", r && r.queued ? "Edit " + QMSG().charAt(0).toLowerCase() + QMSG().slice(1) : "Saved."); }
        catch (x) { msg("err", errMsg(x)); }
      };
    }
    async function reload() {
      const jobs = [CS.notesAll(ev, { fresh: true }).catch(() => { })];
      if (S.showRemoved) jobs.push(CS.app("GET", `${npath(ev)}?include_removed=true${team ? `&team=${encodeURIComponent(team)}` : match ? `&match=${encodeURIComponent(match)}` : ""}`).then(l => { S.removed = l || []; }, x => { S.removed = null; msg("err", errMsg(x)); }));
      await Promise.all(jobs); drawList();
    }
    async function act(a, id, okText) {
      const n = listed().find(x => nid(x) === id);
      try {
        if (n && n.queued) {
          const r = await amend(ev, n, null); drawList();
          return msg("ok", "Note deleted.", r && r.queued && (async () => {
            const body = { text: n.text }; if (n.team) body.team = n.team; if (n.match) body.match = n.match;
            try { if (!await CS.sync.amend(n.q, n.text)) await CS.notesAdd(ev, body); tell(ev); drawList(); msg("ok", "Restored."); } catch (x) { msg("err", errMsg(x)); }
          }));
        }
        const r = a === "restore" ? await CS.app("POST", `notes/${id}/restore`, undefined, QUIET) : await CS.app("DELETE", `notes/${id}`, undefined, QUIET);
        if (r && r.queued) { tell(ev); drawList(); return msg("ok", QMSG()); }
        await reload();
        if (a === "restore") msg("ok", okText || "Note restored."); else msg("ok", a === "hide" ? "Note hidden: only strategists and admins can still see it." : "Note deleted.", id);
      } catch (x) { msg("err", errMsg(x)); }
    }
    const rmb = $("#ntRm"); if (rmb) rmb.onchange = () => { S.showRemoved = rmb.checked; reload(); };
    const sq = $("#ntQ"); if (sq) sq.oninput = () => { S.q = sq.value.trim(); S.n = 60; drawList(); };
    const mb = $("#ntMine"); if (mb) mb.onclick = () => { S.mine = !S.mine; mb.classList.toggle("on", S.mine); mb.setAttribute("aria-pressed", S.mine); S.n = 60; drawList(); };
    const out = () => listed().filter(n => !n.removed && n.pending !== "delete");
    const cp = $("#ntCopy"); if (cp) cp.onclick = () => {
      const l = out(), c = CS.compInfo && CS.compInfo(ev), where = (c && c.name) || (S.F && S.F.name) || ev;
      const text = [`Notes · ${where}${S.q ? ` · "${S.q}"` : ""} · ${l.length} · ${CS.fmtWhen(Date.now() / 1000, { day: true })}`, "",
        ...l.map(n => `${[num(n.team), n.match && short(n.match)].filter(Boolean).join(" ") || "General"}: ${n.text.replace(/\s*\n\s*/g, " ")} (${name(n.author)}, ${CS.fmtWhen(n.created_at, { day: true })})`)].join("\n");
      if (CS.copy) CS.copy(text, cp);
    };
    const cs = $("#ntCsv"); if (cs) cs.onclick = () => CS.csv(`${ev}-notes`, [["Team", "Name", "Match", "Tags", "Note", "By", "When"],
      ...out().map(n => { const p = parseTags(n.text); return [n.team ? +num(n.team) || num(n.team) : "", nick(n.team), n.match ? short(n.match) : "", p.tags.join(", "), p.text, name(n.author), new Date(n.created_at * 1000).toLocaleString("sv-SE")]; })]);
    const onNotes = e => { if (!el.isConnected) document.removeEventListener("cs:notes", onNotes); else if (e.detail.ev === ev) drawList(); };
    document.addEventListener("cs:notes", onNotes);
    drawList(); CS.notesAll(ev).then(drawList, drawList);
  }

  // ---- the Notes page: #/<ev>/notes, or #/<ev>/notes/<team or word> with the search filled in
  CS.route("notes", async (ev, q) => {
    style();
    const c = CS.compInfo && CS.compInfo(ev);
    crumbs([[(c && c.name) || ev, `#/${ev}`], ["Notes"]]); $updated.textContent = "";
    if (!on()) { $app.innerHTML = `<div class="empty">Sign in to read and write notes.</div>`; return; }
    $app.innerHTML = `<div class="nt-page"><h1 class="vh">Notes</h1><section id="ntAll"></section></div>`;
    mount(document.getElementById("ntAll"), ev, { all: true, q: q ? num(decodeURIComponent(q)) : "" });
  });

  // ================================================================ identity fixes (match page)
  /** a match's fixes {red: {idx: team}, blue}: what `mine` changed since `base`, done on `cur`. The last word per robot wins, a team is on
   *  one robot (server/routers/scouting.py merge_fixes: two people's fixes both stay) */
  function fixMerge(base, mine, cur) {
    return Object.fromEntries(["red", "blue"].map(a => {
      const b = (base && base[a]) || {}, m = (mine && mine[a]) || {}, add = Object.entries(m).filter(([i, t]) => b[i] !== t), teams = add.map(x => x[1]);
      return [a, Object.fromEntries([...Object.entries((cur && cur[a]) || {}).filter(([i, t]) => !teams.includes(t) && (i in m || b[i] !== t)), ...add])];
    }));
  }
  /** CS.idFix.mount(el, ev, match, tracks, teams)  tracks: [{idx, alliance, team, label, color, tc}] as drawn on the page;
   *  teams: {red: [teamkey x3], blue: [...]} (TBA). Renders a "Wrong team?" form; returns {open()} or null. */
  function mountFix(el, ev, match, tracks, teams) {
    if (!el || !on() || !CS.can("scout")) return null;
    style();
    const base = `events/${encodeURIComponent(ev)}`;
    const S = { open: false, ov: null, sel: {}, msg: null, busy: false };
    let orig = {};
    // a fix names robots by track idx; show them the way the page labels them ("robot shown as 9442 → 1318")
    const shown = Object.fromEntries(tracks.map(t => [String(t.idx), t.label]));
    const sideTxt = d => ["red", "blue"].filter(a => d && d[a] && Object.keys(d[a]).length)
      .map(a => `${a}: ` + Object.entries(d[a]).map(([i, t]) => `${shown[i] != null ? `robot shown as ${H(shown[i])}` : `robot #${H(i)}`} → ${H(num(t))}`).join(", ")).join("; ");
    /** what a fix that waits changes; naming no robot, it takes back the ones there are */
    const askTxt = (base, d) => sideTxt(fixMerge(base, d, {})) || sideTxt(d) || "clear this match's fixes";
    async function load() {
      try { S.ov = await CS.app("GET", `${base}/overrides`); S.loadErr = null; }
      catch (e) { S.ov = null; S.loadErr = e.status === 404 ? null : !e.status || e.status >= 502 || (e.data && e.data.offline)
        ? "Not connected: the fixes already on the server show here once it can be reached." : errMsg(e); }
      draw(); show();
    }
    /** after a tap on the button: the form into view and its first list under the thumb, once it is drawn (what was fixed before is read first) */
    function show() {
      const s = S.show && S.open && el.querySelector("select"); if (!s) return;
      S.show = false; const r = el.getBoundingClientRect();
      if (r.top < 60 || r.bottom > innerHeight - 70) el.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      s.focus({ preventScroll: true });
    }
    // fixes for this match still in the outbox (saved offline): listed as "waiting to send" (CLIENT-13)
    const queuedFix = () => CS.sync ? CS.sync.pending(it => it.path === `${base}/overrides/${encodeURIComponent(match)}`) : [];
    const onQ = () => { if (!el.isConnected) { document.removeEventListener("cs:outbox", onQ); removeEventListener("cs:processing", onQ); }
      else if (S.open && !(el.contains(document.activeElement) && document.activeElement.tagName === "SELECT")) {
        if (!queuedFix().length && S.msg && S.msg[2] === "queued") { S.msg = ["ok", "Sent to the server."]; load(); }      // (it went out)
        else if (!queuedFix().length && S.loadErr) load(); else draw(); } };
    document.addEventListener("cs:outbox", onQ); addEventListener("cs:processing", onQ);
    const direct = () => CS.can("strategist") || (S.ov && S.ov.mode === "direct");
    const changed = () => tracks.filter(t => S.sel[t.idx] && S.sel[t.idx] !== orig[t.idx]);
    /** this match's fixes as this person knows them: applied, then their own that wait for a strategist or for the connection */
    function known() {
      let e = (S.ov && S.ov.overrides && S.ov.overrides[match]) || {};
      if (!direct()) for (const p of (S.ov && S.ov.pending) || []) if (p.match === match && p.by && p.by.id === me()) e = fixMerge(p.base, p.data, e);
      for (const it of queuedFix()) e = it.method === "DELETE" ? {} : fixMerge(it.body.base, it.body, e);
      return e;
    }
    /** robot t is team k: the robot that had k takes its old team, as the server does it */
    const put = (L, t, k) => { const o = tracks.find(x => x.alliance === t.alliance && x !== t && L[x.idx] === k); if (o) L[o.idx] = L[t.idx]; L[t.idx] = k; };
    /** the lists start at the teams the robots have with those fixes; what was picked here and isn't sent stays picked */
    function start() {
      const picked = changed().map(t => [t, S.sel[t.idx]]), e = known();
      orig = Object.fromEntries(tracks.map(t => [t.idx, t.team || ""]));
      for (const t of tracks) { const k = (e[t.alliance] || {})[t.idx]; if (k && (teams[t.alliance] || [k]).includes(k)) put(orig, t, k); }
      S.sel = { ...orig }; for (const [t, k] of picked) put(S.sel, t, k);
    }
    function draw() {
      if (!S.open) { el.innerHTML = ""; el.hidden = true; return; }
      el.hidden = false; start();
      const cur = (S.ov && S.ov.overrides && S.ov.overrides[match]) || null;
      const pend = ((S.ov && S.ov.pending) || []).filter(p => p.match === match);
      const lk = locked();
      const row = t => {
        const opts = (teams[t.alliance] && teams[t.alliance].length ? teams[t.alliance] : tracks.filter(x => x.alliance === t.alliance).map(x => x.team).filter(Boolean));
        return `<label class="idfx-r${S.sel[t.idx] !== orig[t.idx] ? " chg" : ""}"><span><span class="sw" style="background:${H(t.color)}"></span>Robot shown as <b>${H(t.label)}</b>${t.tc != null ? ` <span class="muted">${Math.round(t.tc * 100)}%</span>` : ""}</span>
          <select data-idx="${H(t.idx)}" aria-label="Robot shown as ${H(t.label)} is really"${lk ? " disabled" : ""}>${t.team && S.sel[t.idx] ? "" : `<option value="">unknown</option>`}${opts.map(k => `<option value="${H(k)}"${S.sel[t.idx] === k ? " selected" : ""}>${H(num(k))}</option>`).join("")}</select></label>`;
      };
      const n = changed().length, qf = queuedFix();
      // an applied fix the page doesn't show yet: the worker hasn't re-labelled the match (MATCH-13)
      const lag = cur ? ["red", "blue"].flatMap(a => Object.entries(cur[a] || {}).map(([i, k]) => ({ t: tracks.find(x => String(x.idx) === i), k })))
        .filter(x => x.t && x.k && x.t.team !== x.k) : [];
      el.innerHTML = `<div class="idfx" role="group" aria-labelledby="idfxH"><h3 id="idfxH">Fix a robot's team ${CS.help(`<span class="hl">If a robot is labelled with the wrong team, pick the team it really is. Choosing a team that another robot of the alliance has swaps the two.</span><span class="hl">${direct() ? `Your fix is applied right away. ${paused() ? "Processing is paused on the server, so this match (and the rest of the event) is updated once an admin turns it back on." : "The server puts it on this match (and checks the rest of the event again) within a few minutes."}` : `A strategist or admin says yes to scouts' fixes on the Check robots page; then the server puts the right numbers on this match${paused() ? " (processing is paused on the server right now)" : ""}.`}</span><span class="hl">Use the video: the team number is on the bumpers. Fixed robots show a "manual" tag in Robots.</span>`, "How fixing a robot works")}</h3>
        ${lk ? `<div class="nt-ro">Read-only right now: an admin turned on lockdown.</div>` : ""}
        <div class="idfx-g">${["red", "blue"].map(a => `<fieldset class="${a}"><legend>${a === "red" ? "Red" : "Blue"}</legend>${tracks.filter(t => t.alliance === a).map(row).join("")}</fieldset>`).join("")}</div>
        ${cur || pend.length || qf.length ? `<div class="idfx-p">
          ${qf.map(it => `<div><span><b>Waiting to send:</b> ${askTxt(it.body && it.body.base, it.body)} <span class="nt-tag warn" title="${H(QMSG())}">saved here</span></span></div>`).join("")}
          ${cur ? `<div><span><b>Applied for this match:</b> ${sideTxt(cur) || "no fixes"}${lag.length ? ` <span class="nt-tag warn" title="${H(relabel())}">not on the page yet</span>` : ""}</span>${lk ? "" : `<button type="button" data-clear>${direct() ? "Clear fixes" : "Ask to clear"}</button>`}</div>
            ${lag.length ? `<div class="muted">This page still shows the old labels (${lag.map(x => `${H(x.t.label)} will show as ${H(num(x.k))}`).join(", ")}). ${H(relabel())}</div>` : ""}` : ""}
          ${pend.map(p => `<div data-rid="${H(p.id)}"><span><b>Waiting for review:</b> ${askTxt(p.base, p.data)} · ${H(name(p.by))}, <span title="${H(full(p.at))}">${H(when(p.at))}</span>${p.stale ? ' <span class="nt-tag warn" title="the applied fixes changed since this was requested">changed since</span>' : ""}</span>
            ${lk ? "" : CS.can("strategist") ? `<button type="button" class="primary" data-dec="approve">Approve</button><button type="button" data-dec="reject">Reject</button>`
              : p.by && p.by.id === me() ? `<button type="button" data-dec="reject">Withdraw</button>` : ""}</div>`).join("")}</div>` : ""}
        <div class="acts"><button type="button" class="primary" data-send${n && !lk && !S.busy ? "" : " disabled"}>${S.busy ? "Sending…" : direct() ? "Apply fix" : "Send for review"}${n && !S.busy ? ` (${n})` : ""}</button>
          <button type="button" data-close>Close</button>${CS.can("strategist") ? `<a href="#/${H(ev)}/fixes">Check robots</a>` : ""}</div>
        <div class="nt-msg${S.msg ? " " + S.msg[0] : ""}" role="status" aria-live="polite">${S.msg ? `<span>${S.msg[1]}</span>` : ""}</div>
        ${S.loadErr ? `<div class="nt-ro">${H(S.loadErr)}</div>` : ""}</div>`;
      wire();
    }
    function wire() {
      el.querySelectorAll("select[data-idx]").forEach(s => s.onchange = () => {
        const idx = s.dataset.idx; put(S.sel, tracks.find(x => String(x.idx) === idx), s.value); S.msg = null; draw();
        const f = el.querySelector(`select[data-idx="${CSS.escape(idx)}"]`); if (f) f.focus();
      });
      const send = el.querySelector("[data-send]"); if (send) send.onclick = () => submit();
      const clr = el.querySelector("[data-clear]"); if (clr) clr.onclick = () => submit(true);
      el.querySelector("[data-close]").onclick = () => { S.open = false; draw(); if (S.opener) S.opener.focus(); };
      el.querySelectorAll("[data-dec]").forEach(b => b.onclick = async () => {
        const rid = b.closest("[data-rid]").dataset.rid, d = b.dataset.dec;
        try {
          const r = await CS.app("POST", `${base}/override-requests/${encodeURIComponent(rid)}/${d}`, undefined, QUIET);
          S.msg = r && r.queued ? ["ok", H(QMSG())] : ["ok", d === "approve" ? `Approved. ${H(relabel())}` : CS.can("strategist") ? "Rejected." : "Withdrawn."];
        } catch (x) { S.msg = ["err", H(errMsg(x))]; }
        load();
      });
    }
    async function submit(clear) {
      if (S.busy) return;
      if (clear && !await CS.ask({ title: direct() ? "Remove every fix for this match?" : "Ask a strategist to remove every fix for this match?", html: "", ok: direct() ? "Remove" : "Ask" })) return;
      S.busy = true; draw();          // (no second tap while it's being sent, MATCH-25)
      try {
        // with what it was made from, so the server changes only these robots: somebody else's fix of another one stays
        const from = fixMerge({}, known(), {}), entry = clear ? { red: {}, blue: {} } : { red: { ...from.red }, blue: { ...from.blue } };
        if (!clear) changed().forEach(t => { entry[t.alliance][String(t.idx)] = S.sel[t.idx]; });
        const r = await CS.app("PUT", `${base}/overrides/${encodeURIComponent(match)}`, { ...entry, base: from }, QUIET);
        const queued = r && (r.status === "pending" || r.queued);
        S.msg = r && r.queued ? ["ok", `${H(QMSG())} Until then this match keeps its current labels.`, "queued"]
          : queued ? ["ok", `Sent for review: a strategist or admin says yes on the Check robots page. Until then this match keeps its current labels.`]
          : ["ok", clear ? `Fixes cleared. ${H(relabel())}` : `Fix applied. ${H(relabel())} Reload this page after that to see the new labels.`];
        // it is listed above now and part of where the lists start, so the button is off until something changes and a second tap
        // can't file it twice (MATCH-25, CLIENT-13)
        S.sel = { ...orig };
      } catch (x) { S.msg = ["err", H(errMsg(x))]; }
      S.busy = false;
      await load();
    }
    return {
      open(opener) { S.open = true; S.opener = opener || null; S.msg = null; S.show = true; if (S.ov) { draw(); show(); } else load(); },
      toggle(opener) { if (S.open) { S.open = false; draw(); } else this.open(opener); },
    };
  }

  CS.notes = { mount };
  CS.idFix = { mount: mountFix, merge: fixMerge };
})();
