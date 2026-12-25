"use strict";
// Quantitative helpers, charts and the team page (#/<ev>/t/<team>[/<section>]). Loaded before app.js (shares its globals:
// api, fieldCanvas, esc, fx, pct, num, crumbs, FIELD, LEN, WID, PALETTE, cleanup, $app, $updated, shortKey).

// ------------------------------------------------------------------ small helpers
const val = x => (x && typeof x === "object" && "v" in x) ? x.v : x;                 // metric: number | {v,n,conf}
const mn = x => (x && typeof x === "object") ? x.n : null;
const has = v => v != null && !Number.isNaN(v);
const C_MADE = "#4ade80", C_MISS = "#fb7185", C_PASS = "#facc15";
const PERIODS = ["auto", "transition", "shift1", "shift2", "shift3", "shift4", "endgame"];
const PLABEL = { auto: "Auto", transition: "Trans.", shift1: "Shift 1", shift2: "Shift 2", shift3: "Shift 3", shift4: "Shift 4", endgame: "Endgame" };
const HUBS = { red: [11.915, 4.035], blue: [4.626, 4.035] };
const fmtV = (v, f) => !has(v) ? "–" : f === "p" ? Math.round(v * 100) + "%" : f === "0" ? String(Math.round(v)) : f === "2" ? Number(v).toFixed(2) : Number(v).toFixed(1);

function lsGet(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }

/** one team's file; its FUEL counts say the same as the match page. api() shares the request between the parts of a page */
const getTeam = (ev, tk) => api(`${ev}/t/${tk}.json`).then(creditedOnly);
/** scoring and auto counts of each match := only the shots we are sure this robot took (scoring.credited, or the shot map in older
 *  files). The tracker also counts shots from moments when it could have been another robot: `unsure` says how many of those went in.
 *  Where they were most of its shots, its cycle and fire rate may be another robot's too, so those are left out */
function creditedOnly(t) {
  const map = Array.isArray(t.shots_map) ? {} : null; if (map) for (const s of t.shots_map) (map[s.m] = map[s.m] || []).push(s);
  for (const m of t.matches || []) {
    const s = m.analytics && m.analytics.scoring, au = m.analytics && m.analytics.auto; if (!s || s.made == null || m.verified === false) continue;
    let c = s.credited;
    if (!c && map) {
      c = { made: 0, missed: 0, attempts: 0, passes: 0, by_period: {} };
      for (const x of map[m.short] || []) {
        if (x.o === "pass") { c.passes++; continue; }
        c.attempts++; c[x.o === "made" ? "made" : "missed"]++;
        if (x.p) { const b = c.by_period[x.p] = c.by_period[x.p] || { a: 0, m: 0 }; b.a++; if (x.o === "made") b.m++; }
      }
      c.accuracy = c.attempts >= 3 ? c.made / c.attempts : null;
    }
    if (!c) continue;
    const { made, attempts } = s, b = (c.by_period || {}).auto;
    Object.assign(s, { made: c.made, missed: c.missed, attempts: c.attempts, passes: c.passes, accuracy: c.accuracy, by_period: c.by_period || {}, unsure: Math.max(0, made - c.made) });
    if (au && (b || au.made != null)) { au.made = b ? b.m : 0; au.shots = b ? b.a : 0; }
    if (c.attempts < .5 * attempts) for (const k of ["cycle_s", "fire_rate", "volley_size", "volley_max", "volleys"]) s[k] = null;
  }
  return t;
}
/** how often a robot stood still for 15 s or more (scout.json video.stops): in k of n matches; list [{m, s, t0, still = it was shooting}], the longest stop of each match;
 *  idle = the seconds it wasn't shooting, in kIdle matches. null = nobody knows (no video, or data from before stops were listed), which
 *  is not "never". live/coverage.py stops_text says it the same way */
function robotStops(sc) {
  const v = (sc && sc.video) || {}, n = v.stops_of; if (!n || !Array.isArray(v.stops)) return null;
  const list = v.stops.filter(x => x.s >= 15).map(x => ({ m: shortKey(x.m), s: x.s, t0: x.t0, still: x.shots >= .4 * x.s })), off = list.filter(x => !x.still), ms = l => new Set(l.map(x => x.m)).size, k = ms(list), of = `${n} tracked ${n === 1 ? "match" : "matches"}`;
  return { k, n, list, kIdle: ms(off), idle: off.reduce((a, x) => a + x.s, 0), text: k ? `Stopped in ${k} of ${of}: ${list.map(x => `${x.m} ${Math.round(x.s)} s${x.still ? " while shooting" : ""}`).join(", ")}` : `Never stopped for 15 s in ${of}` };
}
/** a sentence on how to defend a team (live/scouting.py _advice) in today's words: sites built before say it in an older way */
const HOW_SAID = { Pin: "Pin (holding it in place)", Contact: "Contact (pushing)", Shadow: "Shadow (following it closely)", "Zone-denial": "Zone-denial (blocking its shooting spot)" };
/** a place on "the driver's right" is on the other side for whoever faces that robot. seat: "them" = our opponent in a match of ours (our side only), "us" = our own robot */
const whoseSide = (t, seat) => t.replace(/\bon the driver's (left|right)/g, (_, s) => { const o = s === "left" ? "right" : "left"; return seat === "them" ? `on our ${o}` : seat === "us" ? `on our ${s}` : `on its drivers' ${s}, our ${o} when we face it`; });
const adviceText = (t, seat) => { const times = n => +n === 1 ? "once" : `${n} times`; return whoseSide(String(t), seat)
  .replace(/per active-hub minute \((\d+) s of free active time tracked\)/, "a minute while its hub is on ($1 s on video)").replace(/\b1 points\b/, "1 point")
  .replace(/ via the /, " through the ").replace(/\((\d+)\/(\d+) own-side crossings\) - a place/, "($1 of $2 times): a place").replace(/\((\d+)% moving, n=(\d+)\)/, "($1% of $2 were on the move)")
  .replace(/^([A-Z][a-z-]+) cut it to (\d+)% of baseline \((\d+) episodes?, (\d+) clear, ([a-z ]+)\)/, (_, m, p, n, k, s) => `${HOW_SAID[m] || m} cut its scoring to ${p}% of usual (${times(n)}${+k && +n > 1 ? `, ${k} of them clearly` : ""}; ${s === "significant" ? "more than chance" : s === "suggestive" ? "a hint, no proof" : "could be chance"})`)
  .replace(/^([A-Z][a-z-]+) did not slow it \((\d+)% of baseline, (\d+) episodes?\)/, (_, m, p, n) => `${HOW_SAID[m] || m} did not slow it (${p}% of its usual scoring, ${times(n)})`)
  .replace(/% of baseline, n=(\d+)\)/, (_, n) => `% of its usual scoring, ${times(n)})`)
  .replace("tracked matches - no evidence either way", "tracked matches, so nothing shows yet how to stop it").replace("All defense it faced came during its inactive shift - no points", "All the defense it faced came while its own hub was off, so no points")
  .replace("No defense style clearly reduced its scoring yet (small samples)", "No way of defending it has clearly cut its scoring yet (too few tries to say)"); };

/** what to be careful about in a team's numbers: scout.json's own warnings, [{k, short, text}], said the same on every page, sheet and paper.
 *  Sites built before say them in an older way */
const FLAG_SHORT = { auto_not_tracked: "auto not tracked", video_lower: "video count too low", video_higher: "video count higher", no_reconciled: "video doesn't match the score" };
const dataFlags = sc => ((sc && sc.flags) || []).filter(f => FLAG_SHORT[f.k] && f.text).map(f => ({ k: f.k, short: FLAG_SHORT[f.k], text: String(f.text)
  .replace(/^auto not tracked: video credited (\d+) auto FUEL\/match, TBA-based model says ~(\d+)/, "The video credited it only $1 FUEL a match in auto, its official scores say about $2")
  .replace(/^video lower \((\d+) vs (\d+)\) in (\d+) .*/, "The video credited it $1 FUEL a match, EPA says $2 ($3 matches). Look at the replays: a low count is usually shots the video couldn't credit")
  .replace(/^video higher: (\d+) FUEL\/match credited in (\d+) .* EPA (\d+)$/, "The video credited it $1 FUEL a match, EPA says $3 ($2 matches where the video agrees with the official count)")
  .replace(/^none of (\d+) verified matches reconciled.*/, "The FUEL count doesn't match the official one in any of $1 matches on video: no FUEL numbers from video")
  .replace(/([^.!?])$/, "$1.") }));
/** the video saw clearly less FUEL than the robot scored: its count is no fact to compare with */
const countTooLow = sc => dataFlags(sc).some(f => f.k === "video_lower" || f.k === "no_reconciled");

// team numbers may end in a letter (9990B, a team's second robot): they sort after the number itself, and 9990B typed is never 9990
const teamNoOrder = (a, b) => parseInt(a) - parseInt(b) || String(a).localeCompare(String(b));
const typedTeams = q => String(q || "").split(/[^a-z\d]+/i).map(w => /^(?:frc)?(\d{1,5}[a-z]?)$/i.exec(w)).filter(Boolean).map(m => "frc" + m[1].toUpperCase());
/** a moment of the match as the field display and the replay show it, counting down. t = seconds since the start (auto 0 to 20) */
const matchClock = t => { const s = Math.floor(Math.max(0, t < 20 ? 20 - t : 160 - t)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} left${t < 20 ? " in auto" : ""}`; };

