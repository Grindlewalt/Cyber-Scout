"use strict";
// ready.js: "is this competition ready?" and "is the server healthy?" in one sentence, everywhere the same one.
// The server decides (server/readiness.py: GET events/<ev>/readiness, GET admin/health, session processing.worker); this
// file only shows it.
//   CS.readiness(ev)               -> Promise of the answer {ready, headline, next, checks, phase, at}, null when unknown
//   CS.readyStrip(el, ev, {full})  one line in el, kept fresh while it is on the page. Without `full` el stays empty when
//                                  there is nothing to say (all ready, or the competition is over); with it, it always
//                                  answers and folds out every check. {act(key)}: a button that points at the page you are on
//                                  calls it with the check's key instead of doing nothing
//   CS.readyChanged(ev)            call after changing something it checks (accepted a camera, drew the field box): asks again
//   CS.healthList(el, {short})     the server's own checks as an open list (Admin); admins. short (setup's last page, under the
//                                  competition's line): the server only, no headline, and what works is folded away
//   CS.workerLine()                the tracker's state as a sentence ("" before anyone signed in)
(function () {
  const css = document.createElement("style");
  css.textContent = `
  .rdy { --rc: var(--ink-2); border: 1px solid var(--line); border-radius: var(--r-m); background: var(--surface); }
  .rdy.ok { --rc: var(--good); } .rdy.bad, .rdy.warn { --rc: var(--caution); }
  .rdy.bad { border-color: var(--caution-line); } .rdy.bad .rdy-top { background: var(--caution-tint); border-radius: calc(var(--r-m) - 1px); } .rdy.bad:not(.slim) .rdy-top { border-radius: calc(var(--r-m) - 1px) calc(var(--r-m) - 1px) 0 0; }
  .rdy-top { display: flex; align-items: center; gap: var(--sp-2) var(--sp-3); padding: var(--sp-3) var(--sp-4); }
  .rdy-tx { flex: 1 1 auto; min-width: 0; display: grid; gap: 2px; } .rdy-tx b { font-size: var(--fs-callout); line-height: 1.3; text-wrap: balance; }
  .rdy-tx span { font-size: var(--fs-foot); color: var(--ink-2); max-width: 78ch; overflow-wrap: anywhere; }
  .rdy-top .cmp-btn { flex: none; } .rdy-top .cmp-btn .go { display: none; width: 18px; height: 18px; transform: rotate(-90deg); }
  .rdy-n { flex: none; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; color: var(--rc); border: 1.5px solid currentColor; background: var(--surface); }
  .rdy-n svg { width: 15px; height: 15px; stroke-width: 2.4; }
  .rdy-n.ok { --rc: var(--good); background: var(--good); border-color: var(--good); } .rdy-n.ok svg { color: var(--surface); }
  .rdy-n.waiting { --rc: var(--ink-3); border-style: dashed; } .rdy-n.warn { --rc: var(--caution); }
  .rdy-n.bad { --rc: var(--caution); background: var(--caution); border-color: var(--caution); } .rdy-n.bad svg { color: var(--surface); }
  /* the chain: every link has to hold for a match to be tracked. Closed, it is a row of small nodes; open, a list down the same line */
  .rdy-all { border-top: 1px solid color-mix(in srgb, var(--rc) 28%, var(--line)); }
  .rdy-all > summary { display: flex; align-items: center; gap: var(--sp-3); min-height: 36px; padding: 6px var(--sp-4); cursor: pointer; list-style: none; font-size: var(--fs-foot); font-weight: 600; color: var(--ink-2); }
  .rdy-all > summary::-webkit-details-marker { display: none; } .rdy-all > summary:hover { color: var(--ink); }
  .rdy-all > summary > svg { width: 14px; height: 14px; transition: transform .15s var(--ease); } .rdy-all[open] > summary > svg { transform: rotate(180deg); }
  .rdy-mini { display: flex; align-items: center; } .rdy-mini i { width: 10px; height: 10px; border-radius: 50%; border: 2px solid var(--ink-3); background: var(--surface); }
  .rdy-mini i + i { margin-left: 10px; position: relative; } .rdy-mini i + i::before { content: ""; position: absolute; right: calc(100% + 2px); top: 2px; width: 10px; height: 2px; background: var(--line-strong); }
  .rdy-mini .ok { background: var(--good); border-color: var(--good); } .rdy-mini .warn { border-color: var(--caution); } .rdy-mini .bad { background: var(--caution); border-color: var(--caution); }
  .rdy-list { list-style: none; margin: 0; padding: var(--sp-2) var(--sp-4) var(--sp-3); }
  .rdy-list li { display: grid; grid-template-columns: 26px minmax(0, 1fr) auto; gap: 0 var(--sp-3); align-items: start; padding: 9px 0; position: relative; }
  .rdy-list li + li::before { content: ""; position: absolute; left: 12px; top: -9px; height: 18px; width: 2px; background: var(--line-strong); }
  .rdy-list .rdy-n { position: relative; z-index: 1; }
  .rdy-list .t { min-width: 0; padding-top: 3px; } .rdy-list .t b { display: block; font-weight: 600; line-height: 1.35; } .rdy-list .t span { display: block; line-height: 1.45; font-size: var(--fs-foot); color: var(--ink-2); overflow-wrap: anywhere; }
  .rdy-list a { align-self: center; display: inline-flex; align-items: center; min-height: 36px; padding: 0 var(--sp-2); font-size: var(--fs-foot); font-weight: 600; white-space: nowrap; }
  .rdy-off { margin: 0; padding: var(--sp-2) var(--sp-4); font-size: var(--fs-foot); color: var(--ink-2); border-top: 1px solid var(--line); }
  /* one line above a page: small type, and on a phone the whole line is the link, so the page's own answer stays on the first screen */
  .rdy.slim .rdy-top { padding: var(--sp-2) var(--sp-3); } .rdy.slim .rdy-tx b { font-size: var(--fs-body); text-wrap: wrap; }
  .rdy.slim.waiting .rdy-tx b { font-weight: 500; color: var(--ink-2); } .rdy.slim .rdy-n { width: 22px; height: 22px; } .rdy.slim .rdy-n svg { width: 13px; height: 13px; }
  #gnotice:has(~ #readytop > .rdy.wk) .gn:not(.lk), #gnotice:has(~ #readytop > .rdy.wk):not(:has(.lk)) { display: none; }   /* the same news twice: this line has the button */
  @media (pointer: coarse) { .rdy-top .cmp-btn, .rdy-all > summary, .rdy-list a { min-height: 44px; } }
  @media (max-width: 560px) { .rdy-top { flex-wrap: wrap; align-items: flex-start; padding: var(--sp-3); } .rdy-tx { flex-basis: calc(100% - 26px - var(--sp-3)); } .rdy-top .cmp-btn { flex: 1 1 100%; justify-content: center; }
    .rdy.slim .rdy-top { position: relative; flex-wrap: nowrap; padding: 10px var(--sp-3); } .rdy.slim .rdy-tx { flex: 1 1 auto; }
    .rdy.slim .rdy-top:has(.cmp-btn) .rdy-tx span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
    .rdy.slim .cmp-btn, .rdy.slim .cmp-btn:hover { flex: none; align-self: center; min-height: 0; padding: 0; border: 0; background: none; color: var(--ink-2); } .rdy.slim .cmp-btn::after { content: ""; position: absolute; inset: 0; }
    .rdy.slim .cmp-btn .w { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); } .rdy.slim .cmp-btn .go { display: block; }
    .rdy-all > summary, .rdy-list { padding-left: var(--sp-3); padding-right: var(--sp-3); } }
  @media (prefers-reduced-motion: reduce) { .rdy-all > summary > svg { transition: none; } }`;
  document.head.appendChild(css);

  const CLOCK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v8.5l5 3"/></svg>`;
  const WORD = { ok: "Works", waiting: "Waiting, nothing to do", warn: "Worth a look", bad: "To do" };
  const st = s => WORD[s] ? s : "warn";
  const node = s => `<span class="rdy-n ${st(s)}">${st(s) === "waiting" ? CLOCK : CS.icon(st(s) === "ok" ? "check" : "warn")}<span class="vh">${WORD[st(s)]}:</span></span>`;
  // only pages of this app: a link is never taken from the answer as it is
  const local = u => typeof u === "string" && /^#\//.test(u) ? u : null;
  const admin = () => !!CS.platform && !!CS.user && CS.can("admin");

  // ---------------------------------------------------------------- data
  const last = {};                                         // ev -> {at, r}: what was answered last
  const busy = {};
  CS.readiness = ev => {
    if (!CS.platform || !CS.user || !ev) return Promise.resolve(null);
    const c = last[ev];
    if (c && Date.now() - c.at < 3000) return Promise.resolve(c.r);
    return busy[ev] = busy[ev] || CS.app("GET", `events/${encodeURIComponent(ev)}/readiness`).then(r => r && Array.isArray(r.checks) ? r : null, e => {
      if (e && (e.status === 404 || e.status === 405)) return null;        // an older server: no answer, pages say nothing
      throw e;
    }).then(r => { last[ev] = { at: Date.now(), r }; return r; }).finally(() => { delete busy[ev]; });
  };
  CS.readyChanged = ev => { delete last[ev]; dispatchEvent(new CustomEvent("cs:ready", { detail: ev })); };
  CS.workerLine = () => {
    const p = (CS.session && CS.session.processing) || CS.processing;
    if (!p) return "";
    if (p.worker && p.worker.line) return p.worker.line;
    return p.worker_down ? "This server's tracker isn't running." : p.paused ? "Tracking is paused." :      // (an older server)
      p.worker_seen ? "This server's tracker is running." : "This server's tracker hasn't reported yet.";
  };

  // ---------------------------------------------------------------- drawing
  const rows = cs => cs.map(c => `<li>${node(c.state)}<div class="t"><b>${esc(c.label)}</b><span>${esc(c.detail)}</span></div>${
    local(c.href) && st(c.state) !== "ok" && admin() ? `<a href="${esc(c.href)}" data-k="${esc(c.key)}" aria-label="Open: ${esc(c.label)}">Open</a>` : ""}</li>`).join("");
  const has = (r, s) => r.checks.filter(c => c.state === s), WELL = /^Everything is working\b/;       // (the server's sentence when nothing is wrong)
  /** the sign belongs to the sentence next to it: with nothing wrong and something still coming, the sentence is about that */
  const comes = r => has(r, "waiting").length > 0 && (r.ready == null ? !WELL.test(r.headline) : !r.ready);
  const kind = r => has(r, "bad").length ? "bad" : comes(r) ? "waiting" : r.next || (r.ready == null && has(r, "warn").length) ? "warn" : (r.ready ?? r.ok) ? "ok" : "waiting";
  function top(r) {
    const k = kind(r), w = has(r, "warn"), n = r.next || (k === "warn" ? w[0] : null), a = n && admin() && local(n.href);
    const sub = !n ? "" : k !== "bad" ? n.detail : n.detail + (admin() || /an admin/i.test(n.detail) ? "" : " An admin can fix this.");
    // "Everything is working." next to a warning sign says two things at once
    const head = k === "warn" && WELL.test(r.headline) ? `Working, with ${w.length === 1 ? "one thing" : `${w.length} things`} worth a look.` : r.headline;
    return `<div class="rdy-top">${node(k)}<div class="rdy-tx"><b>${esc(head)}</b>${sub ? `<span>${esc(sub)}</span>` : ""}</div>${
      a ? `<a class="cmp-btn${k === "bad" ? " primary" : ""}" href="${esc(n.href)}"><span class="w">${esc(n.action || "Open")}</span>${CS.icon("down", "go")}</a>` : ""}</div>`;
  }
  /** replace a part only when it changed: focus, the open list and screen readers stay where they are */
  const put = (el, html) => { if (el._h !== html) { el._h = html; el.innerHTML = html; } };

  /** run() now and again every (ms it returns) while el is on the page; at once when the tracker's state changes or the page is
   *  looked at again */
  function keep(el, run) {
    let t = 0, gone = false;
    const stop = () => { gone = true; clearTimeout(t); removeEventListener("cs:processing", soon); removeEventListener("cs:ready", soon); document.removeEventListener("visibilitychange", soon); };
    const tick = async () => {
      clearTimeout(t);
      if (gone) return;
      if (!el.isConnected || el._keep !== stop) return stop();
      const ms = document.hidden ? 60000 : await run().catch(() => 15000);
      if (!gone) t = setTimeout(tick, ms || 15000);
    };
    const soon = () => { if (!document.hidden) { clearTimeout(t); t = setTimeout(tick, 200); } };
    if (el._keep) el._keep();
    el._keep = stop;
    addEventListener("cs:processing", soon); addEventListener("cs:ready", soon); document.addEventListener("visibilitychange", soon);
    return tick();
  }

  CS.readyStrip = (el, ev, o) => {
    const full = !!(o && o.full);
    let box = null;
    const clear = () => { if (box) box.remove(); box = null; };
    return keep(el, async () => {
      let r, off = false;
      try { r = await CS.readiness(ev); } catch (e) { r = (last[ev] || {}).r; off = true; }
      if (!el.isConnected) return 0;
      // a copy the Client saved a while ago says nothing about now
      const old = r && Date.now() / 1000 - r.at > 900;
      if (!r || (old && !full)) { clear(); return off ? 30000 : 60000; }
      const quiet = !full && (r.phase === "after" || (r.ready && !(r.next && admin())));
      if (quiet) { clear(); return 60000; }
      if (!box) {
        box = document.createElement("section");
        box.setAttribute("aria-label", "Is it ready?");
        box.innerHTML = `<div class="rdy-a" role="status"></div>${full ? `<details class="rdy-all"><summary></summary><ol class="rdy-list"></ol></details>` : ""}<div class="rdy-z"></div>`;
        el.replaceChildren(box);
        if (o && o.act) box.addEventListener("click", e => {
          const a = e.target.closest("a[href]"), n = a && a.getAttribute("href") === location.hash && ((last[ev] || {}).r || {}).checks;
          if (!n) return;
          const c = a.dataset.k ? { key: a.dataset.k } : n.find(x => x.state === "bad") || n.find(x => x.state === "warn" && x.href === location.hash);
          if (c) { e.preventDefault(); o.act(c.key); }
        });
      }
      const first = r.checks.find(c => c.state === "bad");
      box.className = `rdy ${kind(r)}${full ? "" : " slim"}${first && first.key === "worker" ? " wk" : ""}`;
      put(box.querySelector(".rdy-a"), top(r));
      if (full) {
        const n = r.checks.filter(c => c.state === "ok").length;
        put(box.querySelector("summary"), `<span class="rdy-mini" aria-hidden="true">${r.checks.map(c => `<i class="${st(c.state)}"></i>`).join("")}</span>${n} of ${r.checks.length} checks done${CS.icon("down")}`);
        put(box.querySelector(".rdy-list"), rows(r.checks));
      }
      put(box.querySelector(".rdy-z"), off || old ? `<p class="rdy-off">As of ${esc(CS.fmtWhen(r.at))}: the server can't be reached right now.</p>` : "");
      return r.ready && !off ? 60000 : 15000;
    });
  };

  CS.healthList = (el, o) => {
    let r = null; const short = !!(o && o.short);
    return keep(el, async () => {
      let off = "";
      try { r = await CS.app("GET", "admin/health"); }
      catch (e) {
        if (e && (e.status === 403 || e.status === 404)) { el.innerHTML = `<p class="muted">${e.status === 403 ? "Only admins can see how the server is doing." : "This server is too old to check itself: update it in Admin."}</p>`; return 60000; }
        off = "The server can't be reached right now. Trying again.";
      }
      if (!el.isConnected) return 0;
      if (!r) { el.innerHTML = `<p class="muted" role="status">${esc(off)}</p>`; return 5000; }
      let box = el.querySelector(":scope > .rdy");
      if (!box) { box = document.createElement("section"); box.setAttribute("aria-label", "Server checks"); box.innerHTML = short ? `<ol class="rdy-list"></ol><details class="rdy-all"><summary></summary><ol class="rdy-list"></ol></details><div class="rdy-z"></div>`
        : `<div class="rdy-a" role="status"></div><div class="rdy-all"><ol class="rdy-list"></ol></div><div class="rdy-z"></div>`; el.replaceChildren(box); }
      box.className = short ? "rdy" : "rdy " + kind(r);
      if (short) {
        const own = r.checks.filter(c => !/:/.test(c.key)), good = own.filter(c => c.state === "ok"), left = own.filter(c => c.state !== "ok"), [a, b] = box.querySelectorAll(".rdy-list");
        a.hidden = !left.length; put(a, rows(left)); put(b, rows(good));
        put(box.querySelector("summary"), `${node("ok")}${good.length} ${left.length ? "other " : ""}thing${good.length === 1 ? " works" : "s work"} on the server${CS.icon("down")}`);
      } else { put(box.querySelector(".rdy-a"), top(r)); put(box.querySelector(".rdy-list"), rows(r.checks)); }
      put(box.querySelector(".rdy-z"), off ? `<p class="rdy-off">${esc(off)}</p>` : "");
      return 5000;                                         // things are starting: rows turn green while you watch
    });
  };
})();
