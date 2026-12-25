"use strict";
/* matchfield.js: the field of one match and its points per period (Dashboard + match page). Data: api/<ev>/mp/<match>.json: what
 * the video tracking saw, and each robot's habits before the match. Field frame: metres, blue wall x=0, red wall x=16.541,
 * y 0..8.069; drawn red end on the left (the app's broadcast picture turned 180 degrees).
 * Expected points are the simulator's and nothing else (one prediction everywhere): opts.sim = the dashboard plan (plans[i]) for our
 * matches, or a schedule row's `pred` ({score: {red, blue}}) for others. Without it nothing is predicted.
 *   CS.matchPeriods(mp | null, {sim, asof, view}) -> html ("" when there is nothing to show): expected points before the match, the
 *                                                    official ones after it with a mark for what was expected
 *   CS.matchField(el, mp, {sim, mini, us, asof, calib, onChange}) -> {destroy}   the field, a replay of a tracked match, six robots
 *   CS.mpCalib(ev) -> Promise   how well the play-through model has done at this event */
(function () {
  const H = s => esc(s);
  const LEN = 16.541, WID = 8.069, HUB_X = 4.03, HUB_Y = WID / 2;
  const tn = k => (k || "").replace("frc", "");
  const n0 = (v, d = 0) => v == null ? "–" : Number(v).toFixed(d);
  // what a robot does while its hub is off, before the match (from its habits) and after it (as the tracking saw it)
  const JOB = { defense: "defends", ferry_neutral: "passes FUEL", robber: "takes FUEL from the other end", collect: "collects FUEL" };
  const DID = { defense: "defended", ferry_neutral: "passed FUEL", robber: "took FUEL from the other end", collect: "collected FUEL" };
  const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

  /** the simulator's numbers in red and blue: {red, blue, us, periods: {shift1: {red, blue, on: "red"|"blue", p}}} or null */
  const PERIOD = { s1: "shift1", s2: "shift2", s3: "shift3", s4: "shift4" };
  const simOf = x => {
    const p = x && (x.prediction || x), sc = p && p.score, us = (x && x.alliance) || null; if (!sc) return null;
    const v = al => sc[al] == null ? null : typeof sc[al] === "object" ? sc[al].mean : sc[al], op = us === "red" ? "blue" : "red";
    return { red: v("red"), blue: v("blue"), us, periods: Object.fromEntries((us && p.periods || []).map(r => [PERIOD[r.k] || r.k,
      { [us]: r.ours, [op]: r.theirs, on: r.our_active_p >= .5 ? us : op, p: r.our_active_p >= .5 ? r.our_active_p : 1 - r.our_active_p }])) };
  };
  const played = (mp, asof) => !!(mp && mp.played && !(asof && mp.time > asof));

  // hit rates of the play-through model at this event (mp/index.json calib); null when there are none
  const cal = {};
  CS.mpCalib = ev => cal[ev] || (cal[ev] = api(`${ev}/mp/index.json`).then(j => j && j.calib || null).catch(() => null));
  // an estimated spot (yellow outline): the robot is not-enough-info, or its start is a stand-in (station's usual / default spot)
  const estSpot = r => !!(r && (r.enough === false || (r.start && r.start.stand_in)));
  // driver station of a robot on its alliance wall: from the plan (ds.xy), else 3 stations 2 m apart centred on the wall
  const dsXY = r => r.ds && r.ds.xy ? r.ds.xy : [r.alliance === "red" ? LEN : 0, WID / 2 + ((r.alliance === "red" ? 1 : -1) * ((r.station || 2) - 2) * 2)];
  function css() {
    if (document.getElementById("mf-css")) return;
    const st = document.createElement("style"); st.id = "mf-css";
    st.textContent = `
:root { --nei: #f5c518; --nei-ink: #2b2100; }
.mf { display: grid; gap: 10px; min-width: 0; max-width: 100%; }
.mf-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.mf-seg { display: inline-flex; border: 1px solid var(--line-strong); border-radius: 99px; overflow: hidden; background: var(--surface); }
.mf-seg button { border: 0; background: transparent; color: var(--ink-2); padding: 5px 16px; min-height: 36px; font-size: var(--fs-foot); font-weight: 600; cursor: pointer; }
.mf-seg button[aria-pressed="true"] { background: var(--accent-tint); color: var(--ink); box-shadow: inset 0 -3px 0 var(--accent); }
.mf-sel:focus-visible { outline: none; }
.mf-r:has(.mf-sel:focus-visible):not(.on) { box-shadow: 0 0 0 2px var(--accent); }
.mf-seg button:focus-visible, .mf-tg:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.mf-tg { border: 1px solid var(--line-strong); background: var(--surface); color: var(--ink-2); border-radius: 99px; padding: 4px 12px; min-height: 36px; font-size: var(--fs-foot); cursor: pointer; }
.mf-tg[aria-pressed="true"] { color: var(--ink); border-color: var(--accent); background: var(--accent-tint); }
.mf-h { display: flex; align-items: center; gap: 6px; font-size: var(--fs-foot); }
.mf-tot { display: flex; flex-wrap: wrap; gap: 8px; }
.mf-at { display: flex; gap: 8px; align-items: baseline; padding: 4px 12px; border-radius: var(--r-p); font-size: var(--fs-foot); color: #fff; }
.mf-at.red { background: var(--red-fill); } .mf-at.blue { background: var(--blue-fill); }
.mf-at b { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 20px; font-variant-numeric: tabular-nums; }
.mf-cv { position: relative; border-radius: var(--r-m); overflow: hidden; border: 1px solid var(--line); background: var(--surface-2); }
.mf-cv canvas { display: block; width: 100%; height: auto; touch-action: manipulation; }
.mf-rob { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.mf-col { display: grid; gap: 6px; align-content: start; min-width: 0; }
.mf-r { display: grid; gap: 4px; padding: 6px 8px; border-radius: var(--r-p); border: 1px solid var(--line); border-left: 4px solid var(--line-strong); background: var(--surface); min-width: 0; }
.mf-r.red { border-left-color: var(--red-fill); } .mf-r.blue { border-left-color: var(--blue-fill); }
.mf-r.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.mf-r.dim { opacity: .5 }
.mf-sel { display: flex; gap: 6px; align-items: center; justify-content: flex-start; flex-wrap: wrap; border: 0; background: none; padding: 0; min-height: 28px; font: inherit; color: var(--ink); cursor: pointer; text-align: left; }
.mf-sel b { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 17px; font-variant-numeric: tabular-nums; }
.mf-sel small { color: var(--ink-2); font-size: var(--fs-cap); }
.mf-sub { font-size: var(--fs-cap); color: var(--ink-2); line-height: 1.4; }
.mf-thin { font-size: var(--fs-cap); color: var(--caution); }
.mf-do { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 1px 8px; margin: 0; font-size: var(--fs-foot); line-height: 1.4; } .mf-do dt { color: var(--ink-2); } .mf-do dd { margin: 0; overflow-wrap: anywhere; }
.mf-leg { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: var(--fs-cap); color: var(--ink-2); align-items: center; }
.mf-leg i { display: inline-block; vertical-align: middle; margin-right: 4px; }
.mf-leg i.h { height: 10px; width: 14px; border: 0; background: color-mix(in srgb, var(--ink-2) 40%, transparent); border-radius: 2px; }
.mf-leg i.e { width: 18px; height: 10px; border: 2px dashed var(--nei); border-radius: 3px; margin-right: 4px; }
.mf-r .mf-st { font-size: var(--fs-cap); color: var(--nei-ink); background: var(--nei); border-radius: var(--r-tag); padding: 1px 6px; width: fit-content; }
.mf-note { font-size: var(--fs-foot); color: var(--ink-2); }
@media (max-width: 560px) { .mf-r { padding: 5px 6px; } .mf-sel b { font-size: 15px; } }
/* period bars */
.mpp { display: grid; gap: 4px; min-width: 0; }
.mpp-hd, .mpp-row { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 8px; align-items: center; }
.mpp-hd { font-size: var(--fs-cap); font-weight: 650; color: var(--ink-2); }
.mpp-hd .two, .mpp-bars { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; }
.mpp-hd .two span:first-child { text-align: right; padding-right: 4px; } .mpp-hd .two span:last-child { padding-left: 4px; }
.mpp-l { font-size: var(--fs-foot); color: var(--ink); line-height: 1.2; } .mpp-l small { display: block; font-size: var(--fs-cap); color: var(--ink-2); white-space: nowrap; }
.mpp-side { position: relative; height: 24px; display: flex; background: var(--surface-2); border-radius: 3px; }
.mpp-side.r { justify-content: flex-end; border-radius: 4px 0 0 4px; } .mpp-side.b { justify-content: flex-start; border-radius: 0 4px 4px 0; }
.mpp-side i { display: flex; align-items: center; height: 100%; min-width: 30px; border-radius: inherit; color: #fff; font-style: normal; font-size: var(--fs-foot); font-weight: 700; font-variant-numeric: tabular-nums; padding: 0 7px; }
.mpp-side.r i { background: var(--red-fill); justify-content: flex-start; } .mpp-side.b i { background: var(--blue-fill); justify-content: flex-end; }
.mpp-side u { position: absolute; top: -4px; bottom: -4px; width: 3px; background: linear-gradient(var(--ink) 0 8px, transparent 8px calc(100% - 8px), var(--ink) calc(100% - 8px)); text-decoration: none; }   /* two notches: never through the number */
.mpp-row.tot .mpp-side { height: 30px; } .mpp-row.tot .mpp-side i { font-size: var(--fs-callout); }
.mpp-row.tot .mpp-l { font-weight: 700; }
.mpp-key { font-size: var(--fs-cap); color: var(--ink-2); display: flex; gap: 12px; flex-wrap: wrap; } .mpp-key u { display: inline-block; width: 2px; height: 12px; background: var(--ink); vertical-align: -2px; margin-right: 4px; }
`;
    document.head.appendChild(st);
  }

  // ---------------------------------------------------------------- points per period
  CS.matchPeriods = (mp, o = {}) => {
    css();
    const A = (mp && mp.alliances) || {}, sim = simOf(o.sim), real = al => A[al] && A[al].actual, pts = al => Object.fromEntries((((real(al) || {}).periods) || []).filter(p => p.pts != null).map(p => [p.period, p.pts]));
    const X = { red: pts("red"), blue: pts("blue") }, done = played(mp, o.asof), counted = done && Object.keys(X.red).length && Object.keys(X.blue).length;
    const act = o.view === "pred" ? false : done && !!real("red") && real("red").score != null, P = (sim && sim.periods) || {};
    if (!act && !sim) return "";
    const rows = Object.keys(PHN).filter(k => act ? counted : P[k]), val = (al, k) => act ? X[al][k] : P[k][al], want = (al, k) => act && P[k] ? P[k][al] : null;
    const total = al => act ? real(al).score : sim[al], mx = Math.max(5, ...rows.flatMap(k => ["red", "blue"].flatMap(al => [val(al, k) || 0, want(al, k) || 0]))), mt = Math.max(5, ...["red", "blue"].flatMap(al => [total(al) || 0, (sim && sim[al]) || 0]));
    const side = (al, v, max, tick) => `<div class="mpp-side ${al === "red" ? "r" : "b"}">${v == null ? "" : `<i style="width:${Math.max(0, v / max * 100).toFixed(1)}%">${n0(v)}</i>`}${tick != null ? `<u style="${al === "red" ? "right" : "left"}:${Math.min(100, tick / max * 100).toFixed(1)}%" title="expected ${n0(tick)}"></u>` : ""}</div>`;
    const row = (cls, label, r, b, max, tr, tb) => `<div class="mpp-row ${cls}"><span class="mpp-l">${label}</span><div class="mpp-bars">${side("red", r, max, tr)}${side("blue", b, max, tb)}</div></div>`;
    const name = al => `${al === "red" ? "Red" : "Blue"}${sim && sim.us === al ? ", us" : ""}`;
    // whose hub is on decides the shifts, so the row says it
    const lab = k => `${PHN[k]}${!act && /^shift/.test(k) && P[k].p != null ? `<small>${P[k].on} hub on ${n0(P[k].p * 100)}%</small>` : ""}`;
    return `<div class="mpp" role="group" aria-label="${act ? "Points per period" : "Expected points per period"}, red and blue">
      <div class="mpp-hd"><span></span><div class="two"><span>${name("red")}</span><span>${name("blue")}</span></div></div>
      ${row("tot", act ? "Final" : "Expected", total("red"), total("blue"), mt, act && sim ? sim.red : null, act && sim ? sim.blue : null)}${rows.map(k => row("", lab(k), val("red", k), val("blue", k), mx, want("red", k), want("blue", k))).join("")}
      <div class="mpp-key">${act ? `${sim ? `<span><u></u>what we expected</span>` : ""}${rows.length ? "<span>Official points per period from The Blue Alliance; fouls are only in the final score.</span>" : "<span>The Blue Alliance has no points per period for this match.</span>"}`
        : rows.length ? "<span>From our simulation: the average of all its runs. With fouls, the periods add up to the score.</span>" : ""}</div></div>`;
  };

  // ---------------------------------------------------------------- the field: the real field picture, a calm start-spot view, and a play-through
  const PHN = { auto: "Auto", transition: "Transition", shift1: "Shift 1", shift2: "Shift 2", shift3: "Shift 3", shift4: "Shift 4", endgame: "Endgame" };
  const PHC = { auto: "#ff922b", transition: "#fcc419", shift1: "#51cf66", shift2: "#22b8cf", shift3: "#5c7cfa", shift4: "#cc5de8", endgame: "#ff6b6b" };
  const PH0 = [["auto", 0, 20], ["transition", 20, 30], ["shift1", 30, 55], ["shift2", 55, 80], ["shift3", 80, 105], ["shift4", 105, 130], ["endgame", 130, 160]];
  const CYS = ["transition", "shift1", "shift2", "shift3", "shift4", "endgame"], CYL = { transition: "Trans", shift1: "S1", shift2: "S2", shift3: "S3", shift4: "S4", endgame: "End" };
  const clock = t => { t = Math.max(0, Math.floor((t < 20 ? 20 : 160) - t)); return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0"); };
  const EVT = { first_score: "first score", first_defense: "defends", first_pickup: "first pickup", cross_neutral: "crosses neutral", climb: "climbs" };

  function css2() {
    if (document.getElementById("mf2-css")) return;
    const st = document.createElement("style"); st.id = "mf2-css";
    st.textContent = `
.mf-cv { background: #1b2430; }
.mf-hud { position: absolute; left: 10px; top: 8px; display: flex; gap: 8px; align-items: center; pointer-events: none; z-index: 2; }
.mf-clk { font-family: var(--font-num); font-stretch: var(--num-stretch); font-variant-numeric: tabular-nums; font-weight: 750; font-size: clamp(18px, 3.4vw, 30px); color: #fff; background: rgba(12,16,24,.72); border-radius: 10px; padding: 1px 12px; backdrop-filter: blur(3px); }
.mf-ph { font-size: var(--fs-foot); font-weight: 700; color: #1b1b1b; border-radius: 99px; padding: 2px 12px; background: var(--phc, #ddd); box-shadow: 0 1px 4px rgba(0,0,0,.35); }
.mf-big { position: absolute; inset: 0; margin: auto; width: fit-content; height: fit-content; z-index: 3; display: inline-flex; align-items: center; gap: 12px; border: 0; border-radius: 99px; cursor: pointer;
  padding: clamp(10px, 2vw, 18px) clamp(22px, 4vw, 40px); font: 750 clamp(17px, 3vw, 26px)/1 var(--font-ui, system-ui); color: var(--on-accent, #fff); background: var(--accent-fill, var(--accent)); box-shadow: 0 6px 28px rgba(0,0,0,.45), 0 0 0 6px rgba(255,255,255,.18); }
button.mf-big:hover, button.mf-pp:hover { background: var(--accent-fill, var(--accent)); filter: brightness(1.08); } .mf-big:focus-visible { outline: 3px solid #fff; outline-offset: 3px; }
.mf-big svg { width: 1.1em; height: 1.1em; }
.mf-ctl { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 8px 12px; align-items: center; }
.mf-ppw { display: inline-flex; align-items: center; gap: 4px; } .mf-pp { width: 44px; height: 44px; border-radius: 50%; border: 0; cursor: pointer; background: var(--accent-fill, var(--accent)); color: var(--on-accent, #fff); display: grid; place-items: center; }
.mf-pp svg { width: 20px; height: 20px; } .mf-pp:focus-visible, .mf-seg button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.mf-pp:disabled { opacity: .4; cursor: default; }
.mf-scr { position: relative; height: 44px; min-width: 0; }
.mf-bands { position: absolute; left: 0; right: 0; top: 12px; height: 22px; display: flex; border-radius: 6px; overflow: hidden; }
.mf-bands i { display: grid; place-items: center; font-style: normal; font-size: 10px; font-weight: 700; color: #1b1b1b; background: var(--c); overflow: hidden; white-space: nowrap; border-right: 1px solid rgba(0,0,0,.25); opacity: .85; }
.mf-bands i.on { opacity: 1; box-shadow: inset 0 -3px 0 rgba(0,0,0,.45); }
.mf-ticks { position: absolute; left: 0; right: 0; top: 34px; height: 8px; pointer-events: none; }
.mf-ticks b { position: absolute; width: 6px; height: 6px; margin-left: -3px; border-radius: 50%; background: var(--c); border: 1px solid var(--surface); }
.mf-scr input { position: absolute; inset: 0; width: 100%; margin: 0; background: transparent; -webkit-appearance: none; appearance: none; cursor: pointer; }
.mf-scr input::-webkit-slider-runnable-track { height: 44px; background: transparent; } .mf-scr input::-moz-range-track { height: 44px; background: transparent; }
.mf-scr input::-webkit-slider-thumb { -webkit-appearance: none; width: 6px; height: 40px; margin-top: 2px; border-radius: 3px; background: var(--ink); box-shadow: 0 0 0 2px var(--surface); }
.mf-scr input::-moz-range-thumb { width: 6px; height: 40px; border: 0; border-radius: 3px; background: var(--ink); box-shadow: 0 0 0 2px var(--surface); }
.mf-scr input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; }
.mf-cyc { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 2px; margin-top: 2px; }
.mf-cyc span { text-align: center; padding: 1px 0; border-radius: 4px; background: var(--surface-2); line-height: 1.15; font-size: var(--fs-cap); color: var(--ink-2); }
.mf-cyc span b { display: block; font-size: 12px; color: var(--ink); font-variant-numeric: tabular-nums; } .mf-cyc span small { font-size: 9.5px; }
.mf-cyc span.on { background: var(--c); outline: 2px solid var(--ink); } .mf-cyc span.on, .mf-cyc span.on b { color: #1b1b1b; }
.mf-cyc-h { font-size: var(--fs-cap); color: var(--ink-2); margin-top: 3px; display: flex; gap: 4px; align-items: center; }
.mf-gl { border: 1px solid var(--accent); border-radius: var(--r-m); padding: 8px 10px 4px; background: var(--surface); }
.mf-gl-h { display: flex; align-items: center; gap: 8px; font-weight: 700; } .mf-gl-h .mf-sp { flex: 1; }
.mf-gl-h button { border: 1px solid var(--line-strong); background: var(--surface); color: var(--ink); border-radius: 99px; min-height: 32px; padding: 2px 12px; cursor: pointer; }
.mf-leg i.g { width: 14px; height: 14px; border: 2px solid var(--ink-2); border-radius: 50%; opacity: .5; } .mf-leg i.a { width: 14px; height: 14px; border: 0; border-radius: 50%; background: radial-gradient(circle, var(--ink-2), transparent 70%); opacity: .6; }
@media (max-width: 560px) { .mf-rob { grid-template-columns: 1fr; } .mf-ctl { grid-template-columns: auto minmax(0, 1fr); } .mf-ctl .mf-seg { grid-column: 1 / -1; justify-self: start; } .mf-cyc span b { font-size: 11px; } }
`;
    document.head.appendChild(st);
  }

  // The predicted play-through is off until it's tuned (owner, 2026-10-24): an unplayed match shows the field with "Match not
  // played yet", a played one replays only what the tracking saw. The code stays; on for one device:
  // localStorage.setItem("cs:field:predict", "1") (and removeItem to turn it off again).
  const predictOn = () => { try { return localStorage.getItem("cs:field:predict") === "1"; } catch (e) { return false; } };
  CS.matchField = (el, plan, opts = {}) => {
    css(); css2();
    const PREDICT = predictOn();
    const mini = !!opts.mini, US = opts.us || "frc4911", ev = String(plan.key || "").split("_")[0];
    const robots = (plan.robots || []).map(r => PREDICT ? r : Object.assign({}, r, { timeline: null })), habits = (opts.sim && opts.sim.robots) || {};
    const done = played(plan, opts.asof), hasAct = done && robots.some(r => r.actual && r.actual.timeline);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tlOf = (r, v) => v === "actual" ? r.actual && r.actual.timeline : r.timeline;
    const anyPred = robots.some(r => r.timeline && r.timeline.xy), phases = ((robots.find(r => r.timeline && r.timeline.phases) || {}).timeline || {}).phases || PH0.map(([phase, t0, t1]) => ({ phase, t0, t1 }));
    const END = Math.max(...phases.map(p => p.t1), ...robots.flatMap(r => ["pred", "actual"].map(v => { const t = tlOf(r, v); return t && t.xy ? t.xy.length * (t.dt || 1) : 0; })), 1);
    const S = { view: hasAct ? "actual" : "pred", t: 0, playing: false, speed: 1, sel: null, routes: false };
    let raf = 0, dead = false, last = 0;
    el.innerHTML = "";
    const root = document.createElement("div"); root.className = "mf" + (mini ? " mini" : ""); el.appendChild(root);
    const phaseAt = t => phases.find(p => t >= p.t0 && t < p.t1) || phases[phases.length - 1];

    // ---- positions: 1 s samples, Catmull-Rom between them (smooth at 60 fps); null samples are skipped (hold the last known)
    function posAt(tl, t) {
      const xy = tl && tl.xy; if (!xy || !xy.length) return null;
      const dt = tl.dt || 1, f = Math.max(0, Math.min(xy.length - 1, t / dt)), i = Math.floor(f), u = f - i;
      const g = k => { for (let j = Math.max(0, Math.min(xy.length - 1, k)); j >= 0; j--) if (xy[j]) return xy[j]; for (let j = k; j < xy.length; j++) if (xy[j]) return xy[j]; return null; };
      if (!xy[i] && !xy[Math.min(xy.length - 1, i + 1)]) return null;     // no track here (not tracked at that moment)
      const p0 = g(i - 1), p1 = g(i), p2 = g(i + 1), p3 = g(i + 2); if (!p1 || !p2) return null;
      const c = k => .5 * ((2 * p1[k]) + (-p0[k] + p2[k]) * u + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u * u + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * u * u * u);
      return [c(0), c(1)];
    }
    const spreadAt = (tl, t) => { const s = tl && tl.spread; if (!s || !s.length) return 0; return s[Math.max(0, Math.min(s.length - 1, Math.round(t / (tl.dt || 1))))] || 0; };
    const calmXY = r => (r.start && r.start.xy) || (r.actual && r.actual.start && r.actual.start.xy) || dsXY(r);
    const cl = p => p && [Math.max(.35, Math.min(LEN - .35, p[0])), Math.max(.3, Math.min(WID - .3, p[1]))];   // tracking noise can sit outside the field: keep the bumper on the picture
    const nowXY = (r, v) => { const tl = tlOf(r, v); return cl((tl && posAt(tl, S.t)) || (S.t === 0 && v === "pred" ? calmXY(r) : null)); };

    function evLabel(r, e) {
      const t = tn(r.team);
      const base = e.kind === "first_defense" ? `${t} defends ${tn(e.target || "")}`.trim() : `${t} ${EVT[e.kind] || String(e.kind || "").replace(/_/g, " ")}`;
      return base + (e.p != null && e.p < .95 ? ` ${Math.round(e.p * 100)}%` : "");
    }

    function ui() {
      const A = plan.alliances || {}, tot = done && (S.view !== "pred" || !hasAct) ? ["red", "blue"].filter(al => A[al] && A[al].actual && A[al].actual.score != null).map(al => `<div class="mf-at ${al}"><span>${al === "red" ? "Red" : "Blue"} final</span><b>${n0(A[al].actual.score)}</b></div>`).join("") : "";
      const seg = (lab, key, arr) => `<div class="mf-seg" role="group" aria-label="${lab}">${arr.map(([k, l]) => `<button type="button" data-${key}="${k}" aria-pressed="${S[key === "sp" ? "speed" : key] == k}">${l}</button>`).join("")}</div>`;
      const pa = hasAct && PREDICT ? seg("Predicted or actual", "view", [["pred", "Predicted"], ["actual", "Actual"], ["both", "Both"]]) : "";
      const rt = anyPred ? `<button type="button" class="mf-tg" data-routes aria-pressed="${S.routes}" title="Where the robots usually drive while cycling (path density)">Most-travelled routes</button>` : "";
      const col = al => `<div class="mf-col">${robots.filter(r => r.alliance === al).map(rowHtml).join("")}</div>`;
      const help = !PREDICT ? CS.help(`${hasAct ? "<b>Play</b> replays where the video tracking saw each robot in this match. " : ""}The tabs on the walls are the driver stations. Tap a team for a summary of it.<br><b>Hub off</b>: what the robot does while its hub is switched off, from its earlier tracked matches. It is a habit, not a promise.<br><b>Cycles</b>: one cycle is collecting FUEL and then shooting it. Averages over its tracked matches; the tracking misses some pickups, so the real number can be higher.`, "How to read the field")
        : CS.help(`<b>Play</b> moves the six robots along where the model expects each of them to be over the match: auto, transition, shifts 1 to 4, endgame. The soft halo is how unsure it is at that moment (tap a team for its dashed ring), never an exact position; a yellow dashed outline is an estimate for a team we have little video of. Small labels pop up when the model expects a first score, a first defense or a climb (with its chance).<br><b>Most-travelled routes</b> shades the paths a team uses most while cycling. After the match, <b>Actual</b> replays where the video tracking saw each robot; <b>Both</b> draws actual solid and the prediction faint.${calib && calib.start_side_hit != null ? `<br><b>Track record:</b> the start side was right ${n0(calib.start_side_hit * 100)}% of the time at this event so far.` : ""}${calib && calib.timeline ? `<br><b>How far to trust it:</b> ${calib.timeline.route_err_m != null ? `the predicted route is usually right (within ~${n0(calib.timeline.route_err_m, 1)} m of where the team drives)` : "the route a robot drives is the better part of the prediction"}; <b>where</b> it is in its cycle at a given second is not: half the time it is over ~${n0(calib.timeline.pos_err_m && calib.timeline.pos_err_m.median, 1)} m off at this event (${calib.timeline.n_matches} matches checked). Read the halo: the robot may be anywhere inside it.${calib.timeline.first_score_t_err_s != null ? ` First-score times are off by about ${n0(calib.timeline.first_score_t_err_s, 0)} s.` : ""}` : ""}`, "How to read the field");
      const can = anyPred || (hasAct && S.view !== "pred");
      root.innerHTML = `${pa || rt ? `<div class="mf-bar">${pa}${rt}</div>` : ""}
        ${tot ? `<div class="mf-tot">${tot}</div>` : ""}
        <div class="mf-cv" tabindex="0" aria-label="Field with the six robots. Space plays or pauses, left and right arrows step one second."><canvas role="img" aria-label="Top-down field with the six robots at their start spots${can ? " and their expected play-through" : ""}"></canvas>
          ${can ? `<div class="mf-hud"><span class="mf-clk">0:00</span><span class="mf-ph">Auto</span></div><button type="button" class="mf-big" data-play>${ICO.play}<span>${reduce ? "Step" : "Play"} the match</span></button>` : ""}</div>
        ${can ? `<div class="mf-ctl"><span class="mf-ppw"><button type="button" class="mf-pp" data-pp aria-label="Play">${ICO.play}</button></span>
          <div class="mf-scr"><div class="mf-bands">${phases.map(p => `<i data-ph="${p.phase}" style="flex:${p.t1 - p.t0};--c:${PHC[p.phase] || "#bbb"}">${(p.t1 - p.t0) / END > .09 ? PHN[p.phase] || p.phase : ""}</i>`).join("")}</div><div class="mf-ticks"></div>
            <input type="range" min="0" max="${END}" step="1" value="0" aria-label="Match time, seconds"></div>
          ${seg("Speed", "sp", [[1, "1×"], [2, "2×"], [4, "4×"]])}</div>` : PREDICT ? `<div class="mf-note">No tracked play-through for these robots yet: the field shows each robot's start spot.</div>` : ""}
        ${PREDICT ? `<div class="mf-leg"><span><i class="e"></i>estimate (little video)</span><span><i class="a"></i>unsure (halo)</span>${S.view === "both" ? `<span><i class="g"></i>prediction (faint)</span>` : ""}${S.routes ? `<span><i class="h"></i>most-travelled route</span>` : ""}</div>` : ""}
        <div class="mf-h"><b>${S.view === "actual" ? "The robots in this match" : "What these robots usually do"}</b>${help}</div>
        <div class="mf-rob">${col("red")}${col("blue")}</div><div class="mf-gl" hidden></div>`;
      canvas = root.querySelector("canvas"); size(); ticks(); hud(); draw();
      root.querySelectorAll("[data-view]").forEach(b => b.onclick = () => { S.view = b.dataset.view; ui(); });
      root.querySelectorAll("[data-sp]").forEach(b => b.onclick = () => { S.speed = +b.dataset.sp; root.querySelectorAll("[data-sp]").forEach(x => x.setAttribute("aria-pressed", String(x === b))); });
      root.querySelectorAll("[data-routes]").forEach(b => b.onclick = () => { S.routes = !S.routes; b.setAttribute("aria-pressed", String(S.routes)); draw(); });
      root.querySelectorAll("[data-team]").forEach(b => b.onclick = () => pick(b.dataset.team));
      root.querySelectorAll("[data-play],[data-pp]").forEach(b => b.onclick = () => toggle());
      const rg = root.querySelector(".mf-scr input"); if (rg) rg.oninput = () => { S.t = +rg.value; hud(); draw(); };
      canvas.onclick = e => { const r = canvas.getBoundingClientRect(), best = hit((e.clientX - r.left) / r.width * W, (e.clientY - r.top) / r.height * Hh); if (best) pick(best); };
      glance();
      if (opts.onChange) opts.onChange({ view: S.view === "actual" || (done && !hasAct) ? "actual" : "pred", sel: S.sel });
    }
    const ICO = { play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" fill="currentColor"/></svg>', pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h4v16H6zM14 4h4v16h-4z" fill="currentColor"/></svg>' };
    function ticks() {   // event dots under the scrubber: when the model expects something to happen
      colors(); const box = root.querySelector(".mf-ticks"); if (!box) return;
      box.innerHTML = robots.filter(r => !S.sel || r.team === S.sel).flatMap(r => ((r.timeline && r.timeline.events) || []).map(e => `<b style="left:${(e.t / END * 100).toFixed(2)}%;--c:${r.alliance === "red" ? C.red : C.blue}" title="${H(evLabel(r, e))} at ${clock(e.t)}"></b>`)).join("");
    }
    function hud() {
      const p = phaseAt(S.t), c = root.querySelector(".mf-clk"); if (!c) return;
      c.textContent = clock(S.t); const ph = root.querySelector(".mf-ph"); ph.textContent = PHN[p.phase] || p.phase; ph.style.setProperty("--phc", PHC[p.phase] || "#ddd");
      const rg = root.querySelector(".mf-scr input"); if (rg) rg.value = Math.round(S.t);
      root.querySelectorAll(".mf-bands i").forEach(i => i.classList.toggle("on", i.dataset.ph === p.phase));
      root.querySelectorAll(".mf-cyc span").forEach(s => s.classList.toggle("on", s.dataset.cy === p.phase));
      const pp = root.querySelector("[data-pp]"); if (pp) { pp.innerHTML = S.playing ? ICO.pause : ICO.play; pp.setAttribute("aria-label", S.playing ? "Pause" : reduce ? "Step forward" : "Play"); }
      const big = root.querySelector(".mf-big"); if (big) big.hidden = S.playing || S.t > 0;
    }
    function toggle() {
      if (reduce) { S.t = S.t >= END ? 0 : Math.min(END, S.t + 5); hud(); draw(); return; }
      S.playing = !S.playing; if (S.playing && S.t >= END) S.t = 0;
      last = 0; cancelAnimationFrame(raf); if (S.playing) raf = requestAnimationFrame(tick); hud();
    }
    function tick(now) {
      if (dead || !S.playing) return;
      if (!root.isConnected) { S.playing = false; return; }
      if (last) S.t = Math.min(END, S.t + (now - last) / 1000 * S.speed); last = now;
      if (S.t >= END) S.playing = false;
      hud(); draw(); if (S.playing) raf = requestAnimationFrame(tick);
    }
    function step(d) { S.playing = false; cancelAnimationFrame(raf); S.t = Math.max(0, Math.min(END, Math.round(S.t) + d)); hud(); draw(); }
    function pick(tm) { S.sel = S.sel === tm ? null : tm; root.querySelectorAll(".mf-r").forEach(r => { const b = r.querySelector("[data-team]"), on = b.dataset.team === S.sel; r.classList.toggle("on", on); r.classList.toggle("dim", !!S.sel && !on); b.setAttribute("aria-pressed", String(on)); });
      ticks(); glance(); draw(); if (opts.onChange) opts.onChange({ view: S.view === "actual" || (done && !hasAct) ? "actual" : "pred", sel: S.sel }); }
    function glance() {      // right under the tapped robot where the robots are one column (a phone), else under all six
      const box = root.querySelector(".mf-gl"), rob = root.querySelector(".mf-rob"); if (!box) return;
      if (!S.sel) { box.hidden = true; box.innerHTML = ""; return; }
      const tm = S.sel, card = [...root.querySelectorAll("[data-team]")].find(b => b.dataset.team === tm).closest(".mf-r"), one = getComputedStyle(rob).gridTemplateColumns.split(" ").length < 2;
      (one ? card : rob).after(box);
      box.hidden = false; box.innerHTML = `<div class="mf-gl-h"><b>${tn(tm)}</b><span class="mf-sp"></span><button type="button" data-x>Close</button></div><div class="mf-gl-b"><span class="muted">Loading…</span></div>`;
      box.querySelector("[data-x]").onclick = () => pick(tm);
      const show = () => { if (S.sel === tm && box.isConnected) box.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" }); };
      if (CS.teamGlance) CS.teamGlance(box.querySelector(".mf-gl-b"), ev, tm).then(show, () => { const b = box.querySelector(".mf-gl-b"); if (b) b.textContent = "Could not load this team."; });
    }

    /** the job while its hub is off: what it did (tracked match), else its habit: the plan's words first, so every page says the same */
    function jobOf(r) {
      const seen = S.view === "actual" && r.actual && r.actual.inactive && DID[r.actual.inactive.role]; if (seen) return seen + " in this match";
      const h = (habits[r.team] || {}).hub_off, i = r.tele && r.tele.inactive;
      if (h && h.text) return CS.say.habit(h);
      if (!i || !i.role) return "";
      const p = i.p && i.p[i.role]; return i.unclear ? `unclear, seen in ${plural(i.n, "match", "matches")}` : `${JOB[i.role] || i.role.replace(/_/g, " ")}${p && i.n ? ` (${Math.round(p * i.n)} of ${plural(i.n, "match", "matches")})` : ""}`;
    }
    function rowHtml(r) {
      const us = r.team === US, on = S.sel === r.team, dim = S.sel && !on, t = r.tele || {}, cy = t.cycles_per_shift, cn = t.cycles_n, h = habits[r.team] || {}, st = !done && h.start && h.start.of ? h.start : null;
      const facts = [st && ["Starts", CS.say && CS.say.start ? CS.say.start(st) : `${st.text} (${st.n} of ${st.of})`], !done && h.zone && ["Scores from", h.zone], jobOf(r) && ["Hub off", jobOf(r)]].filter(Boolean);
      const cyc = cy ? `<div class="mf-cyc-h">Usual cycles per shift${cn && cn.n ? `, from ${cn.n} of ${plural(cn.of, "match", "matches")}` : ""}</div>
        <div class="mf-cyc">${CYS.map(k => { const c = cy[k]; return `<span data-cy="${k}" style="--c:${PHC[k]}"${c ? ` title="${H(PHN[k])}: ${n0(c.mean, 1)} cycles, give or take ${n0(c.sd, 1)}"` : ""}>${CYL[k]}<b>${c ? n0(c.mean, 1) : "–"}</b><small>${c && c.sd != null ? "±" + n0(c.sd, 1) : ""}</small></span>`; }).join("")}</div>` : "";
      const sn = PREDICT && S.view !== "actual" && r.start && r.start.stand_in ? `<span class="mf-st" title="${H(r.start.basis || "")}">${r.start.default ? "default spot" : "usual spot"}: estimate</span>` : "";
      const tl = r.timeline;
      return `<div class="mf-r ${r.alliance}${on ? " on" : ""}${dim ? " dim" : ""}">
        <button type="button" class="mf-sel" data-team="${r.team}" aria-pressed="${on}" title="${on ? "Close the summary" : "Show a summary of this team"}"><b>${tn(r.team)}</b><small>${us ? "us, " : ""}station ${r.station}${r.n_video != null ? `, ${r.n_video ? plural(r.n_video, "match", "matches") : "none"} tracked before` : ""}</small></button>
        ${r.enough === false && r.n_video ? `<span class="mf-thin">Little video: treat its habits as a hint.</span>` : ""}${sn}
        ${facts.length ? `<dl class="mf-do">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${H(v)}</dd>`).join("")}</dl>` : ""}${cyc}
        ${on && tl && tl.basis ? `<span class="mf-sub">${H(tl.basis)}</span>` : ""}</div>`;
    }

    // ---- canvas
    let canvas, dpr = 1, W = 0, Hh = 0, C = {}, calib = opts.calib || null;
    const colors = () => {
      const cs = getComputedStyle(root), g = (n, d) => (cs.getPropertyValue(n) || "").trim() || d;
      C = { red: g("--red-fill", "#c33"), blue: g("--blue-fill", "#33c"), ink: g("--ink", "#111"), acc: g("--accent", "#06c"), nei: g("--nei", "#f5c518") };
    };
    function size() {
      if (!canvas) return;
      const w = Math.max(220, canvas.parentElement.clientWidth || root.clientWidth || 360);
      dpr = Math.min(3, window.devicePixelRatio || 1); W = w; Hh = Math.round(w * WID / LEN);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(Hh * dpr); heatC = {};
    }
    const sc = () => W / LEN, X = x => (LEN - x) * sc(), Y = y => y * sc();   // the match player's mapping: red end on the left, y down
    const alc = a => a === "red" ? C.red : C.blue;
    const nrm = document.createElement("canvas").getContext("2d");
    const al = (c, a) => { nrm.fillStyle = c; const v = nrm.fillStyle; return v[0] === "#" ? `rgba(${parseInt(v.slice(1, 3), 16)},${parseInt(v.slice(3, 5), 16)},${parseInt(v.slice(5, 7), 16)},${a})` : v; };
    let heatC = {};
    function heatImg(r) {   // sparse 0.25 m cells -> a smooth density in the alliance colour (soft blobs summed offscreen, then coloured)
      const h = r.tele && r.tele.path_heat; if (!h || !h.cells || !h.cells.length) return null;
      const k = r.team + ":" + W; if (heatC[k]) return heatC[k];
      const off = document.createElement("canvas"); off.width = Math.round(W); off.height = Math.round(Hh); const o = off.getContext("2d"), rad = Math.max(8, h.cell * sc() * 2.6);
      h.cells.forEach(([ix, iy, w]) => { const x = X((ix + .5) * h.cell), y = Y((iy + .5) * h.cell), g = o.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, `rgba(0,0,0,${Math.min(.45, .08 + w * .35)})`); g.addColorStop(1, "rgba(0,0,0,0)"); o.fillStyle = g; o.fillRect(x - rad, y - rad, rad * 2, rad * 2); });
      o.globalCompositeOperation = "source-in"; o.fillStyle = alc(r.alliance); o.fillRect(0, 0, off.width, off.height);
      return (heatC[k] = off);
    }
    function stations(ctx) {
      const fs = Math.max(8, Math.min(12, W / 40)), w = Math.max(26, Math.min(40, W * .085)), h = Math.max(24, Math.min(46, 1.55 * sc()));
      robots.forEach(r => { const xy = dsXY(r), x = X(xy[0]), y = Y(xy[1]), left = r.alliance === "red", x0 = left ? x : x - w, t = tn(r.team);
        ctx.globalAlpha = S.sel && S.sel !== r.team ? .35 : .95;
        ctx.beginPath(); ctx.roundRect(x0, y - h / 2, w, h, left ? [0, 5, 5, 0] : [5, 0, 0, 5]); ctx.fillStyle = alc(r.alliance); ctx.fill();
        ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.font = `600 ${Math.max(7, fs - 3)}px system-ui,sans-serif`; ctx.fillText(r.station != null ? String(r.station) : "", x0 + w / 2, y - h / 2 + Math.max(5, fs - 3) * .9 + 1);
        ctx.font = `700 ${fs * (t.length > 4 ? .85 : 1)}px system-ui,sans-serif`; ctx.fillText(t, x0 + w / 2, y + h * .14); });
      ctx.globalAlpha = 1; ctx.textBaseline = "alphabetic";
    }
    function bot(ctx, r, xy, o) {   // a robot: team-number bumper tab; estimate = yellow dashed outline, no fill; ghost = faint
      const x = X(xy[0]), y = Y(xy[1]), fs = Math.max(8, Math.min(12, W / 38)), t = tn(r.team), w = Math.max(24, t.length * fs * .66 + 8), h = fs + 7, est = estSpot(r) && o.view !== "actual";
      ctx.globalAlpha = (o.ghost ? .38 : 1) * (S.sel && S.sel !== r.team ? .3 : 1);
      ctx.save(); ctx.shadowColor = "rgba(0,0,0,.55)"; ctx.shadowBlur = o.ghost ? 0 : 6; ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, 4);
      if (est) { ctx.fillStyle = "rgba(20,24,32,.72)"; ctx.fill(); ctx.restore(); ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, 4); ctx.setLineDash([4, 3]); ctx.strokeStyle = C.nei; ctx.lineWidth = 2.5; ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = "#fff"; }
      else { ctx.fillStyle = alc(r.alliance); ctx.fill(); ctx.restore(); if (!o.ghost) { ctx.strokeStyle = "rgba(255,255,255,.85)"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, 4); ctx.stroke(); } ctx.fillStyle = "#fff"; }
      if (r.team === US && !o.ghost) { ctx.strokeStyle = C.acc; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.roundRect(x - w / 2 - 3, y - h / 2 - 3, w + 6, h + 6, 7); ctx.stroke(); }
      ctx.font = `700 ${fs}px system-ui,sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(t, x, y + .5); ctx.textBaseline = "alphabetic"; ctx.globalAlpha = 1;
    }
    function trail(ctx, tl, r, solid) {   // a short fading tail: the last ~5 s
      const a = alc(r.alliance); let prev = null;
      for (let k = 20; k >= 0; k--) { const t = S.t - k * .25; if (t < 0) continue; const p = posAt(tl, t); if (!p) { prev = null; continue; }
        if (prev) { ctx.strokeStyle = al(a, (1 - k / 21) * (solid ? .85 : .4) * (S.sel && S.sel !== r.team ? .3 : 1)); ctx.lineWidth = 1 + (1 - k / 21) * (solid ? 3.5 : 2); ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(X(prev[0]), Y(prev[1])); ctx.lineTo(X(p[0]), Y(p[1])); ctx.stroke(); }
        prev = p; }
    }
    function pops(ctx) {   // timeline events pop up as small labelled markers for ~5 s after they happen (predicted view only: they are the model's expectation); labels are stacked so none overlap
      if (S.view === "actual") return;
      const fs = Math.max(9, Math.min(12, W / 44)), h = fs + 9, placed = [], list = [];
      robots.forEach(r => ((r.timeline && r.timeline.events) || []).forEach(e => {
        const age = S.t - e.t; if (age < 0 || age > 6 || (S.sel && S.sel !== r.team)) return;
        const xy = cl(e.xy || posAt(r.timeline, e.t)); if (xy) list.push({ r, e, age, xy }); }));
      list.sort((a, b) => b.age - a.age);   // oldest first: the newest label gets the free spot
      list.forEach(({ r, e, age, xy }) => {
        const k = age < .3 ? age / .3 : age > 4.5 ? 1 - (age - 4.5) / 1.5 : 1, lab = evLabel(r, e);
        ctx.font = `700 ${fs}px system-ui,sans-serif`; const w = ctx.measureText(lab).width + 14, x = Math.max(w / 2 + 2, Math.min(W - w / 2 - 2, X(xy[0])));
        let y = Math.max(h, Y(xy[1]) - 22), tries = 0; const hits = yy => placed.some(q => Math.abs(q.x - x) < (q.w + w) / 2 + 2 && Math.abs(q.y - yy) < h + 2);
        while (hits(y) && tries++ < 8) y += (tries % 2 ? -1 : 1) * tries * (h + 2);   // alternately above and below
        y = Math.max(h / 2 + 1, Math.min(Hh - h / 2 - 1, y)); placed.push({ x, y, w });
        ctx.globalAlpha = Math.max(0, k); ctx.beginPath(); ctx.arc(X(xy[0]), Y(xy[1]), 3 + 6 * (1 - Math.min(1, age / 1.2)), 0, 7); ctx.strokeStyle = alc(r.alliance); ctx.lineWidth = 2; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(X(xy[0]), Y(xy[1])); ctx.lineTo(x, y); ctx.strokeStyle = al(alc(r.alliance), .7); ctx.lineWidth = 1; ctx.stroke();   // leader to the spot
        ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2); ctx.fillStyle = "rgba(255,248,214,.97)"; ctx.fill(); ctx.strokeStyle = alc(r.alliance); ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = "#1b1b1b"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(lab, x, y + .5); ctx.textBaseline = "alphabetic"; ctx.globalAlpha = 1; });
    }
    function draw() {
      if (!canvas || dead) return;
      colors(); const ctx = canvas.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, Hh);
      if (FIELD.complete && FIELD.naturalWidth) ctx.drawImage(FIELD, 0, 0, W, Hh); else { ctx.fillStyle = "#3a3f46"; ctx.fillRect(0, 0, W, Hh); }
      ctx.fillStyle = "rgba(10,14,22,.22)"; ctx.fillRect(0, 0, W, Hh);   // calm the picture so the robots read
      if (S.routes) robots.forEach(r => { const im = heatImg(r); if (!im) return; ctx.globalAlpha = S.sel ? (S.sel === r.team ? 1 : 0) : .55; if (ctx.globalAlpha) ctx.drawImage(im, 0, 0, W, Hh); ctx.globalAlpha = 1; });
      stations(ctx);
      const views = S.view === "both" ? ["pred", "actual"] : [S.view];
      views.forEach(v => robots.forEach(r => {
        const tl = tlOf(r, v), ghost = S.view === "both" && v === "pred", xy = nowXY(r, v); if (!xy) return;
        if (v === "pred" && tl && tl.spread && !ghost) { const sp = Math.max(.8, Math.min(3.2, spreadAt(tl, S.t))) * sc(), cx = X(xy[0]), cy = Y(xy[1]); const c = estSpot(r) ? C.nei : alc(r.alliance);   // the honest part: where it may really be
          // six ~3 m halos at full strength wash the field over: faint for everyone, the dashed ring for the selected team only
          const on = S.sel === r.team, k = S.sel && !on ? .35 : 1;
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, sp); g.addColorStop(0, al(c, (on ? .34 : .16) * k)); g.addColorStop(.6, al(c, (on ? .16 : .07) * k)); g.addColorStop(1, al(c, 0)); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, sp, 0, 7); ctx.fill();
          if (on) { ctx.setLineDash([5, 4]); ctx.lineWidth = 1.5; ctx.strokeStyle = al(c, .85); ctx.stroke(); ctx.setLineDash([]); } }
        if (tl && S.t > 0) trail(ctx, tl, r, !ghost);
      }));
      if (!PREDICT && S.view === "pred") {     // prediction off: the field only, and why there's nothing on it
        const t = done ? "Not tracked yet" : "Match not played yet", sub = done ? "the replay appears once its video is tracked" : "";
        const sm = mini || W < 480, bw = Math.min(W - 24, sm ? 250 : 380), bh = sub ? (sm ? 52 : 64) : (sm ? 38 : 48); ctx.fillStyle = "rgba(10,14,22,.62)";
        ctx.beginPath(); ctx.roundRect(W / 2 - bw / 2, Hh / 2 - bh / 2, bw, bh, 10); ctx.fill();
        ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.font = `700 ${sm ? 15 : 20}px system-ui`;
        ctx.fillText(t, W / 2, Hh / 2 - (sub ? (sm ? 8 : 10) : 0));
        if (sub) { ctx.font = `500 ${sm ? 11 : 13}px system-ui`; ctx.fillStyle = "rgba(255,255,255,.8)"; ctx.fillText(sub, W / 2, Hh / 2 + (sm ? 12 : 16)); }
        ctx.textBaseline = "alphabetic";
        return;
      }
      views.forEach(v => robots.forEach(r => { const xy = nowXY(r, v); if (xy) bot(ctx, r, xy, { view: v, ghost: S.view === "both" && v === "pred" }); }));
      pops(ctx);
      if (PREDICT && S.t === 0 && !robots.some(r => r.timeline && r.timeline.xy)) { ctx.fillStyle = "rgba(255,255,255,.9)"; ctx.font = "600 13px system-ui"; ctx.textAlign = "center"; ctx.fillText("start spots (no tracked play-through yet)", W / 2, Hh - 10); }
    }
    function hit(px, py) {   // nearest robot (by its drawn position) within 30 px
      let best = null, bd = 30;
      robots.forEach(r => { const xy = nowXY(r, S.view === "both" ? "actual" : S.view) || nowXY(r, "pred"); if (!xy) return; const d = Math.hypot(X(xy[0]) - px, Y(xy[1]) - py); if (d < bd) { bd = d; best = r.team; } });
      return best;
    }

    root.addEventListener("keydown", e => {
      const t = e.target, tag = t && t.tagName;
      if (e.key === " " && tag !== "BUTTON" && tag !== "SELECT" && tag !== "A") { e.preventDefault(); toggle(); }
      else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && tag !== "INPUT" && tag !== "SELECT") { e.preventDefault(); step(e.key === "ArrowLeft" ? -1 : 1); }
    });
    ui();
    if (!calib && ev && CS.mpCalib) CS.mpCalib(ev).then(c => { if (c && !dead && !calib) { calib = c; const keep = S.t; ui(); S.t = keep; hud(); draw(); } }).catch(() => { });
    const ro = new ResizeObserver(() => { if (!root.isConnected) return; const w = canvas && canvas.parentElement.clientWidth; if (w && Math.abs(w - W) > 1) { size(); draw(); } });
    ro.observe(root);
    const mo = new MutationObserver(() => { if (root.isConnected) draw(); }); mo.observe(document.documentElement, { attributes: true });
    if (!(FIELD.complete && FIELD.naturalWidth)) FIELD.addEventListener("load", () => draw(), { once: true });
    const destroy = () => { dead = true; S.playing = false; cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); };
    if (typeof cleanup !== "undefined") cleanup.push(destroy);
    return { destroy, state: S, seek: t => { S.t = t; hud(); draw(); } };
  };
})();