function spark(vals, opts = {}) {
  const w = opts.w || 110, h = opts.h || 26, ok = vals.filter(has);
  if (ok.length < 3) return `<span class="muted small" title="fewer than 3 points: no trend">–</span>`;
  const lo = Math.min(...ok), hi = Math.max(...ok), rg = hi - lo || 1;
  const pts = vals.map((v, i) => has(v) ? [2 + i * (w - 4) / (vals.length - 1), h - 3 - (v - lo) / rg * (h - 6)] : null).filter(Boolean);
  const last = pts[pts.length - 1];
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline fill="none" stroke="${opts.color || "currentColor"}" stroke-width="1.6" points="${pts.map(p => p.map(x => x.toFixed(1)).join(",")).join(" ")}"/>
    <circle cx="${last[0]}" cy="${last[1]}" r="2.4" fill="${opts.color || "currentColor"}"/></svg>`;
}
function periodBars(byp) {            // {period:{a,m}} -> FUEL shot per match, the part that went in on top
  const mx = Math.max(1, ...PERIODS.map(p => (byp[p] || {}).a || 0)), f = mx < 10 ? "" : "0";        // a small average would round to "0 of 0"
  return `<div class="bars">${PERIODS.map(p => { const b = byp[p] || { a: 0, m: 0 };
    return `<div class="barrow"><span class="bl">${p === "transition" ? "Transition" : PLABEL[p]}</span><span class="bt"><i style="width:${100 * b.a / mx}%;background:var(--ink-3);opacity:.45"></i>
    <i style="width:${100 * b.m / mx}%;background:var(--good);margin-top:-10px"></i></span><span class="bv">${fmtV(b.m, f)} of ${fmtV(b.a, f)}</span></div>`; }).join("")}</div>`;
}

// ------------------------------------------------------------------ field drawings (team frame: own end on the LEFT, coords in cm)
function drawHubMark(F, x, y, col = "#ffffff") {
  const { ctx, P, S } = F, [px, py] = P(x, y);
  ctx.strokeStyle = col; ctx.globalAlpha = .7; ctx.lineWidth = Math.max(1.5, F.c.width / 500);
  ctx.beginPath(); ctx.arc(px, py, S(.6), 0, 7); ctx.stroke(); ctx.globalAlpha = 1;
}
function densityLayer(F, pts, cell = .5, hue = 50) {          // pts: [[x_m,y_m]]
  const { ctx, P } = F, nx = Math.ceil(LEN / cell), ny = Math.ceil(WID / cell), g = new Float32Array(nx * ny);
  for (const [x, y] of pts) { const i = Math.min(nx - 1, Math.floor(x / cell)), j = Math.min(ny - 1, Math.floor(y / cell)); if (i >= 0 && j >= 0) g[i * ny + j]++; }
  const mx = Math.max(...g) || 1;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const v = g[i * ny + j] / mx; if (v <= 0) continue;
    const [x0, y0] = P(i * cell, j * cell), [x1, y1] = P((i + 1) * cell, (j + 1) * cell);
    ctx.fillStyle = `hsla(${Math.round(hue - hue * v)},100%,55%,${0.2 + 0.6 * Math.sqrt(v)})`;
    ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0) + .5, Math.abs(y1 - y0) + .5);
  }
}
// shot classes. "out" = not aimed at our hub: passes, feeds and clears (lobbed out of the far end). Old data has no
// pass_kind: a "missed" shot that LANDED nearer the opponent's hub (HUBS.blue, team frame) is a clear, not a miss.
const shotIsClear = s => s.o === "pass" ? s.k === "clear"
  : s.o === "missed" && !!s.land && Math.hypot(s.land[0] / 100 - HUBS.blue[0], s.land[1] / 100 - HUBS.blue[1]) < Math.hypot(s.land[0] / 100 - HUBS.red[0], s.land[1] / 100 - HUBS.red[1]);
const shotIsOut = s => s.o === "pass" || shotIsClear(s);
const shotIsHub = s => (s.o === "made" || s.o === "missed") && !shotIsClear(s);
const SHOW_CHIPS = [["all", "All"], ["hub", "Hub shots"], ["out", "Passes & clears"]];
const shotsIn = (shots, pf = "all") => (shots || []).filter(s => pf === "all" || (pf === "auto" ? s.p === "auto" : s.p !== "auto"));
/** {all, hub, out} counts after the period filter (for chip labels) */
function shotCounts(shots, pf = "all") { const u = shotsIn(shots, pf), h = u.filter(shotIsHub).length, o = u.filter(shotIsOut).length; return { all: u.length, hub: h, out: o }; }
/** inline legend for drawShotChart's dot colours */
function shotLegend() {
  return `<span class="shotlegend"><span><i style="background:${C_MADE}"></i>made</span><span><i style="background:${C_MISS}"></i>missed</span><span title="passes, feeds and clears: FUEL sent somewhere other than our hub"><i style="background:${C_PASS}"></i>pass / clear <span class="muted">(not toward hub)</span></span></span>`;
}
/** shots: team's shots_map entries. mode: "pts" | "heat" | "both"; pf: "all" | "auto" | "tele";
 *  show: "all" | "hub" (made/missed toward our hub) | "out" (passes, feeds, clears). Density uses the shown class
 *  (hub shots for "all"/"hub"). Returns the number of points shown. */
function drawShotChart(F, shots, mode = "both", pf = "all", show = "all") {
  const { ctx, P, c, bg } = F; bg(.55);
  const use = shotsIn(shots, pf), hubS = use.filter(shotIsHub), outS = use.filter(shotIsOut);
  const shown = show === "hub" ? hubS : show === "out" ? outS : use;
  if (mode !== "pts") densityLayer(F, (show === "out" ? outS : hubS).map(s => [s.xy[0] / 100, s.xy[1] / 100]), .5, 55);
  drawHubMark(F, HUBS.red[0], HUBS.red[1]);
  if (mode !== "heat") {
    const r = Math.max(2, c.width / 330);
    for (const s of shown) {
      const [x, y] = P(s.xy[0] / 100, s.xy[1] / 100);
      ctx.fillStyle = s.o === "made" ? C_MADE : shotIsOut(s) ? C_PASS : C_MISS; ctx.globalAlpha = .75;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  return shown.length;
}
function drawIntakeMap(F, pts, mode = "both") {
  const { ctx, P, c, bg } = F; bg(.55);
  if (mode !== "pts") densityLayer(F, pts.map(p => [p[0] / 100, p[1] / 100]), .6, 200);
  if (mode !== "heat") { ctx.fillStyle = "#22d3ee"; ctx.globalAlpha = .8; for (const p of pts) { const [x, y] = P(p[0] / 100, p[1] / 100); ctx.beginPath(); ctx.arc(x, y, Math.max(2, c.width / 330), 0, 7); ctx.fill(); } ctx.globalAlpha = 1; }
}
function drawPath(F, xy, col, { w = 1, alpha = .9, arrow = true, obs = null, dot = true } = {}) {
  const { ctx, P, c } = F; if (!xy || xy.length < 2) return;
  ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = Math.max(1.5, c.width / 380) * w; ctx.lineJoin = ctx.lineCap = "round";
  for (let j = 1; j < xy.length; j++) {
    const [x0, y0] = P(xy[j - 1][0] / 100, xy[j - 1][1] / 100), [x1, y1] = P(xy[j][0] / 100, xy[j][1] / 100);
    ctx.globalAlpha = alpha * (obs && !obs[j] ? .4 : 1); ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }
  ctx.globalAlpha = alpha;
  if (dot) { const [sx, sy] = P(xy[0][0] / 100, xy[0][1] / 100); ctx.beginPath(); ctx.arc(sx, sy, c.width / 160 * Math.sqrt(w), 0, 7); ctx.fill(); }
  if (arrow) {
    const n = xy.length - 1, [ex, ey] = P(xy[n][0] / 100, xy[n][1] / 100), [px, py] = P(xy[Math.max(0, n - 2)][0] / 100, xy[Math.max(0, n - 2)][1] / 100);
    const ang = Math.atan2(ey - py, ex - px), r = c.width / 90 * Math.sqrt(w);
    ctx.beginPath(); ctx.moveTo(ex + r * Math.cos(ang), ey + r * Math.sin(ang));
    ctx.lineTo(ex + r * Math.cos(ang + 2.5), ey + r * Math.sin(ang + 2.5)); ctx.lineTo(ex + r * Math.cos(ang - 2.5), ey + r * Math.sin(ang - 2.5)); ctx.fill();
  }
  ctx.globalAlpha = 1;
}
/** attach a canvas to el, and call draw(F) now, on image load and on resize */
function liveCanvas(el, draw) {
  const F = fieldCanvas(el);
  const go = () => { F.size(); draw(F); };
  FIELD.complete ? go() : FIELD.addEventListener("load", go, { once: true });
  window.addEventListener("resize", go); cleanup.push(() => window.removeEventListener("resize", go));
  go.F = F; F.redraw = go; return F;
}
function chipRow(el, opts, cur, cb) {       // single-select chips: buttons, so they work from the keyboard (aria-pressed = selected)
  el.innerHTML = opts.map(([k, l]) => `<button type="button" class="chip ${k === cur ? "on" : ""}" data-k="${k}" aria-pressed="${k === cur}">${l}</button>`).join("");
  el.querySelectorAll(".chip").forEach(ch => ch.onclick = () => { el.querySelectorAll(".chip").forEach(x => { x.classList.toggle("on", x === ch); x.setAttribute("aria-pressed", x === ch); }); cb(ch.dataset.k); });
}

// ------------------------------------------------------------------ hub active / inactive behaviour (team analytics.hub)
// Teleop shifts split by whether our own hub is active (FUEL scored while it is inactive does not count). Each phase is
// {observed_s, shots_pm, made_pm, passes_pm, intakes_pm, defending_frac, zone:{own,neutral,opp}} of {v,n,conf,trend} leaves.
// Activity labels: score = value / threshold; an activity applies at score >= 1 and the top two that apply are combined
// ("Passing + collecting"). Thresholds tuned on 2026wasam (hub active: scorers 30-110 shots/min, others 2-17; hub inactive:
// scorers pass/stockpile 10-57/min and collect 6-13/min; defending_frac tops out near 0.23):
//   Scoring    shots at our hub        >= 8 / min
//   Defending  defending_frac          >= 15 %
//   Passing    passes + feeds + clears >= 5 / min
//   Collecting intakes                 >= 5 / min, or >= 55 % of the time in the neutral zone
// None applies: "Holding in own zone" (own >= 60 %), "Waiting in opponent zone" (opp >= 50 %), else "Mostly idle";
// with "(some <activity>)" when the strongest activity is at least half its threshold.
const HUB_T = { shots_pm: 8, defending_frac: .15, passes_pm: 5, intakes_pm: 5, neutral: .55, own: .6, opp: .5 };
const HUB_ACT = [
  [h => h.shots_pm / HUB_T.shots_pm, "Scoring", "scoring"],
  [h => h.defending_frac / HUB_T.defending_frac, "Defending", "defending"],
  [h => h.passes_pm / HUB_T.passes_pm, "Passing / feeding", "passing"],
  [h => Math.max(h.intakes_pm / HUB_T.intakes_pm, h.neutral / HUB_T.neutral), "Collecting in neutral zone", "collecting"],
];
const HUB_THIN = 3;             // fewer matches than this: shown greyed as thin data
const per = (v, one, many = one + "s") => `${rate_(v)} ${rate_(v) === "1" ? one : many}/min`;
const rate_ = v => !has(v) ? "–" : v >= 9.95 ? String(Math.round(v)) : Number(v).toFixed(1).replace(/\.0$/, "");
/** analytics.hub -> null | {on:{label, html, n, thin}, off:{...}} (label: plain text; html: supporting numbers) */
function hubPhaseSummary(hub) {
  if (!hub || (!hub.on && !hub.off)) return null;
  const one = ph => {
    const z = (ph && ph.zone) || {};
    const g = ph ? { shots_pm: val(ph.shots_pm), made_pm: val(ph.made_pm), passes_pm: val(ph.passes_pm), intakes_pm: val(ph.intakes_pm),
      defending_frac: val(ph.defending_frac), own: val(z.own), neutral: val(z.neutral), opp: val(z.opp), obs: val(ph.observed_s) } : {};
    if (!ph || !Object.values(g).some(has)) return { label: "Not observed", html: `<span class="muted">under 5 s of video in this state</span>`, n: 0, thin: true };
    const n = Math.max(0, ...[ph.observed_s, ph.shots_pm, ph.defending_frac, z.own].map(mn).filter(has));
    const sc = HUB_ACT.map(([f, l, sh]) => [f(g) || 0, l, sh]).sort((a, b) => b[0] - a[0]), hits = sc.filter(x => x[0] >= 1);
    const label = hits.length > 1 ? hits[0][2][0].toUpperCase() + hits[0][2].slice(1) + " + " + hits[1][2] : hits.length ? hits[0][1]
      : ((g.own || 0) >= HUB_T.own ? "Holding in own zone" : (g.opp || 0) >= HUB_T.opp ? "Waiting in opponent zone" : "Mostly idle") + (sc[0][0] >= .5 ? ` (some ${sc[0][2]})` : "");
    const bits = [];
    if (has(g.shots_pm)) bits.push(`${per(g.shots_pm, "shot")}${has(g.made_pm) && g.shots_pm > 0 ? ` (${rate_(g.made_pm)} made)` : ""}`, per(g.passes_pm, "pass", "passes"), per(g.intakes_pm, "pick-up"));
    else bits.push(`<span class="muted">no shot data</span>`);
    if (has(g.defending_frac)) bits.push(`${pct(g.defending_frac)} defending`);
    if ([g.own, g.neutral, g.opp].some(has)) bits.push(`${pct(g.own)} of the time in its own end, ${pct(g.neutral)} in midfield, ${pct(g.opp)} at the other end`);
    const thin = n < HUB_THIN;
    const html = bits.map(b => `<span>${b}</span>`).join(", ") + ` <span class="hp-n">(${n} ${n === 1 ? "match" : "matches"}${has(g.obs) ? `, about ${Math.round(g.obs)} s seen in each` : ""})</span>${thin ? ' <span class="pill thin" title="Seen in fewer than 3 matches: a hint, not a fact">thin data</span>' : ""}`;
    return { label, html, n, thin };
  };
  return { on: one(hub.on), off: one(hub.off) };
}
/** the two-line "Hub on: … / Hub off: …" block; "" when there is no hub data */
function hubPhaseBlock(hub) {
  const HP = hubPhaseSummary(hub); if (!HP) return "";
  return `<div class="hubph">${[["on", "Hub on"], ["off", "Hub off"]].map(([k, t]) => `<div class="hp-row ${k}${HP[k].thin ? " thin" : ""}"><div class="hp-h"><span class="hp-k">${t}:</span> <b>${esc(HP[k].label)}</b></div><div class="hp-d">${HP[k].html}</div></div>`).join("")}</div>`;
}
const hubHelp = () => `<span class="hl"><b>Its shifts, split by whether its own hub is switched on.</b> FUEL scored into a hub that is off does not count, so strong teams switch jobs then: collect, pass, or defend.</span>`
  + `<span class="hl">Rates are per minute of video actually seen in that state, averaged over the matches where we were sure which robot it was. Grey = fewer than ${HUB_THIN} matches: a hint, not a fact.</span>`
  + `<span class="hl">Labels: Scoring ≥ ${HUB_T.shots_pm} shots/min at our hub · Defending ≥ ${pct(HUB_T.defending_frac)} of the time · Passing ≥ ${HUB_T.passes_pm} passes, feeds or clears/min · Collecting ≥ ${HUB_T.intakes_pm} intakes/min or ≥ ${pct(HUB_T.neutral)} of the time in the neutral zone. When two apply, the stronger comes first. Otherwise the zone it waits in, or "Mostly idle".</span>`;

// ------------------------------------------------------------------ one team
// Its page opens with the brief (brief.js), then folded sections, each with its answer in the fold's line. A section is drawn when it
// opens (a field drawing needs its width) and the open ones stay open when you step to the next team. #/<ev>/t/<team>/<section>
// opens one. The drawings (TB) are the same ones the page of a single number uses (teams2.js fieldPage).
// Team frame: own alliance wall on the LEFT, so the driver's left is the top of the picture.
const { teamPage, teamCtx, teamBlocks, perMatchBars, teamSections, teamMatchesHtml, teamMatchCsv } = (() => {
const TP_CSS = `
.tp { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-3); }
.tp-nav { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: var(--sp-2); font-size: var(--fs-foot); }
.tp-nav a { display: inline-flex; align-items: center; gap: 4px; min-height: 36px; color: var(--ink-2); text-decoration: none; font-weight: 600; border-radius: var(--r-s); } .tp-nav a:hover { color: var(--ink); text-decoration: underline; }
.tp-nav a:last-child { justify-self: end; } .tp-nav svg { width: 16px; height: 16px; } .tp-nav .mid { font-weight: 500; justify-self: center; text-align: center; }
.tp-side, .tp-folds { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-2); align-content: start; min-width: 0; } .tp-side .br { max-width: none; }
.tp h3 { display: flex; align-items: center; gap: 6px; } .tp .fold > summary > b { font-size: var(--fs-callout); }
.tp-b + .tp-b, .tn-l0 + .tp-b { margin-top: var(--sp-5); } .tp-b > :first-child { margin-top: 0; } .tp .fold { scroll-margin-top: calc(var(--tb-h) + var(--sp-3)); }
.tp-none { margin: 0; color: var(--ink-2); } .tp-say { margin: 0; line-height: 1.5; max-width: 74ch; } .tp-say + .tp-say, .tp-b > .tp-say + * { margin-top: var(--sp-2); }
.tp-adv { margin: 0; padding-left: 18px; line-height: 1.5; max-width: 74ch; } .tp-adv li + li { margin-top: 4px; }
.tp-tag { display: inline-block; font-size: 11px; line-height: 17px; padding: 0 6px; border-radius: var(--r-tag); border: 1px dashed var(--ink-2); color: var(--ink-2); white-space: nowrap; }
.tp-ctl { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: center; margin-bottom: var(--sp-2); } .tp-ctl .chips { margin: 0; } .tp-ctl select { min-height: 36px; }
.tp-leg { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: center; margin-top: 6px; font-size: var(--fs-cap); color: var(--ink-2); } .tp-leg span { display: inline-flex; align-items: center; gap: 5px; } .tp-leg > span > i { width: 12px; height: 4px; border-radius: 2px; }

