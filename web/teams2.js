"use strict";
// teams2.js: the TEAMS list (#/<ev>/teams, #/<ev>/teams/<team> = the list at that team) and the page of one number of one team
// (#/<ev>/t/<team>/<number>, old links: #/<ev>/teams/<team>/<number>). The team page itself is in quant.js.
//   CS.teams.data(ev) -> Promise<D>       one row per team, from event.json, scout.json, dashboard.json and rankings.json
//   CS.teams.order(D) -> {rows, label}    the teams in the order the list has now (previous / next on the team page)
//   CS.teams.numbers(D, R, groups?)       html: every number we have on a team, what it rests on and where it ranks. The team page,
//                                         the panel under a robot on the match field and the paper version all print this one list
//   CS.teams.sheet(D, rows)               every team and number as spreadsheet rows (empty = not known)
//   CS.teamGlance(el, ev, team) -> Promise<bool>   the numbers that matter most, for a small space
// Uses globals from app.js / quant.js: api, esc, pct, crumbs, cleanup, $app, $updated, has, fmtV, spark, robotStops, teamCtx, teamBlocks, ...
(function () {
  const H = s => esc(s), TEAM_RE = /^frc\d{1,5}[A-Z]?$/, base = () => `#/${CS.curEv()}`;
  const CSS = `
  .tm, .tn-l0 { --g-rating: var(--accent); --g-scoring: var(--good); --g-auto: var(--caution); --g-collect: color-mix(in srgb, var(--accent) 55%, var(--ink-2)); --g-move: color-mix(in srgb, var(--good) 50%, var(--accent));
        --g-def: color-mix(in srgb, var(--caution) 55%, var(--bad)); --g-end: color-mix(in srgb, var(--accent) 40%, var(--caution)); --g-rel: var(--ink-2); }
  .tm { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-3); } .tm > * { margin: 0; }
  .tm-ctl { display: flex; gap: var(--sp-2) var(--sp-3); align-items: center; flex-wrap: wrap; } .tm-ctl .tm-q { flex: 1 1 200px; max-width: 360px; } .tm-ctl .csin { min-height: 40px; width: 100%; } .tm-ctl .actrow { margin-left: auto; }
  .tm-lh { display: flex; align-items: baseline; justify-content: space-between; gap: var(--sp-3); font-size: var(--fs-foot); color: var(--ink-2); } .tm-lh button { min-height: 0; padding: 0 4px; border: 0; background: none; color: var(--accent); font: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; }
  .tm-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
  .tm-num { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 21px; font-weight: 700; letter-spacing: -.01em; font-variant-numeric: tabular-nums; }
  .tm-nick { color: var(--ink-2); font-size: var(--fs-foot); }
  .tm-marks { display: inline-flex; gap: 5px; align-items: center; } .tm-marks svg { width: 15px; height: 15px; display: block; } .tm-marks .star { color: var(--caution); } .tm-marks .dnp { color: var(--bad); } .tm-marks .nt { display: inline-flex; align-items: center; gap: 2px; font-size: var(--fs-cap); font-weight: 600; color: var(--ink-2); }
  .tm-us { font-size: 11px; font-weight: 700; line-height: 17px; padding: 0 6px; border-radius: var(--r-tag); background: var(--accent-fill); color: var(--on-accent); }
  .tm-t { display: inline-block; font-size: 11.5px; line-height: 17px; padding: 0 6px; border-radius: var(--r-tag); border: 1px solid var(--line-strong); color: var(--ink); white-space: nowrap; } .tm-t.warn { color: var(--caution); border-color: var(--caution-line); background: var(--caution-tint); }
  /* one team in a narrow place (a phone): the whole row opens its page, the button at the end has the actions */
  .tm-item { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-m); overflow: hidden; scroll-margin-top: 90px; }
  .tm-item.us { border-color: var(--accent-line); background: color-mix(in srgb, var(--accent-tint) 55%, var(--surface)); box-shadow: inset 4px 0 0 var(--accent-fill); } .tm-item.open { border-color: var(--accent); }
  .tm-row { position: relative; display: grid; grid-template-columns: 24px minmax(0, 1fr) auto auto; gap: 1px 8px; align-items: center; padding: 7px 2px 7px 10px; }
  .tm-pos { color: var(--ink-3); font-weight: 600; font-size: var(--fs-foot); font-variant-numeric: tabular-nums; text-align: center; }
  .tm-who { display: flex; align-items: baseline; gap: 7px; min-width: 0; } .tm-who .tm-marks { align-self: center; flex: none; } .tm-who .tm-nick { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; } .tm-who a { flex: none; }
  .tm-go { color: var(--ink); text-decoration: none; } .tm-row .tm-go::after { content: ""; position: absolute; inset: 0; } .tm-row .tm-go:focus-visible::after { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-m); } .tm-row .tm-go:focus-visible { outline: 0; }
  .tm-hero { text-align: right; font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 23px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; white-space: nowrap; } .tm-hero small { font-family: var(--font); font-stretch: 100%; font-size: var(--fs-cap); font-weight: 500; color: var(--ink-2); margin-left: 4px; }
  .tm-line { grid-column: 1 / 4; padding-left: 3px; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 9px; font-size: var(--fs-foot); color: var(--ink-2); font-variant-numeric: tabular-nums; min-width: 0; } .tm-line b { color: var(--ink); font-weight: 600; } .tm-line > :is(.sc-cov, .tm-marks) { position: relative; z-index: 1; }
  .tm-row > .tm-bar { position: absolute; left: 0; right: 0; bottom: 0; width: auto; height: 3px; margin: 0; border-radius: 0; background: none; }
  .tm-more { grid-column: 4; grid-row: 1 / 3; position: relative; z-index: 1; width: 40px; min-height: 48px; padding: 0; border: 0; background: none; color: var(--ink-3); display: grid; place-items: center; } .tm-more svg { width: 18px; height: 18px; transition: transform .2s var(--ease); } .tm-more[aria-expanded="true"] { color: var(--accent); } .tm-more[aria-expanded="true"] svg { transform: rotate(180deg); }
  .tm-panel { display: grid; gap: var(--sp-2); padding: var(--sp-2) 12px 12px; border-top: 1px dashed var(--line-strong); } .tm-panel p { margin: 0; font-size: var(--fs-foot); line-height: 1.45; }
  /* the same teams as a table where there is room */
  .tm-tb td { padding: 5px var(--sp-2); height: 50px; } .tm-tb .tm-go { display: inline-flex; align-items: baseline; gap: 7px; } .tm-tb .c-team { max-width: 250px; } .tm-tb .c-team small { display: block; color: var(--ink-2); font-size: var(--fs-cap); overflow: hidden; text-overflow: ellipsis; }
  .tm-tb tr.us td { background: color-mix(in srgb, var(--accent-tint) 55%, var(--surface)); } .tm-tb tr.us td:first-child { box-shadow: inset 4px 0 0 var(--accent-fill); } .tm-tb tr.at td { background: var(--sel); } .tm-tb tr { scroll-margin-top: 120px; }
  .tm-tb td.on { font-weight: 700; } .tm-tb th[data-k] { cursor: pointer; } .tm-tb th.on { color: var(--ink); } .tm-tb td small.n { display: block; font-size: 10.5px; line-height: 1.1; color: var(--ink-2); font-weight: 400; } .tm-tb .grey { color: var(--ink-2); } .tm-tb .bad { color: var(--caution); font-weight: 600; }
  .tm-rt { display: inline-flex; align-items: baseline; gap: 4px; } .tm-rt b { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 21px; } .tm-rt small { color: var(--ink-2); }
  .tm-bar { display: flex; height: 5px; margin-top: 3px; border-radius: 3px; overflow: hidden; background: var(--surface-3); width: 104px; } .tm-bar i { display: block; } .tm-bar .a { background: var(--caution); } .tm-bar .t { background: var(--accent-fill); }
  /* every number of one team */
  .tn-l0 { display: grid; gap: var(--sp-3); } .tn-g h3 { margin: 0 0 2px; display: flex; align-items: center; gap: 7px; } .tn-g h3 i { width: 10px; height: 10px; border-radius: 3px; background: var(--gc); }
  .tn-r { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(270px, 100%), 1fr)); gap: 0 var(--sp-5); }
  .tn { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 10px; align-items: baseline; padding: 6px 2px 8px; min-height: 48px; color: var(--ink); text-decoration: none; border-bottom: 1px solid var(--line); } .tn:hover { background: var(--hover); }
  .tn-l { font-weight: 500; } .tn-v { text-align: right; font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 19px; font-weight: 700; line-height: 1.15; font-variant-numeric: tabular-nums; } .tn-v small { font-family: var(--font); font-stretch: 100%; font-size: var(--fs-cap); font-weight: 500; color: var(--ink-2); margin-left: 3px; }
  .tn-n { font-size: var(--fs-cap); color: var(--ink-2); line-height: 1.3; } .tn-n.grey { color: var(--caution); } .tn-p { text-align: right; font-size: var(--fs-cap); color: var(--ink-2); white-space: nowrap; } .tn-p.top { color: var(--good); font-weight: 600; }
  .tn > i { position: absolute; left: 0; bottom: -1px; height: 2px; border-radius: 2px; background: var(--gc); } .tn > i.grey { opacity: .4; }
  .tg { display: grid; gap: var(--sp-3); }
  /* one number's page */
  .fp { gap: var(--sp-4); } .fp-head { position: relative; padding: var(--sp-4) var(--sp-5); border-radius: var(--r-m); border: 1px solid var(--line); background: var(--surface); box-shadow: inset 6px 0 0 var(--gc); }
  .fp-title { display: flex; align-items: flex-end; justify-content: space-between; gap: var(--sp-2) var(--sp-5); flex-wrap: wrap; } .fp-title h1 { margin: 0; } .fp-title h1 small { display: block; font-family: var(--font); font-stretch: 100%; letter-spacing: 0; font-size: var(--fs-foot); font-weight: 500; color: var(--ink-2); margin-top: 3px; } .fp-title h1 a { color: inherit; }
  .fp-val { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: var(--fs-disp); font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; letter-spacing: -.02em; } .fp-val small { font-size: var(--fs-callout); font-weight: 500; color: var(--ink-2); margin-left: 5px; letter-spacing: 0; }
  .fp-meta { display: flex; align-items: center; gap: var(--sp-2) var(--sp-3); flex-wrap: wrap; margin-top: var(--sp-2); font-size: var(--fs-foot); color: var(--ink-2); }
  .fp-how { margin: var(--sp-2) 0 0; color: var(--ink-2); max-width: 74ch; line-height: 1.5; }
  .fp-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(340px, 100%), 1fr)); gap: var(--sp-4); align-items: start; } .fp-cols > * { min-width: 0; } .fp-cols h2 { font-size: var(--fs-callout); display: flex; align-items: center; gap: 6px; margin-bottom: var(--sp-2); }
  .fp-strip { position: relative; height: 34px; margin: var(--sp-2) 8px 0; } .fp-strip::before { content: ""; position: absolute; left: 0; right: 0; top: 10px; height: 2px; background: var(--line-strong); }
  .fp-strip a { position: absolute; top: 0; width: 22px; height: 22px; margin-left: -11px; display: grid; place-items: center; } .fp-strip a::before { content: ""; width: 10px; height: 10px; border-radius: 50%; background: var(--ink-3); opacity: .55; } .fp-strip a:hover::before, .fp-strip a:focus-visible::before { opacity: 1; background: var(--ink); }
  .fp-strip a.me { z-index: 1; } .fp-strip a.me::before { width: 18px; height: 18px; opacity: 1; background: var(--gc); border: 3px solid var(--surface); box-shadow: 0 0 0 2px var(--gc); }
  .fp-ax { display: flex; justify-content: space-between; font-size: var(--fs-cap); color: var(--ink-2); font-variant-numeric: tabular-nums; }
  .fp-rk { list-style: none; margin: var(--sp-3) 0 0; padding: 0; } .fp-rk li { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; gap: 8px; align-items: center; min-height: 34px; border-bottom: 1px solid var(--line); font-variant-numeric: tabular-nums; } .fp-rk li > :first-child { color: var(--ink-2); } .fp-rk li > :last-child { font-weight: 600; } .fp-rk a { color: var(--ink); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 34px; } .fp-rk .me { background: var(--sel); } .fp-rk .gap { display: block; min-height: 0; line-height: 14px; text-align: center; color: var(--ink-3); }
  .fp-kv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 14px; margin: 0; } .fp-kv dt { color: var(--ink-2); } .fp-kv dd { margin: 0; font-variant-numeric: tabular-nums; }
  .fp-stack { display: flex; height: 14px; border-radius: 7px; overflow: hidden; background: var(--surface-3); margin: 6px 0; } .fp-stack i { display: block; }
  .fp-title h1 small a { display: inline-block; padding-block: 14px; margin-block: -14px; }
  @media (max-width: 760px) { .tm { gap: var(--sp-2); } .tm-ctl .tm-q { max-width: none; } .tm .qchips { margin: 0; } .tm > .actrow { margin-top: var(--sp-2); } .fp-head { padding: var(--sp-4); } .fp-val { font-size: 40px; } }
  @media (pointer: coarse) { .tm-ctl .csin { min-height: 44px; } .tm .qchips > .chip { min-height: 44px; } .tm-tb td { height: 56px; } .tm-tb .tm-go { min-height: 44px; min-width: 44px; margin-block: -9px; align-items: center; vertical-align: middle; } .fp-rk li { min-height: 44px; } .fp-rk a { line-height: 44px; } }
  @media (prefers-reduced-motion: reduce) { .tm-more svg { transition: none; } }
  `;
  function css() { if (!document.getElementById("tm-css")) { const s = document.createElement("style"); s.id = "tm-css"; s.textContent = CSS; document.head.appendChild(s); } }

  // ---------------------------------------------------------------- every number we have on a team
  // get(R) -> {v, n?, tier?, lower_bound?, text?} | null; how = what it means (the shared words where there are some: CS.terms);
  // lower = less is better; pm = its value in one match; show = the drawings (quant.js TB) on its own page; no = why there is none
  const GROUPS = [["rating", "Rating"], ["scoring", "Scoring"], ["auto", "Auto"], ["collect", "Pick-ups"], ["move", "Driving"], ["def", "Defense"], ["end", "Endgame"], ["rel", "Reliability"]];
  const V = k => R => { const x = R.sc && R.sc.video ? R.sc.video[k] : null; return x == null ? null : typeof x === "object" ? x : { v: x, n: (R.sc.coverage || {}).n }; }, W = k => ({ label: CS.terms[k].name, how: CS.terms[k].how });
  const vn = R => (R.sc && R.sc.coverage && R.sc.coverage.n) || 0;
  // the FUEL counts are left out when the video doesn't add up to the official score
  const off = R => { const f = ((R.sc && R.sc.flags) || []).map(x => x.k); return f.includes("auto_not_tracked") ? "official scores show more than the video" : f.includes("no_reconciled") ? "the video doesn't add up to the official score" : ""; }, off2 = R => ((R.sc && R.sc.flags) || []).some(x => x.k === "no_reconciled") ? off(R) : "";
  const FIELDS = [
    { id: "rating", g: "rating", ...W("rating"), f: "0", unit: "points", get: R => R.blend && has(R.blend.total) ? { v: R.blend.total, sd: R.blend.sd } : null, note: R => R.coverage && R.coverage.n ? `official results and ${R.coverage.n} matches on video` : "official results only" },
    { id: "auto", g: "rating", label: "Rating, auto part", f: "0", unit: "points", get: R => R.blend && has(R.blend.auto) ? { v: R.blend.auto } : null, note: () => "part of our rating", how: "How many of the points in our rating come from auto." },
    { id: "teleop", g: "rating", label: "Rating, teleop part", f: "0", unit: "points", get: R => R.blend && has(R.blend.teleop) ? { v: R.blend.teleop } : null, note: () => "part of our rating", how: "How many of the points in our rating come from teleop." },
    { id: "epa", g: "rating", ...W("epa"), f: "0", unit: "points", get: R => R.epa && has(R.epa.total) ? { v: R.epa.total } : null, note: () => "official results only" },
    { id: "opr", g: "rating", ...W("opr"), f: "0", unit: "points", get: R => { const v = R.sc && R.sc.rating && R.sc.rating.opr != null ? R.sc.rating.opr : R.opr; return v != null ? { v } : null; }, note: () => "official results only" },
    { id: "rank", g: "rating", label: "Rank and record", f: "0", lower: true, get: R => R.rank != null ? { v: R.rank, text: ord(R.rank) } : null, note: R => R.record || "", how: "The official ranking of the qualification matches, with wins, losses and ties." },
    { id: "made", g: "scoring", ...W("made"), f: "0", unit: "FUEL", get: V("made_pm"), note: R => dataFlags(R.sc).some(f => f.k === "video_lower") ? "probably more: official scores say so" : "", pm: a => a.scoring.made, pmLabel: "FUEL made", show: ["periods", "hub"] },
    { id: "acc", g: "scoring", ...W("accuracy"), f: "p", get: V("acc"), pm: a => a.scoring.accuracy, pmLabel: "Accuracy", show: ["shots"] },
    { id: "pts_min", g: "scoring", label: "Scoring pace, hub on", f: "0", unit: "a minute", get: V("pts_active_min"), no: off2, show: ["hub", "periods"], how: "FUEL it makes per minute of teleop while its own hub is switched on: how fast it scores when it counts." },
    { id: "cycle", g: "scoring", ...W("cycle"), f: "1", unit: "s", lower: true, get: V("cycle_s"), pm: a => a.scoring.cycle_s, pmLabel: "Cycle time in seconds", show: ["paths"] },
    { id: "fire", g: "scoring", label: "Fire rate", f: "1", unit: "a second", get: V("fire"), pm: a => a.scoring.fire_rate, pmLabel: "FUEL a second", how: "How fast it shoots inside a volley of 3 or more FUEL." },
    { id: "hopper", g: "scoring", label: "Biggest volleys", f: "0", unit: "FUEL", get: V("hopper"), pm: a => a.scoring.volley_max, pmLabel: "Biggest volley", how: "Nine out of ten of its volleys are smaller than this, so it is roughly what the robot can carry. The average volley is smaller." },
    { id: "shotmap", g: "scoring", label: "Shots counted for accuracy", f: "0", get: R => { const a = R.sc && R.sc.video && R.sc.video.acc; return a && a.shots != null ? { v: a.shots, n: a.n, tier: a.tier } : null; }, show: ["shots", "paths"], how: "How many shots its accuracy is worked out from: only matches where the video caught nearly all of the alliance's FUEL count. The map below shows every shot we are sure it took." },
    { id: "auto_made", g: "auto", label: "FUEL made in auto", f: "0", unit: "FUEL", get: V("auto_made"), pm: a => a.auto.made, pmLabel: "FUEL made in auto", show: ["autos"], no: off, how: "FUEL it made in auto per match, counted from video. Left out when the official score shows the video missed it." },
    { id: "intakes", g: "collect", label: "Pick-ups per match", f: "0", get: R => R.q && R.q.intakes != null ? { v: R.q.intakes, n: vn(R) || null } : null, pm: a => a.collection.intakes, pmLabel: "Pick-ups", show: ["intake"], how: "How often it picked FUEL up from the floor in a match, seen on video." },
    { id: "speed", g: "move", label: "Top speed", f: "1", unit: "m/s", get: V("speed_p95"), pm: a => a.movement.p95_speed, pmLabel: "Top speed in m/s", show: ["heat"], how: "How fast it drives when it is going fast (only 5% of its driving is faster)." },
    { id: "trench", g: "move", label: "Uses the trench", f: "p", even: true, get: V("trench"), show: ["lanes"], how: "How many of its crossings of the hub line go through a trench instead of over a bump." },
    { id: "on_move", g: "move", label: "Shoots while driving", f: "p", even: true, get: V("on_move"), show: ["paths"], how: "Share of its shots taken while driving faster than half a metre a second. Robots that must stop to shoot are easier to block." },
    { id: "def_played", g: "def", ...W("defense_played"), f: "p", get: R => { const n = vn(R), k = R.sc && R.sc.video && R.sc.video.def_matches; return n && k != null ? { v: k / n, n, text: `${k} of ${n}`, tie: (R.sc.video.def_secs || 0) / 1e6 } : null; }, unit: "matches", pm: a => a.defense.time_s, pmLabel: "Seconds defending", pf: "0",
      note: R => R.sc && R.sc.video.def_secs ? `${Math.round(R.sc.video.def_secs)} s in all` : "", how: "In how many of its matches on video it stayed close to an opponent in that opponent's scoring area for 2 seconds or more. How much that cost the opponent is an assumption, not measured." },
    { id: "def_recv", g: "def", label: "Times defended", f: "0", even: true, get: V("def_received"), show: ["defend"], how: "How often an opponent was seen defending it, and what helped." },
    { id: "climb", g: "end", ...W("climb"), f: "p", get: R => { const c = R.sc && R.sc.climb; return c && c.rate != null && c.n ? { v: c.rate, n: c.n } : null; }, src: "quals", show: ["climb"], pm: a => a.endgame.level, pmLabel: "Climb level", pf: "0" },
    { id: "stops", g: "rel", ...W("stops"), f: "p", lower: true, get: R => { const s = robotStops(R.sc); return s ? { v: s.k / s.n, n: s.n, text: `${s.k} of ${s.n}`, tie: s.idle / 1e6 } : null; }, unit: "matches", note: R => { const s = robotStops(R.sc); return s && s.list.length ? s.list.map(x => `${x.m} ${Math.round(x.s)} s`).join(", ") : ""; },
      pm: a => (a.reliability.stops || []).reduce((s, x) => s + (x.s >= 15 ? x.s : 0), 0), pmLabel: "Seconds standing still", pf: "0", show: ["stops"] },
  ];
  const FBY = Object.fromEntries(FIELDS.map(f => [f.id, f])); FBY.dead = FBY.stops;
  const num0 = m => m && has(m.v) && (m.n == null || m.n > 0) ? m.v + (m.tie || 0) : null, thin = m => !!m && (m.tier === "grey" || (m.n != null && m.n < 3));
  /** a climb row only where climbing decides anything here, or this robot did it */
  const wanted = (D, R, F) => F.id !== "climb" || ((D.sd || {}).event_stats || {}).climb_matters !== false || !!(num0(F.get(R)));
  const DIST = new WeakMap();
  function dist(D, F) {        // every team's value, the best first
    let c = DIST.get(D); if (!c) DIST.set(D, c = {});
    return c[F.id] || (c[F.id] = D.rows.map(R => { const m = F.get(R), v = num0(m); return v == null ? null : { R, m, v }; }).filter(Boolean).sort((a, b) => (F.lower ? a.v - b.v : b.v - a.v) || teamNoOrder(a.R.number, b.R.number)));
  }
  function ord(n) { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
  /** its place among the teams that have this number; null when that says nothing (few teams, half of them level, or no better and worse) */
  function place(D, F, R) {
    const l = dist(D, F), me = l.find(x => x.R === R); if (!me || F.even || l.length < 4 || l.filter(x => x.v === me.v).length > l.length / 2) return null;
    return { at: 1 + l.filter(x => F.lower ? x.v < me.v : x.v > me.v).length, of: l.length };
  }
  const inN = n => `${n} ${n === 1 ? "match" : "matches"}`;
  const valTxt = (F, m) => !m || !has(m.v) || m.n === 0 ? "–" : (m.lower_bound ? "≥" : "") + (m.text || fmtV(m.v, F.f));
  const valHtml = (F, m) => { const t = valTxt(F, m); return t === "–" ? `<span class="muted">–</span>` : `${t}${has(m.sd) ? `<small>± ${fmtV(m.sd, "0")}</small>` : ""}${F.unit ? `<small>${F.unit}</small>` : ""}`; };
  /** the small line under a number: what it rests on (the honesty label) */
  function noteTxt(F, R, m) {
    if (num0(m) == null) return { t: (F.no && F.no(R)) || (F.g === "rating" || F.src ? "no results yet" : vn(R) ? "too little on video" : "no video yet"), grey: true };
    const own = F.note ? F.note(R) : "", n = m.n == null || m.text ? "" : inN(m.n) + (F.src ? ", " + F.src : "");
    return { t: [n, m.lower_bound && "at least, some FUEL was missed", m.undercount && "of the shots the video could credit", thin(m) && m.n < 3 && "a hint, not a fact", own].filter(Boolean).join(", "), grey: thin(m) };
  }
  function numRow(D, R, F) {
    const m = F.get(R), nt = noteTxt(F, R, m), p = place(D, F, R);
    return `<a class="tn" href="${base()}/t/${H(R.key)}/${F.id}"><span class="tn-l">${H(F.label)}</span><span class="tn-v">${valHtml(F, m)}</span><span class="tn-n${nt.grey ? " grey" : ""}">${H(nt.t)}</span><span class="tn-p${p && p.at <= Math.ceil(p.of / 4) && !nt.grey ? " top" : ""}">${p ? `${ord(p.at)} of ${p.of}` : ""}</span>${p ? `<i class="${nt.grey ? "grey" : ""}" style="width:${Math.max(2, Math.round(100 * (1 - (p.at - 1) / p.of)))}%"></i>` : ""}</a>`;
  }
  /** groups = which ones (all of them when left out); one group alone needs no heading */
  function numbers(D, R, groups) {
    css();
    const gs = GROUPS.filter(([g]) => !groups || groups.includes(g)).map(([g, l]) => { const fs = FIELDS.filter(F => F.g === g && wanted(D, R, F)); return !fs.length ? "" : `<section class="tn-g" style="--gc: var(--g-${g})">${groups && groups.length === 1 ? "" : `<h3><i aria-hidden="true"></i>${l}</h3>`}<div class="tn-r">${fs.map(F => numRow(D, R, F)).join("")}</div></section>`; });
    return `<div class="tn-l0">${gs.join("")}</div>`;
  }

  // ---------------------------------------------------------------- the teams
  const DATA = {};
  function teamsData(ev) {
    return DATA[ev] && Date.now() - DATA[ev].at < 4000 ? DATA[ev].p : (DATA[ev] = { at: Date.now(), p: (async () => {
      const [e, sd, db, rk] = await Promise.all([api(`${ev}/event.json`), scoutData(ev), api(`${ev}/dashboard.json`).catch(() => null), api(`${ev}/rankings.json`).catch(() => null)]);
      const dr = Object.fromEntries(((db && db.ratings) || []).map(r => [r.team, r])), rr = Object.fromEntries(((rk && rk.teams) || []).map(r => [r.team, r]));
      const rows = (e.teams || []).map(t => {
        const sc = (sd && sd.by[t.key]) || null, d = dr[t.key] || {}, r = rr[t.key] || {}, rt = (sc && sc.rating) || {};
        // the dashboard's rank first: rankings.json can be from an earlier moment of the event than the records next to it
        return { key: t.key, number: /[A-Z]$/.test(t.key) ? num(t.key) : t.number, nickname: t.nickname || "", rank: d.rank ?? r.rank ?? (sc && sc.rank) ?? t.rank ?? null, record: d.record || r.record || rt.record || "", rp: d.rp ?? r.rp ?? null, played: d.matches_played ?? r.matches_played ?? null,
          epa: d.epa || (rt.epa != null ? { total: rt.epa } : null), blend: d.blend || (rt.blend != null ? { total: rt.blend, auto: rt.auto, teleop: rt.teleop, endgame: rt.endgame, sd: rt.sd } : null), weights: d.weights || null, sc, q: t.q || null, opr: t.opr ?? null,
          coverage: d.coverage || (sc && sc.coverage) || null, proj: d.projection || r.projection || null };
      });
      return { ev, e, sd, rows, est: Object.fromEntries(((db && db.plans) || []).map(p => [p.key, p.start_est])), by: Object.fromEntries(rows.map(r => [r.key, r])), team: e.team || (db && db.team) || null, best: Math.max(1, ...rows.map(r => (r.blend && r.blend.total) || 0)) };
    })().catch(x => { delete DATA[ev]; throw x; }) }).p;
  }

  // ---- the orders of the list, named by the question they answer. v(R) = what it sorts by (null goes last), dir 1 = lowest first,
  // hero(R) = how that reads at the end of a row, how = the line behind the "?"
  const fv = id => R => num0(FBY[id].get(R)), fh = id => R => { const m = FBY[id].get(R), t = valTxt(FBY[id], m); return t === "–" ? "–" : `${t}${m.text ? "" : m.n != null ? `<small>${inN(m.n)}</small>` : ""}`; };
  const ORDERS = {
    rating: { q: "Best overall", h: "Our rating", dir: -1, v: fv("rating"), hero: R => R.blend && has(R.blend.total) ? `${fmtV(R.blend.total, "0")}<small>± ${fmtV(R.blend.sd, "0")}</small>` : "–", how: () => CS.terms.rating.how },
    auto: { q: "Best auto", h: "Auto points", dir: -1, v: fv("auto"), hero: R => R.blend && has(R.blend.auto) ? fmtV(R.blend.auto, "0") : "–", how: () => FBY.auto.how },
    made: { q: "Most FUEL", h: "FUEL a match", dir: -1, v: fv("made"), hero: fh("made"), how: () => CS.terms.made.how },
    def_played: { q: "Defense", h: "Played defense", dir: -1, v: fv("def_played"), hero: fh("def_played"), how: () => "In how many of its matches on video the team played defense. It says how often, not how well." },
    stops: { q: "Most reliable", h: "Matches it stopped in", dir: 1, v: R => { const s = robotStops(R.sc); return s && s.n >= 3 ? s.k / s.n + s.idle / 1e6 : null; }, hero: fh("stops"), how: () => CS.terms.stops.how + " Teams with fewer than 3 matches on video come last." },
    climb: { q: "Climbs", h: "Climbed", dir: -1, v: fv("climb"), hero: fh("climb"), how: () => CS.terms.climb.how, on: D => ((D.sd || {}).event_stats || {}).climb_matters === true },
    video: { q: "Least video", h: "Matches on video", dir: 1, v: R => R.coverage ? R.coverage.n / Math.max(1, R.coverage.of || R.played || 1) + R.coverage.n / 1e3 : 0, hero: R => R.coverage ? `${R.coverage.n || 0}${R.coverage.of ? ` of ${R.coverage.of}` : ""}` : "0", how: () => CS.terms.coverage.how + " The teams on top are the ones to watch from the stands." },
    rank: { q: "Event rank", h: "Rank", dir: 1, v: R => R.rank, hero: R => R.rank != null ? `${ord(R.rank)}${R.record ? `<small>${H(R.record)}</small>` : ""}` : "–", how: () => FBY.rank.how },
    number: { q: "Team number", h: "Rank", dir: 1, v: R => R.number, hero: R => R.rank != null ? ord(R.rank) : "–", how: () => FBY.rank.how },
    // only column heads of the table
    teleop: { h: "Teleop", dir: -1, v: fv("teleop"), hero: R => R.blend && has(R.blend.teleop) ? fmtV(R.blend.teleop, "0") : "–", how: () => FBY.teleop.how }, epa: { h: "EPA", dir: -1, v: fv("epa"), hero: fh("epa"), how: () => CS.terms.epa.how },
    acc: { h: "Accuracy", dir: -1, v: fv("acc"), hero: fh("acc"), how: () => CS.terms.accuracy.how }, cycle: { h: "Cycle time", dir: 1, v: fv("cycle"), hero: fh("cycle"), how: () => CS.terms.cycle.how },
  };
  const ST = {}, state = ev => ST[ev] || (ST[ev] = { sort: "rating", dir: -1, q: "", open: null });
  /** before the match schedule is posted no team has a rating: then only what somebody has a number for is offered, and the list goes by team number, without places */
  const rated = D => D.rows.some(R => ORDERS.rating.v(R) != null);
  const offered = (D, k) => { const o = ORDERS[k]; return o.on ? o.on(D) : k === "number" || rated(D) || D.rows.some(R => k === "video" ? R.coverage && R.coverage.n : o.v(R) != null); };
  function settle(D) {
    const st = state(D.ev); if (st.wait && rated(D)) Object.assign(st, { sort: "rating", dir: -1, wait: false });
    if (!offered(D, st.sort)) { const k = rated(D) ? "rating" : "number"; Object.assign(st, { wait: k === "number", sort: k, dir: ORDERS[k].dir }); }
    return st;
  }
  const places = D => rated(D) || state(D.ev).sort !== "number";
  function sorted(D, st = settle(D)) {
    const v = ORDERS[st.sort].v, o = R => ORDERS.rating.v(R) ?? -1e9;          // level teams: the better one first
    return D.rows.slice().sort((a, b) => { const x = v(a), y = v(b); return x == null && y == null ? o(b) - o(a) || teamNoOrder(a.number, b.number) : x == null ? 1 : y == null ? -1 : (st.sort === "number" ? teamNoOrder(x, y) : x - y) * st.dir || o(b) - o(a) || teamNoOrder(a.number, b.number); });
  }
  /** the teams in the order the list has now, or in the order called `by` */
  const order = (D, by) => { const st = by ? { sort: by, dir: ORDERS[by].dir } : settle(D), O = ORDERS[st.sort]; return { rows: sorted(D, st), places: !!by || places(D), label: (O.q || O.h).replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase()) + (st.dir === O.dir ? "" : ", last first") }; };
  CS.teams = { data: teamsData, order, numbers, sheet, fields: FIELDS };

  /** the numbers that matter most in a small space (under a robot on the match field) */
  const GLANCE = ["rating", "auto_made", "made", "cycle", "hopper", "def_played", "def_recv", "stops"];
  CS.teamGlance = async (el, ev, team) => {
    css(); const D = await teamsData(ev), R = D.by[team];
    el.innerHTML = R ? `<div class="tm tg">${dataBanner()}<div class="tn-l0"><div class="tn-r">${GLANCE.map(id => { const F = FBY[id]; return numRow(D, R, F).replace('class="tn"', `class="tn" style="--gc: var(--g-${F.g})"`); }).join("")}</div></div>
      <div class="actrow"><a class="cmp-btn primary" href="#/${ev}/t/${H(R.key)}">Everything on ${R.number}</a>${R.key === D.team ? "" : `<a class="cmp-btn" href="#/${ev}/selection/defense/${H(R.key)}">How to defend</a>`}</div></div>` : `<div class="muted">No data for ${H(num(team))} at this event yet.</div>`;
    return !!R;
  };

  // ---------------------------------------------------------------- the list
  /** the one thing to know about a team next to its numbers, unless the order already says it */
  function tagOf(D, R, sort) {
    const s = robotStops(R.sc), d = FBY.def_played.get(R), t = R.sc && R.sc.trend && R.sc.trend.tba;
    if (sort !== "stops" && s && s.k && s.idle && s.k / s.n >= .2) return `<span class="tm-t warn">Stopped ${s.k} of ${s.n}</span>`;
    if (sort !== "def_played" && d && d.n >= 3 && d.v >= .25) return `<span class="tm-t">Defends in ${d.text}</span>`;
    if (t && t.verdict === "up") return `<span class="tm-t">Getting better</span>`; if (t && t.verdict === "down") return `<span class="tm-t warn">Getting worse</span>`;
    const best = [["auto", "auto"], ["teleop", "teleop"]].map(([id, w]) => { const p = place(D, FBY[id], R); return p && p.at <= 5 && id !== sort ? { at: p.at, w } : null; }).filter(Boolean).sort((a, b) => a.at - b.at)[0];
    return best ? `<span class="tm-t">${best.at === 1 ? "Best" : ord(best.at) + " best"} ${best.w}</span>` : "";
  }
  const notesOf = (ev, k) => ((CS.notesNow && (CS.notesNow(ev) || {}).byTeam) || {})[k] || [];
  function marksHtml(D, R, noUs) {
    const P = CS.picksNow ? CS.picksNow(D.ev) : null, n = notesOf(D.ev, R.key).length, on = s => !!(P && P[s] && P[s].has(R.key));
    return `${!noUs && R.key === D.team ? `<span class="tm-us">us</span>` : ""}${on("stars") ? `<span class="star" title="Starred on the picklist">${CS.icon("starOn")}<span class="vh">starred</span></span>` : ""}${on("dnp") ? `<span class="dnp" title="Do not pick">${CS.icon("ban")}<span class="vh">do not pick</span></span>` : ""}${on("taken") ? `<span class="tm-t">Taken</span>` : ""}${n ? `<span class="nt" title="${n} ${n === 1 ? "note" : "notes"}">${CS.icon("notes")}${n}<span class="vh"> ${n === 1 ? "note" : "notes"}</span></span>` : ""}`;
  }
  const marks = (D, R) => `<span class="tm-marks" data-mk="${H(R.key)}">${marksHtml(D, R)}</span>`;
  const part = (R, k) => R.blend && has(R.blend[k]) ? fmtV(R.blend[k], "0") : "–";
  /** "video 8/11": in a row without a column head the short chip has to say what it counts */
  const videoChip = R => covPill(R.coverage, { short: true }).replace(/>(\d+(\/\d+)?)<\/span>$/, ">video $1</span>");
  function narrowRow(D, R, i, st) {
    const open = st.open === R.key, ev = D.ev, s = st.sort;
    return `<article class="tm-item${R.key === D.team ? " us" : ""}${open ? " open" : ""}" data-t="${H(R.key)}"><div class="tm-row"><span class="tm-pos">${i == null ? "" : i + 1}</span><span class="tm-who"><a class="tm-go tm-num" href="#/${ev}/t/${H(R.key)}">${R.number}</a><span class="tm-nick">${H(R.nickname)}</span>${marks(D, R)}</span><span class="tm-hero">${ORDERS[s].hero(R)}</span>
      <span class="tm-line">${s === "rating" ? "" : `<span>Rating <b>${part(R, "total")}</b>${R.blend && has(R.blend.sd) ? ` ± ${fmtV(R.blend.sd, "0")}` : ""}</span>`}${s === "auto" ? "" : `<span>Auto <b>${part(R, "auto")}</b></span>`}${s === "teleop" ? "" : `<span>Teleop <b>${part(R, "teleop")}</b></span>`}${s === "video" ? "" : videoChip(R)}${tagOf(D, R, s)}</span>
      <button type="button" class="tm-more" aria-expanded="${open}" aria-label="Star, compare and more for ${R.number}">${CS.icon("down")}</button>${s === "rating" ? bar(D, R) : ""}</div></article>`;
  }
  const bar = (D, R) => { const b = R.blend || {}, w = x => 100 * Math.max(0, x || 0) / D.best; return `<span class="tm-bar"${tipA(`${part(R, "auto")} points in auto, ${part(R, "teleop")} in teleop. The bar's length compares teams.`)}><i class="a" style="width:${w(b.auto)}%"></i><i class="t" style="width:${w(b.teleop)}%"></i></span>`; };
  const COLS = [["rating", "Our rating", 890], ["auto", "Auto", 700], ["teleop", "Teleop", 690], ["made", "FUEL", 680], ["acc", "Accuracy", 300], ["cycle", "Cycle", 250], ["epa", "EPA", 200], ["def_played", "Defends", 500], ["stops", "Stopped", 600], ["video", "Video", 650]];
  function tableHtml(D, rows, st, o = {}) {
    const cell = (k, R) => { if (k === "video") return covPill(R.coverage, { short: true }); if (k === "auto" || k === "teleop") return part(R, k);
      if (k === "rating") return `<span class="tm-rt"><b>${part(R, "total")}</b>${has((R.blend || {}).sd) ? `<small>± ${fmtV(R.blend.sd, "0")}</small>` : ""}</span>${bar(D, R)}`;
      const m = FBY[k].get(R), t = valTxt(FBY[k], m); return t === "–" ? `<span class="muted">–</span>` : `<span class="${k === "stops" && m.v ? "bad" : thin(m) || m.lower_bound || (m.text && !m.v) ? "grey" : ""}">${t}</span>${m.n != null && !m.text ? `<small class="n">${inN(m.n)}</small>` : ""}`; };
    const th = ([k, t, pri]) => `<th class="${k === "rating" ? "" : "num"}${st.sort === k ? " on" : ""}" data-k="${k}" data-pri="${pri}">${t}${st.sort === k ? (st.dir > 0 ? " ▲" : " ▼") : ""}</th>`;
    return `<div class="tablewrap"><table class="tm-tb"><thead><tr><th class="num" data-pri="1000"><span class="vh">Place</span></th><th data-k="number" data-pri="950">Team${st.sort === "number" ? (st.dir > 0 ? " ▲" : " ▼") : ""}</th>${COLS.map(th).join("")}${o.paper ? "" : `<th data-pri="880"><span class="vh">Star, do not pick, compare</span></th>`}</tr></thead><tbody>${rows.map((R, i) => `<tr data-t="${H(R.key)}" class="${R.key === D.team ? "us" : ""}${st.open === R.key && !o.paper ? " at" : ""}"><td class="num tm-pos">${o.places === false ? "" : i + 1}</td>
      <td class="c-team" data-label="${R.number}"><a class="tm-go" href="#/${D.ev}/t/${H(R.key)}"><b class="tm-num">${R.number}</b></a> ${marks(D, R)}<small>${R.rank != null ? `${ord(R.rank)}${R.record ? ", " + H(R.record) : ""} · ` : ""}${H(R.nickname)}</small></td>${COLS.map(([k]) => `<td class="${k === "rating" ? "" : "num"}${st.sort === k ? " on" : ""}">${cell(k, R)}</td>`).join("")}${o.paper ? "" : `<td class="c-act"></td>`}</tr>`).join("")}</tbody></table></div>`;
  }
  /** every team and every number as rows for a spreadsheet; a number we don't trust or don't have stays empty */
  function sheet(D, rows) {
    const P = CS.picksNow ? CS.picksNow(D.ev) : null, on = (s, R) => P && P[s] && P[s].has(R.key) ? "yes" : "", gone = P ? CS.gone(D.ev) : new Set();
    // the place on the Picklist page: only teams somebody placed or marked have one
    const at = !P ? [] : CS.pickOrder(D.ev).map(x => x.team).filter(k => (P.order.includes(k) || P.tiers[k]) && k !== D.team && !(P.taken.size && gone.has(k))), fs = FIELDS.filter(F => !["rank", "shotmap", "auto", "teleop"].includes(F.id)), pc = F => F.f === "p" && !["def_played", "stops"].includes(F.id);
    return [["Team", "Name", "Our order", "Our pick", "Star", "Do not pick", "In an alliance", "Rank", "Record", "Rating ±", "Auto points", "Teleop points", "Matches on video", "Matches played", ...fs.flatMap(F => [F.label + (F.id === "def_played" || F.id === "stops" ? ", matches" : pc(F) ? " %" : ""), ...(F.g === "rating" ? [] : [F.label + ", from matches"])]), "FUEL made is a minimum", "Seconds defending", "Stops", "Trend", "Points denied a match (assumption)", "Notes", "Careful"],
      ...rows.map(R => { const v = (R.sc && R.sc.video) || {}, s = robotStops(R.sc), t = R.sc && R.sc.trend && R.sc.trend.tba, b = R.blend || {}, r1 = x => has(x) ? Math.round(x * 10) / 10 : null;
        return [R.number, R.nickname, at.indexOf(R.key) + 1 || null, P && P.tiers[R.key] ? P.tiers[R.key] === 1 ? "1st pick" : "2nd pick" : "", on("stars", R), on("dnp", R) && (P.reasons[R.key] || "yes"), gone.has(R.key) ? "yes" : "", R.rank, R.record, r1(b.sd), r1(b.auto), r1(b.teleop), (R.coverage && R.coverage.n) || 0, (R.coverage && R.coverage.of) ?? R.played, ...fs.flatMap(F => { const m = F.get(R), ok = num0(m) != null, x = !ok ? null : F.id === "stops" || F.id === "def_played" ? +m.text.split(" ")[0] : pc(F) ? Math.round(m.v * 100) : Math.round(m.v * 100) / 100; return F.g === "rating" ? [x] : [x, ok ? m.n : null]; }),
          v.made_pm && v.made_pm.lower_bound ? "yes" : "", v.def_secs, s ? s.list.map(x => `${x.m} ${Math.round(x.s)} s`).join(", ") : "", t ? { up: "getting better", down: "getting worse", flat: "no clear trend" }[t.verdict] || "" : "", v.def_denied_pm ? r1(v.def_denied_pm.v) : null, notesOf(D.ev, R.key).length, dataFlags(R.sc).map(f => f.text).join(" ")]; })];
  }

  let shownAt = "";          // the address the list last scrolled to: a refresh of the same page doesn't jump
  async function teamsPage(ev, openKey) {
    const here = CS.here(); css(); crumbs([[ev, `#/${ev}`], ["Teams"]]);
    const D = await teamsData(ev); if (!here()) return;
    crumbs([[D.e.name || ev, `#/${ev}`], ["Teams"]]); $updated.textContent = "";
    const st = state(ev), hit = (R, q) => !q || String(R.number).toLowerCase().includes(q) || R.nickname.toLowerCase().includes(q), Q = () => st.q.trim().toLowerCase().replace(/^frc/, "");
    if (openKey && TEAM_RE.test(openKey) && D.by[openKey]) { st.open = openKey; if (!hit(D.by[openKey], Q())) st.q = ""; } else st.open = null;           // a search from before never hides the team in the address
    settle(D); const some = Object.entries(ORDERS).filter(([k, o]) => o.q && offered(D, k));
    $app.innerHTML = `<div class="tm"><h1 class="vh">Teams</h1>${dataBanner()}
      <div class="tm-ctl"><label class="tm-q"><span class="vh">Find a team</span><input class="csin" type="search" id="tmq" placeholder="Team number or name" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="go" value="${H(st.q)}"></label></div>
      <div class="qchips" role="group" aria-label="Which teams first"${some.length > 1 ? "" : " hidden"}>${some.map(([k, o]) => `<button type="button" class="chip" data-o="${k}">${o.q}</button>`).join("")}</div>
      <div class="tm-lh"><span id="tmn" role="status"></span><span id="tmh"></span></div><p class="tn-n" id="tmw" hidden>≥ means at least: the video missed some of that team's FUEL, so it may belong higher up.</p><div id="tmrows"></div>
      <div class="actrow" id="tmacts"><button type="button" data-a="csv"><span>Spreadsheet</span></button><button type="button" data-a="copy">${CS.icon("copy")}<span>Copy for Sheets</span></button><button type="button" data-a="print">${CS.icon("print")}<span>Print</span></button></div></div>`;
    const root = $app.querySelector(".tm"), rowsEl = document.getElementById("tmrows"), q = document.getElementById("tmq"), acts = document.getElementById("tmacts"), btns = new Map();
    const picks = (k, compact) => { const id = k + compact; if (!btns.has(id)) btns.set(id, CS.pickButtons(ev, k, { compact })); return btns.get(id); };
    let wide = null, list = [];
    function panel(item) {
      const R = D.by[item.dataset.t], P = CS.picksNow ? CS.picksNow(ev) : null, n = notesOf(ev, R.key).slice().sort((a, b) => b.created_at - a.created_at)[0], p = document.createElement("div"); p.className = "tm-panel";
      p.innerHTML = `${n ? `<p><b>Newest note:</b> ${H(n.text.slice(0, 200))} <span class="muted">${H((n.author && n.author.display_name) || "a scout")}</span></p>` : ""}<div class="actrow"><a class="cmp-btn primary" href="#/${ev}/t/${H(R.key)}">Team page</a>${R.key === D.team ? "" : `<a class="cmp-btn" href="#/${ev}/selection/defense/${H(R.key)}">How to defend</a>`}<a class="cmp-btn" href="#/${ev}/t/${H(R.key)}/numbers">All numbers</a></div>`;
      p.prepend(picks(R.key, false)); item.append(p);
    }
    const draw = () => {
      const all = sorted(D), O = ORDERS[st.sort], pl = places(D), at = new Map(all.map((R, i) => [R.key, i])); list = all.filter(R => hit(R, Q())); wide = root.clientWidth >= 640;
      root.querySelectorAll("[data-o]").forEach(b => { const on = b.dataset.o === st.sort; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
      const us = D.by[D.team]; document.getElementById("tmn").innerHTML = list.length < all.length ? `${list.length} of ${all.length} teams <button type="button" id="tmall">Show all</button>` : `${all.length} teams${us && st.sort !== "number" ? `, we are ${ord(at.get(us.key) + 1)}` : ""}${rated(D) ? "" : ". Ratings show up with the match schedule."}`;
      document.getElementById("tmh").innerHTML = !pl ? "" : `${H(O.h)}${CS.help(H(O.how()) + ` <span class="hl"><a href="#/words">What all the words mean</a></span>`, `What “${O.h}” means`)}`;
      document.getElementById("tmw").hidden = !(st.sort === "made" && list.some(R => (FBY.made.get(R) || {}).lower_bound));
      if (!list.length) rowsEl.innerHTML = `<div class="empty"><b>No team here matches “${H(st.q)}”</b>Try the number or a part of the name.</div>`;
      else if (wide) { rowsEl.innerHTML = tableHtml(D, list, st); rowsEl.querySelectorAll("th[data-k]").forEach(h => { h.onclick = e => { if (!e.target.closest(".hlp")) sortBy(h.dataset.k); }; }); rowsEl.querySelectorAll(".c-act").forEach(c => c.append(picks(c.parentElement.dataset.t, true))); CS.fit(); }
      else { rowsEl.innerHTML = `<div class="tm-list">${list.map(R => narrowRow(D, R, pl ? at.get(R.key) : null, st)).join("")}</div>`; const o = rowsEl.querySelector(".tm-item.open"); if (o) panel(o); }
      if (wide) rowsEl.querySelectorAll("tr[data-t]").forEach(tr => { tr.cells[0].textContent = pl ? at.get(tr.dataset.t) + 1 : ""; });
      const c = document.getElementById("tmall"); if (c) c.onclick = () => { st.q = q.value = ""; draw(); q.focus(); };
      (wide ? root.querySelector(".tm-ctl") : root).append(acts);
    };
    const sortBy = k => { if (st.sort === k) st.dir = -st.dir; else { st.sort = k; st.dir = ORDERS[k].dir; } draw(); };
    root.querySelector(".qchips").onclick = e => { const b = e.target.closest("[data-o]"); if (!b) return; st.sort = b.dataset.o; st.dir = ORDERS[st.sort].dir; draw(); b.scrollIntoView({ block: "nearest", inline: "center" }); };
    rowsEl.onclick = e => {
      const b = e.target.closest(".tm-more"); if (!b) return;
      const it = b.closest(".tm-item"), was = it.classList.contains("open"), old = rowsEl.querySelector(".tm-item.open");
      if (old) { old.classList.remove("open"); old.querySelector(".tm-more").setAttribute("aria-expanded", "false"); const p = old.querySelector(".tm-panel"); if (p) p.remove(); }
      st.open = was ? null : it.dataset.t; if (!was) { it.classList.add("open"); b.setAttribute("aria-expanded", "true"); panel(it); it.scrollIntoView({ block: "nearest" }); }
      shownAt = `${ev}/${st.open || ""}`; try { history.replaceState(history.state, "", `#/${ev}/teams${st.open ? "/" + st.open : ""}`); } catch (x) { }
    };
    q.oninput = () => { st.q = q.value; draw(); };
    q.onkeydown = e => { if (e.key !== "Enter" || !Q()) return; e.preventDefault(); const R = list.find(r => String(r.number).toLowerCase() === Q()) || list[0]; if (R) location.hash = `#/${ev}/t/${R.key}`; };
    acts.onclick = e => { const b = e.target.closest("[data-a]"); if (!b) return;
      if (b.dataset.a === "csv") CS.csv(`${ev}-teams`, sheet(D, list)); else if (b.dataset.a === "copy") CS.copy(CS.tsv(sheet(D, list)), b);
      else { const p = document.createElement("div"); p.className = "tm"; p.innerHTML = `<h1>${H(D.e.name || ev)}: ${list.length} teams, ${H(order(D).label)}</h1>${tableHtml(D, list, st, { paper: true, places: places(D) })}`; CS.print(p, `${D.e.name || ev}, teams`); } };
    draw();
    const at = `${ev}/${st.open || ""}`; if (st.open && shownAt !== at) { const el = rowsEl.querySelector(`[data-t="${st.open}"]`); if (el) requestAnimationFrame(() => here() && el.scrollIntoView({ block: "center" })); } shownAt = at;
    const ro = new ResizeObserver(() => { if ((root.clientWidth >= 640) !== wide) draw(); }); ro.observe(root);
    const paint = e => { if (e.detail && e.detail.ev && e.detail.ev !== ev) return; rowsEl.querySelectorAll("[data-mk]").forEach(x => { x.innerHTML = marksHtml(D, D.by[x.dataset.mk]); }); };
    const evs = ["cs:picklist", "cs:notes"]; evs.forEach(n => document.addEventListener(n, paint));
    const iv = setInterval(async () => { try { const n = await api(`${ev}/event.json`); if (here() && n.updated !== D.e.updated && document.activeElement !== q && !document.querySelector("dialog[open]")) route(false); } catch (e) { } }, 60000);
    cleanup.push(() => { ro.disconnect(); clearInterval(iv); evs.forEach(n => document.removeEventListener(n, paint)); shownAt = ""; });
    if (CS.picks) CS.picks(ev).then(() => here() && paint({}), () => { }); if (CS.notesAll) CS.notesAll(ev).then(() => here() && paint({}), () => { });
  }

  // ---------------------------------------------------------------- one number of one team
  function among(D, F, R) {
    const l = dist(D, F), me = l.findIndex(x => x.R === R); if (l.length < 3) return `<p class="tp-none">Fewer than 3 teams here have this number yet, so there is nothing to compare with.</p>`;
    const vs = l.map(x => x.m.v), lo = Math.min(...vs), hi = Math.max(...vs), X = v => (2 + (v - lo) / (hi - lo || 1) * 96).toFixed(1), p = place(D, F, R), href = x => `${base()}/t/${H(x.R.key)}/${F.id}`;
    const row = x => `<li class="${x.R === R ? "me" : ""}"><span>${F.even ? "" : 1 + l.filter(y => F.lower ? y.v < x.v : y.v > x.v).length}</span><a href="${href(x)}"><b>${x.R.number}</b> ${H(x.R.nickname)}</a><span class="${thin(x.m) ? "muted" : ""}">${valTxt(F, x.m)}</span></li>`;
    const near = me > 5 ? `<li class="gap" aria-hidden="true">···</li>${l.slice(Math.max(5, me - 1), me + 2).map(row).join("")}` : "";
    return `<div class="fp-strip">${l.map(x => `<a class="${x.R === R ? "me" : ""}" href="${href(x)}" style="left:${X(x.m.v)}%" title="${x.R.number} ${H(x.R.nickname)}: ${valTxt(F, x.m)}" aria-label="${x.R.number}: ${valTxt(F, x.m)}"${x.R === R ? "" : ` tabindex="-1"`}></a>`).join("")}</div><div class="fp-ax"><span>${fmtV(lo, F.f)}</span><span>${fmtV(hi, F.f)}</span></div>
      <p class="tp-say" style="margin-top:var(--sp-2)">${me < 0 ? `${R.number} has no number here yet.` : p ? `<b>${ord(p.at)} of ${p.of}</b> teams with a number${F.lower ? ", lower is better" : ""}.` : F.even ? "More isn't better or worse here: it only says how the robot plays." : "Most teams are level here, so a place says little."}</p><ol class="fp-rk">${l.slice(0, me > 5 ? 5 : 6).map(row).join("")}${near}</ol>
      ${l.length > 6 ? `<details class="fold"><summary><b>All ${l.length} teams</b></summary><ol class="fp-rk">${l.map(row).join("")}</ol></details>` : ""}`;
  }
  function moreOf(F, D, R) {
    const w = R.weights, p = R.proj, tr = R.sc && R.sc.trend && R.sc.trend.blend, out = [], bar = (l, u) => { const t = l.reduce((s, x) => s + Math.max(0, x[1] || 0), 0) || 1; return `<div class="fp-stack" role="img" aria-label="${l.map(x => `${x[0]} ${u(x[1])}`).join(", ")}">${l.map(x => `<i style="flex:${Math.max(0, x[1] || 0) / t};background:${x[2]}"></i>`).join("")}</div><div class="tp-leg">${l.map(x => `<span><i style="background:${x[2]}"></i>${x[0]} ${u(x[1])}</span>`).join("")}</div>`; };
    const o = F.id === "epa" ? R.epa : R.blend, r0 = v => fmtV(v, "0");
    if (["rating", "epa"].includes(F.id) && o && has(o.auto)) out.push([`Where the points come from`, bar([["Auto", o.auto, "var(--caution)"], ["Teleop", o.teleop, "var(--accent-fill)"], ...(o.endgame >= .5 ? [["Endgame", o.endgame, "var(--good)"]] : [])], r0)]);
    if (F.id === "rating" && w) out.push(["What it is built from", bar([["Earlier events", w.prior, "var(--ink-3)"], ["Results here", w.tba, "var(--accent-fill)"], ["Video", w.video, "var(--good)"]], pct)]);
    if (["rating", "auto", "teleop", "epa", "opr"].includes(F.id) && tr && tr.length > 2) out.push(["Our rating over the event", `${spark(tr.map(x => x[1]), { w: 260, h: 54, color: "var(--accent)" })}<div class="tp-leg"><span>${r0(tr[0][1])} at the start, ${r0(tr[tr.length - 1][1])} now</span></div>`]);
    if (F.id === "rank") out.push(["The ranking", `<dl class="fp-kv"><dt>Record</dt><dd>${H(R.record || "–")}</dd><dt>Ranking points</dt><dd>${R.rp != null ? r0(R.rp) : "–"}${R.played ? ` in ${R.played} matches` : ""}</dd>${p && p.matches_total > p.matches_played ? `<dt>Likely finish</dt><dd>${ord(Math.round(p.rank_p10))} to ${ord(Math.round(p.rank_p90))}</dd><dt>In the top 8</dt><dd>${CS.say.wp5(p.p_top8)} of simulations</dd>` : ""}</dl>`]);
    return out.map(([t, h]) => `<section class="card"><h2>${t}</h2>${h}</section>`).join("");
  }
  async function fieldPage(ev, tk, fid) {
    if (teamSections().includes(fid)) return teamPage(ev, tk, fid);
    const here = CS.here(), F = FBY[fid]; css(); crumbs([[ev, `#/${ev}`], ["Teams", `#/${ev}/teams`], [num(tk), `#/${ev}/t/${tk}`], [F ? F.label : "Not found"]]);
    if (!F) { $app.innerHTML = `<div class="empty"><b>That isn't one of the numbers we have</b><div class="acts"><a class="cmp-btn" href="#/${H(ev)}/t/${H(tk)}/numbers">All numbers of ${H(num(tk))}</a></div></div>`; return; }
    const C = await teamCtx(ev, tk); if (!here()) return;
    const { D, R } = C, m = F.get(R), nt = noteTxt(F, R, m), pm = F.pm ? perMatchBars(C, F.pm, F.pf || F.f, F.pmLabel || F.label, F.id === "made" || F.id === "auto_made") : "", l = FIELDS.filter(x => wanted(D, R, x));
    crumbs([[D.e.name || ev, `#/${ev}`], ["Teams", `#/${ev}/teams`], [String(R.number), `#/${ev}/t/${tk}`], [F.label]]); $updated.textContent = "";
    $app.innerHTML = `<div class="tm fp tp" style="--gc: var(--g-${F.g})">${dataBanner()}<header class="fp-head"><div class="fp-title"><h1>${H(F.label)}<small><a href="#/${ev}/t/${H(tk)}">${R.number} ${H(R.nickname)}</a>${tk === D.team ? " (us)" : ""}</small></h1><div class="fp-val">${valHtml(F, m)}</div></div>
        <div class="fp-meta">${F.g === "rating" || F.src ? "" : covPill(C.cov)}<span class="tn-n${nt.grey ? " grey" : ""}">${H(nt.t)}</span></div><p class="fp-how">${H(F.how)}</p></header>
      <div class="fp-cols"><section class="card"><h2>Among the teams here</h2>${among(D, F, R)}</section>${pm ? `<section class="card"><h2>${H(F.pmLabel || F.label)}, match by match</h2>${pm}<p class="tp-none small" style="margin-top:var(--sp-2)">Only the ${C.ok.length === 1 ? "one match" : C.ok.length + " matches"} on video where we were sure which robot it was.</p></section>` : ""}${moreOf(F, D, R)}</div>
      ${F.show ? `<section class="card" id="fpb"></section>` : ""}
      <label class="tp-ctl">Another number of ${R.number} <select id="fpo">${GROUPS.map(([g, t]) => `<optgroup label="${t}">${l.filter(x => x.g === g).map(x => `<option value="${x.id}"${x === F ? " selected" : ""}>${H(x.label)}</option>`).join("")}</optgroup>`).join("")}</select></label></div>`;
    if (F.show) teamBlocks(document.getElementById("fpb"), C, F.show);
    document.getElementById("fpo").onchange = e => { location.hash = `#/${ev}/t/${tk}/${e.target.value}`; };
  }
  CS.fieldPage = fieldPage;
  CS.route("teams", (ev, a, b) => a && b ? fieldPage(ev, a, b) : teamsPage(ev, a));
})();
