"use strict";
// machines.js: #/machines -- every computer that tracks or records matches: what each does now, what waits and why, and one
// line to add another. Everyone may look; changing something needs an admin (GET /machines says what: machines[].can).
//   #/machines                 the page (refreshes itself every 5 s while it is looked at)
//   #/machines/add             ... with "Add a machine" open (links from setup, Admin)
//   #/machines/key/M-XXXX-...  the page an "add a machine" link or QR code opens on that computer: the line to paste
//   #/machines/log/<role>      the live log of one of the server's own machines (admin.js, loaded when opened)
// Also here, because Admin's invitations need the same:
//   CS.installPick(el, lines, {lead})  Mac / Windows / Linux, one line to paste, Copy
//   CS.linkNote(url)                   Promise of what to know about a link before handing it out ("" when nothing)
(function () {
  CS.nav({ key: "machines", href: () => "#/machines" });

  const css = document.createElement("style");
  css.textContent = `
  .mc { max-width: 1120px; display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-5); } .mc > :empty { display: none; }
  .mc-top { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp-3) var(--sp-5); flex-wrap: wrap; }
  .mc-top > div:first-child { flex: 1 1 280px; min-width: 0; } .mc-top h1 { margin: 0; text-wrap: balance; } .mc-top p { margin: 4px 0 0; color: var(--ink-2); }
  .mc h2 { margin: 0 0 var(--sp-3); font-size: var(--fs-t3); display: flex; align-items: center; gap: 6px; }
  .mc-ban { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding: var(--sp-3) var(--sp-4); border-radius: var(--r-m); border: 1px solid var(--caution-line); background: var(--caution-tint); }
  .mc-ban > .ico { width: 20px; height: 20px; color: var(--caution); } .mc-ban > span { flex: 1 1 220px; min-width: 0; } .mc-ban button { min-height: 40px; }
  .mc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); gap: var(--sp-3); }
  /* a machine: its tile says the state in colour, the line says it in words */
  .mc-card { --c: var(--ink-3); position: relative; display: grid; grid-template-columns: 44px minmax(0, 1fr) auto; grid-template-rows: auto auto 1fr; gap: 0 var(--sp-3); padding: var(--sp-3) var(--sp-3) var(--sp-3) var(--sp-4); border: 1px solid var(--line); border-radius: var(--r-m); background: var(--surface); }
  .mc-card.working { --c: var(--accent); border-color: var(--accent-line); } .mc-card.idle { --c: var(--good); } .mc-card.attention { --c: var(--caution); border-color: var(--caution-line); }
  .mc-card.new { border-style: dashed; border-color: var(--line-strong); }
  .mc-ic { width: 44px; height: 44px; border-radius: var(--r-p); display: grid; place-items: center; color: var(--c); background: color-mix(in srgb, var(--c) 14%, transparent); }
  .mc-ic svg { width: 24px; height: 24px; } .mc-card.working .mc-ic { background: var(--accent-fill); color: var(--on-accent); }
  .mc-n { min-width: 0; } .mc-n h3 { margin: 0; font-size: var(--fs-body); font-weight: 600; line-height: 1.35; color: var(--ink); overflow-wrap: anywhere; }
  .mc-n p { margin: 1px 0 0; color: var(--ink-2); font-size: var(--fs-foot); overflow-wrap: anywhere; } .mc-n p b { color: var(--ink); font-weight: 500; }
  .mc-card.attention .mc-n p b { color: var(--caution); }
  .mc-opt { width: 36px; min-height: 36px; padding: 0; display: grid; place-items: center; border: 0; background: none; color: var(--ink-2); margin: -4px -4px 0 0; } .mc-opt:hover { background: var(--hover); color: var(--ink); } .mc-opt svg { width: 20px; height: 20px; }
  .mc-mid, .mc-foot { grid-column: 1 / -1; min-width: 0; } .mc-mid:empty { display: none; }
  .mc-foot { display: flex; align-items: center; gap: var(--sp-2) var(--sp-3); margin-top: var(--sp-2); align-self: end; } .mc-foot:empty { display: none; }
  .mc-facts { flex: 1 1 auto; min-width: 0; font-size: var(--fs-foot); color: var(--ink-2); } .mc-foot button { flex: none; min-height: 34px; }
  /* the work itself: a strip of film whose frames light up as the video is worked through */
  .mc-film { height: 26px; margin-top: var(--sp-3); border-radius: var(--r-tag); padding: 6px 4px; background: repeating-linear-gradient(90deg, transparent 0 3px, var(--plate-ink-2) 3px 6px, transparent 6px 9px) 0 2px / 100% 2px no-repeat, repeating-linear-gradient(90deg, transparent 0 3px, var(--plate-ink-2) 3px 6px, transparent 6px 9px) 0 calc(100% - 2px) / 100% 2px no-repeat, var(--plate); }
  .mc-film i { display: block; height: 14px; -webkit-mask: repeating-linear-gradient(90deg, #000 0 16px, transparent 16px 18px); mask: repeating-linear-gradient(90deg, #000 0 16px, transparent 16px 18px);
    background: linear-gradient(var(--plate-accent) 0 0) 0 0 / var(--p, 0%) 100% no-repeat, color-mix(in srgb, var(--plate-ink) 16%, transparent); transition: background-size .8s var(--ease); }
  .mc-film.run i { background: linear-gradient(90deg, transparent, var(--plate-accent), transparent) 0 0 / 90px 100% no-repeat, color-mix(in srgb, var(--plate-ink) 16%, transparent); animation: mcrun 2.4s linear infinite; }
  @keyframes mcrun { from { background-position: -90px 0, 0 0; } to { background-position: calc(100% + 90px) 0, 0 0; } }
  @media (prefers-reduced-motion: reduce) { .mc-film.run i { animation: none; background-size: 36px 100%, auto; } .mc-film i { transition: none; } }
  .mc-list { list-style: none; margin: 0; padding: 0; } .mc-list > li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2) var(--sp-3); padding: var(--sp-3) 0; border-top: 1px solid var(--line); } .mc-list > li:first-child { border-top: 0; padding-top: 0; } .mc-list > li:last-child { padding-bottom: 0; }
  .mc-list .t { flex: 1 1 200px; min-width: 0; } .mc-list .t b { font-weight: 600; } .mc-list .t small { color: var(--ink-2); font-size: var(--fs-foot); } .mc-list .t > span { display: block; font-size: var(--fs-foot); color: var(--ink-2); overflow-wrap: anywhere; }
  .mc-next { display: flex; flex-wrap: wrap; gap: 6px; flex-basis: 100%; } .mc-next .chip { min-height: 34px; padding: 4px 12px; font-size: var(--fs-foot); display: inline-flex; align-items: center; text-decoration: none; color: var(--ink); } .mc-next .chip small { margin-left: 6px; color: var(--ink-2); }
  .mc-off { margin: 0; color: var(--ink-2); font-size: var(--fs-foot); }
  /* sheets: options of one machine, adding one */
  .mc-opts { display: grid; gap: var(--sp-4); } .mc-opts > p { margin: 0; } .mc-opts h3 { margin: 0 0 6px; font-size: var(--fs-body); } .mc-opts dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px var(--sp-4); margin: 0; font-size: var(--fs-foot); } .mc-opts dt { color: var(--ink-2); } .mc-opts dd { margin: 0; overflow-wrap: anywhere; }
  .mc-opts form { display: flex; gap: var(--sp-2); } .mc-opts form input { flex: 1; min-width: 0; min-height: 40px; } .mc-opts .actrow { border-top: 1px solid var(--line); padding-top: var(--sp-4); } .mc-opts .cserr:empty { display: none; }
  .mc-steps { list-style: none; margin: var(--sp-4) 0 0; padding: var(--sp-3) var(--sp-4); display: grid; gap: var(--sp-3); border-radius: var(--r-m); background: var(--surface-2); } .mc-steps li { display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: var(--sp-3); align-items: start; color: var(--ink-2); font-size: var(--fs-foot); }
  .mc-steps li > i { width: 22px; height: 22px; border-radius: 50%; border: 2px solid var(--line-strong); display: grid; place-items: center; } .mc-steps li b { display: block; color: var(--ink); font-size: var(--fs-body); }
  .mc-steps li.ok > i { background: var(--good); border-color: var(--good); color: var(--surface); } .mc-steps li.ok svg { width: 14px; height: 14px; stroke-width: 2.6; }
  .mc-steps li.now > i { border-color: var(--accent); border-top-color: transparent; animation: mcspin 1s linear infinite; } @keyframes mcspin { to { transform: rotate(1turn); } } .mc-steps li.warn > i { border-color: var(--caution); color: var(--caution); }
  .ip-qr { display: flex; gap: var(--sp-4); align-items: center; margin-top: var(--sp-3); } .ip-qr .ad-code { flex: none; width: 148px; padding: 0; } .mc-send { margin-top: var(--sp-4); } .mc-send .ad-b { justify-content: flex-start; } [data-how] > .mc-send:first-child { margin-top: 0; }
  @media (prefers-reduced-motion: reduce) { .mc-steps li.now > i { animation: none; border-top-color: var(--accent); } }
  @media (pointer: coarse) { .mc-opt { width: 44px; min-height: 44px; margin: -8px -8px 0 0; } .mc-foot button, .mc-next .chip, .mc-ban button, .mc-opts form input, .mc-opts form button { min-height: 44px; } }
  @media (max-width: 560px) { .mc { gap: var(--sp-4); } .mc-top { gap: var(--sp-2) var(--sp-3); } .mc-top > div:first-child { flex-basis: 190px; } .mc-top h1 { font-size: var(--fs-t2); } }
  #gnotice:has(~ #app .mc-ban) .gn:not(.lk), #gnotice:has(~ #app .mc-ban):not(:has(.lk)) { display: none; }   /* the pause is said here, with the button */`;
  document.head.appendChild(css);

  const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const PIC = {
    server: CS.icon("machines"), client: CS.icon("device"),
    gpu: svg('<rect x="3" y="7" width="18" height="10" rx="1.6"/><circle cx="9" cy="12" r="2.7"/><path d="M15 10.2h3M15 13.8h3M6 17v2.4M10 17v2.4"/>'),
    recorder: svg('<circle cx="12" cy="13.5" r="2.2" fill="currentColor"/><path d="M8 17.5a5.6 5.6 0 0 1 0-8M16 9.5a5.6 5.6 0 0 1 0 8M5 20a9.4 9.4 0 0 1 0-13M19 7a9.4 9.4 0 0 1 0 13"/>') };
  const RANK = { attention: 0, working: 1, idle: 2, paused: 3, offline: 4 };
  const admin = () => CS.can("admin");
  const local = u => typeof u === "string" && /^#\//.test(u) ? u : null;
  const n1 = (n, w) => `${n} ${w}${n === 1 ? "" : /[sx]$|ch$/.test(w) ? "es" : "s"}`;
  const dur = s => { s = Math.max(0, s); return s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 129600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`; };
  const minTxt = m => m < 10 ? String(Math.round(m * 2) / 2) : String(Math.round(m));
  /** "about 6 min per match (measured)": measured on real matches, or a guess from its graphics card */
  /** is that computer really set up? A computer that just joined hasn't said a word about itself yet and reads "Ready" all the same; one that only
   *  records is "working" while it still downloads its tools */
  CS.machineReady = m => m.now.some(x => x.match) || (m.state === "idle" ? !!(m.gpu || m.per_match_min || m.mode === "clip") : m.state === "working" && m.mode === "clip" && /^Recording/.test(m.line || ""));
  const speedTxt = m => m.per_match_min > 0 && m.mode !== "clip" ? `about ${minTxt(m.per_match_min)} min per match (${m.per_match_from === "measured" ? "measured" : "estimate"})` : "";
  const cap = t => t ? t[0].toUpperCase() + t.slice(1) : t;
  /** when the ready matches are done, if every machine that can take them keeps its pace; null when nobody knows */
  function eta(d) {
    const gs = d.queue.groups.filter(g => g.takers && g.takers.length), names = new Set(gs.flatMap(g => g.takers));
    const rate = d.machines.filter(m => names.has(m.name) && m.per_match_min > 0).reduce((a, m) => a + Math.max(1, m.now.filter(x => x.match).length) / m.per_match_min, 0);
    const n = gs.reduce((a, g) => a + g.n, 0);
    if (!n || !rate) return null;
    const t = n / rate;
    return t < 10 ? `${Math.max(1, Math.round(t))} min` : t < 90 ? `${Math.round(t / 5) * 5} min` : `${Math.round(t / 60)} h`;
  }
  CS.machinesEta = eta;
  /** change a part only when it differs: focus, an open menu and screen readers stay where they are */
  const put = (el, html) => { if (el && el._h !== html) { el._h = html; el.innerHTML = html; } };
  /** the competition's name where the page is about more than one */
  const shortEv = (d, ev) => ev && new Set([...d.queue.groups, ...d.failures, ...d.recent, ...d.machines.flatMap(m => m.now)].map(x => x.event)).size > 1 && typeof compName === "function" ? compName(ev) : "";

  // ================================================================ one line to paste (machines and invitations)
  const OSES = [["mac", "Mac"], ["windows", "Windows"], ["linux", "Linux"]];
  const thisOs = () => { const p = `${navigator.platform || ""} ${navigator.userAgent || ""}`; return /Win/.test(p) ? "windows" : /Linux|X11/.test(p) && !/Android/.test(p) ? "linux" : "mac"; };
  const WHERE = { mac: "Open Terminal (press ⌘ and Space, type Terminal), paste this line and press Enter.", windows: "Open PowerShell (press the Windows key, type PowerShell), paste this line and press Enter.",
    linux: "Open a terminal, paste this line and press Enter." };
  let osPick = null;
  CS.installPick = (el, lines, o = {}) => {
    let os = osPick || thisOs();
    const draw = () => {
      el.innerHTML = `${o.lead || ""}<div class="ad-os" role="group" aria-label="What kind of computer">${OSES.map(([v, t]) => `<button type="button" data-os="${v}" aria-pressed="${v === os}">${t}</button>`).join("")}</div>
        <p>${WHERE[os]}</p><div class="ad-line"><code tabindex="0">${esc(lines[os])}</code><button type="button" class="primary" data-line>Copy</button></div>`;
      el.querySelector("[data-line]").onclick = e => CS.copy(lines[os], e.currentTarget);
      for (const b of el.querySelectorAll("[data-os]")) b.onclick = () => { os = osPick = b.dataset.os; draw(); el.querySelector(`[data-os=${os}]`).focus(); };
    };
    draw();
  };
  CS.linkNote = async url => {
    let h = ""; try { h = new URL(url).hostname; } catch (e) { return ""; }
    if (/^(127\.|localhost$|\[?::1)/.test(h)) return `<p class="ad-warn">${CS.icon("warn")}<span>This link starts with <b>${esc(h)}</b>, which only works on this computer. ${admin() ? `Set the address your team uses in <a href="#/admin/settings" data-x>Admin, Settings</a>, or open` : "Open"} Cyber-Scout at that address and try again.</span></p>`;
    const a = await CS.addresses(), l = ((a && a.addresses) || []).find(x => { try { return new URL(x.url).origin === new URL(url).origin; } catch (e) { return false; } });
    return l && l.kind === "lan" ? `<p>Works on your team's network only: that computer or phone has to be on the same Wi-Fi.</p>` : "";
  };

  // ================================================================ data
  let D = null, off = "";                               // the last answer; why there is no newer one
  async function load() {
    try { const d = await CS.app("GET", "machines", undefined, { timeout: 12000 }); if (d && Array.isArray(d.machines)) { D = d; off = ""; } }
    catch (e) { off = e.status === 404 || e.status === 405 ? "old" : e.status === 403 ? "no" : "off"; }
    return D;
  }
  /** Processing on or off for every machine (the app's switch wins over PAUSE_PROCESSING in .env). The worker reports it
   *  within half a minute; until then the pages go by what was just set. -> true when it was saved */
  CS.pauseAll = async (off, btn) => {
    const ok = await change(() => CS.app("PATCH", "settings", { options: { paused: off } }), btn); if (!ok) return false;
    CS.toast(off ? "Processing is paused. A match in hand is finished first." : "Processing is on again. The machines pick it up within half a minute.", { kind: "good" });
    await CS.refreshSession().catch(() => { });
    const p = CS.processing; if (p && p.paused != null && p.paused !== off) CS.setProcessing(Object.assign({}, p, { paused: off, paused_by: off ? "app" : null, reason: off ? "paused" : "ok", why: null }));
    return true;
  };
  async function change(run, btn) {
    if (btn) btn.disabled = true;
    try { return await run() || true; }
    catch (e) { CS.toast(e.status ? CS.sentence(e.message) : "The server can't be reached, so nothing changed.", { kind: "bad" }); return false; }
    finally { if (btn && btn.isConnected) btn.disabled = false; }
  }

  // ================================================================ the page
  const STAGE = { downloading: "getting the video", uploading: "sending the result" };
  /** event keys in a server's line as the competition's name */
  const named = t => String(t || "").replace(/\b20\d\d[a-z][a-z0-9]{1,14}\b/g, k => typeof compName === "function" ? compName(k) : k);
  /** the line of a machine as the server says it, with how long it has been at it and what it is doing right now */
  function lineHtml(m, d) {
    const x = m.state === "working" && m.now.find(y => y.match) || m.now[0], more = [];
    if (x && shortEv(d, x.event)) more.push(shortEv(d, x.event));
    if (m.state === "working" && x) { if (STAGE[x.stage]) more.push(STAGE[x.stage]); if (x.since && d.now - x.since > 45) more.push(`${dur(d.now - x.since)} so far`); }
    return `<b>${esc(named(m.line))}</b>${more.length ? `, ${esc(more.join(", "))}` : ""}`;
  }
  const facts = m => [m.waiting_key ? "" : m.mode === "clip" && m.kind === "client" ? "Recording only" : cap(speedTxt(m)), m.done_today ? `${n1(m.done_today, "match")} today` : "",
    m.priority === "first" ? "gets matches first" : m.priority === "last" ? "gets matches last" : ""].filter(Boolean).join(" · ");
  function action(m) {
    if (!m.can) return "";
    const b = (a, t, cls = "") => `<button type="button" data-a="${a}"${cls ? ` class="${cls}"` : ""}>${t}</button>`;
    if (m.waiting_key) return b("line", "Show its line", "primary");
    if (m.paused && m.can.pause) return b("resume", "Resume", "primary");
    if (m.state === "attention" && (m.can.rename || m.can.log)) return b("options", "What to do", "primary");
    if (m.can.pause && (m.state === "working" || m.state === "idle" && m.kind !== "server")) return b("pause", "Pause");
    if (m.state === "offline" && m.can.log) return b("log", "See its log");
    return "";
  }
  function filmHtml(m) {
    const x = m.state === "working" && m.now.find(y => y.match); if (!x) return "";
    const p = x.progress == null ? null : Math.max(0, Math.min(100, Math.round(x.progress * 100)));
    return p == null ? `<div class="mc-film run" aria-hidden="true"><i></i></div>`
      : `<div class="mc-film" role="progressbar" aria-label="${esc(x.label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" style="--p:${p}%"><i></i></div>`;
  }
  const OPEN = new Set(), gid = g => `${g.event}|${g.reason}`;                 // groups with all of their matches shown
  const chipsHtml = (g, first) => { const k = OPEN.has(gid(g)) ? g.matches.length : g.matches.length <= 12 ? 12 : 10, left = g.n - Math.min(k, g.matches.length); return `<div class="mc-next">${g.matches.slice(0, k).map((x, i) => admin()
      ? `<button type="button" class="chip${first && !i ? " on" : ""}" data-next="${esc(g.event)}|${esc(x.key)}|${esc(x.label)}"${first && !i ? ' aria-label="' + esc(x.label) + ', next"' : ` title="Track ${esc(x.label)} next"`}>${esc(x.label)}${first && !i ? "<small>next</small>" : ""}</button>`
      : `<a class="chip${first && !i ? " on" : ""}" href="#/${esc(g.event)}/match/${esc(x.key)}">${esc(x.label)}${first && !i ? "<small>next</small>" : ""}</a>`).join("")}${left > 0 ? OPEN.has(gid(g)) ? `<span class="chip">and ${left} more</span>` : `<button type="button" class="chip" data-all="${esc(gid(g))}">${left} more</button>` : ""}</div>`; };
  const names = g => { const l = g.matches.slice(0, 4).map(x => x.label); return l.join(", ") + (g.n > l.length ? ` and ${g.n - l.length} more` : ""); };
  function queueHtml(d) {
    const gs = d.queue.groups; if (!gs.length) return "";
    const ready = gs.filter(g => g.code === "queued" || g.code === "retry"), rest = gs.filter(g => !ready.includes(g) && g.code !== "failed");
    if (!ready.length && !rest.length) return "";
    const ev = g => { const t = shortEv(d, g.event); return t ? ` <small>${esc(t)}</small>` : ""; }, low = t => t[0].toLowerCase() + t.slice(1);
    return `<div class="card"><h2>What waits ${CS.help(`<span class="hl">A match is tracked once it has a video and the camera of that video is set up. The next free machine takes the first one in the row.</span>${admin() ? `<span class="hl">Tap a match to track it first.</span>` : ""}`, "How matches are handed out")}</h2><ul class="mc-list">
      ${ready.map((g, i) => `<li><div class="t"><b>${n1(g.n, "match")} ${esc(low(g.reason))}</b>${ev(g)}<span>${d.paused.on ? "Held by the pause." : g.takers.length ? `Can take ${g.n === 1 ? "it" : "them"}: ${esc(g.takers.join("; "))}.` : "No machine that is on can take these."}${admin() && !i && g.n > 1 ? " Tap a match to track it next." : ""}</span></div>${chipsHtml(g, !i)}</li>`).join("")}
      ${rest.map(g => `<li><div class="t"><b>${n1(g.n, "match")}: ${esc(low(g.reason))}</b>${ev(g)}<span>${esc(names(g))}</span></div>${g.fix && admin() && local(g.fix.href) ? `<a class="cmp-btn primary" href="${esc(g.fix.href)}">${esc(g.fix.text)}</a>` : ""}</li>`).join("")}</ul></div>`;
  }
  const failHtml = d => d.failures.length ? `<div class="card"><h2>Given up on ${CS.help("A match is given up after it failed on two computers, or a few times on this server. Trying again helps when the video was replaced or the machine was at fault.", "Failed matches")}</h2><ul class="mc-list">${d.failures.map(f =>
      `<li><div class="t"><b>${esc(f.label)}</b>${shortEv(d, f.event) ? ` <small>${esc(shortEv(d, f.event))}</small>` : ""}<span>${f.reason ? `${esc(CS.sentence(f.reason))} ` : ""}${f.n ? `Failed ${n1(f.n, "time")}.` : ""}</span></div>${admin() ? `<button type="button" data-retry="${esc(f.event)}|${esc(f.match)}|${esc(f.label)}">Try again</button>` : ""}</li>`).join("")}</ul></div>` : "";
  function recentHtml(d) {
    const r = d.recent; if (!r.length) return "";
    return `<summary><b>Last tracked</b><span class="fold-s">${esc(r[0].label)}, ${dur(d.now - r[0].at)} ago</span></summary><div class="lrows">${r.map(x =>
      `<a class="lrow" href="#/${esc(x.event)}/m/${esc(x.match)}"><span class="lr-m"><b>${esc(x.label)}${shortEv(d, x.event) ? ` <small>${esc(shortEv(d, x.event))}</small>` : ""}</b><small>${esc(x.by || "This server")}</small></span><span class="lr-v">${x.took_s ? dur(x.took_s) : ""}<small>${dur(d.now - x.at)} ago</small></span></a>`).join("")}</div>`;
  }

  CS.globalRoute("machines", async (what, arg) => {
    if (what === "log") return logPage(arg);
    if (what === "key") return keyPage(arg);
    const here = CS.here();
    crumbs([["Machines"]]); $updated.textContent = "";
    if (!CS.platform) { $app.innerHTML = `<div class="empty">This site runs without the Cyber-Scout server, so there are no machines to show.</div>`; return; }
    if (!D) $app.innerHTML = `<div class="loading">Loading…</div>`;
    await load();
    if (!here()) return;
    if (!D) {
      $app.innerHTML = `<div class="empty err"><b>${off === "old" ? "This server can't show its machines yet" : off === "no" ? "You can't see the machines" : "The server can't be reached"}</b>${off === "old" ? "It runs an older version: an admin can update it in Admin, Status." : off === "no" ? "Ask an admin for access." : "This page is live only, so there is no saved copy of it."}<div class="acts"><button type="button" class="primary" data-again>Try again</button></div></div>`;
      $app.querySelector("[data-again]").onclick = () => route(false); return;
    }
    const client = CS.sync && CS.sync.mode === "client" && CS.thisComputer;
    $app.innerHTML = `<div class="mc"><header class="mc-top"><div><h1 data-p="head"></h1><p data-p="sub"></p></div>${admin() ? `<div class="actrow"><button type="button" class="primary" data-a="add">${CS.icon("plus")}Add a machine</button></div>` : ""}</header>
      <div data-p="ban"></div>${client ? `<div data-p="me"></div>` : ""}<section class="mc-grid" data-p="grid" aria-label="Machines"></section><details class="fold card" data-p="offbox"><summary><b data-p="offn"></b><span class="fold-s" data-p="offl"></span></summary><div class="mc-grid" data-p="offs"></div></details><div data-p="fail"></div><div data-p="queue"></div><details class="fold card" data-p="recent"></details><p class="mc-off" data-p="off" role="status"></p></div>`;
    const P = {}; $app.querySelectorAll("[data-p]").forEach(x => { P[x.dataset.p] = x; });
    const grid = P.grid, cards = {};
    if (client) CS.thisComputer(P.me);
    function card(m, d) {
      let el = cards[m.id];
      if (!el) {
        el = cards[m.id] = document.createElement("article"); el.dataset.id = m.id;
        el.innerHTML = `<span class="mc-ic">${PIC[m.kind] || PIC.client}</span><div class="mc-n"><h3></h3><p></p></div><span data-q="opt"></span><div class="mc-mid"></div><div class="mc-foot"></div>`;
      }
      el.className = `mc-card ${RANK[m.state] == null ? "offline" : m.state}${m.waiting_key ? " new" : ""}`;
      put(el.querySelector("h3"), esc(m.name)); put(el.querySelector("p"), lineHtml(m, d));
      const f = facts(m), a = action(m), opts = m.can && (m.can.rename || m.can.log || m.can.remove) && !a.includes('"options"');
      put(el.querySelector("[data-q=opt]"), opts ? `<button type="button" class="mc-opt" data-a="options" aria-label="Options of ${esc(m.name)}" title="Options">${CS.icon("more")}</button>` : "");
      const film = el.querySelector(".mc-mid"), old = film.querySelector(".mc-film:not(.run)"), h = filmHtml(m), p = /--p:(\d+)%/.exec(h);
      if (old && p) { old.style.setProperty("--p", p[1] + "%"); old.setAttribute("aria-valuenow", p[1]); film._h = h; } else put(film, h);      // the same strip: it moves on instead of jumping
      put(el.querySelector(".mc-foot"), f || a ? `<span class="mc-facts">${esc(f)}</span>${a}` : "");
      return el;
    }
    let order = [];
    function draw() {
      const d = D, on = d.machines.filter(m => m.state === "working" || m.state === "idle"), busy = d.machines.filter(m => m.state === "working"), t = d.paused.on ? null : eta(d);
      put(P.head, esc(d.queue.line));
      put(P.sub, esc([busy.length ? `${n1(busy.length, "machine")} at work` : on.length ? `${n1(on.length, "machine")} on, none has work` : "No machine is on", t ? `done in roughly ${t} at this pace` : ""].filter(Boolean).join(" · ")));
      const down = d.machines[0] && d.machines[0].id === "server" && d.machines[0].state === "offline";
      put(P.ban, d.paused.on && !down ? `<div class="mc-ban">${CS.icon("warn", "ico")}<span>${esc(d.paused.line || "Processing is paused.")}${admin() ? "" : " An admin can turn it back on."}</span>${admin() ? `<button type="button" class="primary" data-a="resumeall">Resume processing</button>` : ""}</div>` : "");
      // the order is made when the page opens (what needs a look, then what works); after that a card stays where it is
      const ids = d.machines.map(m => m.id), by = Object.fromEntries(d.machines.map(m => [m.id, m]));
      order = order.filter(i => by[i]);
      const add = ids.filter(i => !order.includes(i)).sort((a, b) => RANK[by[a].state] - RANK[by[b].state]);
      order = order.length ? add.concat(order) : add;
      for (const i of Object.keys(cards)) if (!by[i]) { cards[i].remove(); delete cards[i]; }
      // laptops that are off (nobody expects them to work) are one line with their names
      const isOff = m => m.kind === "client" && m.state === "offline" && !m.waiting_key, sleep = order.filter(i => isOff(by[i]));
      for (const [box, l] of [[grid, order.filter(i => !isOff(by[i]))], [P.offs, sleep]]) l.forEach((i, k) => { const el = card(by[i], d); if (box.children[k] !== el) box.insertBefore(el, box.children[k] || null); });
      P.offbox.hidden = !sleep.length; put(P.offn, `${n1(sleep.length, "computer")} off`); put(P.offl, esc(sleep.map(i => by[i].name).join(", ")));
      put(P.queue, queueHtml(d)); put(P.fail, failHtml(d));
      const r = recentHtml(d); P.recent.hidden = !r; if (P.recent._h !== r) { P.recent._h = r; P.recent.innerHTML = r; }
      const old = Date.now() / 1000 - d.now > 300;
      put(P.off, off || old ? `As of ${esc(CS.fmtWhen(d.now))}: the server can't be reached right now.` : "");
    }
    const live = poller(5000, async () => { await load(); if (!here()) return false; draw(); return true; });
    const now = () => live.now();
    draw();
    if (CS.comps) CS.comps().then(() => here() && draw(), () => { });      // competition names instead of keys

    $app.querySelector(".mc").onclick = async e => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.all) { OPEN.add(b.dataset.all); draw(); return; }
      if (b.dataset.next) {
        const [event, match, label] = b.dataset.next.split("|");
        const r = await change(() => CS.app("PUT", "machines/next", { event, match }), b);
        if (r) { CS.toast(r.note ? CS.sentence(r.note) : `${label} is tracked next.`, { kind: r.note ? "warn" : "good" }); now(); }
        return;
      }
      if (b.dataset.retry) {
        const [event, match, label] = b.dataset.retry.split("|");
        if (await change(() => CS.app("DELETE", `machines/failures/${encodeURIComponent(event)}/${encodeURIComponent(match)}`), b)) { CS.toast(`${label} is tried again.`, { kind: "good" }); now(); }
        return;
      }
      const a = b.dataset.a, c = b.closest("[data-id]"), m = c && D.machines.find(x => x.id === c.dataset.id);
      if (a === "add") addSheet(now);
      else if (a === "resumeall") { if (await CS.pauseAll(false, b)) now(); }
      else if (!m) return;
      else if (a === "pause" || a === "resume") {
        const set = v => CS.app("PATCH", `machines/${m.id}`, { paused: v });
        if (!await change(() => set(a === "pause"), b)) return;
        if (a === "pause") CS.toast(m.now.some(x => x.match) ? `${m.name} finishes this match, then stops.` : `${m.name} takes no new match.`, { action: "Undo", fn: () => change(() => set(false)).then(now) });
        else CS.toast(`${m.name} takes matches again.`, { kind: "good" });
        now();
      }
      else if (a === "line") addSheet(now, m);
      else if (a === "log") location.hash = `#/machines/log/${m.log_role}`;
      else if (a === "options") optSheet(m, now);
    };
    if (what === "add" && admin() && !document.querySelector("dialog[open]")) addSheet(now);                // (one is open: the page was only drawn again)
  });

  /** run() every ms while it says true and the page is looked at; .now() at once */
  function poller(ms, run) {
    let t = 0, dead = false, busy = false;
    const stop = () => { dead = true; clearTimeout(t); document.removeEventListener("visibilitychange", vis); };
    const tick = async () => {
      clearTimeout(t); if (dead || busy) return;
      busy = true; let go = true;
      try { go = document.hidden || await run(); } catch (e) { console.error(e); } finally { busy = false; }
      if (!go) return stop();
      if (!dead) t = setTimeout(tick, ms);
    };
    const vis = () => { if (!document.hidden) tick(); };
    document.addEventListener("visibilitychange", vis); cleanup.push(stop);
    t = setTimeout(tick, ms);
    return { now: tick, stop };
  }

  // ================================================================ one machine's options
  const PRIO = [["first", "First"], ["normal", "Normal"], ["last", "Last"]];
  // what to do about a state, where the machine itself can't be told from here
  function advice(m) {
    // the machine is fine, this server lacks the file that finds the robots (the Client says so in its own line)
    if (m.state === "attention" && /server has no robot detector/.test(`${m.line} ${m.last_error || ""}`)) return `Nothing to do on that computer: the server has no robot detector yet. ${admin() ? `<a href="#/admin" data-x>Upload it in Admin, Status</a>.` : "An admin can upload it in Admin, Status."}`;
    if (m.state === "offline" && m.kind === "client" && !m.waiting_key) return "Is it awake, plugged in and on the Wi-Fi? It carries on by itself once it can reach the server. Its match goes to another machine after 10 minutes.";
    if (m.state === "attention" && m.kind === "client") return "On that computer: open Cyber-Scout, then This device. “Help with this computer” says what is missing.";
    if (m.state === "attention" && m.kind === "gpu") return "It starts again by itself after a while. Its log says what went wrong.";
    if (m.state === "offline" && m.kind !== "client") return `On the server, run ${CS.cmd("cyber-scout doctor")}: it says what is wrong and how to fix it.`;
    return "";
  }
  function optSheet(m, after) {
    const c = m.can || {}, tip = advice(m), sp = speedTxt(m);
    const rows = [["Now", m.line], ["Speed", cap(sp)], ["Today", m.done_today ? `${n1(m.done_today, "match")} done` : ""], ["Graphics card", m.gpu && !m.name.includes(m.gpu) ? m.gpu : ""],
      ["Works as", m.kind === "client" ? m.mode === "clip" ? "Recording only: records the livestream and sends the clips" : "Tracking: follows the robots in the match video" : ""],
      ["Last heard", m.last_seen ? `${dur(D.now - m.last_seen)} ago` : ""], ["Computer", m.platform || ""], ["Client version", m.kind === "client" ? m.version || "" : ""], ["Last problem", m.last_error || ""]].filter(r => r[1]);
    const s = CS.sheet({ title: esc(m.name), html: `<div class="mc-opts">${tip ? `<p>${tip}</p>` : ""}<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      ${c.rename ? `<div><h3><label for="mcname">Name</label></h3><form><input class="csin" id="mcname" name="name" maxlength="64" value="${esc(m.name)}" autocomplete="off"><button type="submit">Save</button></form><div class="cserr" role="alert"></div></div>` : ""}
      ${c.priority ? `<fieldset class="st-sec" style="margin:0"><legend><h3>Gets the next match</h3></legend><div class="st-seg">${PRIO.map(([v, t]) => `<label><input type="radio" name="prio" value="${v}"${v === m.priority ? " checked" : ""}><span>${t}</span></label>`).join("")}</div><p class="st-why">First: your fastest laptop. Last: one that should only help when the others are busy.</p></fieldset>` : ""}
      <div class="actrow">${c.pause ? `<button type="button" data-o="pause">${m.paused ? "Resume" : "Pause"}</button>` : ""}${c.log ? `<button type="button" data-o="log">See its log</button>` : ""}${c.remove ? `<button type="button" data-o="line">New install line</button><button type="button" class="danger" data-o="remove">Remove</button>` : ""}</div></div>` });
    const f = s.body.querySelector("form"), err = s.body.querySelector(".cserr");
    if (f) f.onsubmit = async e => {
      e.preventDefault(); err.textContent = "";
      try { await CS.app("PATCH", `machines/${m.id}`, { name: f.name.value }); s.close(); CS.toast("Renamed.", { kind: "good" }); after(); } catch (x) { err.textContent = CS.sentence(x.message); }
    };
    s.body.querySelectorAll("[name=prio]").forEach(i => { i.onchange = async () => { if (await change(() => CS.app("PATCH", `machines/${m.id}`, { priority: i.value }))) { CS.toast(i.value === "normal" ? `${m.name} waits its turn.` : `${m.name} gets matches ${i.value}.`, { kind: "good" }); after(); } }; });
    s.body.onclick = async e => {
      const o = e.target.closest("[data-o]"); if (!o) return;
      if (o.dataset.o === "log") { s.close(); location.hash = `#/machines/log/${m.log_role}`; }
      else if (o.dataset.o === "line") { s.close(); addSheet(after, m); }
      else if (o.dataset.o === "pause") { if (await change(() => CS.app("PATCH", `machines/${m.id}`, { paused: !m.paused }), o)) { s.close(); CS.toast(m.paused ? `${m.name} takes matches again.` : `${m.name} takes no new match.`, { kind: "good" }); after(); } }
      else if (o.dataset.o === "remove") {
        s.close();
        if (!await CS.ask({ title: `Remove ${esc(m.name)}?`, html: `<p>It stops helping at once${m.now.length ? ", and its match goes to another machine" : ""}. What it tracked stays. To let it help again, add it as a new machine.</p>`, ok: "Remove", danger: true })) return;
        if (await change(() => CS.app("DELETE", `machines/${m.id}`))) { CS.toast(`${m.name} is removed.`, { kind: "good" }); after(); }
      }
    };
  }

  // ================================================================ add a machine: a name, one line, and it says when it's there
  const KEYS = {};                                       // machine id -> {key, exp}: shown once by the server, kept while this page is open
  const NEEDS = `<p>Any laptop or PC on Mac, Windows or Linux. With a good graphics card it tracks matches; without one it can still record the livestream. It works by itself, and you can keep using the computer.</p>`;
  async function lineFor(key) {
    const [url, ad] = await Promise.all([CS.shareUrl(`machines/key/${key}`), CS.addresses()]);
    const server = url.split("/#")[0]; let dl = ad && ad.downloads && ad.downloads.url, gone = false;
    // signed out (the usual case for the link): nobody says where the files are, so look where this page comes from. The key isn't sent
    if (!dl && !ad && CS.sync && CS.sync.mode === "client") dl = `${server}/downloads`;
    else if (!dl && !ad) {
      try { const r = await fetch("downloads/VERSION", { cache: "no-store", credentials: "omit" }); if (r.ok && !/html/.test(r.headers.get("content-type") || "")) dl = `${server}/downloads`; else gone = r.status >= 500; }
      catch (e) { gone = true; }
    }
    return { url, server, gone, lines: dl ? CS.installLines(dl, key, { server, process: true }) : null };
  }
  const noFiles = () => `<p class="ad-warn">${CS.icon("warn")}<span>This server doesn't have the program for laptops yet. On the server, in a terminal: ${CS.cmd("cyber-scout clients")} It fetches the program, or says what to do if there is none for this version. Then try again. Until then a laptop can still use the app in its browser, like a phone; it just can't help tracking.</span></p>${CS.noCmd("p", "ad-foot")}`;
  /** can this server hand the program to a laptop? Asked anew: somebody may have just fetched it (the kept answer is corrected in place) */
  async function hasFiles() {
    const a = await CS.addresses(); if (!a || a.downloads && a.downloads.url) return true;                  // (nobody knows: go on, the line says it)
    const n = await CS.app("GET", "addresses", undefined, { timeout: 6000 }).catch(() => null); if (n) Object.assign(a, n);
    return !!(a.downloads && a.downloads.url);
  }

  async function addSheet(after, m0) {
    if (!await hasFiles()) {                               // without the program a line is of no use: only that, and how to get it
      const s = CS.sheet({ title: m0 ? esc(m0.name) : "Add a machine", cls: "adddev", html: `${noFiles()}<div class="sh-acts"><button type="button" class="primary" data-again>Try again</button></div>`, onClose: after });
      const b = s.body.querySelector("[data-again]");
      b.onclick = async () => { b.disabled = true; const ok = await hasFiles(); b.disabled = false; if (!ok) return CS.toast("It still isn't there.", { kind: "warn" }); s.close(); addSheet(after, m0); };
      return;
    }
    const s = CS.sheet({ title: m0 ? esc(m0.name) : "Add a machine", cls: "adddev", html: m0 ? `<p class="muted" role="status">Making its line…</p>` : `${NEEDS}
      <form class="csform" style="max-width:none"><label>Name <span class="hint">so you can tell it from the others</span><input name="name" required maxlength="64" placeholder="Sam's laptop" autocomplete="off"></label>
      <button type="submit" class="primary">Make its line</button><div class="cserr" aria-live="polite"></div></form>`, onClose: after }), b = s.body;
    if (m0) { const k = KEYS[m0.id]; (k && k.exp > Date.now() / 1000 && m0.waiting_key ? Promise.resolve(k) : newKey(m0.id)).then(k2 => show(m0.id, m0.name, k2), x => { b.innerHTML = `<p role="alert">${esc(CS.sentence(x.message))}</p>`; }); }
    else { CS.form(b, async d => { const r = await CS.app("POST", "machines", { name: d.name }); show(r.id, r.name, KEYS[r.id] = { key: r.key, exp: r.expires_at }); }, { busy: "One moment…" }); b.querySelector("input").focus(); }
    async function newKey(id) { const r = await CS.app("POST", `machines/${id}/key`); return KEYS[id] = { key: r.key, exp: r.expires_at }; }

    async function show(id, name, k) {
      const { url, lines } = await lineFor(k.key), note = await CS.linkNote(url);
      if (!b.isConnected) return;
      const rejoin = m0 && !m0.waiting_key;
      s.dlg.querySelector("h2").textContent = name;
      // on a phone the line is of no use where it is: it has to get to that computer, so sending it comes first
      const phone = matchMedia("(pointer: coarse)").matches;
      const send = phone ? `<div class="mc-send"><h3>Send it to that computer</h3><p>The link shows the line to paste there.</p><div class="ad-b"><button type="button" class="primary" data-share>Send the link</button><button type="button" data-link>Copy link</button></div></div>`
        : `<details class="fold mc-send"><summary><b>Someone else does it?</b><span class="fold-s">send a link</span></summary><p>The link shows the line to paste on that computer.</p><div class="ip-qr"><div class="ad-code"></div><div class="ad-b"><button type="button" data-link>Copy link</button></div></div></details>`;
      b.innerHTML = `<div data-how>${note}${!lines ? `<p role="alert">The server can't be reached, so the line isn't here yet. Check the network, then try again.</p>` : phone ? send : ""}${lines ? `<div data-lines${phone ? ' style="margin-top:var(--sp-4)"' : ""}></div>` : ""}</div>
        <ol class="mc-steps" aria-live="polite" data-steps></ol>
        <div data-how>${lines && !phone ? send : ""}<p class="ad-foot">The line works once, until ${esc(CS.fmtWhen(k.exp, { day: true }))}. It only lets a computer process matches: nobody can sign in with it.${rejoin ? " Until it is used, the computer stays connected as it is." : ""}</p></div>`;
      if (lines) {
        CS.installPick(b.querySelector("[data-lines]"), lines, { lead: `<h3>${phone ? "Or paste it yourself" : `On ${esc(name)}`}</h3>` });
        const q = b.querySelector(".ad-code"); if (q) q.appendChild(CS.qr(url, { size: 148, label: "QR code: the page with the line to paste" }));
        b.querySelector("[data-link]").onclick = e => CS.copy(url, e.currentTarget);
        const sh = b.querySelector("[data-share]"); if (sh) sh.onclick = e => CS.share({ title: `Let ${name} help with matches`, text: `Open this on ${name}:`, hash: `machines/key/${k.key}` }, e.currentTarget);
      }
      const box = b.querySelector("[data-steps]"), t0 = m0 && m0.last_seen || 0;
      const paint = () => {
        const m = D && D.machines.find(x => x.id === id), inn = m && !m.waiting_key && (!rejoin || (m.last_seen || 0) > t0 + 1 && m.state !== "offline"), run = inn && m.state !== "attention" && m.state !== "offline";
        const ready = inn && CS.machineReady(m), bad = inn && m.state === "attention";
        const li = (cls, t, sub) => `<li class="${cls}"><i>${cls === "ok" ? CS.icon("check") : ""}</i><span><b>${t}</b>${sub}</span></li>`;
        if (inn && b.querySelector("[data-how]")) { b.querySelectorAll("[data-how]").forEach(x => x.remove()); b.insertAdjacentHTML("beforeend", `<div class="sh-acts"><button type="button" class="primary" data-x>Done</button></div>`); }      // the line is used up
        put(box, li(inn ? "ok" : "now", inn ? "Connected" : "Waiting for it to connect", inn ? esc([m.gpu ? `Graphics card: ${m.gpu}` : "", m.platform || ""].filter(Boolean).join(" · ")) || "It is on the list now." : "This updates by itself once the line has run.")
          + li(ready ? "ok" : bad ? "warn" : run ? "now" : "", ready ? "Set up" : "Sets itself up and measures how fast it is", ready ? esc(cap(speedTxt(m)) || (m.mode === "clip" ? "Recording only." : "Ready.")) : bad ? esc(m.line) : inn ? `${esc(m.state === "idle" ? "It starts in a moment" : m.report_line || m.line)}`.replace(/[.…]*$/, ".") + " Keep it on, with the lid open, until this is ticked." : "Takes a few minutes, once.")
          + li(ready ? "ok" : "", ready ? m.now.length ? "At work" : "Takes the next match by itself" : "Then takes matches by itself", ready ? `${esc(m.line)}. You can close this.` : "Nobody has to sit next to it."));
        return true;
      };
      paint();
      const live = poller(3000, async () => { if (!b.isConnected) return false; await load(); return paint(); });
      s.dlg.addEventListener("close", live.stop);
      const c = b.querySelector("[data-line]"); if (c) c.focus();
    }
  }

  // ---------------------------------------------------------------- the link of "Add a machine", opened on that computer
  // Works without an account: whoever sits at that computer rarely has one. The key only ends up in the line to paste.
  // other: the server the key is for when it isn't this one. A link must not make this page show a line that runs a script from
  // somewhere else, so it leads there instead.
  async function keyPage(key, other) {
    const here = CS.here(), ok = /^M(-[0-9A-Z]{4}){4}$/i.test(key || ""), me = !!CS.user;
    crumbs([...(me ? [["Machines", "#/machines"]] : []), ["Add this computer"]]); $updated.textContent = "";
    if (ok && other) {
      $app.innerHTML = `<div class="card adddev" style="max-width:640px"><h1>Let this computer help with matches</h1><p>This key is for another Cyber-Scout server: <b>${esc(CS.sync.host(other))}</b>. Go on there if that is your team's.</p>
        <div class="ad-b"><a class="cmp-btn" href="${esc(`${other}/#/machines/key/${key.toUpperCase()}`)}">Open it there</a></div></div>`;
      return;
    }
    const r = ok ? await lineFor(key.toUpperCase()) : null; if (!here()) return;
    const phone = /Android|iPhone|iPad/.test(navigator.userAgent), say = t => `<p class="ad-warn">${CS.icon("warn")}<span>${t}</span></p>`;
    $app.innerHTML = `<div class="card adddev" style="max-width:640px"><h1>Let this computer help with matches</h1>${!ok ? `<p>This link isn't complete. Ask for a new one.</p>`
      : `${phone ? `${say("This is for a laptop or PC. Open the link there.")}<div class="ad-b" style="margin-bottom:var(--sp-3)"><button type="button" class="primary" data-share>Send the link</button></div>` : ""}${r.lines ? `<div data-lines></div><p class="ad-foot">It installs itself, starts when the computer starts, and stops taking matches when you pause it. The line works once. To take it off again, open Cyber-Scout on that computer: This device, Uninstall.</p>`
        : r.gone ? say("The server can't be reached, so its line isn't here yet. Check the network, then open the link again.") : admin() ? noFiles() : say("This server doesn't have the program for laptops yet. Tell the admin who sent you the link.")}`}
      ${me ? `<p style="margin-top:var(--sp-3)"><a href="#/machines">See all machines</a></p>` : ""}</div>`;
    if (r && r.lines) CS.installPick($app.querySelector("[data-lines]"), r.lines, { lead: "<p>Paste one line. It sets itself up and takes matches by itself; you can keep using the computer.</p>" });
    const sh = $app.querySelector("[data-share]"); if (sh) sh.onclick = e => CS.share({ title: "Let this computer help with matches", hash: `machines/key/${key}` }, e.currentTarget);
  }
  /** sync.js: a machine key opened or pasted on the Connect page */
  CS.machineLine = (key, other) => keyPage(key, other);

  // ---------------------------------------------------------------- the live log of the server's own machines (admin.js)
  async function logPage(role) {
    const here = CS.here();
    crumbs([["Machines", "#/machines"], ["Log"]]); $updated.textContent = "";
    if (!CS.platform || !admin()) { $app.innerHTML = `<div class="empty"><b>Only admins can read the log</b><a href="#/machines">All machines</a></div>`; return; }
    await CS.need("admin"); if (!here()) return;
    await CS.machineLog($app, role || "worker");
  }
})();