.tp-stops { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin: var(--sp-2) 0; padding: 0; list-style: none; }
.tp-stops a { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 4px 12px; border: 1px solid var(--caution-line); border-radius: var(--r-s); background: var(--caution-tint); color: var(--ink); text-decoration: none; } .tp-stops a:hover { border-color: var(--caution); }
.tp-stops a.still { background: none; border-color: var(--line-strong); } .tp-stops small { color: var(--ink-2); } .tp-stops svg { width: 14px; height: 14px; }
.tp-w { color: var(--good); } .tp-l { color: var(--bad); } .tp-res { font-variant-numeric: tabular-nums; } .tp-res small { color: var(--ink-2); }
.tp tr.up td { color: var(--ink-2); } .tp-pt tr { cursor: pointer; } .tp-pt tr.sel td { background: var(--sel); }
.tp .nt-card { border: 0; padding: 0; background: none; } .tp .nt-head h2 { display: none; }
.pm { display: flex; align-items: flex-end; gap: 4px; height: 116px; padding-top: 4px; }
.pm > span { flex: 1 1 0; min-width: 0; max-width: 54px; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 3px; font-size: 11px; color: var(--ink-2); font-variant-numeric: tabular-nums; }
.pm i { display: block; width: 100%; min-height: 2px; border-radius: 4px 4px 0 0; background: var(--gc, var(--good)); } .pm em { font-style: normal; font-weight: 600; color: var(--ink); } .pm .low i { opacity: .35; } .pm .low em { color: var(--ink-2); font-weight: 400; }
@media (min-width: 1100px) { .tp-cols { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: var(--sp-4); align-items: start; } }
@media (min-width: 1100px) { .tp-side { position: sticky; } }
@media (max-width: 1099px) { .tp-cols { display: contents; } }
@media (max-width: 760px) { .tp { gap: var(--sp-2); } .tp-nav { margin: -8px 0 -4px; } }
@media (pointer: coarse) { .tp-nav a, .tp-stops a, .tp-ctl select, .tp .chips > .chip { min-height: 44px; } .tp td a:not([class]) { position: relative; } .tp td a:not([class])::after { content: ""; position: absolute; inset: -14px -8px; } }
.tp-print > h2 { margin: 12px 0 4px; font-size: 16px; } .tp-print .br { max-width: none; } .tp-print :is(td, th) { padding-block: 3px; } .tp-print :is(td, th):last-child { display: none; }
.tp-print .tn-l0 { display: block; columns: 3; column-gap: 24px; } .tp-print .tn-r { display: block; } .tp-print .tn-g h3 { margin-top: 8px; break-after: avoid; } .tp-print .tn-g:first-child h3 { margin-top: 0; } .tp-print .tn { min-height: 0; padding-block: 3px 4px; break-inside: avoid; }
`;
function tpCss() { if (!document.getElementById("tp-css")) { const s = document.createElement("style"); s.id = "tp-css"; s.textContent = TP_CSS; document.head.appendChild(s); } }

const many = (n, one, more = one + "s") => `${n} ${n === 1 ? one : more}`;
/** everything the pieces below read about one team. keys: the matches where we are sure which robot it was; only those give numbers */
async function teamCtx(ev, tk) {
  tpCss();
  const [D, T, SP, SC] = await Promise.all([CS.teams.data(ev), getTeam(ev, tk).catch(() => null), api(`${ev}/spec/${tk}.json`).catch(() => null), api(`${ev}/schedule.json`).catch(() => null)]);
  const R = D.by[tk] || { key: tk, number: num(tk), nickname: "" }, sc = R.sc || {}, cov = sc.coverage || { n: 0, keys: [] }, keys = new Set(cov.keys || []), sure = new Set([...keys].map(shortKey));
  const t = T || {}, all = t.matches || [], mixed = !t.verified_only && all.some(m => !keys.has(m.match));      // an old file: its sums mix in matches where the robot wasn't certain
  const sched = ((SC && SC.matches) || []).filter(m => [...(m.red || []), ...(m.blue || [])].includes(tk)).sort((a, b) => a.time - b.time);
  const trust = Object.fromEntries((D.e.matches || []).map(m => [m.key, CS.matchTrust ? CS.matchTrust(m) : {}])), missed = k => { const x = trust[k] || {}; return x.none ? "all" : x.few ? "half" : ""; };      // how much of the alliance's FUEL the video missed (schedule.js)
  return { ev, tk, D, R, SP, sc, missed, V: sc.video || {}, cov, keys, all, ok: all.filter(m => keys.has(m.match) && m.analytics), ag: (!mixed && t.analytics) || null, heat: mixed ? null : t.heat, grid: t.grid,
    intakes: mixed ? [] : t.intakes_map || [], routines: mixed ? [] : t.routines || [], shots: (t.shots_map || []).filter(p => sure.has(p.m)), autos: (t.autos || []).filter(a => sure.has(a.short) && a.xy && a.xy.length),
    starts: Array.isArray(t.starts) && !mixed ? t.starts.filter(x => keys.has(x.match) && SPOTS.includes(x.spot)) : null,
    list: sched.length ? sched : all.map(m => ({ key: m.match, short: m.short, red: m.alliance === "red" ? [tk] : [], blue: m.alliance === "red" ? [] : [tk], played: true })) };
}
const sideOf = (m, tk) => (m.red || []).includes(tk) ? "red" : "blue";

/** one bar per match, all on one scale from zero. get(analytics) -> number | null. fuel: a count of FUEL, so a match where the video
 *  missed over half of it is faded and marked as a minimum */
function perMatchBars(C, get, f, label, fuel) {
  const pts = C.ok.filter(m => !fuel || C.missed(m.match) !== "all").map(m => { let v = null; try { v = get(m.analytics, m); } catch (e) { } return { m: m.short || shortKey(m.match), v: has(v) ? +v : null, low: fuel && C.missed(m.match) }; }).filter(p => p.v != null);
  if (!pts.length) return "";
  const mx = Math.max(1e-9, ...pts.map(p => p.v)), t = v => fmtV(v, f === "p" ? "p" : v >= 10 || Number.isInteger(v) ? "0" : "1");
  return `<div class="pm" role="img" aria-label="${esc(label)}: ${esc(pts.map(p => `${p.m} ${t(p.v)}`).join(", "))}">${pts.map(p => `<span${p.low ? ' class="low"' : ""}><em>${p.low ? "≥" : ""}${t(p.v)}</em><i style="height:${Math.max(2, p.v / mx * 74).toFixed(0)}px"></i>${esc(p.m)}</span>`).join("")}</div>${pts.some(p => p.low) ? `<p class="tp-none small">Faded, ≥: the video missed over half of the alliance's FUEL in that match.</p>` : ""}`;
}

/** a link into the replay at a moment of the match. clock = seconds of match time (auto 0 to 20); the video's own time is only in the
 *  match file, so it is looked up on the tap. Without it (offline) the link opens the replay from the start */
function replayAt(a, ev, key, clock) {
  a.href = `#/${ev}/m/${key}`;
  a.addEventListener("click", async e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault(); let q = "";
    try {
      const m = await api(`${ev}/m/${key}.json`), T = (m.t_teleop_start || 23.5) - .5, at = (m.t_start || 0) + (clock <= 20 ? clock : clock + T - 20) - 3;
      if (Number.isFinite(at)) q = `?t=${Math.max(0, at).toFixed(1)}`;
    } catch (x) { }
    if (a.isConnected) location.hash = `#/${ev}/m/${key}${q}`;
  });
}

