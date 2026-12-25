"use strict";
// settings.js: This device (#/settings): what it keeps for a dead connection (sync.js), whether this computer helps to track
// matches (Cyber-Scout Client only; the same block is on Machines), and its look (theme.js: window.CSStyle, kept in this browser).
(function () {
  const S = window.CSStyle;
  CS.nav({ key: "settings", href: () => "#/settings" });

  const css = document.createElement("style");
  css.textContent = `
  .tc { display: grid; grid-template-columns: 44px minmax(0, 1fr); gap: var(--sp-2) var(--sp-3); align-items: center; padding: var(--sp-4); border-radius: var(--r-m); border: 1px solid var(--line); background: var(--surface); }
  .tc-i { width: 44px; height: 44px; border-radius: 12px; display: grid; place-items: center; background: var(--surface-3); color: var(--ink); } .tc-i svg { width: 24px; height: 24px; } .tc.on .tc-i { background: var(--accent-fill); color: var(--on-accent); } .tc.bad .tc-i { background: var(--bad); color: var(--surface); }
  .tc h2, .tc h3 { margin: 0; font-size: var(--fs-callout); } .tc p { margin: 0; overflow-wrap: anywhere; } .tc-m { grid-column: 1 / -1; display: grid; gap: 6px; font-size: var(--fs-foot); color: var(--ink-2); } .tc-m:empty { display: none; } .tc-m .warn { color: var(--caution); } .tc .actrow { grid-column: 1 / -1; align-items: center; }
  @media (pointer: coarse) { .tc .actrow > * { min-height: 44px; } }`;
  document.head.appendChild(css);

  // ---------------------------------------------------------------- this computer helps (Cyber-Scout Client)
  const gb = b => b >= 1e9 ? `${(b / 1e9).toFixed(b >= 1e10 ? 0 : 1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`;
  /** "Start helping" for this very computer, in el: what it would do, or what it does now. Its details are on the Client's
   *  own page (/client/processing). Asks every 5 s while it is looked at. */
  CS.thisComputer = el => {
    if (!el || !CS.sync || !CS.sync.ctl) return;
    let t = 0, busy = false, said = "", p = null, shown = "";
    const quiet = "The Cyber-Scout program on this computer doesn't answer.";
    const draw = () => {
      if (!p) return;
      const on = p.enabled, bad = on && /^(error|no_gpu|needs_setup)$/.test(p.state), rec = p.mode === "clip", o = p.start || {}, m = p.machine || {}, sp = p.speed || {};
      const notes = (p.notices || []).filter(x => x.level !== "info" && !(x.kind === "no_gpu" && rec)).map(x => x.text);
      const speed = sp.per_match_min != null && !rec ? `About ${sp.per_match_min < 10 ? sp.per_match_min.toFixed(1) : Math.round(sp.per_match_min)} min per match (${sp.from === "measured" ? "measured" : "benchmark estimate"}).` : "";
      const costs = [o.download ? `downloads ${gb(o.download)} once` : "", o.per_match_bytes && !rec ? `needs about ${gb(o.per_match_bytes)} per match` : ""].filter(Boolean).join(" and ");
      const line = on ? `${rec && !m.paused ? "<b>Recording only.</b> " : ""}${esc(CS.sentence(p.line || ""))}` : o.ok ? (rec ? "It can record the stream and send match videos to the server." : `It can track matches${p.gpu && p.gpu.ok && p.gpu.name ? ` on its ${esc(p.gpu.name)}` : ""}.`)
        : esc(CS.sentence(p.start ? o.why || "It can't help right now." : "The Cyber-Scout program on this computer is an older version. Run its install line again to update it, or start helping under Details."));
      const mm = [on || !o.ok ? "" : [o.reason && rec ? CS.sentence(o.reason) : "", !rec && sp.per_match_min == null && sp.typical_min ? `Computers like this one usually need about ${Math.round(sp.typical_min)} min per match.` : "", costs ? `It ${costs}.` : "", "Keep the lid open and the charger in."].filter(Boolean).join(" "), on ? speed : ""].filter(Boolean);
      const h = `<section class="tc${bad ? " bad" : on ? " on" : ""}" id="processing"><span class="tc-i">${CS.icon("device")}</span><div><h2>${on ? "This computer helps" : "Help with this computer"}</h2><p role="status">${line}</p></div>
        <div class="tc-m">${mm.map(x => `<p>${esc(x)}</p>`).join("")}${on ? notes.map(x => `<p class="warn">${esc(x)}</p>`).join("") : ""}${said ? `<p class="warn" role="alert">${esc(said)}</p>` : ""}</div>
        <div class="actrow">${on ? `<button type="button" data-tc="stop">Stop helping</button>` : o.ok ? `<button type="button" class="primary" data-tc="start">Start helping</button>` : ""}<a class="cmp-btn" href="/client/processing">Details</a></div></section>`;
      if (h !== shown) { shown = h; el.innerHTML = h; }
    };
    const load = async () => {
      if (!el.isConnected) { clearInterval(t); return; }
      if (busy || document.hidden) return;
      try { const x = await CS.sync.ctl("GET", "processing", undefined, 6000); if (busy) return; p = x; draw(); }
      catch (x) { if (el.isConnected && !busy) { shown = ""; el.innerHTML = x.status === 404 ? "" : `<p class="muted small">${quiet}</p>`; } }
    };
    el.onclick = async e => {
      const b = e.target.closest("[data-tc]"); if (!b) return;
      busy = true; b.disabled = true; said = ""; const go = b.dataset.tc === "start"; if (go) b.textContent = "Starting…";
      try { const x = await (go ? CS.sync.ctl("POST", "processing/start", {}, 30000) : CS.sync.ctl("PUT", "processing", { enabled: false }, 30000)); if (x && x.state !== undefined && x.start) p = x; }
      catch (x) { said = x.status ? CS.sentence(x.message) : quiet; }
      busy = false; shown = ""; draw(); load();
    };
    load(); t = setInterval(load, 5000); cleanup.push(() => clearInterval(t));
  };

  // ---------------------------------------------------------------- the page
  const MODE = { auto: "Auto", light: "Light", dark: "Dark" };
  const mini = (k, label) => k ? `<span class="st-mini" role="img" aria-label="${label}" style="--b:${k.bg};--s:${k.surface};--p:${k.plate};--i:${k.ink};--a:${k.accent};--r:${k.red};--u:${k.blue}">
      <span class="pl"></span><span class="cd"><span class="ln"></span><span class="ac"></span><span class="al"><span></span><span></span></span></span></span>` : "";
  const LAYOUT_ART = {
    sidebar: '<span class="lo-side"></span><span class="lo-top"></span><span class="lo-body"></span>',
    topbar: '<span class="lo-bar"></span><span class="lo-body wide"></span>',
    command: '<span class="lo-rail"></span><span class="lo-top"></span><span class="lo-grid"><span></span><span></span><span></span><span></span></span>',
  };

  CS.globalRoute("settings", async () => {
    const here = CS.here();
    crumbs([["This device"]]); $updated.textContent = "";
    if (CS.sync) await CS.sync.ready;
    if (!here()) return;
    const client = !!(CS.sync && CS.sync.mode === "client");
    // helping (one short block), then the offline copy or the Client's connection, then the look: 18 themes are several screens on a phone
    $app.innerHTML = `<div class="st"><h1>This device</h1><div class="sub">${client ? "What this computer keeps, whether it helps with tracking, and how Cyber-Scout looks here." : "What it keeps for when the connection is gone, and how Cyber-Scout looks here."}</div>
      ${client ? '<div id="st-proc" style="margin:var(--sp-4) 0 var(--sp-6)"></div>' : ""}<div id="st-sync"></div><div id="st-look"></div></div>`;
    if (CS.sync && CS.sync.mountSettings) CS.sync.mountSettings($app.querySelector("#st-sync"));
    if (client) CS.thisComputer($app.querySelector("#st-proc"));
    const el = $app.querySelector("#st-look");
    if (!S) { el.innerHTML = `<p class="muted">The themes didn't load. Reload the page to pick one.</p>`; return; }
    const draw = focusSel => {
      const cur = S.get(), t = S.themes.find(x => x.id === cur.style), single = t.modes.length === 1, def = S.defaults;
      el.innerHTML = `<figure class="st-note">
          <blockquote>I like having a colorful UI and I'm sure others do too. I couldn't land on a specific design, so I went a little ham.</blockquote>
          <figcaption><span class="st-av" aria-hidden="true">G</span>Grant</figcaption>
        </figure>
        <fieldset class="st-sec"${single ? ' aria-describedby="st-modenote"' : ""}><legend><h2>Light or dark</h2></legend>
          <div class="st-seg">${["auto", "light", "dark"].map(m => { const dis = single && m !== t.modes[0], on = single ? m === t.modes[0] : m === cur.mode;
            return `<label class="${dis ? "dis" : ""}"><input type="radio" name="st-mode" value="${m}"${on ? " checked" : ""}${dis ? " disabled" : ""}><span>${MODE[m]}</span></label>`; }).join("")}</div>
          <p class="st-why" id="st-modenote">${single ? `${esc(t.name)} is ${t.modes[0]} only.` : cur.mode === "auto" ? "Follows your device." : `Always ${cur.mode}.`}</p>
        </fieldset>
        <fieldset class="st-sec"><legend><h2>Theme</h2></legend>
          <p class="st-why" aria-live="polite"><b>${esc(t.name)}.</b> ${esc(t.blurb)}</p>
          <div class="st-grid">${S.themes.map(x => `<label class="st-theme">
            <input type="radio" name="st-style" value="${esc(x.id)}"${x.id === cur.style ? " checked" : ""}>
            <span class="st-prevs">${mini(x.sw.light, x.name + ", light")}${mini(x.sw.dark, x.name + ", dark")}</span>
            <span class="st-name"><b>${esc(x.name)}</b><span class="st-badges">${x.id === def.style ? '<span class="st-b def">Default</span>' : ""}${x.modes.length === 1 ? `<span class="st-b">${MODE[x.modes[0]]} only</span>` : ""}</span></span>
          </label>`).join("")}</div>
        </fieldset>
        <fieldset class="st-sec"><legend><h2>Layout</h2></legend>
          <div class="st-layouts">${S.layouts.map(l => `<label class="st-layout">
            <input type="radio" name="st-layout" value="${esc(l.id)}"${l.id === cur.layout ? " checked" : ""}>
            <span class="st-lo lo-${esc(l.id)}" aria-hidden="true">${LAYOUT_ART[l.id] || ""}</span>
            <span class="st-name"><b>${esc(l.name)}</b>${l.id === def.layout ? '<span class="st-badges"><span class="st-b def">Default</span></span>' : ""}</span>
            <small>${esc(l.blurb)}</small>
          </label>`).join("")}</div>
        </fieldset>
        <div class="st-acts"><button type="button" id="st-reset"${cur.style === def.style && cur.mode === def.mode && cur.layout === def.layout ? " disabled" : ""}>Back to the default look</button></div>`;
      for (const k of ["style", "mode", "layout"]) el.querySelectorAll(`input[name=st-${k}]`).forEach(i => { i.onchange = () => { S.set({ [k]: i.value }); draw(`input[name=st-${k}][value="${i.value}"]`); }; });
      el.querySelector("#st-reset").onclick = () => { S.reset(); draw("input[name=st-style]:checked"); };
      const f = focusSel && el.querySelector(focusSel); if (f && !f.disabled) f.focus({ preventScroll: true });
    };
    draw();
    // another tab changed the look: redraw, unless someone is in the middle of picking here
    const onChange = () => { if (el.isConnected && !el.contains(document.activeElement)) draw(); };
    document.addEventListener("cs:style", onChange); cleanup.push(() => document.removeEventListener("cs:style", onChange));
  });
})();
