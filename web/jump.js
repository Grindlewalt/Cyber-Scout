"use strict";
// jump.js: type a team, a match or a page and go there. "/" or Ctrl+K (Cmd+K) on any page, or the search button in the toolbar.
//   CS.jump.open(prefill)   open the box, optionally with something typed already
//   CS.jump.find(q, D)      the results for a text (D = what load() gives); no page needed, so tests use it
// Everything comes from event.json and schedule.json, which every page already keeps, so it works offline too. A team's
// result carries what people want next: its page, how to defend it, its last match, a comparison.
(function () {
  const H = s => esc(s), tn = k => (k || "").replace("frc", "");
  const RECENT = 8, REC = ev => "cs:recent:" + ev;
  // other words people type for a page (its name is matched anyway; one word is enough, "add a laptop" needs all of its own)
  const WORDS = { dash: "home start next match queue plan strategy", schedule: "match list times when results scores", teams: "robots specs numbers scouting list capabilities", rankings: "standings rp ranking points season goal district leaderboard",
    defense: "defend defenders block", notes: "comments pit scouting write", picklist: "picks alliance selection draft star do not pick dnp taken", compare: "versus vs side by side", odds: "alliance selection chances captain simulation",
    machines: "laptops gpu graphics card computers render tracking recording processing start helping pause resume worker log speed", sources: "streams youtube twitch cameras calibration field box url link upload", fixes: "identity wrong robots bumper numbers corrections",
    admin: "server status health disk storage space backup working", activity: "log history undo revert who changed lockdown read-only", settings: "settings preferences theme colours colors dark light mode layout sidebar offline save saved copy download wifi wi-fi connection sync install app client videos",
    words: "help glossary terms meaning definitions explain" };
  const EXTRA = [
    { label: "Event brief", icon: "print", href: ev => `#/${ev}/brief`, k: "print paper one page summary pdf", ev: true, show: () => !!CS.routes.brief },
    { label: "My account", icon: "account", href: () => "#/account", k: "password username name sign out log out logout login profile", show: () => !!CS.user },
    { label: "Add another device", icon: "device", href: () => "#/account", k: "invite phone laptop tablet qr code key link install client app offline", show: () => !!CS.user && !!CS.addDevice },
    { label: "Teammates", icon: "teams", href: () => "#/admin/users", k: "admin add people users accounts invites roles reset password qr code key link sign in", admin: true },
    { label: "Invite someone", icon: "key", href: () => "#/admin/users", k: "admin new teammate link qr code connection key add person user", admin: true },
    { label: "Competitions", icon: "schedule", href: () => "#/admin/events", k: "admin add events follow", admin: true },
    { label: "Server settings", icon: "admin", href: () => "#/admin/settings", k: "admin tba api key team number goal pause address https port env", admin: true },
    { label: "Server status", icon: "admin", href: () => "#/admin", k: "admin health working checks disk storage space backup recorder tracker", admin: true },
    { label: "Updates", icon: "admin", href: () => "#/admin/updates", k: "admin upgrade new version release roll back", admin: true },
    { label: "Server log", icon: "machines", href: () => "#/machines/log/worker", k: "admin logs errors broken stuck worker tracker recorder", admin: true },
  ];

  // ---------------------------------------------------------------- what there is to find
  /** when a match starts: The Blue Alliance's own estimate while it still has to be played, as the Schedule says it (schedule.js), else the plan's time */
  const whenOf = (D, a, b) => { const t = (b && b.time) || (a && a.time) || null; return !D.ts && a && a.pred && a.state !== "done" && !a.winner && Math.abs(a.pred - (t || a.pred)) < 4 * 3600 ? a.pred : t; };
  async function load(ev) {
    const D = { ev, ts: ev ? CS.asofGet(ev) : null, teams: [], ms: [], us: null, scout: null, ok: false, comps: (await CS.comps()) || [] };
    if (!ev) return D;
    const [e, s] = await Promise.all([api(`${ev}/event.json`).catch(() => null), api(`${ev}/schedule.json`).catch(() => null)]);
    D.ok = !!e; D.name = e && (e.short_name || e.name) || ev; D.teams = (e && e.teams) || []; D.us = (s && s.team) || null;
    const S = Object.fromEntries(((s && s.matches) || []).map(m => [m.key, m]));
    const row = (k, a, b) => {
      const score = c => a && a[c] && a[c].score != null && a[c].score >= 0 ? a[c].score : b && b.result && b.result[c] != null && b.result[c] >= 0 ? b.result[c] : null;
      const m = { key: k, label: (a || b).label, short: (a || b).short || shortKey(k), time: whenOf(D, a, b), red: a ? a.red.teams : b.red, blue: a ? a.blue.teams : b.blue,
        rs: score("red"), bs: score("blue"), replay: !!a && a.state === "done", p_red: b && b.pred ? b.pred.p_red : null };
      m.played = m.rs != null && m.bs != null && !(D.ts && m.time && +m.time + 150 > +D.ts);              // a past moment is on: what came after it hasn't happened
      return m;
    };
    const EM = Object.fromEntries(((e && e.matches) || []).map(m => [m.key, m]));
    D.ms = [...new Set([...Object.keys(EM), ...Object.keys(S)])].map(k => row(k, EM[k], S[k])).sort((a, b) => (a.time || 9e12) - (b.time || 9e12));
    return D;
  }
  const has = (m, t) => m.red.includes(t) || m.blue.includes(t);
  const lastOf = (D, t) => D.ms.filter(m => m.played && (!t || has(m, t))).pop();
  const nextOf = (D, t) => D.ms.find(m => !m.played && (!t || has(m, t)));

  // ---------------------------------------------------------------- results: {id, a, title, sub, val, href, acts:[{label, icon, href}], text?}
  function teamItem(D, t) {
    const s = D.scout && D.scout.by[t.key], r = s && s.rating, rank = D.ts ? s && s.rank : t.rank, last = lastOf(D, t.key), next = nextOf(D, t.key), base = `#/${D.ev}`;
    const bits = [rank != null ? `rank ${rank}` : "", r && r.blend != null ? `our rating ${Math.round(r.blend)}${r.sd != null ? ` ± ${Math.round(r.sd)}` : ""}` : "", next ? `next ${next.short}` : ""].filter(Boolean);
    return { id: "t:" + t.key, a: CS.icon("teams"), title: `${tn(t.key)} ${t.nickname || ""}`, tag: t.key === D.us ? "us" : "", sub: H(bits.join(" · ")), href: `${base}/t/${t.key}`, acts: [
      { label: "Team page", href: `${base}/t/${t.key}` }, t.key !== D.us && { label: "How to defend", href: `${base}/selection/defense/${t.key}` },
      last && { label: `Last match: ${last.short}`, href: `${base}/match/${last.key}` }, { label: "Compare", href: cmpHref(D, t.key), cmp: t.key }].filter(Boolean) };
  }
  /** Compare: the teams already collected plus this one; with none, us and this one */
  function cmpHref(D, key) {
    let l = []; try { l = [...((CS.compare && CS.compare.get(D.ev)) || [])]; } catch (e) { }
    l = l.filter(k => k !== key); if (!l.length && D.us && D.us !== key) l = [D.us];
    return `#/${D.ev}/selection/compare/${[...l.slice(-3), key].map(tn).join(",")}`;
  }
  const side = (l, c, us) => `<span class="t ${c}">${l.map(t => t === us ? `<b>${tn(t)}</b>` : tn(t)).join(" ")}</span>`;
  function matchItem(D, m) {
    const win = m.played ? (m.rs > m.bs ? "red won" : m.bs > m.rs ? "blue won" : "tie") : "", base = `#/${D.ev}`;
    const val = m.played ? `${m.rs}–${m.bs}<small>${win}</small>` : m.time ? `${H(CS.fmtWhen(m.time))}${m.p_red != null ? `<small>${m.p_red >= .5 ? "red" : "blue"} ${Math.round(Math.max(m.p_red, 1 - m.p_red) * 100)}%</small>` : ""}` : "";
    return { id: "m:" + m.key, a: CS.icon("play"), title: m.label || m.short, tag: D.us && has(m, D.us) ? "ours" : "", sub: `${side(m.red, "r", D.us)} v ${side(m.blue, "b", D.us)}`, val, href: `${base}/match/${m.key}`, acts: [
      { label: "Match page", href: `${base}/match/${m.key}` }, m.replay && { label: "Replay", href: `${base}/m/${m.key}` }, CS.routes.brief && { label: "Brief", href: `${base}/brief/${m.key}` }].filter(Boolean) };
  }
  function pages(D, all) {
    const ok = i => all || !CS.navAllowed || CS.navAllowed(i), admin = all || !!(CS.platform && CS.user && CS.can("admin"));
    return CS.navItems.filter(i => i.key && (D.ev || i.global) && ok(i) && (!i.show || i.show(D.ev))).sort((a, b) => a.order - b.order)
      .map(i => ({ id: "p:" + i.key, a: CS.icon(i.icon), title: i.label, sub: "", href: i.href(D.ev, i.replay ? D.ts : null), words: WORDS[i.key] || "" }))
      .concat(EXTRA.filter(x => (!x.ev || D.ev) && (!x.admin || admin) && (!x.show || x.show())).map(x => ({ id: "x:" + x.label, a: CS.icon(x.icon), title: x.label, sub: "", href: x.href(D.ev), words: x.k })));
  }
  /** 0 = starts with it, 1 = a word starts with it, 2 = somewhere inside, null = no */
  const fit = (text, q) => { const s = String(text || "").toLowerCase(), i = s.indexOf(q); return i < 0 ? null : i === 0 ? 0 : /[^a-z0-9]/.test(s[i - 1]) ? 1 : 2; };
  /** a page for what was typed: 0-1 its name, 2-3 its other words, 4 every word of "add a laptop" is one of its words ("cameras" finds
   *  "camera", small words don't count) */
  const SMALL = /^(a|an|the|to|my|our|how|do|does|i|on|in|of|for|is|it|what|where|with|and|this|me)$/, stem = w => w.length > 3 ? w.replace(/s$/, "") : w;
  function pageFit(p, q) {
    const a = fit(p.title, q), b = fit(p.words, q); if (a != null && a < 2) return a; if (b != null && b < 2) return 2 + b;
    const all = `${p.title} ${p.words}`.toLowerCase().split(/[^a-z0-9]+/), typed = q.split(/[^a-z0-9]+/).filter(w => w && !SMALL.test(w)).map(stem);
    return typed.length && typed.every(t => all.some(w => w.startsWith(t))) ? 4 : null;
  }
  const best = (l, score, n) => l.map(x => [score(x), x]).filter(x => x[0] != null).sort((a, b) => a[0] - b[0]).slice(0, n).map(x => x[1]);

  function find(q, D) {
    q = String(q || "").trim().toLowerCase().replace(/\s+/g, " "); if (!q) return [];
    const digits = /^(?:frc ?)?(\d{1,5}[a-z]?)$/.exec(q), out = [];
    // teams by number (whole number first), else by name
    const byNum = digits ? best(D.teams, t => { const n = tn(t.key).toLowerCase(); return n === digits[1] ? 0 : n.startsWith(digits[1]) ? 1 : null; }, 6) : [];
    const byName = !digits && q.length > 1 ? best(D.teams, t => fit(t.nickname, q), 6) : [];
    // matches: "q4" lists Q4, then Q40-Q49; "sf" and "f" list theirs; "43" is Qual 43
    const mm = /^(?:(q|qm|qual|quals|match|sf|semi|semis|f|final|finals)[ .-]*(\d{0,3})|(\d{1,3}))$/.exec(q);
    let ms = [];
    if (mm && D.ev) {
      const lv = mm[3] ? "qm" : /^s/.test(mm[1]) ? "sf" : /^f/.test(mm[1]) ? "f" : "qm", n = mm[3] || mm[2];
      ms = best(D.ms, m => { const x = new RegExp(`_${lv}(\\d+)(?:m(\\d+))?$`).exec(m.key); if (!x) return null; const no = lv === "f" ? x[2] : x[1]; return !n || no === n ? 0 : mm[3] ? null : no.startsWith(n) ? 1 : null; }, n || lv !== "qm" ? 8 : 5);
    }
    if (!ms.length && D.ev && CS.matchKeyOf) { const k = CS.matchKeyOf(D.ev, q); ms = D.ms.filter(m => m.key === k); }
    const T = byNum.concat(byName).map(t => teamItem(D, t)), M = ms.map(m => matchItem(D, m));
    out.push(...(digits && digits[1].length > 2 ? [...T, ...M] : [...M, ...T]));
    if (!digits) {
      const say = [["next match", nextOf(D, D.us)], ["last match", lastOf(D, D.us)]].filter(([w, m]) => m && q.length > 2 && w.startsWith(q)).map(([w, m]) => Object.assign(matchItem(D, m), { title: `${w === "next match" ? "Next" : "Last"}: ${m.label || m.short}` }));
      out.unshift(...say);
      const P = best(pages(D), p => pageFit(p, q), 5), W = q.length < 2 ? [] : best(Object.entries(CS.terms || {}), ([k, t]) => { const s = [fit(t.name, q), fit(t.short, q), fit(k, q)].filter(x => x != null && x < 2); return s.length ? Math.min(...s) : null; }, 2);
      const term = ([k, t]) => ({ id: "w:" + k, a: CS.icon("book"), title: t.name, sub: H(t.how), href: "#/words", text: true });
      // the word itself ("bump") comes before a page that only has something like it among its other words ("bumper")
      const exact = W.length && [W[0][0], W[0][1].name.toLowerCase(), W[0][1].short.toLowerCase()].includes(q) && !(P[0] && pageFit(P[0], q) < 2) ? W.shift() : null;
      if (exact) out.push(term(exact));
      out.push(...P, ...best(D.comps.filter(c => c.key !== D.ev), c => q.length < 3 ? null : fit(c.name, q) ?? fit(c.key, q), 3).map(c => ({ id: "c:" + c.key, a: CS.icon("schedule"), title: c.name, sub: "Another competition", href: `#/${c.key}` })));
      out.push(...W.map(term));
    }
    return out;
  }

  // ---------------------------------------------------------------- opened lately (this device, per competition)
  const recent = ev => { const l = lsGet(REC(ev), []); return Array.isArray(l) ? l.filter(x => typeof x === "string") : []; };
  addEventListener("cs:route", e => {
    const [ev, s, a, b] = e.detail.p, k = (a || "").split("?")[0];
    const id = (s === "t" || s === "teams") && /^frc\d+[A-Z]?$/.test(k) ? "t:" + k : s === "selection" && a === "defense" && /^frc\d+[A-Z]?$/.test(b || "") ? "t:" + b : ["match", "m", "a"].includes(s) && k ? "m:" + k : null;
    if (id) lsSet(REC(ev), [id, ...recent(ev).filter(x => x !== id)].slice(0, RECENT));
  });
  function recentItems(D) {
    const T = Object.fromEntries(D.teams.map(t => [t.key, t])), M = Object.fromEntries(D.ms.map(m => [m.key, m]));
    return recent(D.ev).map(id => id[0] === "t" && T[id.slice(2)] ? teamItem(D, T[id.slice(2)]) : id[0] === "m" && M[id.slice(2)] ? matchItem(D, M[id.slice(2)]) : null).filter(Boolean).slice(0, 5);
  }

  // ---------------------------------------------------------------- the box
  let B = null;       // {dlg, inp, list, D, items, on}
  function rowHtml(x, i, acts) {
    return `<div class="jp-r" role="listitem" data-i="${i}"><a class="lrow" href="${H(x.href)}"><span class="lr-a">${x.a}</span><span class="lr-m"><b>${H(x.title)}${x.tag ? ` <span class="pill">${x.tag}</span>` : ""}</b>${x.sub ? `<small${x.text ? ' class="jp-text"' : ""}>${x.sub}</small>` : ""}</span>${x.val ? `<span class="lr-v">${x.val}</span>` : ""}</a>
      ${x.acts && acts ? `<div class="actrow">${x.acts.map(a => `<a class="cmp-btn" href="${H(a.href)}"${a.cmp ? ` data-cmp="${H(a.cmp)}"` : ""}>${H(a.label)}</a>`).join("")}</div>` : ""}</div>`;
  }
  /** nothing typed: our next match (or the last one) with its six teams, then what was opened lately */
  function emptyHtml(D) {
    const next = nextOf(D, D.us), m = next || lastOf(D, D.us) || nextOf(D) || lastOf(D), rec = B.items = recentItems(D);
    const chip = c => t => `<button type="button" class="${c}${t === D.us ? " us" : ""}" data-team="${H(tn(t))}" aria-label="Team ${H(tn(t))}, ${c === "r" ? "red" : "blue"}${t === D.us ? ", us" : ""}">${H(tn(t))}</button>`;
    return (m ? `<div class="jp-h">${next && D.us ? "Our next match" : m.played ? (D.us && has(m, D.us) ? "Our last match" : "Last match") : "Next match"}</div>
        <div class="jp-next"><a href="#/${H(D.ev)}/match/${H(m.key)}">${H(m.label || m.short)} <small>${m.played ? `red ${m.rs} – ${m.bs} blue` : m.time ? H(CS.fmtWhen(m.time)) : ""}</small></a>${CS.routes.brief ? `<a class="jp-br" href="#/${H(D.ev)}/brief/${H(m.key)}">Brief</a>` : ""}<div class="jp-six">${m.red.map(chip("r")).join("")}${m.blue.map(chip("b")).join("")}</div></div>` : "")
      + (rec.length ? `<div class="jp-h">Opened lately</div><div role="list">${rec.map((x, i) => rowHtml(x, i)).join("")}</div>` : m ? "" : `<div class="jp-none"><b>${D.ev && !D.ok ? "The team list isn't on this device yet" : "Type a page, like “picklist”"}</b>${D.ev && !D.ok ? "Teams and matches can be found once this competition has loaded once." : ""}</div>`);
  }
  function draw() {
    const { D, inp, list } = B, q = inp.value.trim();
    if (!D) { list.innerHTML = `<div class="jp-none">Loading teams and matches…</div>`; return; }
    if (!q) { list.innerHTML = emptyHtml(D); B.on = -1; B.say.textContent = ""; return; }
    B.items = find(q, D); B.on = 0;
    const ql = q.toLowerCase(), other = B.items.length ? null : best(pages(D, true), p => pageFit(p, ql), 1)[0];          // (a page this person can't open: say so, not "nothing found")
    list.innerHTML = B.items.length ? `<div role="list">${B.items.map((x, i) => rowHtml(x, i, i === 0 || B.items.filter(y => y.acts).length <= 3)).join("")}</div>`
      : other ? `<div class="jp-none"><b>${H(other.title)} isn't open to your account</b>Ask an admin of your team.</div>`
      : `<div class="jp-none"><b>Nothing found for “${H(q)}”${D.ev && D.ok ? ` at ${H(D.name)}` : ""}</b>${D.ev && !D.ok ? "The team list isn't on this device yet. " : ""}Try a team number (2910), a match (q43) or a page (picklist).</div>`;
    B.say.textContent = B.items.length ? `${B.items.length} result${B.items.length === 1 ? "" : "s"}. First: ${B.items[0].title}` : B.list.textContent;
    list.scrollTop = 0; mark();
  }
  function mark() {
    B.list.querySelectorAll(".jp-r").forEach(r => {
      const i = +r.dataset.i, on = i === B.on; r.classList.toggle("on", on);
      if (on && B.items[i].acts && !r.querySelector(".actrow")) r.outerHTML = rowHtml(B.items[i], i, true).replace('class="jp-r"', 'class="jp-r on"');      // the row you're on shows what it can do
    });
    const r = B.list.querySelector(".jp-r.on"); if (r) r.scrollIntoView({ block: "nearest" });
  }
  function go(href, cmp) {
    if (cmp && CS.compare && CS.compare.add) try { CS.compare.add(B.D.ev, cmp); } catch (e) { }
    close(); if (location.hash === href) route(false); else location.hash = href;
  }
  function open(prefill) {
    if (CS.platform && !CS.user) return;                                    // signed out: nothing to find
    if (B) { if (prefill != null) { B.inp.value = prefill; draw(); } B.inp.focus(); return; }
    const opener = document.activeElement, dlg = document.createElement("dialog"); dlg.className = "jumpbox"; dlg.setAttribute("aria-label", "Find a team, match or page");
    dlg.innerHTML = `<div class="jp-in">${CS.icon("search")}<input type="search" aria-label="Team number or name, match, or page" placeholder="2910, q43, picklist…" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go">
        <button type="button" class="tb-btn" data-x aria-label="Close">${CS.icon("close")}</button></div><div class="jp-list"></div><span class="vh" role="status"></span>
      <div class="jp-k"><span><kbd>↑</kbd> <kbd>↓</kbd> choose</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>`;
    document.body.appendChild(dlg);
    const me = B = { dlg, inp: dlg.querySelector("input"), list: dlg.querySelector(".jp-list"), say: dlg.querySelector("[role=status]"), D: null, items: [], on: -1 };
    B.inp.value = prefill || "";
    dlg.addEventListener("close", () => { dlg.remove(); if (B === me) B = null; if (me.gone) $app.focus({ preventScroll: true }); else if (opener && opener.isConnected && opener.focus) opener.focus({ preventScroll: true }); });
    let down = false; dlg.addEventListener("pointerdown", e => { down = e.target === dlg; });
    dlg.addEventListener("click", e => {
      if ((e.target === dlg && down) || e.target.closest("[data-x]")) return close();
      const t = e.target.closest("[data-team]"), a = e.target.closest("a[href]");
      if (t) { B.inp.value = t.dataset.team; draw(); if (!matchMedia("(pointer: coarse)").matches) B.inp.focus(); return; }
      if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); me.gone = true; go(a.getAttribute("href"), a.dataset.cmp); }
    });
    B.inp.oninput = draw;
    dlg.addEventListener("keydown", e => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const n = B.items.length; if (n) { B.on = ((B.on < 0 && e.key === "ArrowUp" ? n : B.on) + (e.key === "ArrowDown" ? 1 : n - 1)) % n; mark(); B.inp.focus(); } }
      else if (e.key === "Enter" && e.target === B.inp) { e.preventDefault(); const x = B.items[Math.max(0, B.on)]; if (x && (B.inp.value.trim() || B.on >= 0)) { me.gone = true; go(x.href); } }
    });
    try { dlg.showModal(); } catch (e) { dlg.setAttribute("open", ""); }
    B.inp.focus(); B.inp.select(); draw();
    load(CS.curEv()).then(D => {
      if (B !== me) return; B.D = D; draw();
      if (D.ev) api(D.ts ? `${D.ev}/scout/${D.ts}.json` : `${D.ev}/scout.json`).then(s => { s.by = Object.fromEntries((s.teams || []).map(t => [t.team, t])); D.scout = s; if (B === me && B.on <= 0) draw(); }, () => { });
    });
  }
  function close() { if (B) { const d = B.dlg; if (d.open) d.close(); else d.remove(); B = null; } }
  CS.jump = { open, close, find, load };
  addEventListener("hashchange", close);

  document.addEventListener("keydown", e => {
    const k = (e.key || "").toLowerCase(), cmd = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && k === "k", slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (!cmd && !slash) return;
    const t = e.target, typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ""));
    if ((slash && typing) || (!B && document.querySelector("dialog[open]"))) return;
    e.preventDefault(); if (B && cmd) close(); else open();
  });

  // the toolbar button: a labelled field where there is room, an icon where there isn't
  const tb = document.getElementById("toolbar"), time = document.getElementById("timebar");
  if (tb) {
    const b = document.createElement("button"), mac = /Mac|iPhone|iPad/.test(navigator.platform || "");
    b.type = "button"; b.className = "jp-btn"; b.id = "jpbtn"; b.setAttribute("aria-label", "Find a team, match or page"); b.setAttribute("aria-haspopup", "dialog"); b.title = `Find a team, match or page (/ or ${mac ? "Cmd" : "Ctrl"}+K)`;
    b.innerHTML = `${CS.icon("search")}<span>Find a team or match</span><kbd aria-hidden="true">/</kbd>`;
    b.onclick = () => open();
    tb.insertBefore(b, time);
  }
})();