// ---- where it starts in auto, counted like in the match plan (t/<team>.json starts, live/coverage.py start_spot). Files from before have
// only the paths, 5 points a second from half a second before the start: where it was first seen, unless that was over 3 s in or outside its own end
const SPOTS = ["left", "centre", "right"];            // as its own drivers see it: the pages say whose
const spotOf = (C, i) => i === 1 ? SPOTS[1] : `${C.tk === C.D.team ? "our" : "its drivers'"} ${SPOTS[i]}`;
const startSpot = xy => !xy || xy[0] < 1190 ? null : xy[1] < 270 ? 0 : xy[1] > 540 ? 2 : 1;
const startXY = a => { const i = a.obs ? a.obs.findIndex(Boolean) : 0; return i < 0 || i >= 18 ? null : a.xy[i]; };
function startsOf(C) {
  const by = [[], [], []]; if (C.starts) C.starts.forEach(x => by[SPOTS.indexOf(x.spot)].push(x.short)); else C.autos.forEach(a => { const s = startSpot(startXY(a)); if (s != null) by[s].push(a.short); });
  const n = by[0].length + by[1].length + by[2].length, l = by.map((m, i) => ({ spot: spotOf(C, i), m })).filter(x => x.m.length).sort((a, b) => b.m.length - a.m.length);
  return n ? { n, l } : null;
}

