"use strict";
// audit.js: Activity (#/activity, admins: who changed what, Undo, and the switches for when something goes wrong) and
// Check robots (#/<ev>/fixes: robots the tracker isn't sure about, and scouts' corrections waiting for a strategist).
// Everything user-written is escaped. Loaded when one of the two is opened.
(function () {
  CS.nav({ key: "activity", href: () => "#/activity", roles: ["admin"] });
  // the nav item carries how many corrections wait at the competition (checked at most once a minute)
  const PEND = {};
  function pendingBadge(ev) {
    const c = PEND[ev];
    if ((!c || Date.now() - c.at > 60000) && !(c && c.busy) && CS.can("strategist")) {
      PEND[ev] = Object.assign(c || { n: 0 }, { busy: true, at: Date.now() });
      CS.app("GET", `events/${encodeURIComponent(ev)}/overrides`).then(o => setPending(ev, (o.pending || []).length), () => { }).finally(() => { PEND[ev].busy = false; });
    }
    return c ? c.n : 0;
  }
  function setPending(ev, n) {
    const c = PEND[ev] = Object.assign(PEND[ev] || {}, { n, at: Date.now() });
    // update the nav in place (sidebar, tab bar, More sheet) instead of redrawing it
    document.querySelectorAll('[data-navkey="fixes"]').forEach(a => {
      if (!a.getAttribute("href").startsWith(`#/${ev}/`)) return;
      let b = a.querySelector(".nav-badge");
      if (!c.n) { if (b) b.remove(); a.title = "Check robots"; return; }
      if (!b) { b = document.createElement("span"); b.className = "nav-badge"; a.appendChild(b); }
      b.textContent = c.n; b.setAttribute("aria-label", `${c.n} waiting`); a.title = `Check robots (${c.n} waiting)`;
    });
  }
  CS.nav({ key: "fixes", href: ev => `#/${ev}/fixes`, minRole: "scout", badge: pendingBadge });

  const css = document.createElement("style");
  css.textContent = `
  .al { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-4); max-width: 900px; } .al h1, .al h2, .al p { margin: 0; } .al .cserr:empty { display: none; }
  .al-f { display: flex; flex-wrap: wrap; gap: var(--sp-2) var(--sp-3); } .al-f label { flex: 1 1 150px; display: grid; gap: 2px; font-size: var(--fs-foot); color: var(--ink-2); } .al-f select { width: 100%; min-height: 40px; } .al-f details { flex: 1 1 100%; } .al-f summary { width: max-content; cursor: pointer; font-size: var(--fs-foot); color: var(--ink-2); padding: 6px 0; } .al-f details[open] > div { display: flex; flex-wrap: wrap; gap: var(--sp-2) var(--sp-3); }
  .al-d { margin: var(--sp-3) 0 0; font-size: var(--fs-foot); font-weight: 600; color: var(--ink-2); } .al-d:first-child { margin-top: 0; }
  .al-l { list-style: none; margin: 0; padding: 0; } .al-l li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--sp-2); align-items: start; padding: var(--sp-2) 0; border-bottom: 1px solid var(--line); } .al-l li:last-child { border-bottom: 0; }
  .al-w { min-width: 0; overflow-wrap: anywhere; line-height: 1.45; } .al-w small { display: block; font-size: var(--fs-foot); color: var(--ink-2); }
  .al-b { display: flex; align-items: center; gap: 2px; } .al-b button { min-height: 32px; } .al-b .mc-opt { width: 32px; min-height: 32px; margin: 0; } .al-b .muted { font-size: var(--fs-foot); }
  .al-s { display: grid; gap: var(--sp-4); } .al-s section { display: grid; gap: var(--sp-2); justify-items: start; } .al-s section + section { border-top: 1px solid var(--line); padding-top: var(--sp-4); }
  .al-x { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px var(--sp-4); margin: 0 0 var(--sp-4); font-size: var(--fs-foot); } .al-x dt { color: var(--ink-2); } .al-x dd { margin: 0; overflow-wrap: anywhere; }
  .fxq { list-style: none; margin: 0; padding: 0; } .fxq li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2) var(--sp-3); padding: var(--sp-3) 0; border-bottom: 1px solid var(--line); } .fxq li:last-child { border-bottom: 0; } .fxq li > div:first-child { flex: 1 1 230px; min-width: 0; line-height: 1.45; } .fxq small { display: block; font-size: var(--fs-foot); color: var(--ink-2); }
  @media (max-width: 560px) { .fxq li[data-id] > div:first-child { flex-basis: 100%; } }
  @media (pointer: coarse) { .al-b button, .al-b .mc-opt { min-height: 44px; } .al-b .mc-opt { width: 40px; } .al-f select, .fxq button, .fxq .cmp-btn, .al-s button { min-height: 44px; } .al-f summary { padding: 13px 0; } }`;
  document.head.appendChild(css);

  const FAMILIES = [["changes", "Changes"], ["", "Everything"], ["picklist", "Picklists"], ["note", "Notes"], ["override", "Robot corrections"], ["machines", "Machines"], ["processing", "Tracking and recording"],
    ["sources", "Video setup"], ["events", "Competitions"], ["settings", "Settings"], ["users", "Accounts"], ["auth", "Sign-ins"], ["sessions", "Signing everyone out"], ["server", "The server's own settings"], ["update", "Updates"], ["http", "Other requests"]];
  // the log in sentences: "Sam saved the picklist", "Shop PC finished tracking a match · Q71"
  const ACT = {
    "auth.login": "signed in", "auth.login_failed": "tried to sign in (wrong password)", "auth.logout": "signed out", "auth.password": e => e.after && e.after.first ? "set a password" : "changed their password", "auth.setup": "created the first admin account",
    "auth.key_created": e => e.after && e.after.own_device ? "made a sign-in link for another device of their own" : "made a sign-in link for a teammate", "auth.key_revoked": "cancelled a sign-in link", "auth.key_login": "signed in with a link", "auth.key_login_failed": "tried a sign-in link that didn't work",
    "events.follow": "followed a competition", "events.unfollow": "unfollowed a competition",
    "note.create": "wrote a note", "note.edit": "edited a note", "note.delete": "deleted a note", "note.hide": "hid a note", "note.restore": "restored a note",
    "override.request": "asked to correct a robot's team", "override.reject": "rejected a robot correction", "override.withdraw": "took back a robot correction", "override.approve": "approved a robot correction", "override.set": "corrected a robot's team", "override.clear": "removed a robot correction",
    "picklist.save": "changed the picklist", "picklist.delete": "deleted a picklist", "picklist.restore": "restored a picklist", "sessions.revoke_all": "signed everyone out", "settings.security": "changed the safety switches or sign-in rules", "settings.tba_key": "changed the TBA key",
    "settings.update": e => e.target === "addresses" ? "changed the server's addresses" : "changed the settings",
    "server.env": "changed the server's own settings", "server.detector": "uploaded the robot detector", "update.check": "looked for an update", "update.apply": "updated Cyber-Scout", "update.rollback": "went back to the version before", "update.ytdlp": "updated the video downloader",
    "sources.auto_setup_accept": "accepted an automatic camera set-up", "sources.auto_setup_confirm": "checked an automatic camera set-up: it fits", "sources.auto_setup_undo": "took an automatic camera set-up back",
    "sources.calibration_forced": "saved a camera set-up although its check failed", "sources.dynamic": "changed whether a camera moves", "sources.video_mode": "changed which videos are used",
    "users.create": "added a teammate", "users.delete": "deleted an account", "users.profile": "changed their name", "users.update": "changed an account",
    "machines.add": "added a machine", "machines.key": "made a new install line for a machine", "machines.join": "connected as a machine", "machines.join_failed": "tried an install line that didn't work", "machines.remove": "removed a machine",
    "machines.next": "asked to track a match next", "machines.retry": "asked to try a failed match again",
    "machines.update": e => { const a = e.after || {}; return a.paused === true ? "paused a machine" : a.paused === false ? "resumed a machine" : a.name != null ? "renamed a machine" : a.priority != null ? "changed when a machine gets matches" : "changed a machine"; },
    "processing.claim": "started tracking a match", "processing.upload": "finished tracking a match", "processing.release": e => e.after && e.after.failed ? "couldn't track a match" : "gave a match back",
    "processing.stream": "started recording a stream", "processing.stream_release": "stopped recording a stream", "processing.clip": "sent a recorded match",
  };
  const KEY_WHY = { malformed: "not a key", unknown: "no such key", used: "already used", expired: "expired", disabled: "the account is turned off", removed: "that machine was removed" };
  const KEYN = { team_number: "team number", team_name: "team name", season_goal: "season goal", lockdown: "read-only", passwordless_login: "sign-in without a password", scout_overrides: "scouts' corrections", display_name: "name", has_password: "password",
    password_reset: "password reset", disabled: "turned off", role: "role", auto_accept: "use good camera set-ups right away", hubcam: "driver-station cameras", paused: "paused", poll_seconds: "seconds between checks", cpu_only: "processor only", gpu_device: "graphics card number",
    video_mode: "match videos", dynamic: "moving camera", addresses: "addresses", name: "name", priority: "gets matches" };
  // machines.py keeps a machine's name in `before.machine`, options are one nested field: both are said another way
  const SKIP = new Set(["password", "connect_key_revoked", "machine", "key_expires_at"]);
  const val = v => v == null || v === "" ? "—" : v === true ? "on" : v === false ? "off" : typeof v === "object" ? (Array.isArray(v) ? v.join(", ") || "—" : Object.entries(v).map(([k, x]) => `${KEYN[k] || k.replace(/_/g, " ")} ${val(x)}`).join(", ")) : String(v);
  const clip = (t, n = 90) => t.length > n ? t.slice(0, n) + "…" : t;
  const obj = x => { if (!x || typeof x !== "object" || Array.isArray(x)) return {};
    const o = x.options && typeof x.options === "object" ? Object.assign({}, x, x.options, { options: null }) : Object.assign({}, x);
    if ("lockdown" in o) o.lockdown = !!(o.lockdown && o.lockdown.on !== false);      // {on, by, at} or null
    return o; };
  const diff = (B, A) => [...new Set([...Object.keys(B), ...Object.keys(A)])].filter(k => val(B[k]) !== val(A[k]) && !SKIP.has(k)).map(k => `${KEYN[k] || (/^[A-Z0-9_]+$/.test(k) ? k : k.replace(/_/g, " "))}: ${clip(val(B[k]), 40)} → ${clip(val(A[k]), 40)}`).join("; ");
  const day = ts => new Date(ts * 1000).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  /** before / after -> "season goal: — → DCMP; team number: 4911" (only what changed) */
  function changeTxt(e) {
    const b = e.before, a = e.after, fam = e.action.split(".")[0], B = obj(b), A = obj(a);
    if (fam === "http" || fam === "update" || fam === "sessions") return "";
    if (fam === "picklist") return `${b && b.version != null ? `version ${b.version}` : "none"} → ${a && a.version != null ? `version ${a.version}` : "none"}`;
    if (fam === "override") { const said = x => x && ["red", "blue"].flatMap(c => Object.values(((x.entry || x.data || x)[c]) || {}).map(t => `${c} ${String(t).replace(/^frc/, "")}`)).join(", "), w = said(a), o = said(b); return w ? `${/set$|approve$/.test(e.action) ? "now " : ""}${w}${o && o !== w ? `, before ${o}` : ""}` : o ? `was ${o}` : ""; }
    if (fam === "note") return clip((a && a.text) || (b && b.text) || "");
    if (fam === "events") return A.row ? "now followed" : B.row ? "no longer followed" : "";
    // links and install lines: never the key, only until when it works (and why one wasn't accepted)
    if (e.action === "auth.key_created") return `works once, until ${day(A.expires_at)}`;
    if (e.action === "auth.key_revoked") return B.expires_at ? `it was open until ${day(B.expires_at)}` : "";
    if (/key_login_failed$|join_failed$/.test(e.action)) return A.reason ? KEY_WHY[A.reason] || String(A.reason) : "";
    if (e.action === "auth.login" || e.action === "auth.login_failed" || e.action === "auth.password") return "";
    if (fam === "machines") return e.action === "machines.update" ? (A.paused != null ? "" : diff(B, A)) : e.action === "machines.join" ? [A.computer, A.platform].filter(Boolean).join(", ") : A.key_expires_at ? `the line works once, until ${day(A.key_expires_at)}` : "";
    if (fam === "processing") return e.action === "processing.upload" ? [A.seconds ? `${(A.seconds / 60).toFixed(1)} min` : "", A.media === false ? "without its video" : ""].filter(Boolean).join(", ") : clip(String(A.reason || ""), 120);
    if (e.action === "sources.calibration_forced") return clip((A.reasons || []).filter(Boolean).join("; ") || String(A.verdict || ""), 160);
    if (/^sources\.auto_setup/.test(e.action)) return "";
    if (e.action === "server.detector") return `${A.bytes ? `${Math.round(A.bytes / 1048576)} MB` : ""}${B.bytes ? ", instead of the one before" : ""}`;
    if (e.action === "users.update" && A.connect_key_revoked) return [diff(B, A), "their unused links were cancelled"].filter(Boolean).join("; ");
    // an account made or deleted: who it is, not a field-by-field diff
    if (e.action === "users.create" || e.action === "users.delete" || e.action === "auth.setup") { const u = e.action === "users.delete" ? B : A; return [u.role, u.username, u.has_password === false ? "no password" : ""].filter(Boolean).join(", "); }
    return diff(B, A) || (b == null && a == null ? "" : JSON.stringify(b) === JSON.stringify(a) ? "saved without a difference" : clip(val(a != null ? a : b), 120));
  }
  CS.auditText = e => { const w = ACT[e.action], fam = e.action.split(".")[0];      // what was done, without who
    return typeof w === "function" ? w(e) : w || (/\.revert$/.test(e.action) ? `undid a change (${(FAMILIES.find(f => f[0] === fam) || [0, fam])[1].toLowerCase()})` : fam === "http" ? `sent a request (${e.action.slice(5).toUpperCase()})` : e.action.replace(/[._]/g, " ")); };
  CS.auditChange = changeTxt;

  // ---------------------------------------------------------------- admin: activity + switches
  CS.globalRoute("activity", async () => {
    const here = CS.here();
    crumbs([["Activity", "#/activity"]]); $updated.textContent = "";
    if (!CS.platform) { $app.innerHTML = `<div class="empty">This site runs without the Cyber-Scout server, so there is no activity.</div>`; return; }
    if (!CS.can("admin")) { $app.innerHTML = `<div class="empty"><b>Admins only</b>Here admins see who changed what, and can undo it.</div>`; return; }
    const [sec, users, evs, mach] = await Promise.all([CS.app("GET", "admin/security"), CS.app("GET", "users"), CS.app("GET", "events").catch(() => []), CS.app("GET", "machines").catch(() => null)]);
    if (!here()) return;
    const evName = Object.fromEntries(evs.map(e => [e.key, e.short_name || e.name || e.key])), mname = Object.fromEntries(((mach && mach.machines) || []).map(m => [`machine:${m.id}`, m.name]));
    const lk = sec.lockdown, opt = l => l.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("");
    $app.innerHTML = `<div class="al"><h1>Activity</h1>
      <details class="fold card"${lk ? " open" : ""}><summary><b>${lk ? "The site is read-only" : "Something wrong?"}</b><span class="fold-s">${lk ? `since ${esc(CS.fmtWhen(lk.at))}, by ${esc(lk.by ? lk.by.display_name : "an admin")}` : "stop all changes, or sign everyone out"}</span></summary><div class="al-s">
        <section><p>${lk ? "Only admins can change anything." : "Read-only: only admins can change picklists, notes and robots until you end it. Reading works as always."}</p><button type="button" data-s="lock" class="${lk ? "primary" : "danger"}">${lk ? "Let everyone make changes again" : "Make the site read-only"}</button></section>
        <section><p>Sign everyone out, for a lost phone or a shared password. You stay signed in; everyone else signs in again with their password or a new link.</p><button type="button" data-s="out" class="danger">Sign everyone out</button></section>
        <p class="small muted">Who can sign in and how: <a href="#/admin/users">Admin, Teammates</a>.</p></div></details>
      <section class="card"><h2>Who changed what ${CS.help("Undo puts back what was there before that change. The undo is in the list too, and can be undone. The three dots show where a change came from, and can undo everything an account did since then: for when someone else used a teammate's sign-in.", "About this list")}</h2>
        <div class="al-f" style="margin:var(--sp-3) 0"><label>What<select id="ffam">${opt(FAMILIES)}</select></label><label>Who<select id="fuser">${opt([["", "Anyone"], ...users.map(u => [u.id, u.display_name || u.username])])}</select></label>
          <details><summary>More filters</summary><div><label>Competition<select id="fev">${opt([["", "All"], ...evs.map(e => [e.key, e.name || e.key]), ["none", "None (accounts, settings)"]])}</select></label><label>From<select id="fvia">${opt([["", "Anywhere"], ["lan", "The team network"], ["public", "The internet"]])}</select></label></div></details></div>
        <div id="alog"></div><p class="cserr" role="alert" id="aerr"></p><button type="button" id="amore" hidden>Show older</button></section></div>`;
    const $ = id => document.getElementById(id), box = $("alog"), more = $("amore"), fail = x => CS.toast(x.status ? CS.sentence(x.message) : "The server can't be reached, so nothing changed.", { kind: "bad" });
    $app.querySelector(".al-s").onclick = async ev => {
      const b = ev.target.closest("[data-s]"); if (!b) return;
      try {
        if (b.dataset.s === "lock") {
          if (!lk && !await CS.ask({ title: "Make the site read-only?", html: `<p>Nobody but admins can change anything until you end it.</p>`, ok: "Make it read-only", danger: true })) return;
          await CS.app("PATCH", "admin/security", { lockdown: !lk }); if (CS.session) CS.session.lockdown = !lk; route(false);
        } else {
          const r = await CS.ask({ title: "Sign everyone out?", html: `<label class="opt"><input type="checkbox" data-adm> the other admins too</label>`, ok: "Sign everyone out", danger: true, value: m => ({ adm: m.querySelector("[data-adm]").checked }) });
          if (!r) return;
          const x = await CS.app("POST", "admin/sessions/revoke", { include_admins: r.adm }); CS.toast(`Signed out on ${x.signed_out} device${x.signed_out === 1 ? "" : "s"}.`, { kind: "good" });
        }
      } catch (x) { fail(x); }
    };
    window.scrollTo(0, 0);

    let before = null, rows = [], last = "";
    const uname = Object.fromEntries(users.map(u => [String(u.id), u.display_name || u.username]));
    const nm = u => u && (u.display_name || u.username) ? u.display_name || u.username : "Someone";
    // what the entry was about, in words: a teammate, a machine, a match, a picklist, a page of the API
    const about = e => {
      const t = e.target || "", m = /^user:(\d+)$/.exec(t), B = e.before || {}, A = e.after || {}, end = t.split("/").pop();
      if (m) return e.user && String(e.user.id) === m[1] ? "" : uname[m[1]] || A.username || B.username || `account ${m[1]}`;
      if (t.startsWith("machine:")) return e.user && e.user.username === t ? "" : mname[t] || A.name || B.machine || B.name || "";
      if (/^(override|processing|machines)\./.test(e.action)) return /^\d{4}[a-z0-9]+_/.test(end) ? shortKey(end) : "";
      if (e.action.startsWith("picklist.")) return t.split("/").slice(1).join("/") === "main" ? "" : t.split("/").slice(1).join("/");
      if (e.action.startsWith("http.")) return t.replace(/^\/app\/v1\//, "").replace(/^events\/[^/]+\//, "");
      return "";
    };
    const what = e => { const a = about(e); return `<b>${esc(nm(e.user))}</b> ${esc(CS.auditText(e))}${a ? `: ${esc(a)}` : ""}`; };
    const ownWrite = e => e.user && e.user.id && e.user.id !== CS.user.id && !/^(auth|http|sessions)\./.test(e.action);
    const row = e => { const d = day(e.at), h = d === last ? "" : `${last ? "</ul>" : ""}<h3 class="al-d">${esc(d)}</h3><ul class="al-l">`, ch = changeTxt(e); last = d;
      return `${h}<li data-id="${e.id}"><div class="al-w">${what(e)}<small>${esc([new Date(e.at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), ch, e.event ? evName[e.event] || e.event : ""].filter(Boolean).join(" · "))}</small></div>
        <div class="al-b">${e.reverted_by ? `<span class="muted">undone</span>` : e.revertible ? `<button type="button" data-undo>Undo</button>` : ""}<button type="button" class="mc-opt" data-more aria-label="Details">${CS.icon("more")}</button></div></li>`; };
    async function load(reset) {
      if (reset) { before = null; rows = []; }
      const q = new URLSearchParams({ limit: "50" }), u = $("fuser").value, f = $("ffam").value, v = $("fvia").value, ev = $("fev").value;
      if (u) q.set("user_id", u); if (f === "changes") q.set("changes", "true"); else if (f) q.set("action", f); if (v) q.set("via", v); if (ev) q.set("event", ev);
      try {
        // "Changes" are what people did: the machines' own steps (a match taken, a result sent) are under Tracking and recording
        let got = [];
        for (let i = 0; i < 6; i++) { if (before) q.set("before_id", before); const r = await CS.app("GET", "audit?" + q); got = got.concat(f === "changes" ? r.entries.filter(e => !e.action.startsWith("processing.")) : r.entries); before = r.next_before_id; if (!before || got.length >= 25) break; }
        if (!here()) return;
        rows = rows.concat(got); last = ""; more.hidden = !before; $("aerr").textContent = "";
        box.innerHTML = rows.length ? rows.map(row).join("") + "</ul>" : `<p class="muted">Nothing here yet.</p>`;
      } catch (e) { if (here()) $("aerr").textContent = e.status ? CS.sentence(e.message) : "The server can't be reached right now. This list is only on the server."; }
    }
    ["fuser", "ffam", "fvia", "fev"].forEach(id => { $(id).onchange = () => load(true); });
    more.onclick = async () => { more.disabled = true; await load(false); more.disabled = false; };
    box.onclick = async ev => {
      const b = ev.target.closest("button"), li = b && b.closest("[data-id]"), e = li && rows.find(x => String(x.id) === li.dataset.id); if (!e) return;
      if (b.dataset.more != null) return details(e);
      const ch = changeTxt(e);
      if (!await CS.ask({ title: "Undo this change?", html: `<p>${what(e)}</p>${ch ? `<p class="muted">${esc(ch)}</p>` : ""}<p>What was there before comes back.</p>`, ok: "Undo it" })) return;
      try { await CS.app("POST", `audit/${e.id}/revert`); CS.toast("Undone.", { kind: "good" }); await load(true); } catch (x) { fail(x); }
    };
    function details(e) {
      const facts = [["When", CS.fmtWhen(e.at, { sec: true, day: true })], ["Account", e.user && e.user.username ? [e.user.username, e.user.role].filter(Boolean).join(", ") : ""], ["Change", changeTxt(e)], ["From", [e.via === "public" ? "the internet" : e.via ? "the team network" : "", e.ip].filter(Boolean).join(", ")], ["Program", e.ua || ""]].filter(x => x[1]);
      const s = CS.sheet({ title: "Details", html: `<p>${what(e)}</p><dl class="al-x">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
        <div class="sh-acts">${ownWrite(e) ? `<button type="button" class="danger" data-all>Undo all their changes since then</button>` : ""}<button type="button" class="primary" data-x>Close</button></div>` });
      const all = s.body.querySelector("[data-all]"); if (all) all.onclick = () => { s.close(); undoAll(e); };
    }
    async function undoAll(e) {
      const name = nm(e.user), user = e.user.username || "";
      try {
        const dry = await CS.app("POST", "audit/revert-user", { user_id: e.user.id, since: e.at, dry_run: true }), n = dry.reverted.length;
        if (!n) { CS.toast(`${name} changed nothing since then that can be undone.`); return; }
        const typed = await CS.ask({ title: `Undo ${n} change${n === 1 ? "" : "s"} by ${esc(name)}?`, ok: "Undo them", danger: true, value: b => b.querySelector("input").value || " ",
          html: `<p>Everything since ${esc(CS.fmtWhen(e.at))}${dry.skipped.length ? `; ${dry.skipped.length} more can't be undone` : ""}. If someone else used this account, turn it off first in <a href="#/admin/users" data-x>Admin, Teammates</a>.</p><label class="csform" style="max-width:none">Type <b>${esc(user)}</b> to go ahead<input class="csin" autocomplete="off" autocapitalize="none" spellcheck="false"></label>` });
        if (!typed) return;
        if (typed.trim().toLowerCase() !== user.toLowerCase()) { CS.toast("Nothing was undone: the username didn't match.", { kind: "bad" }); return; }
        const r = await CS.app("POST", "audit/revert-user", { user_id: e.user.id, since: e.at }), k = r.reverted.length;
        CS.toast(`Undid ${k} change${k === 1 ? "" : "s"}${r.skipped.length ? `; ${r.skipped.length} couldn't be undone` : ""}.`, { kind: "good" }); await load(true);
      } catch (x) { fail(x); }
    }
    await load(true);
  });

  // ---------------------------------------------------------------- Check robots, one competition at a time
  CS.globalRoute("fixes", () => {
    let ev = null; try { ev = localStorage.getItem("cs:lastev"); } catch (e) { }
    location.replace(/^\d{4}[a-z0-9]{1,16}$/.test(ev || "") ? `#/${ev}/fixes` : "#/");
  });
  CS.route("fixes", async ev => {
    const here = CS.here(), strat = CS.can("strategist");
    CS.markActive && CS.markActive("fixes");
    crumbs([["Check robots", `#/${ev}/fixes`]]); $updated.textContent = "";
    // robots the tracker isn't sure about: event.json matches[].id_low (older builds don't have it)
    const evj = await api(`${ev}/event.json`).catch(() => null), ids = ((evj && evj.matches) || []).filter(m => m.id_low != null),       small = m => m.feed_ok != null && m.feed_ok < .5, low = ids.filter(m => m.id_low < IDC.hi).sort((a, b) => small(a) - small(b) || a.id_low - b.id_low);      // (little to look at: last)
    let pend = [], fixed = {}, elsewhere = [], off = null;
    const shown = {}, at = k => CS.app("GET", `events/${encodeURIComponent(k)}/overrides`);
    if (!strat && CS.platform && CS.user) await at(ev).then(o => { pend = o.pending || []; fixed = o.overrides || {}; }, () => { });
    if (strat && CS.platform) try {
      const evs = await CS.app("GET", "events");
      const [o, others] = await Promise.all([at(ev), Promise.all(evs.filter(e => e.key !== ev).map(e => at(e.key).then(x => ({ e, n: (x.pending || []).length })).catch(() => ({ e, n: 0 }))))]);
      pend = o.pending || []; fixed = o.overrides || {}; elsewhere = others.filter(x => x.n); setPending(ev, pend.length);
      // corrections name robots by track idx: say the number the match page shows for it (its m/<match>.json), else "#idx"
      await Promise.all([...new Set(pend.map(p => p.match))].map(m => api(`${ev}/m/${m}.json`).then(d => { shown[m] = Object.fromEntries((d.tracks || []).map((t, i) => [String(t.idx != null ? t.idx : i), t.team ? num(t.team) : null])); }).catch(() => { })));
    } catch (e) { off = e.status ? CS.sentence(e.message) : "The corrections waiting for you are on the server, and it can't be reached right now."; }
    if (!here()) return;
    const side = (d, m) => ["red", "blue"].flatMap(a => Object.entries((d && d[a]) || {}).map(([i, t]) => { const l = (shown[m] || {})[i]; return `${a} ${l ? `robot shown as ${esc(l)}` : `robot #${esc(i)}`} is <b>${esc(String(t).replace(/^frc/, ""))}</b>`; })).join(", ") || "no robot named";
    const mlink = (k, t) => `<a href="#/${esc(ev)}/m/${esc(k)}">${t}</a>`;
    const paused = CS.processing && CS.processing.paused;
    // what became of it: a scout who sent a correction doesn't send it again
    const sent = m => { const p = pend.filter(x => x.match === m.key); return p.some(x => x.by && x.by.id === CS.user.id) ? "You sent a correction: it waits for a strategist." : p.length ? "A correction was sent: it waits for a strategist."
      : fixed[m.key] ? `Corrected: this page follows ${paused ? "when processing is on again" : "within a few minutes"}.` : small(m) ? `Little to look at: the field camera was on screen for ${Math.round(m.feed_ok * 100)}% of the match.` : ""; };
    const item = m => `<li data-m="${esc(m.key)}"><div><b>${esc(m.short || shortKey(m.key))}</b> <span>one robot, ${Math.round(m.id_low * 100)}% sure</span>${sent(m) ? `<small>${esc(sent(m))}</small>` : ""}</div><a class="cmp-btn" href="#/${esc(ev)}/m/${esc(m.key)}">Check</a></li>`;
    $app.innerHTML = `<div class="al"><h1>Check robots</h1>
      ${strat ? `<section class="card"><h2>Corrections to approve</h2>${off ? `<p class="cserr">${esc(off)}</p>` : pend.length ? `<p class="muted small">Look at the match, then decide. An approved one counts ${paused ? "when processing is on again" : "within a few minutes"}.</p><ul class="fxq">${pend.map(p => `<li data-id="${esc(p.id)}"><div>${mlink(p.match, esc(shortKey(p.match)))}: ${side(p.data, p.match)}
          <small>${esc(p.by ? p.by.display_name : "Someone")}, ${esc(CS.fmtWhen(p.at))}${p.stale ? " · corrected by someone else since then" : ""}</small></div><button type="button" class="primary" data-act="approve">Approve</button><button type="button" data-act="reject">Reject</button></li>`).join("")}</ul>` : `<p class="muted">None waiting.</p>`}
        ${elsewhere.length ? `<p class="small">Also waiting: ${elsewhere.map(x => `<a href="#/${esc(x.e.key)}/fixes">${esc(x.e.name || x.e.key)}</a> (${x.n})`).join(", ")}</p>` : ""}</section>` : ""}
      <section class="card"><h2>Robots the tracker isn't sure about</h2>${low.length ? `<p class="muted small">Open a match, look at the bumpers, and tap “Wrong team?” if a number is wrong.</p>
        <ul class="fxq" data-low></ul><button type="button" data-more hidden style="margin-top:var(--sp-3)"></button>`
        : `<p class="muted">${ids.length ? `None: every robot in the ${ids.length} tracked matches was read clearly.` : "No match is tracked yet."}</p>`}</section></div>`;
    // the matches in steps, each with the robots by name: those are in the match's own file
    const ul = $app.querySelector("[data-low]"), more = $app.querySelector("[data-more]"); let n = 0;
    const next = () => {
      const l = low.slice(n, n += 8); ul.insertAdjacentHTML("beforeend", l.map(item).join("")); more.hidden = n >= low.length; more.textContent = `Show ${low.length - n} more`;
      l.forEach(m => api(`${ev}/m/${m.key}.json`).then(d => { const r = (d.tracks || []).filter(t => tconf(t) != null && tconf(t) < IDC.hi).sort((a, b) => tconf(a) - tconf(b)), s = ul.querySelector(`[data-m="${m.key}"] span`);
        if (r.length && s) s.textContent = r.map(t => `${t.alliance} ${t.team ? num(t.team) : "robot without a number"} (${Math.round(tconf(t) * 100)}% sure)`).join(", "); }, () => { }));
    };
    if (ul) { next(); more.onclick = next; }
    $app.querySelector(".al").onclick = async e => {
      const b = e.target.closest("[data-act]"), li = b && b.closest("[data-id]"); if (!li) return;
      b.disabled = true;
      try { await CS.app("POST", `events/${encodeURIComponent(ev)}/override-requests/${li.dataset.id}/${b.dataset.act}`); CS.toast(b.dataset.act === "approve" ? "Approved." : "Rejected.", { kind: "good" }); route(false); }
      catch (x) { b.disabled = false; CS.toast(x.status ? CS.sentence(x.message) : "The server can't be reached, so nothing changed.", { kind: "bad" }); }
    };
  });
})();
