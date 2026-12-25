"use strict";
// notes.js: scouting notes: the Notes page (#/<ev>/notes), and the same list on a team's and a match's page (CS.notes.mount);
// and proposing a robot identity fix on the match page. Both talk to server/routers/scouting.py through CS.app (session + CSRF):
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
  .nt-about #ntTeam { width: 12em; } @media (max-width: 600px) { .nt-all .nt-nh, .nt-all .nt-about label > span { display: none; } .nt-about #ntTeam { width: min(11em, calc(100vw - 200px)); } }
  .nt-who, .nt-tags { display: flex; flex-wrap: wrap; gap: 6px; } .nt-who .chip { font-variant-numeric: tabular-nums; }
  .nt-who .chip.red::before, .nt-who .chip.blue::before { content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; background: var(--red); } .nt-who .chip.blue::before { background: var(--blue); }
  .nt-qt { display: inline-block; margin-right: 6px; padding: 0 7px; border-radius: var(--r-tag); border: 1px solid var(--line-strong); font-size: var(--fs-foot); font-weight: 600; color: var(--ink); }
  .nt-qt.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 45%, var(--line)); } .nt-qt.good { color: var(--good); border-color: color-mix(in srgb, var(--good) 45%, var(--line)); }
  .nt-find { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-bottom: var(--sp-2); } .nt-find #ntQ { flex: 1 1 220px; min-width: 0; font-size: 16px; } .nt-find .nt-tools { margin-left: 0; }
  .nt-find button { display: inline-flex; align-items: center; gap: 6px; } .nt-find svg { width: 16px; height: 16px; }
  @media (min-width: 700px) { .nt-i { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: var(--sp-3); } .nt-i > form, .nt-i > .nt-m { grid-column: 1; } .nt-i > .nt-a { grid-area: 1 / 2 / 3; align-self: start; margin-top: 0; flex-wrap: nowrap; } .nt-i > form { grid-column: 1 / -1; } }
  @media (min-width: 1000px) { .nt-all { display: grid; grid-template-columns: minmax(300px, 380px) minmax(0, 1fr); column-gap: var(--sp-5); align-items: start; } .nt-all > .nt-head { grid-column: 1 / -1; }
    .nt-all > .nt-new { position: sticky; top: calc(var(--tb-h) + 12px); } .nt-all .nt-find { margin-top: 2px; } }
  @media (pointer: coarse) { .nt-about select, .nt-find button, .nt-find #ntQ, .nt-new button[type=submit] { min-height: 44px; } .nt-a button { min-height: 40px; padding: 2px 14px; } }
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
    const m = (e && e.message) || "Something went wrong.";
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
  const relabel = () => paused() ? "Processing is paused on the server, so this match is re-labelled only once an admin turns processing back on."
    : "The worker re-labels this match on its next pass (usually within a few minutes).";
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
  /** the server's list with this device's waiting changes on top; a note whose delete waits has pending: "delete" */
  function rows(ev) {
    const ed = new Map();
    for (const it of pend(x => /^notes\/\d+$/.test(x.path || "") && (x.method === "PATCH" || x.method === "DELETE"))) ed.set(+it.path.split("/")[1], it);
    const mine = pend(isNew(ev)).map(it => ({ id: null, event: ev, team: it.body.team || null, match: it.body.match || null, text: String(it.body.text || ""),
      author: CS.user ? { id: CS.user.id, display_name: CS.user.display_name } : null, created_at: it.at / 1000, updated_at: it.at / 1000, queued: true })).reverse();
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
  // signed out on a shared laptop: the kept notes go too
  addEventListener("hashchange", () => { if (CS.platform && CS.session && !CS.user) { for (const ev in NS) delete NS[ev]; try { Object.keys(localStorage).filter(k => /^cs:note(s|draft):/.test(k)).forEach(k => localStorage.removeItem(k)); } catch (e) { } } });

  // ---- quick tags: words at the start of a note ("Broke, Tippy: chain came off"), so they stay plain text everywhere
  const TAGS = ["Broke", "Fixed", "Defends", "Fast", "Tippy", "Good driver"], TAG_CLS = { Broke: "bad", Tippy: "bad", Fixed: "good" };
  const TAG_RE = new RegExp(`^((?:${TAGS.join("|")})(?:, (?:${TAGS.join("|")}))*)(?:: |:?$)`);
  const parseTags = t => { const m = TAG_RE.exec(String(t || "").split("\n")[0]); return m ? { tags: m[1].split(", "), text: t.slice(m[0].length) } : { tags: [], text: t || "" }; };
  CS.noteTags = parseTags;
  const joinTags = (tags, text) => [TAGS.filter(t => tags.includes(t)).join(", "), text.trim()].filter(Boolean).join(": ");

  /** the event's matches and teams, for the pickers */
  async function field(ev) {
    const [e, s] = await Promise.all([api(`${ev}/event.json`).catch(() => null), api(`${ev}/schedule.json`).catch(() => null)]);
    const ms = s && s.matches && s.matches.length ? s.matches.map(m => ({ key: m.key, short: m.short || shortKey(m.key), t: m.time, played: !!m.played, red: m.red || [], blue: m.blue || [] }))
      : ((e && e.matches) || []).map(m => ({ key: m.key, short: m.short || shortKey(m.key), t: m.time, played: !!m.winner || m.state === "done", red: (m.red && m.red.teams) || [], blue: (m.blue && m.blue.teams) || [] }));
    return { ms, by: Object.fromEntries(ms.map(m => [m.key, m])), names: Object.fromEntries(((e && e.teams) || []).map(t => [t.key, t.nickname || ""])), name: (e && (e.short_name || e.name)) || ev };
  }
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
    const S = { removed: null, showRemoved: false, editing: null, busy: false, q: opt.q || "", n: 60, F: null };
    const dk = `${ev}|${team || ""}|${match || ""}`, D = draft(dk, { text: "", tags: [], team: team || "", match: match || "", auto: false });
    const hid = "ntH" + Math.random().toString(36).slice(2, 7);
    el.setAttribute("aria-labelledby", hid);
    const help = `<span class="hl">Plain-text notes for everyone on the team: what you saw that the numbers don't show.</span>`
      + `<span class="hl">${team ? "Notes about this team, including the ones about one of its matches." : match ? "Notes about this match; pick a team to make a note also show on that team's page." : "Every note of this competition. Pick a match, a team or both, so the note also shows on their pages."}</span>`
      + `<span class="hl">Scouts and up can write; you can edit or delete your own. Strategists and admins can hide anyone's note and bring hidden or deleted notes back. Every change is in the Activity log.</span>`;
    const scope = n => all || (team ? n.team === team : n.match === match);
    const short = k => S.F && S.F.by[k] ? S.F.by[k].short : shortKey(k), nick = t => (S.F && S.F.names[t]) || "";

    const removedBox = CS.can("strategist") ? `<label class="nt-tools"><input type="checkbox" id="ntRm"> show hidden and deleted</label>` : "";
    el.innerHTML = `<div class="mv-sh nt-head"><h2 id="${hid}">${all ? "All notes" : "Notes"}</h2><span class="muted small nt-n" role="status"></span>${CS.help(help, "About notes")}
        ${all ? "" : removedBox}</div>
      ${!CS.can("scout") ? `<div class="nt-ro nt-new">Read-only: scouts, strategists and admins can write notes.</div>` : locked() ? `<div class="nt-ro nt-new">Read-only right now: an admin turned on lockdown.</div>`
        : `<form class="nt-form nt-new" id="ntNew">${all ? `<h3 class="nt-nh">New note</h3>` : ""}<div class="nt-about"></div>
          <div class="nt-tags" role="group" aria-label="Quick tags">${TAGS.map(t => `<button type="button" class="chip" data-tag="${t}" aria-pressed="false">${t}</button>`).join("")}</div>
          <label class="vh" for="ntText">New note</label>
          <textarea class="nt-ta" id="ntText" maxlength="${NOTE_MAX}" placeholder="${match ? "What happened in this match that the numbers don't show?" : "What did you see? Drive, intake, defense, breakdowns…"}"></textarea>
          <div class="nt-row"><span class="nt-cnt nt-grow" id="ntCnt" aria-live="polite"></span><button type="submit" class="primary" id="ntAdd">Add note</button></div></form>`}
      <div class="nt-list-w"><div class="nt-msg" role="status" aria-live="polite"></div>
        ${all ? `<div class="nt-find"><input class="csin" type="search" id="ntQ" placeholder="Search: a team, Q12, a word, a name" aria-label="Search notes" autocomplete="off" spellcheck="false" enterkeyhint="search" value="${H(S.q)}">
          <button type="button" id="ntCopy">${CS.icon("copy")}<span>Copy all</span></button>${CS.csv ? `<button type="button" id="ntCsv">Spreadsheet</button>` : ""}${removedBox}</div>` : ""}<div class="nt-body"></div></div>`;
    const $ = q => el.querySelector(q);

    // ---- writing
    const f = $("#ntNew"), ta = $("#ntText");
    function drawAbout() {
      if (!f) return;
      const ms = S.F ? S.F.ms.filter(m => !team || m.red.includes(team) || m.blue.includes(team)) : [];
      const opts = l => l.map(m => `<option value="${H(m.key)}"${D.match === m.key ? " selected" : ""}>${H(m.short)}</option>`).join("");
      const done = ms.filter(m => m.played).sort((a, b) => (b.t || 0) - (a.t || 0)), next = ms.filter(m => !m.played).sort((a, b) => (a.t || 0) - (b.t || 0));
      const pickM = match || !ms.length ? "" : `<label><span class="small muted">Match</span><select id="ntMatch"><option value="">No match</option>${done.length ? `<optgroup label="Played">${opts(done)}</optgroup>` : ""}${next.length ? `<optgroup label="Coming up">${opts(next)}</optgroup>` : ""}</select></label>`;
      // a match: its six robots are one tap away; no match: any team of the event
      const m = !team && S.F && S.F.by[D.match], six = m ? [...m.red.map(t => [t, "red"]), ...m.blue.map(t => [t, "blue"])] : (opt.teams || []).map(t => [t, ""]);
      const pickT = team ? "" : six.length && (match || m) ? `<div class="nt-who" role="group" aria-label="About which robot"><button type="button" class="chip" data-who="">Whole match</button>${six.map(([t, a]) => `<button type="button" class="chip ${a}" data-who="${H(t)}" title="${H(nick(t))}">${H(num(t))}</button>`).join("")}</div>`
        : all && S.F ? `<label><span class="small muted">Team</span><select id="ntTeam"><option value="">No team</option>${Object.keys(S.F.names).sort((a, b) => num(a) - num(b)).map(t => `<option value="${H(t)}"${D.team === t ? " selected" : ""}>${H(num(t))} ${H(nick(t))}</option>`).join("")}</select></label>` : "";
      $(".nt-about").innerHTML = pickM + pickT;
      const sm = $("#ntMatch"); if (sm) sm.onchange = () => { D.match = sm.value; D.auto = false; if (!team && D.match && !(S.F.by[D.match].red.concat(S.F.by[D.match].blue)).includes(D.team)) D.team = ""; drawAbout(); keepDraft(dk, D); const x = $("#ntMatch"); if (x) x.focus(); };
      const st = $("#ntTeam"); if (st) st.onchange = () => { D.team = st.value; keepDraft(dk, D); };
      const who = () => el.querySelectorAll("[data-who]").forEach(b => { const on = D.team === b.dataset.who; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
      el.querySelectorAll("[data-who]").forEach(b => b.onclick = () => { D.team = b.dataset.who; who(); keepDraft(dk, D); }); who();
    }
    function paintForm() {
      if (!f) return;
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
        S.busy = true; paintForm(); const slow = setTimeout(() => msg("ok", "Sending…"), 800);
        const body = { text }; if (team || D.team) body.team = team || D.team; if (match || D.match) body.match = match || D.match;
        try {
          const r = await CS.notesAdd(ev, body);
          Object.assign(D, { text: "", tags: [], team: team || (D.match ? "" : D.team), match: match || (D.auto ? "" : D.match), auto: false }); ta.value = "";
          drawAbout(); msg("ok", r && r.queued ? QMSG() : "Note added.");
        } catch (x) { msg("err", errMsg(x)); }
        clearTimeout(slow); S.busy = false; paintForm();
      };
      paintForm(); drawAbout();
    }
    if (f || all) field(ev).then(F => { S.F = F; if (el.isConnected) { drawAbout(); drawList(); } });

    // ---- reading
    function msg(kind, text, undo) {
      const m = $(".nt-msg"); if (!m) return;
      m.className = "nt-msg " + kind; m.innerHTML = text ? `<span>${H(text)}</span>${undo ? `<button type="button" data-undo="${undo}">Undo</button>` : ""}` : "";
      const b = m.querySelector("[data-undo]");
      if (b) b.onclick = () => act("restore", +b.dataset.undo, "Restored.");
    }
    /** what's listed: this page's notes, or with "show hidden and deleted" the server's list of those too; then the search */
    function listed() {
      const l = S.showRemoved && S.removed ? [...rows(ev).filter(n => n.queued), ...S.removed] : rows(ev);
      const words = S.q.toLowerCase().split(/\s+/).filter(Boolean);
      return l.filter(n => { if (!scope(n)) return false; if (!words.length) return true;
        const hay = `${n.text} ${num(n.team)} ${nick(n.team)} ${n.match ? short(n.match) : ""} ${name(n.author)}`.toLowerCase(), hw = hay.split(/[^\p{L}\p{N}]+/u);
        return words.every(w => hw.some(x => x.startsWith(w)) || (w.length > 3 && hay.includes(w))); });
    }
    function item(n) {
      const mine = n.author && n.author.id === me(), rm = n.removed, chips = [], acts = [];
      if (n.queued || n.pending) chips.push(`<span class="nt-tag warn" title="${H(QMSG())}">${n.queued ? "" : n.pending + " "}waiting to send</span>`);
      if (n.match && !match) chips.push(`<a class="nt-chip" href="#/${H(ev)}/match/${H(n.match)}">${H(short(n.match))}</a>`);
      if (n.team && !team) chips.unshift(`<a class="nt-chip team" href="#/${H(ev)}/t/${H(n.team)}">${H(num(n.team))}</a>${all && nick(n.team) ? `<span>${H(nick(n.team))}</span>` : ""}`);
      if (n.updated_at && n.updated_at - n.created_at > 5 && !rm) chips.push(`<span class="nt-tag" title="edited ${H(full(n.updated_at))}">edited${n.edited_by ? " by " + H(name(n.edited_by)) : ""}</span>`);
      if (rm) chips.push(`<span class="nt-tag warn" title="${H(full(n.removed_at))}">${rm === "hidden" ? `hidden by ${H(name(n.removed_by))}` : rm === "deleted" ? "deleted by its author" : "removed (undone)"}</span>`);
      if (n.id != null && S.editing === n.id) {
        return `<li class="nt-i" data-id="${n.id}"><div class="nt-m"><b>${H(name(n.author))}</b><span>editing</span></div>
          <form class="nt-form" data-edit="${n.id}"><label class="vh" for="nted${n.id}">Edit note</label>
          <textarea class="nt-ta" id="nted${n.id}" maxlength="${NOTE_MAX}" required>${H(n.text)}</textarea>
          <div class="nt-row"><span class="nt-grow"></span><button type="button" data-cancel>Cancel</button><button type="submit" class="primary">Save</button></div></form></li>`;
      }
      if (!rm && !locked() && !n.queued && !n.pending) {
        if (mine) acts.push(`<button type="button" data-act="edit">Edit</button>`, `<button type="button" data-act="delete" class="danger">Delete</button>`);
        else if (CS.can("strategist")) acts.push(`<button type="button" data-act="hide">Hide</button>`);
      }
      if (rm && !locked() && CS.can("strategist")) acts.push(`<button type="button" data-act="restore">Restore</button>`);
      const p = parseTags(n.text), who = `<span><b>${H(name(n.author))}</b> <time datetime="${H(new Date(n.created_at * 1000).toISOString())}" title="${H(full(n.created_at))}">${H(when(n.created_at))}</time></span>`;
      return `<li class="nt-i${rm || n.pending === "delete" ? " nt-rm" : ""}${n.queued || n.pending ? " nt-q" : ""}"${n.id != null ? ` data-id="${n.id}"` : ""}><div class="nt-m">${all ? chips.join("") + who : who + chips.join("")}</div>
        <div class="nt-t">${p.tags.map(t => `<span class="nt-qt ${TAG_CLS[t] || ""}">${t}</span>`).join("")}${H(p.text)}</div>${acts.length ? `<div class="nt-a">${acts.join("")}</div>` : ""}</li>`;
    }
    function drawList() {
      const s = slot(ev), l = listed(), wait = l.filter(n => n.queued || n.pending).length, have = !!s.list || l.length;
      const err = s.err && !s.list ? (s.err.status === 404 ? "Notes aren't available on this server." : !s.err.status || (s.err.data && s.err.data.offline) || s.err.status >= 502
        ? "Not connected: everyone's notes show here once the server can be reached." : errMsg(s.err)) : "";
      $(".nt-n").textContent = err ? "not connected" : !have ? "" : [l.length ? `${l.length}${S.q ? " found" : ""}` : S.q ? "none found" : "none yet", wait ? `${wait} waiting to send` : ""].filter(Boolean).join(" · ");
      if (S.editing != null && $(`#nted${S.editing}`)) return;        // someone is editing one of them: the list waits
      $(".nt-body").innerHTML = `${err ? `<div class="nt-ro">${H(err)}</div>` : ""}${s.saved && !err ? `<div class="nt-ro">Saved copy from ${H(when(s.saved))}: notes written since then show once the server can be reached.</div>` : ""}
        ${l.length ? `<ul class="nt-list">${l.slice(0, S.n).map(item).join("")}</ul>${l.length > S.n ? `<button type="button" data-more>Show ${Math.min(60, l.length - S.n)} more</button>` : ""}`
          : err ? "" : !have ? `<div class="muted small">Loading…</div>` : `<div class="muted small nt-none">${S.q ? "No note matches that." : s.saved ? "No notes in the saved copy." : all ? "No notes yet. The first one shows here for the whole team." : "No notes yet."}</div>`}`;
      const more = $("[data-more]"); if (more) more.onclick = () => { S.n += 60; drawList(); };
      el.querySelectorAll(".nt-i [data-act]").forEach(b => b.onclick = async () => {
        const id = +b.closest(".nt-i").dataset.id, a = b.dataset.act;
        if (a === "edit") { S.editing = null; drawList(); S.editing = id; const li = $(`.nt-i[data-id="${id}"]`), n = listed().find(x => x.id === id); if (!li || !n) return; li.outerHTML = item(n); wireEdit(id); return; }
        act(a, id);
      });
    }
    function wireEdit(id) {
      const fe = $(`form[data-edit="${id}"]`), t = fe.querySelector("textarea"), stop = () => { S.editing = null; drawList(); };
      t.focus(); t.setSelectionRange(t.value.length, t.value.length);
      fe.querySelector("[data-cancel]").onclick = stop;
      fe.onsubmit = async e => {
        e.preventDefault();
        try { const r = await CS.app("PATCH", `notes/${id}`, { text: t.value }, QUIET); S.editing = null; await reload();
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
      try {
        const r = a === "restore" ? await CS.app("POST", `notes/${id}/restore`, undefined, QUIET) : await CS.app("DELETE", `notes/${id}`, undefined, QUIET);
        if (r && r.queued) { tell(ev); drawList(); return msg("ok", QMSG()); }
        await reload();
        if (a === "restore") msg("ok", okText || "Note restored."); else msg("ok", a === "hide" ? "Note hidden: only strategists and admins can still see it." : "Note deleted.", id);
      } catch (x) { msg("err", errMsg(x)); }
    }
    const rmb = $("#ntRm"); if (rmb) rmb.onchange = () => { S.showRemoved = rmb.checked; reload(); };
    const sq = $("#ntQ"); if (sq) sq.oninput = () => { S.q = sq.value.trim(); S.n = 60; drawList(); };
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
    $app.innerHTML = `<div class="nt-page"><section id="ntAll"></section></div>`;
    mount(document.getElementById("ntAll"), ev, { all: true, q: q ? num(decodeURIComponent(q)) : "" });
  });

  // ================================================================ identity fixes (match page)
  /** CS.idFix.mount(el, ev, match, tracks, teams)  tracks: [{idx, alliance, team, label, color, tc}] as drawn on the page;
   *  teams: {red: [teamkey x3], blue: [...]} (TBA). Renders a "Wrong team?" form; returns {open()} or null. */
  function mountFix(el, ev, match, tracks, teams) {
    if (!el || !on() || !CS.can("scout")) return null;
    style();
    const base = `events/${encodeURIComponent(ev)}`;
    const S = { open: false, ov: null, sel: {}, msg: null, busy: false };
    tracks.forEach(t => { S.sel[t.idx] = t.team || ""; });
    const orig = Object.fromEntries(tracks.map(t => [t.idx, t.team || ""]));
    // a fix names robots by track idx; show them the way the page labels them ("robot shown as 9442 → 1318")
    const shown = Object.fromEntries(tracks.map(t => [String(t.idx), t.label]));
    const sideTxt = d => ["red", "blue"].filter(a => d && d[a] && Object.keys(d[a]).length)
      .map(a => `${a}: ` + Object.entries(d[a]).map(([i, t]) => `${shown[i] != null ? `robot shown as ${H(shown[i])}` : `robot #${H(i)}`} → ${H(num(t))}`).join(", ")).join("; ") || "no fixes";
    async function load() {
      try { S.ov = await CS.app("GET", `${base}/overrides`); S.loadErr = null; }
      catch (e) { S.ov = null; S.loadErr = e.status === 404 ? null : !e.status || e.status >= 502 || (e.data && e.data.offline)
        ? "Not connected: the fixes already on the server show here once it can be reached." : errMsg(e); }
      draw();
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
    function draw() {
      if (!S.open) { el.innerHTML = ""; el.hidden = true; return; }
      el.hidden = false;
      const cur = (S.ov && S.ov.overrides && S.ov.overrides[match]) || null;
      const pend = ((S.ov && S.ov.pending) || []).filter(p => p.match === match);
      const lk = locked();
      const row = t => {
        const opts = (teams[t.alliance] && teams[t.alliance].length ? teams[t.alliance] : tracks.filter(x => x.alliance === t.alliance).map(x => x.team).filter(Boolean));
        return `<label class="idfx-r${S.sel[t.idx] !== orig[t.idx] ? " chg" : ""}"><span><span class="sw" style="background:${H(t.color)}"></span>Robot shown as <b>${H(t.label)}</b>${t.tc != null ? ` <span class="muted">${Math.round(t.tc * 100)}%</span>` : ""}</span>
          <select data-idx="${H(t.idx)}" aria-label="Robot shown as ${H(t.label)} is really"${lk ? " disabled" : ""}>${t.team ? "" : `<option value="">unknown</option>`}${opts.map(k => `<option value="${H(k)}"${S.sel[t.idx] === k ? " selected" : ""}>${H(num(k))}</option>`).join("")}</select></label>`;
      };
      const n = changed().length, qf = queuedFix();
      // an applied fix the page doesn't show yet: the worker hasn't re-labelled the match (MATCH-13)
      const lag = cur ? ["red", "blue"].flatMap(a => Object.entries(cur[a] || {}).map(([i, k]) => ({ t: tracks.find(x => String(x.idx) === i), k })))
        .filter(x => x.t && x.k && x.t.team !== x.k) : [];
      el.innerHTML = `<div class="idfx" role="group" aria-labelledby="idfxH"><h3 id="idfxH">Fix a robot's team ${CS.help(`<span class="hl">If a robot is labelled with the wrong team, pick the team it really is. Choosing a team that another robot of the alliance has swaps the two.</span><span class="hl">${direct() ? `Your fix is applied right away. ${paused() ? "Processing is paused on the server, so the worker re-labels this match (and re-checks the rest of the event) once an admin turns it back on." : "The worker re-labels this match (and re-checks the rest of the event) on its next pass, usually within a few minutes."}` : `A strategist or admin approves scouts' fixes in Identity fixes; then the worker re-labels this match on its next pass${paused() ? " (processing is paused on the server right now)" : ""}.`}</span><span class="hl">Use the video: the team number is on the bumpers. Fixed robots show a "manual" tag in Robots.</span>`, "How identity fixes work")}</h3>
        ${lk ? `<div class="nt-ro">Read-only right now: an admin turned on lockdown.</div>` : ""}
        <div class="idfx-g">${["red", "blue"].map(a => `<fieldset class="${a}"><legend>${a === "red" ? "Red" : "Blue"}</legend>${tracks.filter(t => t.alliance === a).map(row).join("")}</fieldset>`).join("")}</div>
        ${cur || pend.length || qf.length ? `<div class="idfx-p">
          ${qf.map(it => `<div><span><b>Waiting to send:</b> ${it.method === "DELETE" ? "clear this match's fixes" : sideTxt(it.body)} <span class="nt-tag warn" title="${H(QMSG())}">saved here</span></span></div>`).join("")}
          ${cur ? `<div><span><b>Applied for this match:</b> ${sideTxt(cur)}${lag.length ? ` <span class="nt-tag warn" title="${H(relabel())}">not re-labelled yet</span>` : ""}</span>${lk ? "" : `<button type="button" data-clear>${direct() ? "Clear fixes" : "Ask to clear"}</button>`}</div>
            ${lag.length ? `<div class="muted">This page still shows the old labels (${lag.map(x => `${H(x.t.label)} will show as ${H(num(x.k))}`).join(", ")}). ${H(relabel())}</div>` : ""}` : ""}
          ${pend.map(p => `<div data-rid="${H(p.id)}"><span><b>Waiting for review:</b> ${sideTxt(p.data)} · ${H(name(p.by))}, <span title="${H(full(p.at))}">${H(when(p.at))}</span>${p.stale ? ' <span class="nt-tag warn" title="the applied fixes changed since this was requested">changed since</span>' : ""}</span>
            ${lk ? "" : CS.can("strategist") ? `<button type="button" class="primary" data-dec="approve">Approve</button><button type="button" data-dec="reject">Reject</button>`
              : p.by && p.by.id === me() ? `<button type="button" data-dec="reject">Withdraw</button>` : ""}</div>`).join("")}</div>` : ""}
        <div class="acts"><button type="button" class="primary" data-send${n && !lk && !S.busy ? "" : " disabled"}>${S.busy ? "Sending…" : direct() ? "Apply fix" : "Send for review"}${n && !S.busy ? ` (${n})` : ""}</button>
          <button type="button" data-close>Close</button>${CS.can("strategist") ? `<a href="#/${H(ev)}/fixes">Identity fixes queue</a>` : ""}</div>
        <div class="nt-msg${S.msg ? " " + S.msg[0] : ""}" role="status" aria-live="polite">${S.msg ? `<span>${S.msg[1]}</span>` : ""}</div>
        ${S.loadErr ? `<div class="nt-ro">${H(S.loadErr)}</div>` : ""}</div>`;
      wire();
    }
    function wire() {
      el.querySelectorAll("select[data-idx]").forEach(s => s.onchange = () => {
        const idx = s.dataset.idx, t = tracks.find(x => String(x.idx) === idx), was = S.sel[idx], nv = s.value;
        // keep each team on one robot: the robot that had the chosen team takes this one's old team
        const other = tracks.find(x => x.alliance === t.alliance && String(x.idx) !== idx && S.sel[x.idx] === nv);
        if (other) S.sel[other.idx] = was;
        S.sel[idx] = nv; S.msg = null; draw();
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
      if (clear && !confirm(direct() ? "Remove every identity fix for this match?" : "Ask a strategist to remove every identity fix for this match?")) return;
      S.busy = true; draw();          // (no second tap while it's being sent, MATCH-25)
      try {
        let r;
        if (clear) r = await CS.app("DELETE", `${base}/overrides/${encodeURIComponent(match)}`, undefined, QUIET);
        else {
          const cur = (S.ov && S.ov.overrides && S.ov.overrides[match]) || {}, entry = { red: { ...(cur.red || {}) }, blue: { ...(cur.blue || {}) } };
          changed().forEach(t => { entry[t.alliance][String(t.idx)] = S.sel[t.idx]; });
          r = await CS.app("PUT", `${base}/overrides/${encodeURIComponent(match)}`, entry, QUIET);
        }
        const queued = r && (r.status === "pending" || r.queued);
        S.msg = r && r.queued ? ["ok", `${H(QMSG())} Until then this match keeps its current labels.`, "queued"]
          : queued ? ["ok", `Sent for review: a strategist or admin approves it in Identity fixes. Until then this match keeps its current labels.`]
          : ["ok", clear ? `Fixes cleared. ${H(relabel())}` : `Fix applied. ${H(relabel())} Reload this page after that to see the new labels.`];
        // applied: the new teams are the baseline. Sent for review / waiting to send: back to the labels the page shows
        // (the request is listed above), so the button is off until something changes and a second tap can't file it
        // twice (MATCH-25, CLIENT-13)
        if (!queued) tracks.forEach(t => { orig[t.idx] = S.sel[t.idx]; });
        else tracks.forEach(t => { S.sel[t.idx] = orig[t.idx]; });
      } catch (x) { S.msg = ["err", H(errMsg(x))]; }
      S.busy = false;
      await load();
    }
    return {
      open(opener) { S.open = true; S.opener = opener || null; S.msg = null; if (S.ov) draw(); else load(); setTimeout(() => { el.scrollIntoView({ block: "nearest" }); const s = el.querySelector("select"); if (s) s.focus(); }, 0); },
      toggle(opener) { if (S.open) { S.open = false; draw(); } else this.open(opener); },
    };
  }

  CS.notes = { mount };
  CS.idFix = { mount: mountFix };
})();