// ---- lanes and the drive into each volley (spec/<team>.json)
const LANE_COL = { trench: "#22d3ee", bump: "#f59e0b", neutral: "#a78bfa", zone: "#64748b" };
const LANE_BANDS = [["trench", "L", 0, 1.194], ["bump", "L", 1.584, 3.438], ["bump", "R", 4.631, 6.486], ["trench", "R", 6.876, 8.069]];
function laneDiagram(F, sp) {
  const { ctx, P, S, c, bg } = F; bg(.35);
  const cnt = { own: (sp.lanes.own || {}).counts || {}, opp: (sp.lanes.opp || {}).counts || {} }, mx = Math.max(1, ...Object.values(cnt.own), ...Object.values(cnt.opp)), fs = Math.max(11, c.width / 62);
  for (const [line, x] of [["own", HUBS.red[0]], ["opp", HUBS.blue[0]]]) for (const [kind, side, y0, y1] of LANE_BANDS) {
    const n = cnt[line][`${kind}_${side}`] || 0, [px0, py0] = P(x + .55, y0), [px1, py1] = P(x - .55, y1);
    ctx.fillStyle = LANE_COL[kind]; ctx.globalAlpha = n ? .18 + .62 * n / mx : .06; ctx.fillRect(px0, py0, px1 - px0, py1 - py0); ctx.globalAlpha = 1;
    ctx.strokeStyle = LANE_COL[kind]; ctx.lineWidth = 1; ctx.strokeRect(px0, py0, px1 - px0, py1 - py0);
    ctx.fillStyle = "#fff"; ctx.font = `600 ${fs}px system-ui`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(String(n), (px0 + px1) / 2, (py0 + py1) / 2);
  }
  ctx.font = `${fs}px system-ui`; ctx.textBaseline = "top";
  const lab = (t, x, y, al = "left") => { ctx.textAlign = al; const w = ctx.measureText(t).width; ctx.fillStyle = "rgba(0,0,0,.6)"; ctx.fillRect(al === "left" ? x - 3 : x - w - 3, y - 2, w + 6, fs + 5); ctx.fillStyle = "#e6edf3"; ctx.fillText(t, x, y); };
  lab("its drivers' left", 6, 6); lab("its drivers' right", 6, c.height - fs - 8); lab("own end", P(HUBS.red[0], 0)[0] + S(.8), c.height / 2 - fs / 2); lab("their end", P(HUBS.blue[0], 0)[0] - S(.8), c.height / 2 - fs / 2, "right");
}
/** what it kept of its scoring while defended: worth a number on its own only when the range is at most half of its usual scoring wide */
const keptSure = r => !!r.ci && r.ci[1] - r.ci[0] <= .5;
const laneKey = p => p.approach && p.approach.lane !== "unknown" ? p.approach.lane : p.from === "neutral exit" ? "neutral" : "zone";
const laneTxt = p => p.approach && p.approach.lane !== "unknown" ? `${p.approach.lane}, ${p.approach.side === "L" ? "left" : "right"}` : p.from === "neutral exit" ? "from midfield" : "stayed in its end";
/** the drive leading into each volley, all lined up on the first shot. Still lines only when the person asked for less motion */
function pathsAnim(el, getPaths, getSel) {
  const F = fieldCanvas(el), off = document.createElement("canvas"), still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let T0 = performance.now(), span = [-5, 5], raf = 0, dead = false, stale = true;
  function rebuild() {
    F.size(); off.width = F.c.width; off.height = F.c.height;
    const ps = getPaths(), sel = getSel(), o = off.getContext("2d");
    span = [-Math.max(2, ...ps.map(p => p.i / p.hz)), Math.max(1, ...ps.map(p => (p.xy.length - 1 - p.i) / p.hz)) + 1.2];
    o.globalAlpha = .5; if (FIELD.complete && FIELD.naturalWidth) o.drawImage(FIELD, 0, 0, off.width, off.height); else { o.fillStyle = "#3a3f46"; o.fillRect(0, 0, off.width, off.height); } o.globalAlpha = 1;
    drawHubMark({ ...F, ctx: o }, HUBS.red[0], HUBS.red[1]);
    const lw = Math.max(1.2, off.width / 520);
    for (const p of ps) {
      const hi = sel == null || sel === p; o.lineCap = o.lineJoin = "round";
      for (let j = 1; j < p.xy.length; j++) {
        const a = p.xy[j - 1], b = p.xy[j]; if (!a || !b) continue;
        const [x0, y0] = F.P(a[0] / 100, a[1] / 100), [x1, y1] = F.P(b[0] / 100, b[1] / 100);
        o.strokeStyle = j > p.i ? C_MADE : LANE_COL[laneKey(p)] || LANE_COL.zone; o.lineWidth = (j > p.i ? 2.2 : 1.2) * lw * (sel === p ? 1.8 : 1);
        o.globalAlpha = hi ? .85 : .12; o.beginPath(); o.moveTo(x0, y0); o.lineTo(x1, y1); o.stroke();
      }
      const s = p.xy[Math.min(p.i, p.xy.length - 1)];
      if (s) { const [x, y] = F.P(s[0] / 100, s[1] / 100), r = 3 * lw; o.globalAlpha = hi ? 1 : .2; o.strokeStyle = "#fff"; o.lineWidth = lw * 1.4; o.beginPath(); o.moveTo(x - r, y - r); o.lineTo(x + r, y + r); o.moveTo(x + r, y - r); o.lineTo(x - r, y + r); o.stroke(); }
    }
    o.globalAlpha = 1; stale = false;
  }
  function frame(now) {
    if (dead) return;
    raf = still && !stale ? 0 : requestAnimationFrame(frame);
    if (!F.c.offsetParent) return;                       // folded away: nothing to draw
    if (stale) rebuild();
    const { ctx, c, P } = F, sel = getSel();
    ctx.clearRect(0, 0, c.width, c.height); ctx.drawImage(off, 0, 0); if (still) return;
    const tau = span[0] + ((now - T0) / 1000) % (span[1] - span[0] + 1), r = Math.max(3, c.width / 150), k = window.devicePixelRatio || 1;
    for (const p of getPaths()) {
      if (sel != null && sel !== p) continue;
      const q = p.i + tau * p.hz, j = Math.floor(q); if (j < 0 || j >= p.xy.length - 1) continue;
      const a = p.xy[j], b = p.xy[j + 1] || a; if (!a || !b) continue;
      const [x, y] = P((a[0] + (b[0] - a[0]) * (q - j)) / 100, (a[1] + (b[1] - a[1]) * (q - j)) / 100);
      ctx.fillStyle = tau >= 0 ? C_MADE : "#fff"; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    }
    ctx.fillStyle = "rgba(0,0,0,.6)"; ctx.fillRect(6 * k, 6 * k, 124 * k, 22 * k); ctx.fillStyle = tau >= 0 ? C_MADE : "#e6edf3"; ctx.font = `600 ${12 * k}px system-ui`; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText(tau < 0 ? `${(-tau).toFixed(1)} s to first shot` : `shooting, ${tau.toFixed(1)} s`, 12 * k, 17 * k);
  }
  const redo = () => { stale = true; T0 = performance.now(); if (!raf) raf = requestAnimationFrame(frame); };
  window.addEventListener("resize", redo); FIELD.complete || FIELD.addEventListener("load", redo, { once: true }); redo();
  cleanup.push(() => { dead = true; cancelAnimationFrame(raf); window.removeEventListener("resize", redo); });
  return redo;
}

/** the matches its FUEL a match is worked out from: the video caught nearly all of the alliance's FUEL (scout.json made_pm.per_match);
 *  none of those: the ones where it caught any */
function countedOn(C) {
  const M = C.V.made_pm || {}, g = Object.fromEntries((M.per_match || []).map(x => [shortKey(x.m), x.gate])), all = C.ok.filter(m => m.analytics.scoring && has(m.analytics.scoring.made)); if (M.lower_bound) return all;       // "at least": every match counts
  const seen = all.filter(m => C.missed(m.match) !== "all"), good = seen.filter(m => { const x = g[m.short || shortKey(m.match)]; return x ? x === "ok" || x === "over" : !C.missed(m.match); });
  return good.length ? good : seen;
}
/** why its FUEL a match isn't the average of the bars, and how much FUEL in those matches is in nobody's number */
function pulledTxt(C) {
  const m = C.V.made_pm || {}, un = C.ok.map(x => ({ m: x.short || shortKey(x.match), n: x.analytics.scoring.unsure || 0, made: x.analytics.scoring.made || 0 })).filter(x => x.n >= 10 && x.n >= .1 * (x.n + x.made)), out = [];
  if (m.n && has(m.raw) && Math.abs(m.v - m.raw) >= Math.max(2, .1 * m.raw)) out.push(`Its number is ${fmtV(m.v, "0")} a match and not ${fmtV(m.raw, "0")}, the plain average of the ${many(m.n, "match", "matches")} that count: with so few we lean toward this event's average.`);
  if (un.length) out.push(`Not counted, because it may have been another robot: ${un.map(x => `${x.n} FUEL in ${esc(x.m)}`).join(", ")}.`);
  return out.map(t => `<p class="tp-none small" style="margin-top:6px">${t}</p>`).join("");
}

