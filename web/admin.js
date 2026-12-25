"use strict";
// admin.js: #/admin -- Status (is the server well, updates), Teammates (invitations, roles, sign-in rules), Competitions,
// Settings (team, TBA key, processing, addresses, the server's own settings). Admins only; loaded when it is opened.
// Also CS.machineLog(el, role): the live log behind a machine's card (#/machines/log/<role>, machines.js).
(function () {
  CS.nav({ key: "admin", href: () => "#/admin", roles: ["admin"] });

  const when = ts => ts ? CS.fmtWhen(ts) : "never";
  const TABS = [["status", "Status"], ["users", "Teammates"], ["events", "Competitions"], ["settings", "Settings"]];
  // addresses the app had before (links in chats, the installer, notices): where their part is now
  const MOVED = { updates: ["status", "#upd"], server: ["settings", "#srvbox"] };
  const css = document.createElement("style");
  css.textContent = `
  .admtabs { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; margin-top: 0; } .admtabs::-webkit-scrollbar { display: none; }
  @media (max-width: 560px) { .admtabs { justify-content: space-between; gap: 0; } .admtabs .tab { padding-left: 4px; padding-right: 4px; } }
  .adm { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-4); max-width: 820px; } .adm h2 { margin-top: 0; } .adm .csok:empty, .adm .cserr:empty { display: none; }
  .adm-note { margin: 0 0 var(--sp-3); font-size: var(--fs-foot); color: var(--ink-2); line-height: 1.5; max-width: 72ch; } .adm-note b { color: var(--ink); } .adm-note:last-child { margin-bottom: 0; }
  .adm-cmd { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px var(--sp-4); margin: 0; font-size: var(--fs-foot); align-items: baseline; } .adm-cmd dd { margin: 0; color: var(--ink-2); } .adm-cmd + .adm-note { margin-top: var(--sp-3); }
  @media (max-width: 560px) { .adm-cmd { grid-template-columns: 1fr; gap: 0; } .adm-cmd dd { margin: 0 0 var(--sp-2); } }
  .evacts .cmp-btn { min-height: 36px; }
  /* one switch per line: what it does in words, saved the moment it is tapped */
  .tg { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px var(--sp-4); align-items: center; padding: var(--sp-3) 0; border-top: 1px solid var(--line); cursor: pointer; } .tg:first-of-type { border-top: 0; padding-top: 0; }
  .tg b { font-weight: 600; } .tg small { grid-column: 1; color: var(--ink-2); font-size: var(--fs-foot); line-height: 1.45; }
  .tg input { grid-column: 2; grid-row: 1 / span 2; appearance: none; -webkit-appearance: none; width: 46px; height: 28px; margin: 0; border-radius: 14px; background: var(--ink-3); position: relative; cursor: pointer; transition: background-color .15s var(--ease); }
  .tg input::after { content: ""; position: absolute; top: 3px; left: 3px; width: 22px; height: 22px; border-radius: 50%; background: var(--surface); transition: transform .15s var(--ease); } .tg input:checked { background: var(--accent-fill); } .tg input:checked::after { transform: translateX(18px); background: var(--on-accent); }
  .tg input:disabled { opacity: .5; cursor: default; } .tg input:focus-visible { outline: 2px solid var(--focus, var(--accent)); outline-offset: 2px; border-radius: 14px; }
  .addrs { list-style: none; margin: 0 0 var(--sp-3); padding: 0; display: grid; gap: 6px; } .addrs li { display: flex; flex-wrap: wrap; gap: 4px var(--sp-2); align-items: center; } .addrs .code { overflow-wrap: anywhere; }
  .envgrp { border: 0; padding: 0; margin: 0 0 var(--sp-4); display: grid; gap: var(--sp-2); }
  .envgrp legend { font-weight: 600; color: var(--ink); margin-bottom: 4px; }
  .svcl { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; font-size: var(--fs-foot); }
  .svcl li { display: flex; gap: 8px; align-items: flex-start; } .svcl li > span:last-child { min-width: 0; }
  .svcl .dot { width: 9px; height: 9px; border-radius: 50%; margin-top: 5px; flex: none; background: var(--good); } .svcl .bad .dot { background: var(--bad); }
  .envrow { display: grid; grid-template-columns: minmax(0, 1fr) minmax(9rem, 14rem); gap: 4px 12px; align-items: center; }
  .envrow .k { font-family: var(--mono); font-size: var(--fs-foot); color: var(--ink-3); }
  .envrow.dirty { background: var(--caution-tint); border-radius: var(--r-s); margin: 0 -6px; padding: 2px 6px; }
  .envrow input, .envrow select { width: 100%; }
  @media (max-width: 560px) { .envrow { grid-template-columns: 1fr; } }
  /* teammates */
  .tm-h { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2) var(--sp-3); margin-bottom: var(--sp-3); } .tm-h h2 { margin: 0; flex: 1 1 auto; }
  .tm-g { margin: var(--sp-4) 0 0; font-size: var(--fs-foot); font-weight: 600; color: var(--ink-2); }
  .tm { list-style: none; margin: 0; padding: 0; } .tm li { display: grid; grid-template-columns: 36px minmax(0, 1fr) auto; gap: var(--sp-3); align-items: center; padding: var(--sp-2) 0; border-bottom: 1px solid var(--line); min-height: 56px; } .tm li:last-child { border-bottom: 0; }
  .tm-a { width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: var(--fs-body); color: var(--ink); background: var(--surface-3); } .tm-a.strategist { background: var(--accent-tint); } .tm-a.admin { background: var(--accent-fill); color: var(--on-accent); } .tm-a.off { opacity: .5; }
  .tm-n { min-width: 0; } .tm-n b { font-weight: 600; overflow-wrap: anywhere; } .tm-n span { display: block; font-size: var(--fs-foot); color: var(--ink-2); overflow-wrap: anywhere; } .tm-n .bad { color: var(--bad); }
  .tm-b { display: flex; gap: var(--sp-1); align-items: center; } .tm-b button { min-height: 36px; white-space: nowrap; } .tm-b .mc-opt { margin: 0; }
  .tm-o { display: grid; gap: var(--sp-4); } .tm-o .actrow { border-top: 1px solid var(--line); padding-top: var(--sp-4); } .tm-o p { margin: 0; } .tm-o .csform { max-width: none; } .tm-o .cserr:empty { display: none; }
  .iv { display: grid; gap: var(--sp-4); } .iv > :empty { display: none; } .iv .fold > summary { min-height: 44px; } .iv .fold { border-top: 1px solid var(--line); padding-top: var(--sp-1); } .iv .ad-foot { margin: 0; }
  .iv-ok { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-3) var(--sp-4); border-radius: var(--r-m); background: color-mix(in srgb, var(--good) 14%, transparent); font-weight: 600; } .iv-ok svg { width: 20px; height: 20px; color: var(--good); }
  .iv-up { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px var(--sp-4); margin: 0; font-size: var(--fs-body); align-items: center; } .iv-up dt { color: var(--ink-2); } .iv-up dd { margin: 0; display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; }
  .iv-all { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: var(--sp-3); } .iv-c { border: 1px dashed var(--line-strong); border-radius: var(--r-m); padding: var(--sp-3); text-align: center; break-inside: avoid; } .iv-c h3 { margin: 0 0 6px; font-size: var(--fs-callout); overflow-wrap: anywhere; } .iv-c .q { background: #fff; line-height: 0; width: 150px; margin: 0 auto; } .iv-c .q svg { width: 100%; height: auto; } .iv-c p { margin: 6px 0 0; font-size: var(--fs-cap); color: var(--ink-2); line-height: 1.4; } .iv-c p b { color: var(--ink); }
  /* the log */
  .wl-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; } .wl-top h2 { margin: 0; }
  .wdot { width: 11px; height: 11px; border-radius: 50%; background: var(--ink-3); flex: none; } .wdot.live { background: var(--good); } .wdot.quiet { background: var(--caution); } .wdot.stopped { background: var(--bad); }
  .wstate { font-size: var(--fs-foot); font-weight: 600; color: var(--ink-2); } .wdo { margin: var(--sp-2) 0 2px; overflow-wrap: anywhere; } .wdo b { color: var(--ink); }
  .wmeta { font-size: var(--fs-foot); color: var(--ink-2); overflow-wrap: anywhere; } .wmeta .caution { color: var(--caution); font-weight: 600; } .wmeta .bad { color: var(--bad); font-weight: 600; }
  .wtools { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center; margin: var(--sp-3) 0 var(--sp-2); } .wtools input { flex: 1 1 140px; min-width: 0; } .wtools button { white-space: nowrap; }
  .wpane { font-family: var(--mono); font-size: 12.5px; line-height: 1.45; background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--r-s); padding: var(--sp-2); height: min(60vh, 520px); min-height: 160px; overflow: auto; overscroll-behavior: contain; color: var(--ink); }
  .wl { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; } .wl .lt { color: var(--ink-3); } .wl.warn { color: var(--caution); } .wl.bad { color: var(--bad); } .wempty { color: var(--ink-2); font-family: var(--font); font-size: var(--fs-foot); }
  @media (pointer: coarse) { .evacts .cmp-btn, .evacts button, .tm-b button, .wtools button { min-height: 44px; } }`;
  document.head.appendChild(css);

  CS.globalRoute("admin", async tab => {
    if (tab === "jobs") { location.replace("#/machines"); return; }
    if (tab === "worker") { location.replace("#/machines/log/worker"); return; }
    const here = CS.here(), [t, spot] = MOVED[tab] || [TABS.some(x => x[0] === tab) ? tab : "status"];
    crumbs([["Admin", "#/admin"], [TABS.find(x => x[0] === t)[1]]]); $updated.textContent = "";
    if (!CS.platform) { $app.innerHTML = `<div class="empty">This site runs without the Cyber-Scout server, so there is nothing to look after.</div>`; return; }
    if (!CS.can("admin")) { $app.innerHTML = `<div class="empty"><b>Admins only</b>Ask an admin of your team if something here has to change.</div>`; return; }
    $app.innerHTML = `<h1 class="vh">Admin</h1><div class="tabs admtabs" role="navigation" aria-label="Admin sections">${TABS.map(([k, x]) =>
      `<a class="tab ${k === t ? "on" : ""}" href="#/admin/${k}"${k === t ? ' aria-current="page"' : ""}>${x}</a>`).join("")}</div><div id="adm" class="adm"></div>`;
    const el = document.getElementById("adm"), on = $app.querySelector(".admtabs .tab.on"), row = on.parentElement;
    if (row.scrollWidth > row.clientWidth) row.scrollLeft = on.offsetLeft - row.offsetLeft - 16;
    await ({ status, users, events, settings })[t](el);
    const s = here() && spot && el.querySelector(spot);
    if (s) { if (s.tagName === "DETAILS") s.open = true; setTimeout(() => s.scrollIntoView({ block: "start" }), 60); }      // after the router's own scroll to the top
  });

  /** save something small at once: toast on failure, true when it worked */
  async function save(run, ok) {
    try { await run(); if (ok) CS.toast(ok, { kind: "good" }); return true; }
    catch (e) { CS.toast(e.status ? CS.sentence(e.message) : "The server can't be reached, so nothing changed.", { kind: "bad" }); return false; }
  }

  /** "… is being recorded right now" for the question before a restart: the recording has a gap then ("" = no, or nobody can say) */
  const recording = async (b, gap) => {
    if (b) b.disabled = true;                                                        // (no second question while this one is asked)
    const r = await CS.app("GET", "machines", undefined, { timeout: 5000 }).catch(() => null), m = ((r && r.machines) || []).find(x => x.kind === "recorder" && x.state === "working");
    if (b) b.disabled = false;
    return m ? `${String(m.line || "").replace(/^Recording /, "") || "A livestream"} is being recorded right now: ${gap}.\n\n` : "";
  };

  // ---------------------------------------------------------------- status
  const CMDS = [["cyber-scout status", "is it well: address, tracking, disks, the last backup"], ["cyber-scout doctor", "more checks, each with how to fix it"], ["cyber-scout backup", "accounts, notes, picklists, settings and results in one file (no video)"],
    ["cyber-scout update", "get the newest version"], ["cyber-scout restart", "restart everything"], ["cyber-scout logs worker", "follow the log"], ["cyber-scout clients", "the program laptops download from this server"], ["cyber-scout password NAME", "a new password for somebody who can't sign in"]];
  const noUpdater = (what, native) => native ? `<p class="adm-note"><b>This server runs without Docker</b>, so ${what}.</p>` : `<p class="adm-note"><b>The updater isn't installed on this server</b> (or isn't running), so ${what}.</p>
    <p class="adm-note">To do it from here instead, install it once: in the Cyber-Scout folder on the server, run ${CS.cmd("sudo ./app/deploy/updater/install-updater.sh")}. The account it runs as has to be in the <span class="code">docker</span> group, which is as good as full control of that server, so only do this on a server you trust the app with.</p>`;
  async function status(el) {
    el.innerHTML = `<div data-p="health"></div>
      <p class="adm-note"><a href="#/machines/log/worker">See the server's log</a>: what its tracker and recorder are doing, line by line.</p>
      <div data-p="upd"></div>
      <details class="fold card"><summary><b>On the server itself</b><span class="fold-s">commands for backup, update and repair</span></summary><p class="adm-note">Type these in a terminal on the server (over ssh is fine).</p>
        <dl class="adm-cmd">${CMDS.map(([c, t]) => `<dt>${CS.cmd(c)}</dt><dd>${t}</dd>`).join("")}</dl>${CS.noCmd("p", "adm-note")}</details>
      <p class="adm-note"><a href="#/setup">Setup steps</a>: the first-day pages again (Blue Alliance key, team, competition, what is left). Nothing is lost by opening them.</p>`;
    const q = n => el.querySelector(`[data-p=${n}]`);
    CS.healthList(q("health"));                            // (paused: its first line has the button)
    await updates(q("upd"));
  }

  // ---------------------------------------------------------------- teammates
  const MIN_ADMIN = 10, MIN_MEMBER = 4;   // server: PASSWORD_MIN / MEMBER_PASSWORD_MIN
  const POLICY = [["never", "No: every account needs a password"], ["lan", "Yes, on the team network only"], ["everywhere", "Yes, from anywhere (testing only): anyone who knows such a username can sign in"]];
  const nameOf = u => u.display_name || u.username;
  const until = ts => new Date(ts * 1000).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }).replace(/ /g, "\u00a0");
  const linkLive = u => u.connect_key_expires && u.connect_key_expires * 1000 > Date.now() ? u.connect_key_expires : null;
  // an account's key works once; an admin's for a day, everyone else's for a week
  const keyHours = u => u.role === "admin" ? 24 : 168;
  const roleOpts = r => CS.ROLES.map(x => `<option value="${x}"${x === r ? " selected" : ""}>${x[0].toUpperCase() + x.slice(1)}</option>`).join("");
  const plain = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  /** "Sam O'Brien" -> "sam.obrien": a username the server takes */
  const userFrom = name => { const s = plain(name).toLowerCase().replace(/['\u2019]/g, "").replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "").slice(0, 28).replace(/\.+$/, ""); return s.length > 1 ? s : s ? s + "1" : ""; };
  CS.usernameFor = userFrom;
  /** what phones and spreadsheets make of a name -> what the server takes: curly quotes, long dashes, "Lee, Sam" */
  const tidy = n => n.replace(/[\u2018\u2019]/g, "'").replace(/[\u2010-\u2015]/g, "-").replace(/^([^,]+),([^,]+)$/, "$2 $1").replace(/\s+/g, " ").trim();
  /** an account with a password nobody has to know yet: the link signs in without it. A taken username gets a number */
  async function newAccount(name, username, role, own) {
    name = tidy(name);
    const password = CS.genPassword(), base = username || userFrom(name) || "teammate";
    for (let i = 1; ; i++) {
      try { return Object.assign(await CS.app("POST", "users", { username: i === 1 ? base : `${base}${i}`, display_name: name, role, password }), { password }); }
      catch (e) {
        if (e.status === 409 && /username/.test(e.message) && !own && i < 20) continue;
        e.field = /^display name/.test(e.message) ? "name" : /username/.test(e.message) ? "username" : undefined; if (e.field === "name") e.message = e.message.replace("display name", "names can have"); throw e;
      }
    }
  }

  async function users(el) {
    const [list, sec] = await Promise.all([CS.app("GET", "users"), CS.app("GET", "admin/security").catch(() => null)]);
    if (!el.isConnected) return;
    const me = CS.user.id, pol = sec ? sec.passwordless_login : null, nopw = pol === "everywhere" || pol === "lan";
    const sorted = list.slice().sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    const groups = [["Not signed in yet", sorted.filter(u => !u.disabled && !u.last_login)], ["On the team", sorted.filter(u => !u.disabled && u.last_login)], ["Turned off", sorted.filter(u => u.disabled)]].filter(g => g[1].length);
    const row = u => { const k = linkLive(u), cant = u.has_password === false && !nopw && !k;
      return `<li data-id="${u.id}"><span class="tm-a ${esc(u.role)}${u.disabled ? " off" : ""}" aria-hidden="true">${esc([...plain(nameOf(u))][0] || "?").toUpperCase()}</span>
        <div class="tm-n"><b>${esc(nameOf(u))}</b>${u.id === me ? " (you)" : ""}<span>${esc(u.role[0].toUpperCase() + u.role.slice(1))} · ${esc(u.username)}${u.last_login ? ` · last here ${esc(CS.fmtWhen(u.last_login))}` : ""}</span>
          ${k && !u.last_login ? `<span>Link open until ${esc(until(k))}</span>` : cant && !u.disabled ? `<span class="bad">Can't sign in: no password and no link</span>` : ""}${u.first_password_at ? `<span>Set their own password ${esc(CS.fmtWhen(u.first_password_at))}</span>` : ""}</div>
        <div class="tm-b">${!u.last_login && !u.disabled ? `<button type="button" data-t="invite">${k ? "New link" : "Invite"}</button>` : ""}<button type="button" class="mc-opt" data-t="options" aria-label="Options of ${esc(nameOf(u))}" title="Options">${CS.icon("more")}</button></div></li>`; };
    el.innerHTML = `<section class="card"><div class="tm-h"><h2>Teammates ${CS.help(CS.ROLES.map(r => `<span class="hl"><b>${r[0].toUpperCase() + r.slice(1)}</b>: ${esc(CS.ROLE_TIP[r])}</span>`).join(""), "What each role can do")}</h2>
        <div class="actrow"><button type="button" class="primary" data-t="new">${CS.icon("plus")}Invite someone</button><button type="button" data-t="several">Invite several</button></div></div>
        ${groups.map(([t, us]) => `${groups.length > 1 ? `<h3 class="tm-g">${t}</h3>` : ""}<ul class="tm">${us.map(row).join("")}</ul>`).join("")}</section>
      ${sec ? `<details class="fold card" id="rules"><summary><b>Sign-in rules</b><span class="fold-s">${nopw ? "accounts without a password can sign in" : "every account needs a password"}</span></summary>
        <form class="csform" style="max-width:none"><label>Can someone sign in with just a username?<select name="passwordless_login">${POLICY.filter(([k]) => k !== "lan" || pol === "lan").map(([k, t]) => `<option value="${k}"${k === pol ? " selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
          <label>When a scout corrects which robot is which team<select name="scout_overrides"><option value="review"${sec.scout_overrides === "review" ? " selected" : ""}>a strategist approves it first (Check robots)</option><option value="direct"${sec.scout_overrides === "direct" ? " selected" : ""}>it counts right away</option></select></label>
          <button type="submit" class="primary">Save</button><div class="cserr" aria-live="polite"></div></form>
        <p class="adm-note" style="margin-top:var(--sp-3)">Someone lost a phone, or something looks wrong? <a href="#/activity">Activity</a> can sign everyone out and make the site read-only.</p></details>` : ""}`;
    const again = () => el.isConnected && users(el);
    const rules = el.querySelector("#rules");
    if (rules) CS.form(rules, async d => { await CS.app("PATCH", "admin/security", d); CS.toast("Saved.", { kind: "good" }); again(); });
    el.querySelector("section").onclick = e => {
      const b = e.target.closest("[data-t]"); if (!b) return;
      const li = b.closest("[data-id]"), u = li && list.find(x => x.id === +li.dataset.id);
      ({ new: () => inviteNew(again), several: () => inviteSeveral(list, again), invite: () => inviteSheet(u, again), options: () => userSheet(u, nopw, again) })[b.dataset.t]();
    };
  }

  /** one account: role, new device, password, off, delete */
  function userSheet(u, nopw, after) {
    const mine = u.id === CS.user.id, name = esc(nameOf(u)), k = linkLive(u);
    const s = CS.sheet({ title: name, html: `<div class="tm-o"><p class="muted">Signs in as <b>${esc(u.username)}</b>. ${u.last_login ? `Last here ${esc(CS.fmtWhen(u.last_login))}${u.active_sessions ? `, signed in on ${u.active_sessions} device${u.active_sessions > 1 ? "s" : ""}` : ""}.` : "Hasn't signed in yet."}</p>
      <form class="csform" data-f="who"><label>Name<input name="display_name" maxlength="64" value="${esc(u.display_name)}" autocomplete="off"></label>
        <label>Role<select name="role"${mine ? " disabled" : ""}>${roleOpts(u.role)}</select><span class="hint" data-tip>${esc(mine ? "You can't change your own role." : CS.ROLE_TIP[u.role])}</span></label>
        <button type="submit">Save</button><div class="cserr" role="alert"></div></form>
      ${mine ? "" : `<div data-pw hidden><form class="csform"><label>New password <span class="hint">${u.role === "admin" ? `${MIN_ADMIN} or more characters` : nopw ? `${MIN_MEMBER} or more characters, or empty for none` : `${MIN_MEMBER} or more characters`}. It signs them out everywhere.</span><input name="password" autocomplete="off" spellcheck="false"></label><button type="submit" class="primary">Set password</button><div class="cserr" role="alert"></div></form></div>`}
      <div class="actrow">${u.disabled ? "" : `<button type="button" class="primary" data-o="link">Link for a new device</button>`}${mine ? `<a class="cmp-btn" href="#/account" data-x>Change my password</a>` : `<button type="button" data-o="pw">New password</button><button type="button" data-o="toggle">${u.disabled ? "Turn on again" : "Turn off"}</button><button type="button" class="danger" data-o="delete">Delete</button>`}</div>
      ${k ? `<p class="small muted">An unused link is open until ${esc(until(k))}. <button type="button" class="linkish" data-o="revoke">Cancel it</button></p>` : ""}</div>` });
    const b = s.body, who = b.querySelector("[data-f=who]"), role = who.role, done = t => { s.close(); CS.toast(t, { kind: "good" }); after(); };
    role.onchange = () => { b.querySelector("[data-tip]").textContent = CS.ROLE_TIP[role.value] || ""; };
    CS.form(who.parentElement, async d => {
      const ch = { display_name: d.display_name.trim() }; if (!mine && role.value !== u.role) ch.role = role.value;
      try { await CS.app("PATCH", "users/" + u.id, ch); } catch (e) { if (e.status === 409 && /password/i.test(e.message)) e.message = `An admin needs a password of ${MIN_ADMIN} or more characters. Set one with New password first.`; throw e; }
      done("Saved.");
    });
    const box = b.querySelector("[data-pw]");
    if (box) CS.form(box, async d => { await CS.app("PATCH", "users/" + u.id, { password: d.password }); s.close(); after();
      if (!d.password) { CS.toast(`${nameOf(u)} signs in with just the username now.`, { kind: "good" }); return; }
      const r = CS.sheet({ title: `New password for ${name}`, html: `${upHtml(u.username, d.password)}<p class="small muted">Shown only now. Hand it over in person.</p><div class="sh-acts"><button type="button" class="primary" data-x>Done</button></div>` }); upWire(r.body); });
    b.onclick = async e => {
      const o = (e.target.closest("[data-o]") || {}).dataset; if (!o) return;
      if (o.o === "link") { s.close(); inviteSheet(u, after); }
      else if (o.o === "pw") { box.hidden = false; const i = box.querySelector("input"); if (!i.value) { i.type = "text"; i.value = CS.genPassword(); } i.focus(); i.select(); }
      else if (o.o === "revoke") { if (await save(() => CS.app("DELETE", `users/${u.id}/connect-key`))) done("The link is cancelled."); }
      else if (o.o === "toggle") {
        s.close();
        if (!u.disabled && !await CS.ask({ title: `Turn off ${name}'s account?`, html: `<p>They are signed out and can't sign in until you turn it on again. Their notes stay.</p>`, ok: "Turn off", danger: true })) return;
        if (await save(() => CS.app("PATCH", "users/" + u.id, { disabled: !u.disabled }))) done(`${nameOf(u)}'s account is ${u.disabled ? "on again" : "off"}.`);
      } else if (o.o === "delete") {
        s.close();
        if (!await CS.ask({ title: `Delete ${name}'s account?`, html: `<p>Their notes and picks stay. To only keep them out for a while, turn the account off instead.</p>`, ok: "Delete", danger: true })) return;
        if (await save(() => CS.app("DELETE", "users/" + u.id))) done(`${nameOf(u)}'s account is deleted.`);
      }
    };
  }

  const upHtml = (user, pw) => `<dl class="iv-up"><dt>Username</dt><dd><span class="code">${esc(user)}</span></dd><dt>Password</dt><dd><span class="code">${esc(pw)}</span><button type="button" data-up="${esc(`${user} / ${pw}`)}">Copy both</button></dd></dl>`;
  const upWire = b => b.querySelectorAll("[data-up]").forEach(x => { x.onclick = () => CS.copy(x.dataset.up, x); });

  function inviteNew(after) {
    const s = CS.sheet({ title: "Invite someone", html: `<form class="csform" style="max-width:none"><label>Name<input name="name" required maxlength="64" autocomplete="off" placeholder="Sam Lee"></label>
        <label>Username <span class="hint">for signing in later</span><input name="username" required minlength="2" maxlength="32" pattern="${CS.USER_PATTERN}" title="2 to 32 letters, digits, '.', '_' or '-', starting with a letter or digit" autocapitalize="none" spellcheck="false" autocomplete="off"></label>
        <label>Role<select name="role">${roleOpts("scout")}</select><span class="hint" data-tip>${esc(CS.ROLE_TIP.scout)}</span></label>
        <button type="submit" class="primary">Make the invitation</button><div class="cserr" aria-live="polite"></div></form>` });
    const f = s.body.querySelector("form"), n = f.elements.name, un = f.elements.username; let own = false;
    n.oninput = () => { if (!own) un.value = userFrom(n.value); }; un.oninput = () => { own = !!un.value; };
    f.role.onchange = () => { f.querySelector("[data-tip]").textContent = CS.ROLE_TIP[f.role.value] || ""; };
    CS.form(s.body, async d => { const u = await newAccount(d.name.trim(), d.username.trim(), d.role, own); s.close(); inviteSheet(u, after, u.password); }, { busy: "One moment…" });
    n.focus();
  }

  /** the invitation itself: one code / link that signs in, the laptop line, and it says when they are in */
  async function inviteSheet(u, after, password) {
    const name = esc(nameOf(u)), adm = u.role === "admin", t0 = u.last_login || 0, n0 = u.active_sessions || 0;
    let t = 0;
    const s = CS.sheet({ title: `${u.last_login ? "A new device for" : "Invitation for"} ${name}`, cls: "adddev", onClose: () => { clearTimeout(t); after(); }, html: `<div class="iv"></div>` }), b = s.body.firstElementChild;
    // an admin's link opens everything: made only when someone means it
    if (adm && !password) { b.innerHTML = `<p class="ad-warn">${CS.icon("warn")}<span><b>This link signs in as an admin</b>: accounts, settings, the server. Hand it over in person. It works for one day.</span></p><div class="sh-acts"><button type="button" data-x>Cancel</button><button type="button" class="primary" data-go>Make the link</button></div>`;
      b.querySelector("[data-go]").onclick = make; return; }
    await make();
    async function make() {
      b.innerHTML = `<p class="muted" role="status">Making the link…</p>`;
      let k, url, ad, note;
      try { k = await CS.app("POST", `users/${u.id}/connect-key`, { hours: keyHours(u) }); [url, ad] = await Promise.all([CS.inviteUrl(k.key), CS.addresses()]); note = await CS.linkNote(url); }
      catch (e) { if (b.isConnected) b.innerHTML = `<p role="alert">${esc(e.status ? CS.sentence(e.message) : "The server can't be reached right now. Try again when you're connected.")}</p>`; return; }
      if (!b.isConnected) return;
      const dl = ad && ad.downloads && ad.downloads.url, lines = dl ? CS.installLines(dl, k.key, { server: url.split("/#")[0] }) : null;
      b.innerHTML = `<div data-in></div>${note}${adm ? `<p class="ad-warn">${CS.icon("warn")}<span><b>This link signs in as an admin.</b> Hand it over in person.</span></p>` : ""}
        <div class="ad-qr"><div class="ad-code"></div><div><h3>Phone or tablet</h3><p>Point its camera at this code. It opens Cyber-Scout signed in as ${name}, no password.</p>
          <div class="ad-b"><button type="button"${adm ? "" : ' class="primary"'} data-share>${matchMedia("(pointer: coarse)").matches ? "Send the link" : "Copy link"}</button></div></div></div>
        <details class="fold"><summary><b>Laptop</b><span class="fold-s">installs the program, works without Wi-Fi too</span></summary>${lines ? `<div data-lines></div>` : `<p>Open the link in its browser. To offer the laptop program too, run ${CS.cmd("cyber-scout clients")} on the server.</p>`}</details>
        ${password ? `<details class="fold"><summary><b>Username and password</b><span class="fold-s">for signing in again later</span></summary>${upHtml(u.username, password)}<p class="small muted" style="margin-top:var(--sp-2)">Shown only now. You can set a new one any time.</p></details>` : ""}
        <p class="ad-foot">Works once, for one device, until ${esc(until(k.expires_at))}. Whoever opens it is ${name}, so send it to ${name} only, not to a group chat.</p>
        <div class="sh-acts">${password ? `<button type="button" data-more>Invite someone else</button>` : `<button type="button" data-new>Another link</button>`}<button type="button" class="primary" data-x>Done</button></div>`;
      b.querySelector(".ad-code").appendChild(CS.qr(url, { size: 184, label: `QR code: signs in as ${nameOf(u)}` }));
      b.querySelector("[data-share]").onclick = e => matchMedia("(pointer: coarse)").matches ? CS.share({ title: "Your Cyber-Scout invitation", text: `${nameOf(u)}, this opens Cyber-Scout and signs you in:`, hash: `connect?k=${encodeURIComponent(k.key)}` }, e.currentTarget) : CS.copy(url, e.currentTarget);
      if (lines) CS.installPick(b.querySelector("[data-lines]"), lines);
      upWire(b);
      const nw = b.querySelector("[data-new]"), mo = b.querySelector("[data-more]");
      if (nw) nw.onclick = make; if (mo) mo.onclick = () => { s.close(); inviteNew(after); };
      watch();
    }
    // the sheet notices when the link is used
    async function watch() {
      clearTimeout(t); t = setTimeout(async () => {
        const x = document.hidden ? null : ((await CS.app("GET", "users").catch(() => null)) || []).find(y => y.id === u.id);
        if (!b.isConnected) return;
        if (x && ((x.last_login || 0) > t0 || x.active_sessions > n0)) { const i = b.querySelector("[data-in]"); i.innerHTML = `<p class="iv-ok" role="status">${CS.icon("check")}${name} is signed in</p>`; i.scrollIntoView({ block: "nearest" }); return; }
        watch();
      }, 4000);
    }
  }

  /** a whole class at once: one name per line -> a sheet of codes to print and cut */
  function inviteSeveral(have, after) {
    const s = CS.sheet({ title: "Invite several", wide: true, onClose: () => after(), html: `<form class="csform" style="max-width:none"><label>Names <span class="hint">one per line</span><textarea class="csin" name="names" rows="8" required placeholder="Sam Lee&#10;Robin Diaz" style="font:inherit"></textarea></label>
        <label>Role for all of them<select name="role">${roleOpts("scout").replace(/<option value="admin".*?<\/option>/, "")}</select><span class="hint" data-tip>${esc(CS.ROLE_TIP.scout)}</span></label>
        <button type="submit" class="primary">Make the invitations</button><div class="cserr" aria-live="polite"></div></form>` }), b = s.body;
    const f = b.querySelector("form"); f.role.onchange = () => { f.querySelector("[data-tip]").textContent = CS.ROLE_TIP[f.role.value] || ""; };
    CS.form(b, async d => {
      const names = [...new Set(d.names.split(/[\n;]+/).map(tidy).filter(Boolean))], known = new Set(have.map(u => nameOf(u).toLowerCase()));
      if (!names.length) throw CS.fieldErr("names", "Write at least one name.");
      if (names.length > 60) throw CS.fieldErr("names", "Sixty at a time is the most.");
      const btn = f.querySelector("[type=submit]"), made = [], bad = [];
      for (const [i, n] of names.entries()) {
        if (known.has(n.toLowerCase())) { bad.push([n, "has an account already."]); continue; }
        btn.textContent = `${i + 1} of ${names.length}…`;
        try { const u = await newAccount(n, "", d.role), k = await CS.app("POST", `users/${u.id}/connect-key`, { hours: keyHours(u) }); made.push({ u, url: await CS.inviteUrl(k.key), exp: k.expires_at }); }
        catch (e) { bad.push([n, e.status ? CS.sentence(e.message) : "The server can't be reached."]); if (!e.status || e.status === 429) { names.slice(i + 1).forEach(x => bad.push([x, "Not tried."])); break; } }
        if (!b.isConnected) return;
      }
      show(made, bad);
    }, { busy: "One moment…" });
    f.names.focus();
    async function show(made, bad) {
      const note = made.length ? await CS.linkNote(made[0].url) : ""; if (!b.isConnected) return;
      b.innerHTML = `<div class="iv adddev">${bad.length ? `<div role="alert"><b>Not made:</b><ul>${bad.map(([n, t]) => `<li>${esc(n)}: ${esc(t)}</li>`).join("")}</ul></div>` : ""}${note}
        ${made.length ? `<div class="actrow"><button type="button" class="primary" data-print>${CS.icon("print")}Print</button><button type="button" data-copy>${CS.icon("copy")}<span>Copy names and links</span></button></div>
        <p class="ad-foot">One card each: cut them apart and hand each to its person. These codes are shown only now.</p>
        <div data-sheet><div class="iv-all">${made.map((m, i) => `<div class="iv-c"><h3>${esc(nameOf(m.u))}</h3><div class="q" data-i="${i}"></div><p>Point your phone's camera here. Works once, until ${esc(until(m.exp))}.</p><p>Later: <b>${esc(m.u.username)}</b> / <b>${esc(m.u.password)}</b></p></div>`).join("")}</div></div>` : ""}
        <div class="sh-acts"><button type="button" class="${made.length ? "" : "primary"}" data-x>Done</button></div></div>`;
      b.querySelectorAll("[data-i]").forEach(x => x.appendChild(CS.qr(made[+x.dataset.i].url, { size: 150, label: `QR code for ${nameOf(made[+x.dataset.i].u)}` })));
      const p = b.querySelector("[data-print]"); if (p) p.onclick = () => CS.print(b.querySelector("[data-sheet]"), "Cyber-Scout invitations");
      const c = b.querySelector("[data-copy]"); if (c) c.onclick = () => CS.copy(made.map(m => `${nameOf(m.u)}: ${m.url}`).join("\n"), c);
    }
  }

  // ---------------------------------------------------------------- competitions (followed events)
  // Each one is separate (teams, matches, scoring, picklists, notes, robot checks, video setup); the server tracks the one
  // on now first. The list/status helpers come from app.js (CS.comps; same rules as the competition switcher).
  async function events(el) {
    const evs = await CS.app("GET", "events"); if (!el.isConnected) return;
    CS.comps && CS.comps(true).catch(() => { });
    const today = new Date(), iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const st = e => !e.start_date ? ["", "dates unknown"] : iso < e.start_date ? ["upcoming", "upcoming"] : iso > (e.end_date || e.start_date) ? ["", "done"] : ["live", "live now"];
    el.innerHTML = `<div class="card"><h2>Followed competitions ${CS.help("Every competition is kept separate: its teams, matches, scoring, picklists, notes, robot checks and video setup. Teammates' accounts and roles, your team number, the TBA key and settings are shared. The machines track the competition that's on now first, then the others.", "How competitions work")}</h2>
      ${evs.length ? `<div class="evpick" style="max-height:none">${evs.map(e => { const [cls, txt] = st(e);
        return `<div class="evrow"><div><b>${esc(e.name || e.key)}</b> <span class="pill cmp-pill ${cls}">${esc(txt)}</span>
          <div class="muted">${esc(e.key)} · ${esc(compDates(e))}${e.city ? " · " + esc([e.city, e.state_prov].map(x => String(x || "").replace(/[\s,]+$/, "")).filter(Boolean).join(", ")) : ""} · ${e.n_total ? `${e.n_done ?? 0} of ${e.n_total} matches tracked` : "not built yet"}</div>
          ${e.ready_line && txt !== "done" ? `<div>${esc(e.ready_line)}</div>` : ""}</div>
        <div class="evacts" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><a class="cmp-btn" href="#/${esc(e.key)}">Open</a><a class="cmp-btn" href="#/${esc(e.key)}/sources">Video setup</a>
        <button type="button" data-k="${esc(e.key)}" class="danger" title="Stop following (what was tracked is kept)">Unfollow</button></div></div>`; }).join("")}</div>`
        : `<div class="muted">No competition is followed yet, so there is nothing to track.</div>`}
      <div class="cserr" aria-live="polite"></div></div>
      <div class="card"><h2>Follow ${evs.length ? "another" : "a"} competition</h2><p class="adm-note">Schedule and results come in by themselves. Its video is set up by itself too when a stream or a match video is there; Video setup shows how that went.</p><div id="picker"></div></div>`;
    el.querySelectorAll("button[data-k]").forEach(b => b.onclick = async () => {
      const e0 = evs.find(x => x.key === b.dataset.k) || {};
      if (!await CS.ask({ title: `Unfollow ${esc(e0.name || b.dataset.k)}?`, html: `<p>No new matches are tracked for it. What was tracked, the picklists and the notes are kept.</p>`, ok: "Unfollow", danger: true })) return;
      try { await CS.app("DELETE", "events/" + b.dataset.k); await events(el); }
      catch (e) { el.querySelector(".cserr").textContent = CS.sentence(e.message); }
    });
    CS.eventPicker(el.querySelector("#picker"), { showFollowed: false, onFollow: () => events(el) });
  }

  // ---------------------------------------------------------------- settings
  async function settings(el) {
    const [s, ad] = await Promise.all([CS.app("GET", "settings"), CS.addresses()]); if (!el.isConnected) return;
    const o = s.options || {}, goalKnown = CS.GOALS.some(g => g[0] === s.season_goal), pr = CS.processing || {}, off = o.paused != null ? o.paused : !!pr.paused;
    const tg = (k, on, title, text) => `<label class="tg"><b>${title}</b><input type="checkbox" role="switch" data-opt="${k}"${on ? " checked" : ""}><small>${text}</small></label>`;
    el.innerHTML = `<section class="card" id="fopt"><h2>Processing</h2>
        ${tg("paused", !off, "Process matches", `Off: nothing new is tracked or built. Livestreams are still recorded.${off && pr.paused_by === "env" ? " It is off in the server's own settings (PAUSE_PROCESSING); turning it on here wins." : ""}`)}
        ${tg("auto_accept", o.auto_accept !== false, "Use good camera set-ups right away", "The camera of a video is set up by itself. When that measured well, matches are tracked at once and say “not checked by a person yet”, with Undo. Off: each one waits until an admin has looked at it.")}
        ${tg("hubcam", o.hubcam === true, "Also read the driver-station cameras", "Adds their view to the match page and checks shots with it. Takes 1 to 2 minutes more per match.")}
        <details class="fold" style="border-top:1px solid var(--line)"><summary><b>Details</b><span class="fold-s">how often to look, which graphics card</span></summary><form class="csform" style="max-width:none">
          <label>Look for new matches and results every … seconds<input name="poll_seconds" type="number" min="30" max="3600" placeholder="120" value="${o.poll_seconds ?? ""}"></label>
          <label>The server's tracker uses<select name="cpu"><option value=""${o.cpu_only == null ? " selected" : ""}>what the server's own settings say</option><option value="gpu"${o.cpu_only === false ? " selected" : ""}>the graphics card</option><option value="cpu"${o.cpu_only === true ? " selected" : ""}>the processor only (about 4 times slower)</option></select></label>
          <label>Graphics card number <span class="hint">as the tracker counts them: 0 is the first one it was given. Which cards it is given is in the server's own settings below.</span><input name="gpu_device" type="number" min="0" max="15" placeholder="0" value="${o.gpu_device ?? ""}"></label>
          <button type="submit" class="primary">Save</button><div class="cserr" aria-live="polite"></div></form></details></section>
      <section class="card" id="fteam"><h2>Team</h2><form class="csform" style="max-width:none">
        <label>FRC team number<input name="team_number" type="number" min="1" max="99999" inputmode="numeric" value="${esc(s.team_number || "")}">${s.team_name ? `<span class="hint">${esc(s.team_name)}</span>` : ""}</label>
        <label>Season goal <span class="hint">Rankings shows how close you are</span><select name="goal"><option value="">None</option>${CS.GOALS.map(([v, t]) => `<option value="${esc(v)}"${s.season_goal === v ? " selected" : ""}>${esc(t)}</option>`).join("")}<option value="__other"${s.season_goal && !goalKnown ? " selected" : ""}>Something else</option></select></label>
        <label data-other${s.season_goal && !goalKnown ? "" : " hidden"}>What is it?<input name="other" maxlength="40" value="${goalKnown ? "" : esc(s.season_goal || "")}"></label>
        <button type="submit" class="primary">Save</button><div class="cserr" aria-live="polite"></div></form></section>
      <section class="card" id="fkey"><h2>The Blue Alliance key</h2>
        <p class="adm-note">${s.tba_key_set ? `A key is saved: <span class="code">${esc(s.tba_key_hint)}</span>. ` : "<b>There is none yet, so no schedule, results or videos come in.</b> "}Make one at <a href="https://www.thebluealliance.com/account" target="_blank" rel="noopener">thebluealliance.com/account</a> under Read API Keys. It stays on the server.</p>
        <form class="csform" style="max-width:none"><label>${s.tba_key_set ? "Replace it with" : "Key"}<input name="key" autocomplete="off" spellcheck="false" required minlength="20"></label>
          <button type="submit" class="primary">Check and save</button><div class="cserr" aria-live="polite"></div></form></section>
      ${ad ? `<section class="card" id="faddr"></section>` : ""}
      <details class="fold card" id="srvbox"><summary><b>This server's own settings</b><span class="fold-s">graphics cards, disks, recorder, sign-out times</span></summary><div data-srv></div></details>`;
    const fo = el.querySelector("#fopt"), ft = el.querySelector("#fteam"), fk = el.querySelector("#fkey");
    fo.onchange = async e => {
      const i = e.target.closest("[data-opt]"); if (!i) return;
      const k = i.dataset.opt, v = k === "paused" ? !i.checked : i.checked; i.disabled = true;
      const ok = k === "paused" ? await CS.pauseAll(v) : await save(() => CS.app("PATCH", "settings", { options: { [k]: v } }), "Saved.");
      i.disabled = false; if (!ok) i.checked = !i.checked;
    };
    CS.form(fo, async d => {
      const n = v => v === "" ? null : +v;
      await CS.app("PATCH", "settings", { options: { poll_seconds: n(d.poll_seconds), gpu_device: n(d.gpu_device), cpu_only: d.cpu === "" ? null : d.cpu === "cpu" } });
      CS.toast("Saved. It counts from the next match.", { kind: "good" });
    });
    const goal = ft.querySelector("[name=goal]"), oth = ft.querySelector("[data-other]");
    goal.onchange = () => { oth.hidden = goal.value !== "__other"; if (!oth.hidden) oth.querySelector("input").focus(); };
    CS.form(ft, async d => {
      const g = d.goal === "__other" ? (d.other || "").trim() : d.goal;
      if (d.goal === "__other" && !g) throw CS.fieldErr("other", "Write the goal, or pick one from the list.");
      let r; try { r = await CS.app("PATCH", "settings", { team_number: d.team_number ? +d.team_number : null, season_goal: g || null }); }
      catch (e) { if (/team/i.test(e.message)) e.field = "team_number"; throw e; }
      CS.toast(`Saved${r.team_name ? ": " + r.team_name : ""}.`, { kind: "good" });
    }, { busy: "Looking it up…" });
    CS.form(fk, async d => { try { await CS.app("PUT", "settings/tba-key", { key: d.key.trim() }); } catch (e) { e.field = "key"; throw e; } CS.toast("The key works and is saved.", { kind: "good" }); await settings(el); }, { busy: "Checking with The Blue Alliance…" });
    if (ad) addresses(el.querySelector("#faddr"), ad);
    const box = el.querySelector("#srvbox"); let open = false;
    box.ontoggle = () => { if (box.open && !open) { open = true; server(box.querySelector("[data-srv]")); } };
    window.scrollTo(0, 0);
  }

  /** the addresses links, QR codes and install lines use. ad: the answer CS.addresses() keeps: changed in place, so the next
   *  link made anywhere in the app has the new address */
  function addresses(el, ad) {
    const l = ad.addresses || [], https = l.some(a => a.secure);
    el.innerHTML = `<h2>Addresses ${CS.help("Invitations, QR codes, shared links and install lines start with the first address. Normally the app knows them: they are the ones admins open it at.", "What the addresses are for")}</h2>
      ${l.length ? `<ul class="addrs">${l.map(a => `<li><span class="code">${esc(a.url)}</span> <span class="pill${a.kind === "lan" ? "" : " done"}">${a.kind === "lan" ? "team network only" : "opens anywhere"}</span>${a.url === ad.share ? ` <span class="pill">used in links</span>` : ""}</li>`).join("")}</ul>` : `<p class="adm-note"><b>None known yet.</b> Open Cyber-Scout at the address your team uses, or write it below.</p>`}
      ${l.length && !https ? `<p class="adm-note">None starts with https, so phones can't keep pages for offline use there. Everything else works.</p>` : ""}
      <details class="fold"><summary><b>Change them</b><span class="fold-s">one per line, the best first</span></summary><form class="csform" style="max-width:none"><label>Addresses<textarea class="csin" name="a" rows="3" spellcheck="false" autocapitalize="none" placeholder="https://scout.example.org&#10;http://192.168.1.20:7560" style="font-family:var(--mono)">${esc(l.map(a => a.url).join("\n"))}</textarea></label>
        <div class="actrow"><button type="submit" class="primary">Save</button><button type="button" data-auto>Find them automatically</button></div><div class="cserr" aria-live="polite"></div></form></details>`;
    const put = async list => { const r = await CS.app("PUT", "addresses", { addresses: list }); CS.toast(list.length ? "Saved. New links use the first one." : "The app finds them by itself again.", { kind: "good" }); Object.assign(ad, r); addresses(el, ad); };
    CS.form(el, async d => { try { await put(d.a.split(/[\s,]+/).filter(Boolean)); } catch (e) { e.field = "a"; throw e; } });
    el.querySelector("[data-auto]").onclick = () => save(() => put([]));
  }

  // ---------------------------------------------------------------- the server's own settings (.env), at the end of Settings
  // A few infrastructure settings from the server's .env. The api can't read or write .env: it asks the host-side updater
  // (same request file as Updates, action "env"), which writes .env, recreates the containers that use it, waits for
  // them to be healthy and puts the old .env back if they aren't. The keys and their kinds come from the updater
  // (ENV_KEYS in deploy/updater/cs-updater.py); labels and help live here. Keys without a label still show (raw name).
  const ENV_UI = [
    ["Tracking", [
      ["GPU_IDS", "Graphics cards for the server's tracker and the recorder", "The server's own card numbers (nvidia-smi -L lists them): 0, 1 or 0,1. If the installer found that a card only works the CDI way (GPU_DRIVER=cdi in .env), use one card."],
      ["PROCESSORS_GPU0", "Matches at once on graphics card 0", "Each one needs about 300 MB of graphics memory and 8 to 10 CPU cores. 0 = this card tracks nothing by itself."],
      ["PROCESSORS_GPU1", "Matches at once on graphics card 1", "The same for the second card."],
      ["WORKER_TRACK", "The main tracker takes matches too", "auto: only while the graphics cards above have no job of their own. 1: always. 0: never."],
      ["WORKER_MEM_LIMIT", "Memory cap of the main tracker", "e.g. 12g. The container is stopped and restarted if it goes over."],
      ["PROCESSOR_MEM_LIMIT", "Memory cap per match at once", "e.g. 6g."]]],
    ["Videos", [
      ["MEDIA_PROXIES", "Small preview copies for offline use", "480p copies of kept match videos that the Cyber-Scout Client and app download."],
      ["PROXY_ENCODER", "Preview encoder", "auto: the graphics card's video encoder (NVENC) if it works, else the CPU (slower, 2 threads)."],
      ["PROXY_GPU", "Card for preview encoding", "As the tracker counts them: with one card in GPU_IDS that is 0."],
      ["YT_FORCE_IPV4", "Download YouTube over IPv4 only", "Keep on where YouTube bot-checks the server's IPv6 address."],
      ["CS_PROBE_LINKS", "Check links pasted on the Video setup page", "One quick request to see that the address answers."],
      ["CS_URL_ALLOW", "Private hosts allowed as video sources", "Comma separated host names, IPs or CIDRs, e.g. a camera computer on the team network (192.168.1.20)."]]],
    ["Livestream recorder", [
      ["LIVESTREAM", "Record competition livestreams", "Records each followed event's stream during its dates and cuts matches out of it."],
      ["LIVE_BUDGET_GB", "Disk budget per stream (GB)", "Old segments are deleted past this."],
      ["LIVE_MIN_FREE_GB", "Keep this much disk free (GB)", "Old segments of finished streams are deleted to keep it."],
      ["RECORDER_MEM_LIMIT", "Recorder memory cap", "e.g. 8g."]]],
    ["Server", [
      ["TZ", "Time zone", "e.g. America/Los_Angeles. Used for logs and the recorder's event dates."],
      ["SESSION_IDLE_DAYS", "Sign out after this many days unused", ""],
      ["SESSION_MAX_DAYS", "Sign out after this many days in any case", ""]]],
  ];
  let srvTimer = 0;
  async function server(el) {
    clearTimeout(srvTimer);
    el.innerHTML = `<div id="srv"><p class="adm-note">Kept in the <span class="code">.env</span> file on the server. A change is made by the updater, a small program there: it restarts what uses the setting, checks that everything comes back, and puts the old file back if not. ${CS.help("The file before each change is kept in <span class=\"code\">updater/env-backups/</span> on the server.", "How a change is made")}</p>
      <div id="srvbody"><div class="muted">Loading…</div></div><div class="cserr" aria-live="polite" id="srverr"></div></div>`;
    const body = el.querySelector("#srvbody"), card = el.querySelector("#srv");
    const err = t => { el.querySelector("#srverr").textContent = t ? CS.sentence(t) : ""; };
    let st = null, offline = 0, draft = {}, sent = false, showProg = false;   // sent: waiting for our change to finish

    const label = k => { for (const [, rows] of ENV_UI) for (const r of rows) if (r[0] === k) return r; return [k, k, ""]; };
    const groups = () => {
      const known = new Set(ENV_UI.flatMap(g => g[1].map(r => r[0])));
      const extra = Object.keys(st.schema).filter(k => !known.has(k));
      return [...ENV_UI.map(([g, rows]) => [g, rows.map(r => r[0]).filter(k => st.schema[k])]), ["Other", extra]].filter(g => g[1].length);
    };
    const val = k => k in draft ? draft[k] : (st.values[k] ?? "");
    function field(k) {
      const sp = st.schema[k], v = val(k), dflt = `default (${sp.default === "" ? "none" : sp.default})`, id = "env_" + k;
      const opts = (list, names) => `<option value="" ${v === "" ? "selected" : ""}>${esc(dflt)}</option>` + list.map((o, i) => `<option value="${esc(o)}" ${v === o ? "selected" : ""}>${esc(names ? names[i] : o)}</option>`).join("");
      if (sp.kind === "bool") return `<select class="csin" id="${id}" data-k="${esc(k)}">${opts(["1", "0"], ["on", "off"])}</select>`;
      if (sp.kind === "choice") return `<select class="csin" id="${id}" data-k="${esc(k)}">${opts(sp.choices)}</select>`;
      if (sp.kind === "int") return `<input class="csin" id="${id}" data-k="${esc(k)}" type="number" inputmode="numeric" min="${sp.min}" max="${sp.max}" step="1" placeholder="${esc(dflt)}" value="${esc(v)}">`;
      return `<input class="csin" id="${id}" data-k="${esc(k)}" spellcheck="false" autocapitalize="none" autocomplete="off" placeholder="${esc(dflt)}" value="${esc(v)}">`;
    }
    const changed = () => Object.keys(draft).filter(k => (draft[k] || "") !== (st.values[k] ?? ""));

    function render() {
      if (!st) { body.innerHTML = `<div class="muted">The server isn't answering${offline ? " (restarting?)" : ""}. Retrying…</div>`; return; }
      if (!st.installed) {
        body.innerHTML = noUpdater("these settings can only be changed by hand: edit <span class=\"code\">.env</span> in the Cyber-Scout folder on the server, then run " + CS.cmd("cyber-scout restart"), st.native);
        return;
      }
      if (!st.supported) {
        body.innerHTML = `<p class="adm-note"><b>The updater on the server is an older version</b> that can't change settings. Run ${CS.cmd("cyber-scout update")} on the server, then ${CS.cmd("sudo ./app/deploy/updater/install-updater.sh")} in its folder.</p>`;
        return;
      }
      const r = st.result, dirty = changed(), busy = st.busy;
      const svcs = (st.services || []).map(c => { const ok = c.state === "running" && !c.problem;
        return `<li class="${ok ? "ok" : "bad"}"><span class="dot"></span><span><b>${esc(c.service)}</b> ${esc(ok ? "running" : c.state || "?")}${c.problem ? `<div class="small"><b>Why:</b> ${esc(c.problem.why)}</div><div class="small"><b>Fix:</b> ${esc(c.problem.fix)}</div>${c.error ? `<details class="small"><summary>What Docker said</summary><span class="code" style="white-space:normal;overflow-wrap:anywhere">${esc(c.error)}</span></details>` : ""}` : ""}</span></li>`; }).join("");
      const keepFocus = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.k;
      body.innerHTML = `${st.error ? `<div class="cserr" style="margin-bottom:8px">${esc(CS.sentence(st.error))}</div>` : ""}
        ${svcs ? `<fieldset class="envgrp"><legend>Containers ${CS.help("What Docker says about each part of Cyber-Scout on this server, checked by the updater every minute. One that can't start says why here, with the fix.", "About the containers")}</legend><ul class="svcl">${svcs}</ul></fieldset>` : ""}
        <form id="envf" novalidate>${groups().map(([g, keys]) => `<fieldset class="envgrp"><legend>${esc(g)}</legend>${keys.map(k => { const [, t, h] = label(k);
          return `<div class="envrow${dirty.includes(k) ? " dirty" : ""}"><label for="env_${esc(k)}"><div>${esc(t)} ${h ? CS.help(esc(h), t) : ""}</div><div class="k">${esc(k)}${st.schema[k].api ? " · also restarts the api" : ""}</div></label>${field(k)}</div>`; }).join("")}</fieldset>`).join("")}
          <div class="row" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
            <button type="submit" class="primary" ${busy || !dirty.length ? "disabled" : ""}>${dirty.length ? `Save ${dirty.length} change${dirty.length > 1 ? "s" : ""} and restart` : "No changes"}</button>
            ${dirty.length && !busy ? `<button type="button" data-undo>Undo</button>` : ""}
            ${st.other_task ? `<span class="muted small">The updater is busy with an update; try again when it's done.</span>` : ""}</div></form>
        ${st.running ? `<div style="margin-top:12px"><b>Saving and restarting…</b>${offline ? ` <span class="muted small">the site is restarting; this page reconnects by itself</span>` : ""}</div>` : ""}
        ${(st.running || (r && showProg)) && st.progress.length ? `<div class="small" style="margin-top:8px;max-height:14em;overflow:auto;font-family:var(--mono);background:var(--surface-2);border-radius:var(--r-tag);padding:6px 8px" id="srvprog">${st.progress.map(l => `<div>${esc(l)}</div>`).join("")}</div>` : ""}
        ${!st.running && r && r.message ? `<div class="${r.ok ? "csok" : "cserr"}" style="margin-top:8px">${esc(r.message)} <span class="muted small">${esc(when(r.at))}</span></div>` : ""}`;
      const pr = body.querySelector("#srvprog"); if (pr) pr.scrollTop = pr.scrollHeight;
      if (keepFocus) { const f = body.querySelector(`[data-k="${window.CSS.escape(keepFocus)}"]`); if (f) f.focus(); }
    }

    async function poll() {
      clearTimeout(srvTimer);
      if (!card.isConnected) return;
      try { st = await CS.app("GET", "admin/server-env"); offline = 0; err(""); }
      catch (e) {
        if (e.status === 401 || e.status === 403) { err(e.message); return; }
        offline++;
      }
      if (!card.isConnected) return;
      if (st && sent && !st.running) { draft = {}; sent = false; }     // done: the values now come from the new .env
      render();
      if ((st && st.running) || offline) srvTimer = setTimeout(poll, offline ? 3000 : 2500);
    }

    body.addEventListener("input", ev => {
      const k = ev.target.dataset && ev.target.dataset.k; if (!k || !st) return;
      draft[k] = ev.target.value.trim();
      const row = ev.target.closest(".envrow"); if (row) row.classList.toggle("dirty", (draft[k] || "") !== (st.values[k] ?? ""));
      const n = changed().length, b = body.querySelector("#envf button[type=submit]");
      if (b) { b.disabled = st.busy || !n; b.textContent = n ? `Save ${n} change${n > 1 ? "s" : ""} and restart` : "No changes"; }
    });
    body.addEventListener("click", ev => { if (ev.target.closest("[data-undo]")) { draft = {}; err(""); render(); } });
    body.addEventListener("submit", async ev => {
      ev.preventDefault(); if (!st) return;
      const keys = changed(); if (!keys.length) return;
      const api = keys.some(k => st.schema[k].api);
      const lines = keys.map(k => `  ${k}: ${st.values[k] ?? "(default)"} → ${draft[k] || "(default)"}`).join("\n");
      // how many matches a card tracks at once: only those jobs start or stop (the updater leaves the rest running)
      const onlyJobs = keys.every(k => /^PROCESSORS_GPU\d$/.test(k));
      const what = onlyJobs ? "Only the tracking jobs of that card start or stop: a match one of them has in hand is redone. The recorder and the site keep running."
        : `Restarts the tracker, the recorder${api ? ", the api" : ""} and the tracking jobs: a match being tracked is redone${api ? "; the site blinks while the api restarts" : ""}.`;
      const rec = onlyJobs ? "" : await recording(body.querySelector("#envf button[type=submit]"), "the recording gets a gap of up to a minute"); if (!card.isConnected) return;
      if (!confirm(`${rec}Change these server settings?\n\n${lines}\n\n${what}\nIf the app doesn't come back healthy, the old settings are put back by themselves.`)) return;
      const b = body.querySelector("#envf button[type=submit]"); if (b) { b.disabled = true; b.textContent = "Asking the updater…"; }
      err("");
      try {
        await CS.app("POST", "admin/server-env", { changes: Object.fromEntries(keys.map(k => [k, draft[k] || null])) });
        sent = showProg = true;
      } catch (e) {
        err(e.message);
        const m = /^([A-Z][A-Z0-9_]+) /.exec(e.message || ""), f = m && body.querySelector(`[data-k="${m[1]}"]`); if (f) f.focus();
      }
      await poll();
    });
    await poll();
  }

  // ---------------------------------------------------------------- updates
  // The api only *asks* a host-side updater (deploy/updater/) to check / apply / roll back and reports its status
  // file; the updater does git + docker. Polls while it works, and keeps polling through the restart (the page
  // stays loaded while the web container restarts; after a reload the state comes back from the server).
  const day = ts => ts ? new Date(ts * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) : "";
  const ver = c => c ? `<span class="code">${esc(c.short)}</span>${c.date ? ` · ${esc(day(c.date))}` : ""}` : `<span class="muted">unknown</span>`;
  const restarts = t => {
    if (!t) return "";
    const p = [];
    if (t.worker === "heavy") p.push("tracker + recorder (a big rebuild)");
    else if (t.worker === "light") p.push("tracker + recorder");
    if (t.api) p.push("api");
    if (t.web) p.push("web");
    return p.join(", ");
  };
  let updTimer = 0, updBase = null;
  async function updates(el) {
    clearTimeout(updTimer);
    el.innerHTML = `<div class="card" id="upd"><h2>Updates ${CS.help("A small program on the server (the updater) does the work; this page can only ask it to <b>check</b>, <b>update</b> or <b>roll back</b>. It backs the database up, rebuilds and restarts the containers, checks that everything is healthy, and goes back to the version before by itself if anything fails. On the server itself, <span class=\"code\">cyber-scout update</span> does the same.", "How updates work")}</h2>
      <div id="updbody"><div class="muted">Loading…</div></div>
      <div class="cserr" aria-live="polite" id="upderr"></div></div>`;
    const body = el.querySelector("#updbody"), card = el.querySelector("#upd");
    const err = t => { el.querySelector("#upderr").textContent = t || ""; };
    let st = null, offline = 0, ytdlp = false;

    function render() {
      if (!st) { body.innerHTML = `<div class="muted">The server isn't answering${offline ? " (restarting?)" : ""}. Retrying…</div>`; return; }
      const busy = st.state === "checking" || st.state === "applying" || !!st.pending;
      if (!st.installed) {
        body.innerHTML = `${st.current ? `<p style="margin:0 0 var(--sp-2)">Version ${ver(st.current)}</p>` : ""}${noUpdater(`updates are made on the server: run ${CS.cmd("cyber-scout update")} there`, st.native)}`;
        return;
      }
      const cur = st.current, n = st.changelog.length + (st.changelog_more || 0), r = st.result;
      const doing = st.pending ? `Waiting for the updater to start (${esc(st.pending.action)})…`
        : st.state === "checking" ? "Checking for updates…" : st.state === "applying" ? (st.action === "rollback" ? "Rolling back…" : st.action === "env" ? "Changing the server's settings…" : "Updating…") : "";
      body.innerHTML = `<div style="margin-bottom:8px">Version ${ver(cur)}${cur && cur.local ? ` <span class="pill" title="app/ on the server has changes that aren't in the published code">local changes</span>` : ""}
          ${cur && cur.subject ? `<div class="muted small">${esc(cur.subject)}</div>` : ""}${st.source ? `<div class="muted small">New versions come from ${esc(st.source)}</div>` : ""}</div>
        ${n ? `<div style="margin:12px 0 6px"><b>${n} update${n === 1 ? "" : "s"} available</b>${st.latest ? ` → ${ver(st.latest)}` : ""} <span class="muted small">checked ${esc(when(st.checked_at))}</span></div>
          <ul class="small" style="margin:0 0 8px;padding-left:1.2em;max-height:14em;overflow:auto">${st.changelog.map(c => `<li><span class="code">${esc(c.short)}</span> ${esc(c.subject || "")} <span class="muted">${esc(day(c.date))}</span></li>`).join("")}
          ${st.changelog_more ? `<li class="muted">… and ${st.changelog_more} older</li>` : ""}</ul>
          ${st.touches ? `<div class="muted small">Restarts: ${esc(restarts(st.touches) || "containers")}${st.disk ? ` · needs ~${st.disk.need_gb} GB free disk, ${st.disk.free_gb} GB free` : ""}</div>` : ""}
          ${st.disk && !st.disk.ok ? `<div class="cserr">Not enough free disk on the server for this update: free some space first (e.g. old Docker images).</div>` : ""}`
        : st.checked_at ? `<div class="muted" style="margin:12px 0 6px">Up to date (checked ${esc(when(st.checked_at))}).</div>` : ""}
        <div class="row" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px">
          <button type="button" data-u="check" ${busy ? "disabled" : ""}>Check for updates</button>
          ${n || ytdlp ? `<button type="button" class="primary" data-u="apply" ${busy ? "disabled" : ""}>Update now</button>` : ""}
          ${st.previous ? `<button type="button" class="danger" data-u="rollback" ${busy ? "disabled" : ""} title="${esc(st.previous.subject || "")}">Roll back to ${esc(st.previous.short)}</button>` : ""}
          ${st.ytdlp_allowed ? `<label class="small"><input type="checkbox" id="updyt" ${ytdlp ? "checked" : ""} ${busy ? "disabled" : ""}> also update yt-dlp (YouTube downloader${st.ytdlp_pinned ? `, now ${esc(st.ytdlp_pinned)}` : ""}) ${CS.help("Use this when match videos stop downloading: YouTube changes often break older yt-dlp versions. Rebuilds a small part of the worker image.", "About yt-dlp")}</label>` : ""}
        </div>
        ${doing ? `<div style="margin-top:12px"><b>${doing}</b>${offline ? ` <span class="muted small">the site is restarting; this page reconnects by itself</span>` : ""}</div>` : ""}
        ${(busy || r) && st.progress.length ? `<div class="small" style="margin-top:8px;max-height:16em;overflow:auto;font-family:var(--mono);background:var(--surface-2);border-radius:var(--r-tag);padding:6px 8px" id="updprog">${st.progress.map(l => `<div>${esc(l)}</div>`).join("")}</div>` : ""}
        ${!busy && r && r.message ? `<div class="${r.ok ? "csok" : "cserr"}" style="margin-top:8px">${esc(r.message)}</div>` : ""}
        ${!busy && r && r.ok && r.action !== "check" && updBase && cur && cur.sha !== updBase ? `<div style="margin-top:8px"><button type="button" class="primary" data-u="reload">Reload the page</button> <span class="muted small">to use the new version</span></div>` : ""}
        ${st.rejected && Date.now() / 1000 - st.rejected.at < 600 ? `<div class="muted small" style="margin-top:8px">The updater ignored a request: ${esc(st.rejected.reason || "")}</div>` : ""}`;
      const pr = body.querySelector("#updprog"); if (pr) pr.scrollTop = pr.scrollHeight;
      const cb = body.querySelector("#updyt"); if (cb) cb.onchange = () => { ytdlp = cb.checked; render(); };
    }

    async function poll() {
      clearTimeout(updTimer);
      if (!card.isConnected) return;
      try { st = await CS.app("GET", "admin/update"); offline = 0; err(""); CS.setCommand(st.command); if (!updBase && st.current) updBase = st.current.sha; }
      catch (e) {
        if (e.status === 401 || e.status === 403) { err(e.message); return; }
        offline++;                                  // api / web restarting: keep the last status, try again
      }
      if (!card.isConnected) return;
      render();
      const busy = st && (st.state === "checking" || st.state === "applying" || st.pending);
      if (busy || offline) updTimer = setTimeout(poll, offline ? 3000 : 2500);
    }

    body.onclick = async ev => {
      const b = ev.target.closest("button[data-u]"); if (!b || !st) return;
      const act = b.dataset.u; err("");
      if (act === "reload") { location.reload(); return; }
      const rec = act === "check" ? "" : await recording(b, "when the server restarts, the recording gets a gap of about a minute. Between matches is a better time"); if (!card.isConnected) return;
      if (act === "apply") {
        const what = restarts(st.touches) || (ytdlp ? "tracker + recorder" : "the containers");
        const heavy = st.touches && st.touches.worker === "heavy";
        if (!confirm(`${rec}Update Cyber-Scout${st.latest ? ` to ${st.latest.short}` : ""}${ytdlp ? " (and yt-dlp)" : ""}?\n\nRestarts: ${what}.\nIt takes a few minutes${heavy ? " (the tracker is rebuilt from scratch: maybe 15+ minutes)" : ""}. The site keeps working while it builds, then blinks for a few seconds while the containers restart. A match being processed right now is redone afterwards.\n\nThe database is backed up first; if anything fails, it goes back to the current version by itself.`)) return;
      }
      if (act === "rollback" && !confirm(`${rec}Roll back to ${st.previous.short}${st.previous.subject ? ` (${st.previous.subject})` : ""}?\n\nThe containers restart (the site blinks for a few seconds). Use this if the last update broke something.`)) return;
      b.disabled = true;
      try {
        await CS.app("POST", "admin/update/" + act, act === "apply" ? { ytdlp } : undefined);
        if (act === "apply") ytdlp = false;
      } catch (e) { err(e.message); }
      await poll();
    };
    await poll();
  }

  // ---------------------------------------------------------------- live log (#/machines/log/<role>)
  // One log at a time out of DATA/logs/<role>.json (live/runlog.py): the main worker, the recorder and each tracking job. The
  // pane follows the newest line unless the reader scrolls up (or presses Pause); only lines newer than the last seq are
  // fetched (GET admin/logs?since=role:seq) every 3 s while the page is looked at. Every log line is escaped.
  const QUIET_S = 120, STALL_S = 300, KEEP_LINES = 600;
  const clock = t => new Date(t * 1000).toLocaleTimeString([], { hour12: false });
  const spanTxt = s => {
    s = Math.max(0, Math.round(s));
    if (s < 60) return s + " s";
    if (s < 3600) return Math.floor(s / 60) + " min" + (s % 60 ? " " + (s % 60) + " s" : "");
    return Math.floor(s / 3600) + " h " + Math.floor(s % 3600 / 60) + " min";
  };
  const lineCls = t => /\b(Traceback|Error|Exception|failed|FAILED|crash)/.test(t) ? " bad" : /\b(WARNING|warn|retry|stuck|timed out)/i.test(t) ? " warn" : "";
  const bare = t => t.replace(/^\d\d:\d\d:\d\d /, "");           // worker.log() already starts a line with its own clock
  const lineHTML = l => `<div class="wl${lineCls(l.text)}"><span class="lt">${esc(clock(l.t))}</span> ${esc(bare(l.text))}</div>`;
  /** worker -> "This server", processor-gpu1-9f2c-7 -> "Graphics card 1" (two jobs on one card: "Graphics card 1, job 2") */
  function roleNames(roles) {
    const n = {}, out = {};
    for (const r of roles) { const g = /^processor-gpu(\d+)/.exec(r), t = r === "worker" ? "This server" : r === "recorder" ? "Livestream recorder" : g ? `Graphics card ${g[1]}` : r.replace(/^processor-/, "Job "); n[t] = (n[t] || 0) + 1; out[r] = n[t] > 1 ? `${t}, job ${n[t]}` : t; }
    return out;
  }

  CS.machineLog = async (el, want) => {
    const st = {}; let cur = want, heard = false, paused = false, filter = "", chips = "";
    el.innerHTML = `<h1 class="vh">Log</h1><nav class="qchips" aria-label="Which log" hidden></nav><div class="cserr" role="alert" data-p="err"></div><div class="card"><div class="wl-top"><span class="wdot" data-p="dot"></span><h2 data-p="name"></h2><span class="wstate" data-p="state"></span>${CS.help(`<span class="hl"><b>Green</b>: running. <b>Amber</b>: it still reports in, but wrote no line for over 2 minutes: usually one long step, like tracking a match. <b>Red</b>: it hasn't reported for 90 seconds, so it is down: run <span class="code">cyber-scout doctor</span> on the server.</span><span class="hl">Keys and passwords are taken out of the lines. The same log is in <span class="code">cyber-scout logs</span> on the server.</span>`, "What the dot means")}</div>
      <div class="wdo" data-p="doing"></div><div class="wmeta" data-p="meta"></div><p class="adm-note" data-p="fix" hidden></p>
      <div class="wtools"><input class="csin" type="search" placeholder="Find in the log" aria-label="Find in the log" autocomplete="off" spellcheck="false" data-p="filter"><button type="button" data-p="pause" aria-pressed="false">Pause</button><button type="button" data-p="copy">Copy</button></div>
      <div class="wpane" data-p="pane" tabindex="0" role="log" aria-label="Log lines"><div class="wempty">Loading…</div></div></div>`;
    const q = {}; el.querySelectorAll("[data-p]").forEach(n => { q[n.dataset.p] = n; });
    const root = el.querySelector(".card"), nav = el.querySelector("nav"), S = () => st[cur];
    const match = l => !filter || l.text.toLowerCase().includes(filter);
    const follow = () => { if (!paused) q.pane.scrollTop = q.pane.scrollHeight; };
    const fill = () => { const s = S(); q.pane.innerHTML = s ? s.lines.filter(match).map(lineHTML).join("") || `<div class="wempty">${s.lines.length ? "No line has that in it." : "No lines yet."}</div>` : `<div class="wempty">Nothing has written this log in the last day.</div>`; follow(); };
    const setPause = p => { paused = p; q.pause.textContent = p ? "Follow" : "Pause"; q.pause.setAttribute("aria-pressed", String(p)); follow(); };
    q.pause.onclick = () => setPause(!paused);
    q.pane.addEventListener("scroll", () => { const d = q.pane.scrollHeight - q.pane.scrollTop - q.pane.clientHeight; if (!paused && d > 40) setPause(true); else if (paused && d < 4) setPause(false); });
    q.filter.oninput = () => { filter = q.filter.value.trim().toLowerCase(); fill(); };
    q.copy.onclick = () => CS.copy((S() ? S().lines : []).filter(match).map(l => `${clock(l.t)} ${bare(l.text)}`).join("\n"), q.copy);
    nav.onclick = e => { const b = e.target.closest("button"); if (!b) return; cur = b.dataset.r; history.replaceState(null, "", `#/machines/log/${cur}`); setPause(false); drawChips(); fill(); tick(); };
    const shown = () => Object.keys(st).filter(r => r === cur || r === "worker" || r === "recorder" || st[r].info.alive);
    function drawChips() {
      const l = shown(), names = roleNames(l), h = l.map(r => `<button type="button" class="chip${r === cur ? " on" : ""}" data-r="${esc(r)}"${r === cur ? ' aria-current="true"' : ""}>${esc(names[r])}</button>`).join("");
      nav.hidden = l.length < 2; if (h !== chips) { chips = h; nav.innerHTML = h; }
      q.name.textContent = names[cur] || roleNames([cur])[cur];
    }

    /** it isn't running: what to do about it (an empty log says nothing) */
    function fix(on) {
      const h = !on ? "" : `${cur === "worker" || cur === "recorder" ? `To start it, on the server, in a terminal: ${CS.cmd(`cyber-scout restart ${cur}`)}<br>` : ""}To find out what is wrong with it: ${CS.cmd("cyber-scout doctor")}`;
      q.fix.hidden = !on; if (q.fix._h !== h) { q.fix._h = h; q.fix.innerHTML = h; }
    }
    /** the parts that change every second: state, "for 2 min 10 s", "last line 3 s ago" */
    function tick() {
      const s = S(), i = s && s.info; fix(heard && !(i && i.age_s + (Date.now() / 1000 - s.got) < 90)); if (!heard) { q.dot.className = "wdot"; q.state.textContent = ""; return; } if (!i) { q.dot.className = "wdot stopped"; q.state.textContent = "not running"; q.doing.textContent = q.meta.textContent = ""; return; }
      const now = Date.now() / 1000, sn = now - s.skew;                  // the server's clock (lines and "doing" carry its times)
      const lastT = s.lines.length ? s.lines[s.lines.length - 1].t : null, age = i.age_s + (now - s.got), alive = age < 90, since = lastT == null ? null : sn - lastT;
      const kind = !alive ? "stopped" : since != null && since > QUIET_S ? "quiet" : "live";
      q.dot.className = "wdot " + kind; q.state.textContent = kind === "live" ? "running" : kind;
      q.doing.innerHTML = (i.doing ? `<b>Now:</b> ${esc(i.doing)}${i.doing_since != null ? ` <span class="muted">for ${esc(spanTxt(sn - i.doing_since))}</span>` : ""}` : `<span class="muted">${alive ? "Nothing to do right now" : "Not running"}</span>`)
        + (i.also || []).map(a => `<div class="muted small">Also: ${esc(a.text)}, for ${esc(spanTxt(sn - a.since))}</div>`).join("");
      const cls = since == null ? "" : since > STALL_S ? "bad" : since > QUIET_S ? "caution" : "";
      q.meta.innerHTML = (since == null ? "no lines yet" : `<span class="${cls}">last line ${esc(spanTxt(since))} ago</span>`) + (alive ? "" : ` · <span class="bad">no word for ${esc(spanTxt(age))}</span>`) + (i.started ? ` · up ${esc(spanTxt(sn - i.started))}` : "");
    }

    let busy = false;
    async function poll() {
      if (busy || document.hidden) return; busy = true;
      let again = false;
      try {
        const since = Object.entries(st).map(([r, s]) => `${r}:${s.seq}`).join(",");
        const d = await CS.app("GET", "admin/logs" + (since ? "?since=" + encodeURIComponent(since) : ""));
        if (!root.isConnected) return;
        q.err.textContent = ""; heard = true;
        const got = Date.now() / 1000;
        for (const r of d.roles) {
          const s = st[r.role] = st[r.role] || { seq: 0, lines: [] };
          if (r.seq < s.seq || (r.pid && s.info && s.info.pid && r.pid !== s.info.pid)) { s.lines = []; s.seq = 0; s.info = r; s.got = got; s.skew = got - (r.at + r.age_s); again = true; continue; }      // it started again: ask for all of its lines
          s.info = r; s.got = got; s.skew = got - (r.at + r.age_s);
          if (r.lines.length) {
            s.seq = r.seq; s.lines = s.lines.concat(r.lines).slice(-KEEP_LINES);
            if (r.role === cur) { const keep = q.pane.scrollTop; fill(); if (paused) q.pane.scrollTop = keep; }
          }
        }
        if (!S() || !S().lines.length) fill();
        drawChips(); tick();
      } catch (e) { if (root.isConnected) q.err.textContent = e.status ? CS.sentence(e.message) : "The server can't be reached right now. Trying again."; }
      finally { busy = false; }
      if (again) poll();
    }
    const iv = setInterval(poll, 3000), tk = setInterval(() => { if (!document.hidden) tick(); }, 1000), vis = () => { if (!document.hidden) poll(); };
    document.addEventListener("visibilitychange", vis);
    cleanup.push(() => { clearInterval(iv); clearInterval(tk); document.removeEventListener("visibilitychange", vis); });
    await poll();
  };
})();
