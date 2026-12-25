"""The Client's own "Help process matches" page: http://127.0.0.1:7600/client/processing (served by web.py).

One button, "Start helping" (POST /client/v1/processing/start), with what it will do and what it costs next to it; then
one line that says what the computer is doing, and "Stop helping".  Whatever needs a person shows under that line with
its own button.  Everything else (GPU, minutes per match, Wi-Fi, the kind of work, set-up log, limits) is folded under
Details.  It works without a sign-in on a computer that joined with a machine key.

Plain HTML + one script (the shell CSP allows scripts from 'self' only).  Looks like the app: the theme picked there
(theme.js, themes.css, fonts.css from the web app's copy), with own colours when that copy isn't there."""

PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>Help process matches</title>
<script src="/theme.js"></script>
<link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/themes.css">
<style>
:root{--font:"Archivo",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;--font-num:var(--font);--num-stretch:80%;
--bg:#eef1f4;--surface:#fff;--surface-2:#f3f5f7;--ink:#14181d;--ink-2:#46505b;--ink-3:#5b6571;--line:#d6dce3;--line-strong:#aab3bd;
--accent:#1f57b6;--accent-fill:#1f57b6;--on-accent:#fff;--good:#0e7a5a;--caution:#8a4d06;--bad:#b3261e;--r-s:6px;--r-m:12px}
@media (prefers-color-scheme:dark){:root{--bg:#0f1215;--surface:#171b20;--surface-2:#21262c;--ink:#e9edf1;--ink-2:#c3cbd3;
--ink-3:#9aa4af;--line:#2b3138;--line-strong:#4a535d;--accent:#8fb3f5;--accent-fill:#8fb3f5;--on-accent:#0f1215;--good:#45c99a;
--caution:#f0a548;--bad:#ff8676}}
*{box-sizing:border-box}[hidden]{display:none!important}html{background:var(--bg);-webkit-text-size-adjust:100%}
body{margin:0;color:var(--ink);font:16px/1.5 var(--font);-webkit-font-smoothing:antialiased}
main{max-width:720px;margin:0 auto;padding:8px 16px 48px}
a{color:var(--accent)}p{margin:0}
.back{display:inline-flex;align-items:center;min-height:44px;text-decoration:none;font-weight:600}
h1{font-family:var(--font-num);font-stretch:var(--num-stretch);font-size:30px;line-height:1.1;margin:4px 0 14px;letter-spacing:-.01em}
h2{font-size:17px;margin:0 0 6px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-m);padding:18px}
.card+.card{margin-top:14px}
.chip{display:inline-flex;align-items:center;gap:8px;font-size:14px;font-weight:650;color:var(--ink-2)}
.chip i{width:10px;height:10px;border-radius:50%;background:var(--line-strong);flex:none}
.chip.go i{background:var(--good)}.chip.warn i{background:var(--caution)}.chip.stop i{background:var(--bad)}
.lead{font-family:var(--font-num);font-stretch:var(--num-stretch);font-size:26px;line-height:1.2;font-weight:700;margin:6px 0 0;
overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.why{color:var(--ink-2);margin-top:8px}
.bar{height:8px;border-radius:4px;background:var(--surface-2);overflow:hidden;margin-top:14px}
.bar>i{display:block;height:100%;width:0;background:var(--accent-fill);transition:width .4s}
.facts{list-style:none;margin:14px 0 0;padding:0;color:var(--ink-2)}
.facts li{padding:8px 0;border-top:1px solid var(--line)}
.facts b{color:var(--ink);font-weight:650}
.btns{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}
button,a.btn{font:inherit;min-height:44px;padding:8px 18px;border-radius:var(--r-s);border:1px solid var(--line-strong);
background:var(--surface);color:var(--ink);cursor:pointer}a.btn{display:inline-flex;align-items:center;text-decoration:none}
button.p,a.btn.p{background:var(--accent-fill);border-color:var(--accent-fill);color:var(--on-accent);font-weight:650}
button.big{min-height:52px;font-size:18px;padding:10px 28px}
button:disabled{opacity:.55;cursor:default}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.nums{display:flex;flex-wrap:wrap;gap:4px 24px;margin-top:14px;color:var(--ink-2);font-size:15px}
.nums b{color:var(--ink);font-variant-numeric:tabular-nums}
.keep{margin-top:14px;padding-top:12px;border-top:1px solid var(--line);color:var(--ink-2);font-size:15px}
.note{border:1px solid var(--line);border-left:4px solid var(--caution);background:var(--surface);border-radius:var(--r-s);
padding:12px 14px;margin-top:14px}.note.bad{border-left-color:var(--bad)}.note.info{border-left-color:var(--line-strong)}
.note .btns{margin-top:10px}
details.card{margin-top:14px;padding:0}summary{cursor:pointer;font-weight:650;padding:0 18px;min-height:52px;display:flex;
align-items:center;list-style:none}summary::-webkit-details-marker{display:none}
summary::after{content:"";margin-left:auto;width:9px;height:9px;border:solid var(--ink-3);border-width:0 2px 2px 0;
transform:rotate(45deg) translate(-2px,-2px)}details[open]>summary::after{transform:rotate(225deg) translate(-2px,-2px)}
.in{padding:0 18px 18px}.in section{padding:16px 0;border-top:1px solid var(--line)}
.ro{display:grid;grid-template-columns:1fr auto;gap:2px 14px;align-items:center;padding:12px 0}
.ro+.ro{border-top:1px solid var(--line)}.ro .k{color:var(--ink-3);font-size:14px}
.ro .v{font-size:20px;font-weight:650;overflow-wrap:anywhere}.ro .s{color:var(--ink-2);font-size:14px;grid-column:1}
.ro button{grid-column:2;grid-row:1/span 3}
.seg{display:flex;flex-direction:column;gap:8px;margin-top:8px}
.seg label{display:flex;gap:12px;align-items:flex-start;min-height:44px;padding:10px 12px;border:1px solid var(--line);
border-radius:var(--r-s);cursor:pointer}.seg input{margin:3px 0 0;width:18px;height:18px;accent-color:var(--accent-fill);flex:none}
.seg label:has(input:checked){border-color:var(--accent)}.seg small{display:block;color:var(--ink-2);font-size:14px}
.hint{display:block;color:var(--ink-2);font-size:14px;margin-top:6px}
table{width:100%;border-collapse:collapse;margin-top:10px;font-size:15px}td{padding:7px 0;border-top:1px solid var(--line)}
td:first-child{font-weight:650;width:5.5em}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;color:var(--ink-2);margin:10px 0 0;
max-height:220px;overflow:auto;background:var(--surface-2);padding:10px;border-radius:var(--r-s)}
.f{display:flex;gap:10px;flex-wrap:wrap;margin-top:8px}.f input{min-height:44px;padding:8px 12px;border-radius:var(--r-s);
border:1px solid var(--line-strong);background:var(--surface);color:var(--ink);font:inherit;min-width:0}
#warn{width:110px}#py{flex:1 1 220px}
@media (max-width:480px){.big{width:100%}.lead{font-size:24px}h1{font-size:27px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
</style></head><body><main>
<a class="back" href="/" id="back">&lsaquo;&nbsp;Cyber-Scout</a>
<h1>Help process matches</h1>

<div class="card">
 <span class="chip" id="chip"><i aria-hidden="true"></i><span id="chipt">Checking this computer</span></span>
 <p class="lead" id="line" role="status" aria-live="polite">&hellip;</p>
 <p class="why" id="why" hidden></p>
 <div class="bar" id="bar" hidden aria-hidden="true"><i id="pct"></i></div>
 <ul class="facts" id="facts" hidden></ul>
 <div class="nums" id="nums" hidden></div>
 <div class="btns"><button class="p big" id="go" hidden>Start helping</button><a class="btn p" id="signin" href="/" hidden>Sign in</a><button id="stop" hidden>Stop helping</button></div>
 <p class="keep" id="keep" hidden></p>
</div>
<div id="notes" aria-live="polite"></div>

<details class="card" id="more"><summary>Details</summary><div class="in">
 <section aria-label="This computer">
  <div class="ro"><div class="k">Graphics card</div><div class="v" id="gv">&hellip;</div><div class="s" id="gs"></div>
   <button id="gpuagain">Check again</button></div>
  <div class="ro"><div class="k">Tracking one match takes</div><div class="v" id="sv">&ndash;</div><div class="s" id="ss"></div>
   <button id="bench">Measure</button></div>
  <div class="ro"><div class="k">Connection to the server</div><div class="v" id="nv">&ndash;</div><div class="s" id="ns"></div>
   <button id="netcheck">Check</button></div>
 </section>
 <section><h2>What this computer does</h2><div class="seg" role="radiogroup" aria-label="What this computer does">
  <label><input type="radio" name="mode" value="auto"><span>Pick by itself<small>Tracks when its graphics card is fast enough,
   else records.</small></span></label>
  <label><input type="radio" name="mode" value="track"><span>Tracking<small>Downloads the video of a match, follows the robots and the
   FUEL in it, and sends the result.</small></span></label>
  <label><input type="radio" name="mode" value="clip"><span>Recording only<small>Records a livestream and sends the server the matches it
   is missing. Works on any computer.</small></span></label></div></section>
 <section id="clip" hidden><h2>Livestream</h2><p id="clipt"></p><p class="hint" id="clips"></p>
  <table aria-label="Matches of this stream"><tbody id="cliptab"></tbody></table></section>
 <section><h2>Set-up</h2><p id="plan"></p><div class="btns"><button id="setup">Set up again</button></div>
  <pre id="log" hidden></pre></section>
 <section><h2>Data limit</h2><p class="hint" id="cost"></p>
  <label class="hint" for="warn">Ask before downloading a video over this many MB (0 = never ask). For a phone hotspot:</label>
  <div class="f"><input type="number" id="warn" min="0" max="100000" step="10" inputmode="numeric"><button id="savewarn">Save</button></div></section>
 <section><h2>For developers</h2><label class="hint" for="py">Use another Python for tracking (with onnxruntime, av, opencv, numpy, scipy
  and pupil-apriltags). Empty: the one the set-up made.</label>
  <div class="f"><input type="text" id="py" spellcheck="false" autocapitalize="off" autocomplete="off"><button id="save">Save</button></div>
  <p class="hint" id="who"></p></section>
 <section id="leavebox" hidden><h2>Machine key</h2><p class="hint" id="leavet"></p>
  <div class="btns"><button id="leave">Forget the machine key</button></div></section>
</div></details>
</main><script src="/client/processing.js"></script></body></html>
""".encode()

SCRIPT = r""""use strict";
(function () {
  const $ = id => document.getElementById(id);
  const csrf = () => (document.cookie.match(/(?:^|; )cs_csrf=([^;]*)/) || [])[1] || "";
  let last = null, typing = false, busy = false;
  async function call(method, path, body) {
    const o = { method, credentials: "same-origin", cache: "no-store", headers: {} };
    if (method !== "GET") { o.headers["X-CSRF-Token"] = csrf(); o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(body || {}); }
    let r;
    try { r = await fetch("/client/v1/" + path, o); } catch (e) { throw new Error("The Cyber-Scout Client on this computer doesn't answer. Is it running?"); }
    let d = null; try { d = await r.json(); } catch (e) { }
    if (!r.ok) throw new Error((d && d.detail) || "HTTP " + r.status);
    return d;
  }
  const size = b => b >= 1e9 ? (b / 1e9).toFixed(1) + " GB" : Math.round(b / 1e6) + " MB";
  const mbs = v => v >= 10e6 ? Math.round(v / 1e6) : (v / 1e6).toFixed(1);
  const mins = m => m < 10 ? m.toFixed(1).replace(/\.0$/, "") + " min" : Math.round(m) + " min";
  const wait = m => m * 60 < 90 ? Math.max(1, Math.round(m * 60)) + " s" : Math.round(m) + " min";
  const time = t => new Date(t * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const text = (id, t) => { const e = $(id); if (e.textContent !== t) e.textContent = t; };
  const show = (id, on) => { $(id).hidden = !on; };
  // the app's short match names: 2026wagg_qm12 -> Q12
  const label = k => { const m = /_(qm|ef|qf|sf|f)(\d+)(?:m(\d+))?$/.exec(k || ""); return !m ? k : m[1] === "qm" ? "Q" + m[2] : m[1] === "f" ? "F" + (m[3] || m[2]) : m[1].toUpperCase() + m[2] + "-" + (m[3] || 1); };

  // ---- the card on top
  const CHIP = { processing: ["go", "Helping"], downloading: ["go", "Helping"], uploading: ["go", "Helping"], clip: ["go", "Helping"], idle: ["go", "Helping"],
    installing: ["go", "Setting up"], updating: ["go", "Setting up"], checking: ["go", "Setting up"], benchmarking: ["go", "Setting up"],
    waiting: ["warn", "Waiting"], confirm: ["warn", "Needs an answer"], slow: ["warn", "Needs an answer"], no_gpu: ["warn", "Needs an answer"],
    needs_setup: ["warn", "Not set up"], error: ["stop", "Problem"] };
  function top(s) {
    const o = s.start || {}, on = s.enabled, rec = (on ? s.mode : o.mode) === "clip", g = s.gpu;
    const paused = on && s.state === "idle" && s.paused;
    const c = !on ? (o.ok ? ["", "Not helping yet"] : ["", "Not helping"]) : paused ? ["warn", "Paused"] : CHIP[s.state] || ["", "Helping"];
    $("chip").className = "chip " + c[0]; text("chipt", c[1]);
    const sp = s.speed || {}, m = sp.per_match_min;
    if (on) {
      // (the chip says "Problem", the numbers below say how many are done)
      const t = s.line.replace(/(\. Done \d+)?(\. Failed \d+)?$/, "").replace(/^Problem: /, "");
      text("line", t.charAt(0).toUpperCase() + t.slice(1));
      text("why", s.state === "idle" && !paused ? (rec ? "It starts by itself when there is a livestream to record." : "It takes the next match by itself.") : ""); show("why", !!$("why").textContent);
    } else if (!g) { text("line", "Checking this computer…"); show("why", false); }
    else {
      const known = m != null ? ": about " + mins(m) + " each (" + (sp.from === "measured" ? "measured here" : "benchmark estimate") + ")"
        : sp.typical_min ? ": about " + mins(sp.typical_min) + " each on a computer like this" : "";
      text("line", rec ? "This computer can record matches for the server" : "This computer can track matches" + known);
      const why = o.why || (rec && o.reason ? "It can't track: " + o.reason.replace(/\s*It can record instead\.?$/, "") : "");
      text("why", why); show("why", !!why);
    }
    show("bar", on && s.pct != null && s.state !== "clip"); $("pct").style.width = (s.pct || 0) + "%";
    // what starting costs, before the button
    const f = $("facts"), rows = [];
    if (!on && g && o.ok) {
      rows.push(o.download ? ["First time: ", size(o.download), " to download, " + size(o.disk) + " on disk (" + size(o.free) + " free). It installs that by itself."] : ["", "Everything it needs is installed.", ""]);
      rows.push(rec ? ["Then ", "about 1 MB a second", " while a livestream runs, and about " + size(o.per_match_bytes) + " to send for each match the server is missing."]
        : ["Then ", "about " + size(o.per_match_bytes), " to download for each match."]);
    }
    const sig = JSON.stringify(rows);
    if (f.dataset.sig !== sig) { f.dataset.sig = sig; f.textContent = "";
      for (const [a, b, z] of rows) { const li = document.createElement("li"), x = document.createElement("b"); x.textContent = b; li.append(a, x, z); f.appendChild(li); } }
    show("facts", rows.length > 0);
    // how it goes
    const n = $("nums"), L = s.last, d = s.data || {};
    n.textContent = "";
    const num = (k, v) => { const e = document.createElement("span"), b = document.createElement("b"); b.textContent = v; e.append(k + " ", b); n.appendChild(e); };
    if (s.done || s.failed || (d.down || 0) + (d.up || 0) > 1e6) {
      if (!rec) { num("Done", String(s.done || 0)); if (s.failed) num("Failed", String(s.failed)); }
      if (L) num("Last", label(L.key) + (L.ok ? " at " + time(L.at) + (L.video_kept === false ? ", but the server kept no video of it" : "") : " failed"));
      if (!rec && m != null) num(sp.from === "measured" ? "Per match, measured" : "Per match, benchmark estimate", mins(m));
      num("Data since start", size((d.down || 0) + (d.up || 0)));
    }
    show("nums", n.childNodes.length > 0);
    const needs = on && s.state === "needs_setup" && !/tries again/.test(s.message || "");
    show("go", !!g && ((!on && o.ok) || (needs && o.ok))); show("stop", on);
    show("signin", !!g && !s.identity && !s.user);
    if (!busy) { $("go").disabled = false; $("stop").disabled = false; }
    show("keep", !!g && (on || o.ok));
    text("keep", "Keep the lid open and the charger in. " + (on && s.awake ? "This computer stays awake while it helps." : "While it helps, this computer stays awake by itself."));
    const mc = s.machine;
    if (mc && mc.name && on) text("keep", $("keep").textContent + " On the server's Machines page it is “" + mc.name + "”.");
  }

  // ---- what needs a person, each with its own button
  function notes(s) {
    const box = $("notes"), list = [];
    if (s.enabled) {
      if (s.state === "confirm" && s.large) list.push(["warn", s.message, [["Download it, and stop asking", { allow_large: true }, 1], ["Record only instead", { mode: "clip" }]]]);
      for (const x of s.notices || []) {
        if (x.kind === "slow_gpu" && s.mode_setting === "track" && !s.allow_slow) list.push(["warn", x.text, [["Record instead", { mode: "clip" }, 1], ["Track anyway", { allow_slow: true }]]]);
        else if (x.kind === "no_gpu" || x.kind === "gpu_failed") list.push(["warn", x.text, [["Record instead", { mode: "clip" }, 1]]]);
        else if (x.kind === "slow_net") list.push(["warn", x.text, []]);
        else if (x.kind === "metered") list.push(["info", x.text, []]);
      }
    }
    const L = s.last;
    if (L && L.ok && L.video_kept === false) list.push(["warn", "The server has the result of " + label(L.key) + " but kept no video of it" + (L.video_why ? ": " + L.video_why : "") + ". Tell an admin.", []]);
    if (L && !L.ok && L.error) list.push(["info", label(L.key) + " didn't work here: " + L.error + ". The match went back to the server.", []]);
    const sig = JSON.stringify(list);
    if (box.dataset.sig === sig) return;                 // (a click must not lose its button to a repaint)
    box.dataset.sig = sig; box.textContent = "";
    for (const [cls, t, bs] of list) {
      const d = document.createElement("div"), p = document.createElement("p"); d.className = "note " + cls; p.textContent = t; d.appendChild(p);
      if (bs.length) { const w = document.createElement("div"); w.className = "btns";
        for (const [bt, body, main] of bs) { const b = document.createElement("button"); b.textContent = bt; if (main) b.className = "p"; b.onclick = () => act("PUT", "processing", body); w.appendChild(b); }
        d.appendChild(w); }
      box.appendChild(d);
    }
  }

  // ---- details
  function details(s) {
    const g = s.gpu, sp = s.speed || {}, b = sp.bench, n = s.net || {}, run = sp.running, running = !!(run && run.state === "running");
    text("gv", !g ? "…" : g.ok ? g.name + (b && b.v && !b.ok ? ": didn't work" : ": can track") : "Can't track");
    text("gs", !g ? "" : g.ok ? g.detail || "" : g.why || "");
    text("sv", running ? "Measuring, " + (run.pct || 0) + "%" : sp.per_match_min != null ? mins(sp.per_match_min) : "–");
    text("ss", running ? run.message || "" : run && run.state === "error" ? "Couldn't measure: " + run.message
      : sp.per_match_min == null ? (g && !g.ok ? "Needs a graphics card the tracker can use." : "Not measured yet. The server takes about " + sp.server_min + " min.")
      : (sp.from === "measured" ? "Measured on real matches here" : "Benchmark estimate") + (sp.slow ? ": too slow to help with tracking" : "") + ". The server takes about " + sp.server_min + " min.");
    $("bench").disabled = running || !s.python || !!(g && !g.ok); $("bench").title = s.python ? "" : "After the set-up";
    text("nv", n.probing ? "Checking…" : n.down_bps ? mbs(n.down_bps) + " MB/s down" + (n.up_bps ? ", " + mbs(n.up_bps) + " up" : "") : "–");
    text("ns", n.probing ? "" : n.down_bps ? "The video of a match (" + size(n.clip_bytes) + ") takes " + wait(s.mode === "clip" && n.clip_up_min ? n.clip_up_min : n.clip_down_min) + "." + (n.slow ? " Slow." : "")
      : n.error ? "Couldn't check: " + n.error : "Not checked yet.");
    $("netcheck").disabled = !!n.probing;
    for (const i of document.querySelectorAll("input[name=mode]")) if (document.activeElement !== i) i.checked = i.value === s.mode_setting;
    const c = s.clip; show("clip", !!(c && s.mode === "clip"));
    if (c && s.mode === "clip") {
      const r = c.rec || {};
      text("clipt", (c.label || c.source || "Livestream") + (r.behind_s != null ? ", " + Math.round(r.behind_s) + " s behind live" : "") + ". " + c.uploaded + " sent, " + c.skipped + " the server had already.");
      text("clips", (c.role === "backup" ? "The server records this stream too, so only matches it misses are sent." : "The server doesn't record this stream, so every match it lacks is sent.") + (r.msg ? " " + r.msg : "") + " The last 2 hours stay on this computer.");
      const tb = $("cliptab"); tb.textContent = "";
      for (const m of (c.matches || []).slice().reverse()) { const tr = document.createElement("tr"), a = document.createElement("td"), z = document.createElement("td"); a.textContent = label(m.key); z.textContent = m.state; tr.append(a, z); tb.appendChild(tr); }
    }
    const pl = s.plan, st = s.setup, su = !!(st && st.state === "running");
    text("plan", s.python_setting ? "Uses the Python set below." : !pl ? "…" : pl.up_to_date ? "Installed: the " + pl.label + ", " + size(pl.disk) + "." : (pl.installed ? "An update of the " : "Not installed yet: the ") + pl.label + ", " + size(pl.download) + " to download, " + size(pl.disk) + " on disk." + (pl.ok ? "" : " " + pl.why));
    $("setup").textContent = pl && pl.installed ? "Set up again" : "Set up now, without starting"; show("setup", !s.python_setting); $("setup").disabled = su || !s.identity || !!(pl && !pl.ok);
    show("log", !!st); if (st) text("log", (st.log || []).join("\n") + "\n" + st.state + ": " + (st.message || ""));
    text("cost", "Tracking downloads one video per match (typically 150–250 MB) and sends 1–3 MB back. Recording downloads the stream (about 1 MB/s) and sends the matches the server is missing.");
    if (document.activeElement !== $("warn")) $("warn").value = s.warn_mb;
    if (!typing && document.activeElement !== $("py")) $("py").value = s.python_setting || "";
    text("who", "This computer: " + s.processor + (s.pipeline ? ". Tracking code " + s.pipeline : "") + (s.python ? ". Python " + s.python : "") + ".");
    const mc = s.machine, u = s.user; show("leavebox", !!(mc && mc.joined));
    text("leavet", mc ? "This computer joined as “" + (mc.name || "a computer") + "” with a machine key" + (u ? "" : ", without anyone signed in") + ". The key can only process matches." + (mc.refused ? " The server doesn't take it any more: " + mc.refused + "." : "") : "");
  }
  function paint(s) { last = s; top(s); notes(s); details(s); }
  function fail(e) { $("chip").className = "chip stop"; text("chipt", "Problem"); text("line", e.message); show("why", false); }
  async function refresh() { if (busy) return; try { paint(await call("GET", "processing")); } catch (e) { fail(e); } }
  async function act(method, path, body) {
    busy = true; $("go").disabled = $("stop").disabled = true;
    let err = null;
    try { const d = await call(method, path, body); if (d && d.enabled !== undefined) paint(d); } catch (e) { err = e; }
    busy = false; await refresh();
    if (err) { text("why", err.message); show("why", true); }
  }
  $("go").onclick = () => act("POST", "processing/start", { mode: (last && last.mode_setting) || "auto" });
  $("stop").onclick = () => act("PUT", "processing", { enabled: false });
  $("gpuagain").onclick = () => act("POST", "processing/gpu", {});
  $("bench").onclick = () => act("POST", "processing/bench", {});
  $("netcheck").onclick = () => act("POST", "processing/netcheck", {});
  $("setup").onclick = () => act("POST", "processing/setup", {});
  document.querySelectorAll("input[name=mode]").forEach(i => { i.onchange = () => act("PUT", "processing", { mode: i.value }); });
  $("savewarn").onclick = () => { const v = parseInt($("warn").value, 10); act("PUT", "processing", { warn_mb: isNaN(v) ? 0 : v }); };
  $("py").oninput = () => { typing = true; };
  $("save").onclick = () => { typing = false; act("PUT", "processing", { python: $("py").value.trim() || null }); };
  $("leave").onclick = () => { if (confirm("Forget the machine key? This computer stops helping. To let it help again, an admin makes a new key.")) act("POST", "processing/leave", {}); };
  refresh(); setInterval(refresh, 2000);
})();
""".encode()