// ---- the pieces. Each draws into el (already on the page and visible); returns nothing
const tbNone = (el, t) => { el.innerHTML = `<p class="tp-none">${t}</p>`; };
const noVideo = C => C.cov.n ? "Not enough video of this yet." : "No match on video yet where we could tell which robot it was.";
const TB = {
  fuel(el, C) { const h = perMatchBars(C, a => a.scoring.made, "0", "FUEL made", true); if (!h) return tbNone(el, noVideo(C)); const l = C.ok[C.ok.length - 1];
    el.innerHTML = `<h3>FUEL made, match by match ${CS.help(`Counted from video, only in the ${many(C.ok.length, "match", "matches")} where we were sure which robot it was, and only the shots we are sure it took.`, "About the bars")}<span class="muted" style="font-weight:400">last on video: ${esc(l.short)}</span></h3>${h}${pulledTxt(C)}`; },
  // the same matches as its FUEL a match, so the parts add up to that number's plain average
  periods(el, C) { const ms = countedOn(C), b = {}; if (!ms.length) return tbNone(el, noVideo(C));
    ms.forEach(m => Object.entries(m.analytics.scoring.by_period || {}).forEach(([p, x]) => { const y = b[p] = b[p] || { a: 0, m: 0 }; y.a += x.a / ms.length; y.m += x.m / ms.length; }));
    el.innerHTML = `<h3>When it scores ${CS.help("FUEL per match in each part of the match: how much went in, of how much it shot. The hub is switched off in some shifts, so gaps there are normal.", "About the parts of the match")}</h3>${periodBars(b)}<p class="tp-none small" style="margin-top:6px">Average of ${many(ms.length, "match", "matches")}: ${ms.map(m => esc(m.short || shortKey(m.match))).join(", ")}.</p>`; },
  hub(el, C) { const h = C.ag ? hubPhaseBlock(C.ag.hub) : ""; if (!h) return tbNone(el, noVideo(C)); el.innerHTML = `<h3>What it does while its hub is on, and off ${CS.help(hubHelp(), "About hub on and off")}</h3>${h}`; },
  shots(el, C) {
    if (!C.shots.length) return tbNone(el, noVideo(C));
    el.innerHTML = `<h3>Where it shoots from ${CS.help(`<span class="hl">Every shot we saw, from its own end: own wall on the left, its hub ringed. Brighter = more shots from there.</span><span class="hl"><b>Passes and clears</b> are FUEL sent anywhere but its hub.</span>`, "How to read the shot map")}</h3>
      <div class="tp-ctl"><div class="chips" role="group" aria-label="Which shots" data-c="s"></div><div class="chips" role="group" aria-label="Part of the match" data-c="p"></div></div><div data-c="f"></div><div class="tp-leg">${shotLegend()}<span data-c="n"></span></div>`;
    const $ = k => el.querySelector(`[data-c="${k}"]`); let pf = "all", show = "hub";
    const F = liveCanvas($("f"), f => { const n = drawShotChart(f, C.shots, "both", pf, show); $("n").textContent = `${n} ${show === "out" ? "passes and clears" : n === 1 ? "shot" : "shots"} in ${many(new Set(C.shots.map(s => s.m)).size, "match", "matches")}`; });
    const chips = () => { const c = shotCounts(C.shots, pf); chipRow($("s"), [["hub", "Hub shots"], ["out", "Passes and clears"]].map(([k, l]) => [k, `${l} <span class="chipn">${c[k]}</span>`]), show, k => { show = k; F.redraw(); }); };
    chipRow($("p"), [["all", "Whole match"], ["auto", "Auto"], ["tele", "Teleop"]], pf, k => { pf = k; chips(); F.redraw(); }); chips();
  },
  paths(el, C) {
    const all = ((C.SP && C.SP.paths) || []).filter(p => p.hub > 0 && p.n >= 3 && C.keys.has(p.key)); if (!all.length) return tbNone(el, noVideo(C));
    const ms = [...new Set(all.map(p => p.m))]; let sel = null, cur = [], full = false;
    el.innerHTML = `<h3>The drive into each volley ${CS.help(`<span class="hl">Every volley of 3 or more, lined up on the first shot (the white cross). The line is the drive before it, green is the drive while shooting.</span><span class="hl">Tap a row to see one alone; “Watch” opens the video there.</span>`, "How to read the drives")}</h3>
      <div class="tp-ctl"><select data-c="m" aria-label="Match"><option value="">All matches</option>${ms.map(m => `<option>${esc(m)}</option>`).join("")}</select><div class="chips" role="group" aria-label="Part of the match" data-c="p"></div></div>
      <div data-c="f"></div><div class="tp-leg"><span><i style="background:${LANE_COL.trench}"></i>through the trench</span><span><i style="background:${LANE_COL.bump}"></i>over the bump</span><span><i style="background:${LANE_COL.neutral}"></i>from midfield</span><span><i style="background:${LANE_COL.zone}"></i>stayed in its end</span><span><i style="background:${C_MADE}"></i>shooting</span></div>
      <p class="tp-say" data-c="t" style="margin:var(--sp-2) 0"></p><div class="tablewrap tp-pt"><table data-c="l"></table></div><button type="button" data-c="a" style="margin-top:var(--sp-2)"></button>`;
    const $ = k => el.querySelector(`[data-c="${k}"]`), redo = pathsAnim($("f"), () => cur, () => sel); let per = "tele";
    const table = () => {
      $("l").innerHTML = `<thead><tr><th>Match</th><th class="num" data-pri="850">Made</th><th data-pri="600">Came in</th><th class="num" data-pri="300">Clock</th><th class="num" data-pri="200">Drive s</th><th data-pri="400">Shot from</th><th data-pri="800"><span class="vh">Video</span></th></tr></thead><tbody>${(full ? cur : cur.slice(0, 8)).map((p, i) => `<tr class="${sel === p ? "sel" : ""}" data-i="${i}"><td>${esc(p.m)}</td><td class="num">${p.made} of ${p.hub}</td>
        <td>${laneTxt(p)}</td><td class="num">${fmtV(p.t, "0")} s</td><td class="num">${fmtV(p.lead_s)}</td><td>${p.moving == null ? "–" : p.moving ? "driving" : "standing"}</td><td><a href="#/${C.ev}/m/${esc(p.key)}?t=${Math.max(0, p.vt - p.lead_s - 1).toFixed(1)}">Watch</a></td></tr>`).join("") || `<tr><td colspan="7" class="muted">No volleys here.</td></tr>`}</tbody>`;
      $("a").hidden = full || cur.length <= 8; $("a").textContent = `Show all ${cur.length}`; $("a").onclick = () => { full = true; table(); };
      $("l").onclick = e => { const tr = e.target.closest("tr[data-i]"); if (!tr || e.target.closest("a, button")) return; const p = cur[+tr.dataset.i]; sel = sel === p ? null : p; $("l").querySelectorAll("tr[data-i]").forEach(x => x.classList.toggle("sel", cur[+x.dataset.i] === sel)); redo(); };
    };
    const go = () => {
      const m = $("m").value; sel = null; full = false; cur = all.filter(p => (!m || p.m === m) && (per === "auto") === (p.per === "auto"));
      const by = {}; cur.forEach(p => { const k = laneTxt(p); by[k] = (by[k] || 0) + 1; }); const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0], mv = cur.filter(p => p.moving != null);
      $("t").textContent = cur.length ? `${many(cur.length, "volley", "volleys")}. Most often: ${top[0]} (${top[1]} of ${cur.length}). First shot while driving in ${mv.filter(p => p.moving).length} of ${mv.length}.` : "";
      table(); redo();
    };
    $("m").onchange = go; chipRow($("p"), [["tele", "Teleop"], ["auto", "Auto"]], per, k => { per = k; go(); }); go();
  },
  autos(el, C) {
    if (!C.autos.length) return tbNone(el, noVideo(C));
    const st = startsOf(C), rs = C.routines, by = Object.fromEntries(C.autos.map(a => [a.short, a])); let cur = "";
    el.innerHTML = `<h3>Where it starts and drives ${CS.help(`<span class="hl">One line per auto on video, from its own end: own wall on the left, its drivers' left at the top. Dot = where it started, arrow = where auto ended.</span><span class="hl">Autos that start and drive alike share a name (Auto A, Auto B).</span>`, "How to read the autos")}</h3>
      <p class="tp-say">${st ? `Starts: ${st.l.map(x => `<b>${x.spot}</b> ${x.m.length} of ${st.n} <span class="muted">(${x.m.map(esc).join(", ")})</span>`).join("; ")}.` : "The video never shows where it starts."}${st && st.n < C.autos.length ? ` <span class="muted">In ${C.autos.length - st.n} more the start wasn't in view.</span>` : ""}</p>
      ${rs.length ? `<div class="tp-ctl"><div class="chips" role="group" aria-label="Which auto" data-c="r"></div></div>` : ""}<div data-c="f"></div><p class="tp-say" data-c="t" style="margin-top:var(--sp-2)"></p>`;
    const $ = k => el.querySelector(`[data-c="${k}"]`), R = () => rs.find(r => r.id === cur);
    const F = liveCanvas($("f"), f => { f.bg(.6); const r = R(), on = r ? (r.matches || []).map(m => by[m]).filter(Boolean) : C.autos;
      on.forEach((a, i) => drawPath(f, a.xy, PALETTE[C.autos.indexOf(a) % PALETTE.length], { alpha: r ? .55 : .85, obs: a.obs })); if (r && r.xy) drawPath(f, r.xy, "#ffffff", { w: 1.8 }); });
    const say = () => { const r = R(); $("t").innerHTML = r ? `<b>${esc(r.name)}</b>, ${r.n} of ${r.of} autos on video (${(r.matches || []).map(esc).join(", ")}).${has(r.made_avg) ? ` Makes about ${fmtV(r.made_avg, "0")} FUEL.` : ""} ${r.kind === "static" ? "It barely moved." : r.n > 1 && has(r.consistency) ? `The runs stay within about ${fmtV(r.consistency)} m of each other.` : "Seen once."}`
      : C.autos.map((a, i) => `<span style="white-space:nowrap"><i class="sw" style="background:${PALETTE[i % PALETTE.length]}" aria-hidden="true"></i>${esc(a.short)}</span>`).join(" "); };
    if (rs.length) chipRow($("r"), [["", "All"], ...rs.map(r => [r.id, `${esc(r.name)} <span class="chipn">${r.n}</span>`])], cur, k => { cur = k; say(); F.redraw(); });
    say();
  },
  defend(el, C) {
    const df = (C.SP && C.SP.defense) || {}, r = df.received || {}, us = C.tk === C.D.team, n = C.R.number;
    const all = (df.advice || []).map(t => adviceText(t, C.tk === C.D.team ? "us" : "")), tips = all.filter(t => !/^Undefended/.test(t)), base = all.find(t => /^Undefended/.test(t));
    el.innerHTML = `${tips.length ? `<ul class="tp-adv">${tips.map(t => `<li>${esc(t)}</li>`).join("")}</ul>` : `<p class="tp-none">${C.cov.n ? "Nothing on video yet that says how to stop it." : noVideo(C)}</p>`}
      <p class="tp-say" style="margin-top:var(--sp-3)">${r.ratio != null && r.tested >= 3 ? `${keptSure(r) ? "" : "Can't tell yet whether defense slows it. "}While defended it kept <b>${pct(r.ratio)}</b> of its usual scoring (${many(r.tested, "time")}${r.ci ? `, could be ${pct(r.ci[0])} to ${pct(r.ci[1])}` : ""}). <span class="tp-tag">assumption, not measured</span> ${CS.help(CS.terms.assumption.how, "About assumptions")}` : r.n ? `Seen defended ${many(r.n, "time")}${r.tested && r.tested < r.n ? `, ${r.tested === 1 ? "once" : "twice"} with points at stake` : ""}: too little to say how much it helps.` : C.cov.n ? "Nobody has been seen defending it." : ""}</p>
      ${base ? `<p class="tp-say muted">${esc(base)}</p>` : ""}${us ? "" : `<div class="actrow" style="margin-top:var(--sp-3)"><a class="cmp-btn primary" href="#/${C.ev}/selection/defense/${C.tk}">Full plan to defend ${n}</a></div>`}`;
  },
  lanes(el, C) {
    const L = (C.SP && C.SP.lanes) || {}, own = L.own || {}; if (!own.n && !(L.opp && L.opp.n)) return tbNone(el, noVideo(C));
    el.innerHTML = `<h3>How it crosses ${CS.help("How often it drove through each gap, there and back. Trenches are at the edges, bumps next to the hub.", "How to read the crossings")}</h3><div data-c="f"></div><div class="tp-leg"><span><i style="background:${LANE_COL.trench}"></i>trench</span><span><i style="background:${LANE_COL.bump}"></i>bump</span><span>${L.trench_capable === false ? "Never seen in a trench." : has(L.trench_share) ? `At its own end it took a trench ${pct(L.trench_share)} of the time, in ${many(own.n, "crossing")}` : ""}</span></div>`;
    liveCanvas(el.querySelector("[data-c]"), F => laneDiagram(F, C.SP));
  },
  intake(el, C) {
    if (!C.intakes.length) return tbNone(el, noVideo(C));
    el.innerHTML = `<h3>Where it picks up FUEL ${CS.help("Every pick-up from the floor we saw, from its own end (own wall on the left).", "About the pick-ups")}</h3><div data-c="f"></div><div class="tp-leg"><span>${many(C.intakes.length, "pick-up")} in ${many(C.ok.length, "match", "matches")}</span></div>`;
    liveCanvas(el.querySelector("[data-c]"), F => drawIntakeMap(F, C.intakes));
  },
  heat(el, C) {
    if (!C.heat || !C.heat.length) return tbNone(el, noVideo(C));
    const z = (C.ag && C.ag.movement && C.ag.movement.zone) || {}, zs = [["its own end", val(z.own)], ["midfield", val(z.neutral)], ["the other end", val(z.opp)]].filter(x => has(x[1]));
    el.innerHTML = `<h3>Where it spends teleop ${CS.help("Brighter = more time there. Its own end is on the left.", "About the time map")}</h3><div data-c="f"></div>${zs.length ? `<div class="tp-leg">${zs.map(x => `<span>${pct(x[1])} in ${x[0]}</span>`).join("")}</div>` : ""}`;
    liveCanvas(el.querySelector("[data-c]"), F => {
      const { ctx, P, bg } = F, g = C.grid, mx = Math.max(...C.heat.flat()) || 1; bg(.6);
      for (let i = 0; i < C.heat.length; i++) for (let j = 0; j < C.heat[i].length; j++) {
        const v = C.heat[i][j] / mx; if (v < .02) continue;
        const [x0, y0] = P(i * g, j * g), [x1, y1] = P((i + 1) * g, (j + 1) * g);
        ctx.fillStyle = `hsla(${Math.round(55 - 55 * v)},100%,55%,${.25 + .6 * Math.sqrt(v)})`; ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0) + .5, Math.abs(y1 - y0) + .5);
      }
    });
  },
  stops(el, C) {
    const st = robotStops(C.sc), low = C.ok.filter(m => (m.analytics.reliability || {}).low_coverage).map(m => m.short);
    if (!st) return tbNone(el, C.cov.n ? "Not known: these numbers are from before stops were listed." : `Not known. ${noVideo(C)}`);
    el.innerHTML = `<p class="tp-say">${st.k ? `Stood still for 15 seconds or more in <b>${st.k} of ${st.n}</b> tracked matches.${st.list.length ? " Tap one to watch it:" : ""}` : `Never stood still for 15 seconds in <b>${st.n}</b> tracked ${st.n === 1 ? "match" : "matches"}.`} ${CS.help(CS.terms.stops.how, "What counts as a stop")}</p>
      ${st.list.length ? `<ul class="tp-stops">${st.list.map((x, i) => `<li><a data-i="${i}" class="${x.still ? "still" : ""}">${CS.icon("play")}<span><b>${esc(x.m)}</b> ${Math.round(x.s)} s <small>${has(x.t0) ? matchClock(x.t0) : ""}${x.still ? ", while shooting" : ""}</small></span></a></li>`).join("")}</ul>` : ""}
      ${low.length ? `<p class="tp-say muted">Out of view for long stretches in ${low.map(esc).join(", ")}, so a stop there could be missed.</p>` : ""}`;
    el.querySelectorAll("a[data-i]").forEach(a => { const x = st.list[+a.dataset.i], key = CS.matchKeyOf(C.ev, x.m); if (key) replayAt(a, C.ev, key, x.t0 || 0); });
    const N = CS.notesNow && CS.notesNow(C.ev), bad = ((N && N.byTeam && N.byTeam[C.tk]) || []).filter(n => CS.noteTags && CS.noteTags(n.text).tags.some(t => t === "Broke" || t === "Tippy" || t === "Fixed"));
    if (bad.length) el.insertAdjacentHTML("beforeend", `<h3>What scouts wrote</h3><ul class="tp-adv">${bad.slice(0, 5).map(n => `<li>${n.match ? `<b>${esc(shortKey(n.match))}</b> ` : ""}${esc(n.text)} <span class="muted">${esc((n.author && n.author.display_name) || "a scout")}</span></li>`).join("")}</ul>`);
  },
  climb(el, C) {
    const c = C.sc.climb; if (!c || !c.n) return tbNone(el, "No official results yet.");
    const L = Object.entries(c.levels || {}).filter(([k, v]) => +k && v);
    el.innerHTML = `<p class="tp-say">${L.length ? `Climbed in ${L.reduce((a, x) => a + x[1], 0)} of ${c.n} quals: ${L.map(([k, v]) => `level ${esc(k)} ${v === 1 ? "once" : v + " times"}`).join(", ")}.` : `Hasn't climbed in ${many(c.n, "qual")}.`} <span class="muted">From official results.</span></p>`;
  },
};
function teamBlocks(el, C, ids) { for (const id of ids) { const d = document.createElement("div"); d.className = "tp-b"; d.dataset.b = id; el.append(d); TB[id](d, C); } }

// ---- its matches: every one on the schedule, with what the video showed
function teamMatchRows(C) {
  const V = Object.fromEntries(C.all.map(m => [m.match, m])), st = robotStops(C.sc), sp = st ? st.list : [];
  const pred = Object.fromEntries((((C.D || {}).e || {}).matches || []).map(e => [e.key, e.pred]));
  return C.list.map(m => { const al = sideOf(m, C.tk), s1 = sp.find(x => x.m === m.short), r = m.result, ot = al === "red" ? "blue" : "red", t = V[m.key], a = t && C.keys.has(m.key) ? t.analytics : null;
    return { m, al, t, a, at: m.time ? CS.say.startAt(m.time, ((C.D || {}).est || {})[m.key], pred[m.key]).est : null, us: r && r[al] != null ? r[al] : null, them: r && r[ot] != null ? r[ot] : null, res: !r || r[al] == null ? "" : r.winner === al ? "Won" : r.winner === ot ? "Lost" : "Tied", still: !!(s1 && s1.still), stop: s1 ? s1.s : (a && st && !(a.reliability || {}).low_coverage ? 0 : null) }; });       // null = nobody knows
}
function teamMatchesHtml(C) {
  const rows = teamMatchRows(C); if (!rows.length) return `<p class="tp-none">No matches on the schedule yet.</p>`;
  const climbs = rows.some(x => x.a && x.a.endgame && x.a.endgame.level);
  return `<div class="tablewrap"><table><thead><tr><th>Match</th><th>Result</th><th class="num" data-pri="800">FUEL made</th><th class="num" data-pri="500">Auto FUEL</th><th class="num" data-pri="300">Cycle</th><th class="num" data-pri="400">Defending</th>${climbs ? `<th data-pri="250">Climb</th>` : ""}<th class="num" data-pri="600"${tipA("Its longest stop of 15 s or more in that match. The match page lists them all.")}>Stopped</th><th data-pri="700"><span class="vh">Replay</span></th></tr></thead><tbody>${rows.map(({ m, al, t, a, at, us, them, res, stop, still }) => `<tr${m.played ? "" : ` class="up"`}><td><a href="#/${C.ev}/match/${esc(m.key)}"><b>${esc(m.short)}</b></a> <span class="${al[0]}">${al}</span></td>
    <td class="tp-res">${res ? `<b class="${res === "Won" ? "tp-w" : res === "Lost" ? "tp-l" : ""}">${res}</b> <small>${us} to ${them}</small>` : m.played ? "–" : `<small>${at ? esc(CS.fmtWhen(at)) : "not played"}</small>`}</td>
    <td class="num">${a ? C.missed(m.key) ? `<span class="muted"${tipA(C.missed(m.key) === "all" ? "The video caught almost none of the alliance's FUEL in this match." : "The video missed over half of the alliance's FUEL in this match, so this is a minimum.")}>${C.missed(m.key) === "all" ? "not seen" : `≥${a.scoring.made ?? 0}`}</span>` : `${a.scoring.made ?? "–"} <span class="muted small"${a.scoring.unsure >= 10 && a.scoring.unsure >= .1 * (a.scoring.unsure + a.scoring.made) ? tipA(`${a.scoring.unsure} more went in that may have been another robot's, so nobody gets them.`) : ""}>of ${a.scoring.attempts ?? "–"}</span>` : t ? `<span class="muted small"${tipA("The video was tracked, but we could not tell which robot was which, so this match gives no numbers.")}>robot not certain</span>` : `<span class="muted small">${m.played ? "no video" : ""}</span>`}</td>
    <td class="num">${a && has(a.auto.made) && C.missed(m.key) !== "all" ? (C.missed(m.key) ? "≥" : "") + a.auto.made : "–"}</td><td class="num">${a && has(a.scoring.cycle_s) ? fmtV(a.scoring.cycle_s) + " s" : "–"}</td><td class="num">${a && has(a.defense.time_s) ? fmtV(a.defense.time_s, "0") + " s" : "–"}</td>${climbs ? `<td>${a && a.endgame && a.endgame.level ? "level " + a.endgame.level : "–"}</td>` : ""}
    <td class="num">${!a ? "–" : stop ? `<b>${Math.round(stop)} s</b>${still ? " <small>while shooting</small>" : ""}` : stop == null ? `<span class="muted"${tipA((a.reliability || {}).low_coverage ? "It was out of view for long stretches of this match, so a stop could be missed." : "Not known: these numbers are from before stops were listed.")}>?</span>` : "no"}</td><td>${t ? `<a href="#/${C.ev}/m/${esc(m.key)}">Replay</a>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
}
const teamMatchCsv = C => [["Team", "Match", "Alliance", "Result", "Our score", "Their score", "On video", "FUEL made", "FUEL shot", "Accuracy", "FUEL made, robot not certain", "Auto FUEL made", "FUEL is a minimum", "Cycle s", "Fire rate per s", "Biggest volley", "Pick-ups", "Defending s", "Stopped s", "Climb level", "Distance m"],
  ...teamMatchRows(C).map(({ m, al, t, a, us, them, res, stop }) => { const s = (a && a.scoring) || {}, un = a && C.missed(m.key), f = un === "all" ? {} : s;         // empty = not known, like on the page
    return [C.R.number, m.short, al, res, us, them, a ? "yes" : t ? "robot not certain" : "no", f.made, f.attempts, has(f.accuracy) ? Math.round(f.accuracy * 1000) / 1000 : f.accuracy, f.unsure, a && un !== "all" ? a.auto.made : null, !a ? "" : un === "all" ? "not seen" : un ? "yes" : "", s.cycle_s, s.fire_rate, s.volley_max, a && a.collection && a.collection.intakes, a && a.defense.time_s, stop, a && a.endgame && a.endgame.level, a && a.movement && a.movement.distance_m]; })];

// ---- the page's sections: id, name, the answer in one line, what to draw when it opens
const TP_SECS = [
  ["matches", () => "Matches", C => { const p = C.list.filter(m => m.played).length, up = C.list.length - p; return [`${p} played, ${C.cov.n} on video`, up && `${up} to play`].filter(Boolean).join(", "); }, (el, C) => { el.innerHTML = teamMatchesHtml(C); }],
  ["scoring", () => "Scoring and cycles", C => { const { made_pm: m, acc: a, cycle_s: c } = C.V; return [m && m.n && `${m.lower_bound ? "≥" : ""}${fmtV(m.v, "0")} FUEL a match`, a && a.n && `${fmtV(a.v, "p")} go in`, c && c.n && `a volley every ${fmtV(c.v)} s`].filter(Boolean).join(", ") || "no video yet"; },
    (el, C) => { el.innerHTML = CS.teams.numbers(C.D, C.R, ["scoring"]); teamBlocks(el, C, C.cov.n ? ["fuel", "hub", "periods", "shots", "paths"] : []); }],
  ["auto", () => "Auto starts", C => { const s = startsOf(C); return [s && `${s.l[0].spot} ${s.l[0].m.length} of ${s.n}`, C.R.blend && has(C.R.blend.auto) && `about ${fmtV(C.R.blend.auto, "0")} points`].filter(Boolean).join(", "); }, (el, C) => { el.innerHTML = CS.teams.numbers(C.D, C.R, ["auto"]); teamBlocks(el, C, ["autos"]); }],
  ["defense", C => C.tk === C.D.team ? "When teams defend us" : "How to defend them", C => { const r = ((C.SP || {}).defense || {}).received || {}; return r.ratio != null && r.tested >= 3 ? keptSure(r) ? `kept ${pct(r.ratio)} of its scoring in ${many(r.tested, "try", "tries")} (assumption)` : `can't tell yet, ${many(r.tested, "try", "tries")}` : r.n ? `defended ${many(r.n, "time")}` : C.cov.n ? "not seen defended yet" : "no video yet"; }, (el, C) => teamBlocks(el, C, C.cov.n ? ["defend", "lanes"] : ["defend"])],
  ["driving", () => "Driving and pick-ups", C => { const v = C.V.speed_p95, z = val(((C.ag || {}).movement || {}).zone && C.ag.movement.zone.neutral); return [v && v.n && `up to ${fmtV(v.v)} m/s`, has(z) && `${pct(z)} of teleop in midfield`].filter(Boolean).join(", ") || "no video yet"; }, (el, C) => { el.innerHTML = CS.teams.numbers(C.D, C.R, ["collect", "move"]); teamBlocks(el, C, C.cov.n ? ["heat", "intake"] : []); }],
  ["reliability", () => "Reliability", C => { const s = robotStops(C.sc); return s ? s.text : C.cov.n ? "not known" : "not known: no video yet"; }, (el, C) => teamBlocks(el, C, ["stops"])],
  ["notes", () => "Notes", C => { const l = ((CS.notesNow && CS.notesNow(C.ev) || {}).byTeam || {})[C.tk] || []; return l.length ? `${many(l.length, "note")}, newest: ${l.slice().sort((a, b) => b.created_at - a.created_at)[0].text}` : "none yet: write what the numbers don't show"; },
    (el, C) => { const s = document.createElement("section"); el.append(s); CS.notes.mount(s, C.ev, { team: C.tk }); }],
  ["numbers", () => "All numbers", C => `every number, and where ${C.R.number} ranks`, (el, C) => { el.innerHTML = CS.teams.numbers(C.D, C.R); }],
];
let tpOpen = null;           // the sections that are open: kept while you step from team to team
async function teamPage(ev, tk, sec) {
  const here = CS.here();
  crumbs([[ev, `#/${ev}`], ["Teams", `#/${ev}/teams`], [num(tk)]]);                // this page's title even if its data fails to load (MATCH-8)
  const [C, b] = await Promise.all([teamCtx(ev, tk), CS.teamBrief(ev, tk)]); if (!here()) return;
  const { D, R } = C, us = tk === D.team;
  crumbs([[D.e.name || ev, `#/${ev}`], ["Teams", `#/${ev}/teams`], [`${R.number}${R.nickname ? " · " + R.nickname : ""}`]]); $updated.textContent = "";
  if (!tpOpen) tpOpen = new Set(matchMedia("(min-width: 1100px)").matches ? ["matches", "scoring"] : []);
  if (sec) tpOpen.add(sec);
  const O = CS.teams.order(D), i = O.rows.findIndex(r => r.key === tk), step = (r, d) => r ? `<a href="#/${ev}/t/${esc(r.key)}" rel="${d}" aria-label="${d === "prev" ? "Previous" : "Next"} team: ${r.number} ${esc(r.nickname)}">${d === "prev" ? CS.icon("chevL") : ""}${r.number}${d === "next" ? CS.icon("chevR") : ""}</a>` : "<span></span>";
  const secs = TP_SECS.filter(([id]) => id !== "notes" || (CS.notes && CS.platform && CS.user));
  $app.innerHTML = `<div class="tp"><h1 class="vh">${R.number} ${esc(R.nickname)}</h1>
    ${i < 0 ? "" : `<nav class="tp-nav" aria-label="Teams in the order of the list">${step(O.rows[i - 1], "prev")}<a class="mid" href="#/${ev}/teams/${esc(tk)}">${O.places ? `${i + 1} of ${O.rows.length}, ${esc(O.label)}` : `All ${O.rows.length} teams`}</a>${step(O.rows[i + 1], "next")}</nav>`}
    ${dataBanner()}<div class="tp-cols"><div class="tp-side"></div>
    <div class="tp-folds">${secs.map(([id, t]) => `<details class="fold card" data-s="${id}"${tpOpen.has(id) ? " open" : ""}><summary><b>${t(C)}</b><span class="fold-s"></span></summary><div class="fold-b"></div></details>`).join("")}</div></div></div>`;
  const side = $app.querySelector(".tp-side"), fold = id => $app.querySelector(`details[data-s="${id}"]`);
  side.append(CS.teamBriefEl(b, { size: "full" }), CS.pickButtons(ev, tk));
  side.insertAdjacentHTML("beforeend", `<div class="actrow">${us ? "" : `<a class="cmp-btn" href="#/${ev}/selection/defense/${tk}">How to defend ${R.number}</a>`}${fold("notes") && CS.can("scout") ? `<button type="button" data-a="note">${CS.icon("notes")}<span>Add note</span></button>` : ""}<button type="button" data-a="copy">${CS.icon("copy")}<span>Copy</span></button><button type="button" data-a="print">${CS.icon("print")}<span>Print</span></button><button type="button" data-a="csv"><span>Spreadsheet</span></button><a class="cmp-btn" href="https://www.thebluealliance.com/team/${encodeURIComponent(R.number)}/${encodeURIComponent((D.e && D.e.year) || "")}" target="_blank" rel="noopener">The Blue Alliance</a></div>`);
  const say = () => secs.forEach(([id, , s]) => { const f = fold(id); if (f) { let t = ""; try { t = s(C); } catch (e) { } f.querySelector(".fold-s").textContent = t; } });
  const draw = f => { const el = f.querySelector(".fold-b"), s = secs.find(x => x[0] === f.dataset.s); if (el.childNodes.length) return; try { s[3](el, C); } catch (e) { console.error(e); el.innerHTML = ""; tbNone(el, "This part can't be shown for this team yet."); } CS.fit(); };
  say(); $app.querySelectorAll("details[data-s]").forEach(f => { if (f.open) draw(f); f.addEventListener("toggle", () => { tpOpen[f.open ? "add" : "delete"](f.dataset.s); if (f.open) draw(f); }); });
  const show = id => { const f = fold(id); if (!f) return null; f.open = true; draw(f); f.scrollIntoView({ block: "start" }); return f; };
  side.querySelectorAll("button[data-a]").forEach(x => x.onclick = () => ({
    note: () => { const f = show("notes"), t = f && f.querySelector("textarea"); if (t) t.focus({ preventScroll: true }); },
    copy: () => CS.copy(CS.teamBriefText(b), x), print: () => teamPrint(C, b), csv: () => CS.csv(`${ev}-${R.number}-matches`, teamMatchCsv(C)) })[x.dataset.a]());
  const notes = e => { if (e.detail && e.detail.ev && e.detail.ev !== ev) return; say(); };
  document.addEventListener("cs:notes", notes); cleanup.push(() => document.removeEventListener("cs:notes", notes));
  // beside the sections the brief stays in view; when it is taller than the window, its lower end does
  const pin = () => { side.style.top = Math.min(68, innerHeight - side.offsetHeight - 12) + "px"; }, ro = new ResizeObserver(pin); ro.observe(side); addEventListener("resize", pin); cleanup.push(() => { ro.disconnect(); removeEventListener("resize", pin); });
  if (sec) requestAnimationFrame(() => here() && show(sec));
}
/** one sheet of paper: the brief, the matches and every number */
function teamPrint(C, b) {
  const p = document.createElement("div"); p.className = "tp tp-print"; p.append(CS.teamBriefEl(b, { size: "full" }));
  p.insertAdjacentHTML("beforeend", `<h2>Matches</h2>${teamMatchesHtml(C)}<h2>All numbers</h2>${CS.teams.numbers(C.D, C.R)}`);
  CS.print(p, `${C.R.number} ${C.R.nickname}, ${C.D.e.name || C.ev}`);
}
/** the sections a team's address can name (#/<ev>/t/<team>/<section>) */
const teamSections = () => TP_SECS.map(s => s[0]);
return { teamPage, teamCtx, teamBlocks, perMatchBars, teamSections, teamMatchesHtml, teamMatchCsv };
})();
