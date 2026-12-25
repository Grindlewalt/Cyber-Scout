"use strict";
/* event.js: Picks. The Picklist page with its two views (the team's list; alliance selection as it happens) and Compare (two to
 * four teams side by side). rankings.js opens them: CS.picklistPane(el, event.json, ev, ts), CS.comparePane(el, event.json, ev, arg).
 * The list itself (loading, saving, other people's changes, conflicts, whose turn it is) is picks.js; this draws it.
 * Numbers come from scout.json (one value per metric, the same on every page): {v, raw, n, tier, lower_bound}. */
window.CS = window.CS || { routes: {}, globalRoutes: {}, navItems: [] };     // loads before app.js
(function () {
  const H = s => esc(s), tn = k => num(k), ok = v => v != null && !Number.isNaN(v), n0 = v => ok(v) ? String(Math.round(v)) : "–";
  const ord = n => { const t = n % 100; return n + (t > 10 && t < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"); };
  const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
  const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : t; };
  const RT = r => (r.s && r.s.rating) || {}, VID = (r, k) => r.s && r.s.video ? r.s.video[k] : null, qv = x => x && typeof x === "object" ? (x.n ? x.v : null) : x;
  const cov = r => (r.s && r.s.coverage) || {};
  const nv = (m, f, unit = "") => m && ok(m.v) && m.n ? `${m.lower_bound ? "≥" : ""}${fmtV(m.v, f)}${unit}` : "–";
  /** a number from video with how many matches it rests on; ≥ = the video missed some, so it is at least this. f = 0 | p | 1 */
  function sv(m, f, unit = "") {
    if (!m || !ok(m.v) || !m.n) return `<span class="muted">–</span>`;
    const fm = v => fmtV(v, f), of = plural(m.n, "match", "matches"), pulled = ok(m.raw) && fm(m.raw) !== fm(m.v);
    return `<span class="sc-v ${m.tier || ""}"${tipA(`From ${of} on video${m.lower_bound ? ", and the video missed some of the FUEL: the real number is at least this" : ""}.${pulled ? ` Their plain average is ${fm(m.raw)}${unit}; with so few matches we lean toward this event's average.` : ""}`)}>${nv(m, f, unit)}<small>${of}</small></span>`;
  }

  /** event.json teams with their scout.json row; replay (ts): only that moment's snapshot, never the end-of-event ranks */
  async function scoutRows(d, ev, ts) {
    let sd = null;
    if (ts) { sd = await api(`${ev}/scout/${ts}.json`).catch(() => null); if (sd) sd.by = Object.fromEntries((sd.teams || []).map(t => [t.team, t])); }
    else sd = await scoutData(ev);
    return { sd, rows: (d.teams || []).map(t => { const s = (sd && sd.by[t.key]) || null; return { t: ts ? { ...t, rank: s ? s.rank ?? null : null, opr: RT({ s }).opr ?? null } : t, s, k: t.key }; }) };
  }
  const stopFact = r => robotStops(r.s);            // {k of n matches, kIdle: not counting the ones where it stood still to shoot} (quant.js)
  const warnOf = r => { const s = stopFact(r); return s && s.n >= 3 && s.kIdle && (s.kIdle >= 2 || s.kIdle / s.n >= .2) ? s : null; };      // often enough to say so
  const denied = r => VID(r, "def_denied_pm");              // {v, n, tested, sig}: null below 3 episodes we could test
  const trendOf = r => { const t = r.s && r.s.trend && r.s.trend.tba; return t && t.diff != null && (t.verdict === "up" || t.verdict === "down") ? t : null; };
  const trendTip = t => `Its alliances ${t.diff > 0 ? "gained" : "lost"} about ${n0(Math.abs(t.diff))} points in the last ${t.last_n} matches${t.ci ? ` (${n0(t.ci[0])} to ${n0(t.ci[1])})` : ""}.`;
  // our rating and EPA are far apart: 25 points and 2.5 times the ± (at the dashboard's 15 / 1.5 every third robot would carry the flag)
  const disagree = r => { const x = RT(r); return ok(x.blend) && ok(x.epa) && Math.abs(x.blend - x.epa) >= Math.max(25, 2.5 * (x.sd || 0)) ? x.blend - x.epa : 0; };
  const notesOf = (ev, k, ts) => { const N = CS.notesNow ? CS.notesNow(ev) : null; return ((N && N.byTeam[k]) || []).filter(n => !(ts && n.created_at > ts)).sort((a, b) => b.created_at - a.created_at); };

  const CSS = `
  .pkl, .cx { container-type: inline-size; min-width: 0; --t1: var(--good); --t2: color-mix(in srgb, var(--good) 40%, var(--ink-3)); }
  .pkl-in { display: flex; flex-direction: column; gap: var(--sp-3); }
  .pkl-top { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2) var(--sp-3); } .pkl-top .actrow { margin-left: auto; }
  .pkl-seg { display: inline-grid; grid-auto-flow: column; gap: 2px; padding: 3px; background: var(--surface-3); border-radius: var(--r-p); }
  .pkl-seg button { border: 0; background: transparent; min-height: 34px; padding: 4px 14px; border-radius: var(--r-s); font-weight: 600; color: var(--ink-2); }
  .pkl-seg button[aria-checked=true] { background: var(--surface); color: var(--ink); box-shadow: 0 1px 3px rgba(0,0,0,.15); }
  .pkl .qchips { margin: 0; } .pkl-say { margin: 0; font-size: var(--fs-foot); color: var(--ink-2); line-height: 1.45; } .pkl-say b { color: var(--ink); } .pkl-say button { padding: 0 6px; min-height: 28px; border: 0; background: none; font-weight: 600; color: var(--ink); text-decoration: underline; text-underline-offset: 3px; }
  .pkl .card { min-width: 0; }
  .pkl-card { padding: 4px 14px; }
  .pkl-t { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  .pkl-t thead th { position: sticky; top: var(--tb-h); z-index: 3; } .pkl-t .pkl-g th { position: static; cursor: default; } .pkl-t th { text-align: left; font-size: var(--fs-cap); font-weight: 600; color: var(--ink-2); padding: 6px 6px; border-bottom: 1px solid var(--line-strong); white-space: nowrap; }
  .pkl-t th button { border: 0; background: none; padding: 4px 0; min-height: 0; font: inherit; color: inherit; cursor: pointer; } .pkl-t th button:hover { color: var(--ink); text-decoration: underline; } .pkl-t th[aria-sort] { color: var(--ink); }
  .pkl-t td { padding: 7px 6px; border-bottom: 1px solid var(--line); vertical-align: middle; } .pkl-t .nr { text-align: right; } .pkl-t tr.pr { cursor: pointer; } .pkl-t tr.pr:hover td { background: var(--hover); }
  .pkl-t .c-n { width: 52px; font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: var(--fs-t3); font-weight: 700; color: var(--ink-2); white-space: nowrap; box-shadow: inset 4px 0 transparent; }
  .pkl-t tr.t1 .c-n { box-shadow: inset 4px 0 var(--t1); } .pkl-t tr.t2 .c-n { box-shadow: inset 4px 0 var(--t2); }
  .pkl-t .c-t { width: 26%; max-width: 0; } .pkl-tm { display: flex; align-items: baseline; gap: 0 6px; min-width: 0; } .pkl-tm > :not(.nk) { flex: none; } .pkl-tm a { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 19px; font-weight: 700; } .pkl-tm .nk { color: var(--ink-2); font-size: var(--fs-foot); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .cx .pkl-c { vertical-align: middle; } .pkl-cap { display: block; font-size: var(--fs-cap); color: var(--ink-2); line-height: 1.2; } .pkl-c { display: inline-block; font-size: 11px; font-weight: 600; line-height: 1.5; padding: 0 5px; border-radius: var(--r-tag); border: 1px solid var(--line-strong); color: var(--ink-2); white-space: nowrap; } .pkl-c.t1 { background: var(--t1); border-color: var(--t1); color: var(--surface); } .pkl-c.t2 { border-color: var(--t2); color: var(--ink); } .pkl-c.warn { color: var(--caution); border-color: var(--caution-line); } .pkl-c.good { color: var(--good); border-color: color-mix(in srgb, var(--good) 45%, var(--line)); } .pkl-c.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 45%, var(--line)); }
  .pkl-b { position: relative; display: inline-block; width: 72px; height: 10px; border-radius: 5px; background: var(--surface-3); overflow: hidden; vertical-align: middle; margin-right: 8px; } .pkl-b i { position: absolute; inset: 0 auto 0 0; background: color-mix(in srgb, var(--good) 62%, var(--surface-3)); } .pkl-b i + i { background: color-mix(in srgb, var(--good) 28%, var(--surface-3)); }
  .pkl-t .c-r { white-space: nowrap; } .pkl-t .c-r b { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: var(--fs-t3); } .pkl-t .c-r small { color: var(--ink-2); margin-left: 3px; }
  .pkl-t .c-s, .pkl-t .c-x { display: none; } .pkl-t .c-m { white-space: nowrap; text-align: right; } .pkl-t .c-m > * { vertical-align: middle; }
  .pkl-ib { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; min-height: 0; padding: 0; border: 0; background: none; color: var(--ink-3); border-radius: var(--r-s); } .pkl-ib:hover { background: var(--hover); color: var(--ink); } .pkl-ib svg { width: 17px; height: 17px; } .pkl-ib.star.on { color: var(--caution); } .pkl-ib.tier { font-weight: 700; font-size: var(--fs-cap); width: 30px; } .pkl-ib.tier.on { background: var(--t1); color: var(--surface); } .pkl-ib.tier.two.on { background: var(--t2); }
  .pkl-ib[aria-expanded=true] svg { transform: rotate(90deg); }
  .pkl-t button.grip { width: 20px; height: 28px; min-height: 0; padding: 0; margin: 0 2px 0 -2px; border: 0; background: none; color: var(--ink-3); cursor: grab; touch-action: none; display: inline-flex; align-items: center; justify-content: center; vertical-align: middle; } .pkl-t button.grip svg { width: 15px; height: 15px; } .pkl-t button.grip:hover, .pkl-t button.grip:focus-visible { color: var(--ink); background: var(--hover); }
  .pkl-t tr.pl-drag td { background: var(--sel); opacity: .7; } .pkl-t tr.pl-before td { box-shadow: inset 0 3px var(--accent); } .pkl-t tr.pl-after td { box-shadow: inset 0 -3px var(--accent); }
  .pkl-t tr.pkl-g th { padding: 14px 6px 4px; font-size: var(--fs-foot); color: var(--ink); border-bottom: 1px solid var(--line-strong); } .pkl-g i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 7px; background: var(--ink-3); } .pkl-g.t1 i { background: var(--t1); } .pkl-g.t2 i { background: var(--t2); } .pkl-g small { font-weight: 400; color: var(--ink-2); margin-left: 5px; }
  .pkl-t tr.us td { background: var(--sel); } .pkl-t .c-f { max-width: 230px; } .pkl-fl { display: flex; flex-wrap: wrap; gap: 3px 5px; align-items: center; } .pkl-note { font-size: var(--fs-foot); color: var(--ink-2); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; } a.pkl-note:hover { color: var(--ink); }
  .pkl-t tr.px td { padding: 4px 6px 14px; background: var(--surface-2); } .pkl-t tr.pr.open td { background: var(--surface-2); border-bottom-color: transparent; }
  .px-in { display: grid; gap: var(--sp-3); padding: var(--sp-2) 0 0 var(--sp-2); } .px-f { margin: 0; padding: 0; list-style: none; display: grid; gap: 3px; font-size: var(--fs-foot); } .px-f li { overflow-wrap: anywhere; } .px-f .warn { color: var(--caution); }
  .px-a { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; } .px-a > button, .px-a > a, .px-a form button { min-height: 36px; } .px-a button.on { background: var(--accent-tint); border-color: var(--accent); } .px-a svg { width: 16px; height: 16px; } .px-a form { display: inline-flex; gap: 6px; align-items: center; font-size: var(--fs-foot); } .px-a form input { width: 64px; min-height: 36px; font-size: 16px; text-align: center; }
  .pkl-out summary .fold-s { min-width: 0; } .pkl-out li, .pkl-out ul { list-style: none; } .pkl-out ul { margin: 0; padding: 0; } .pkl-out li { display: flex; align-items: center; gap: var(--sp-2) var(--sp-3); padding: 6px 0; border-top: 1px solid var(--line); } .pkl-out li > span { flex: 1; min-width: 0; overflow-wrap: anywhere; } .pkl-out li a { font-weight: 700; font-variant-numeric: tabular-nums; } .pkl-out li button { min-height: 32px; font-size: var(--fs-foot); } .pkl-out h2 { margin: 6px 0 4px; font-size: var(--fs-callout); display: flex; align-items: center; gap: 7px; } .pkl-out h2 svg { width: 17px; height: 17px; color: var(--bad); }
  .pkl-mix { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 2px var(--sp-5); } .pkl-mix label { display: grid; grid-template-columns: 100px minmax(0, 1fr) 26px; gap: 8px; align-items: center; min-height: 36px; font-size: var(--fs-foot); } .pkl-mix .off { opacity: .5; } .pkl-mix .actrow { grid-column: 1 / -1; }
  .pkl .pl-alert, .pkl .pl-ro { margin: 0; } .pkl #plalert:empty { display: none; }
  /* alliance selection */
  .dr, .dr-main { display: grid; gap: var(--sp-3); min-width: 0; grid-template-columns: minmax(0, 1fr); } .dr h2 { margin: 0; font-size: var(--fs-callout); } .dr h2 small { font-weight: 400; color: var(--ink-2); font-size: var(--fs-foot); margin-left: 5px; }
  .dr-now { position: sticky; top: calc(var(--tb-h) + 6px); z-index: 6; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px var(--sp-3); align-items: center; padding: 10px 14px; border-radius: var(--r-m); background: var(--surface); border: 1px solid var(--line-strong); box-shadow: 0 2px 8px rgba(0,0,0,.08); } .dr-now b { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 26px; line-height: 1.1; font-weight: 700; } .dr-now small { display: block; color: inherit; opacity: .85; font-size: var(--fs-foot); }
  .dr-now.mine { background: var(--accent-fill); border-color: var(--accent-fill); color: var(--on-accent); } .dr-now.mine button { background: transparent; color: inherit; border-color: currentColor; }
  .dr-add { display: flex; gap: var(--sp-2); } .dr-add input { flex: 1; min-width: 0; font-size: 18px; min-height: 44px; font-variant-numeric: tabular-nums; } .dr-add button { min-height: 44px; }
  .dr-err { margin: 0; color: var(--bad); font-size: var(--fs-foot); } .dr-err:empty { display: none; }
  .dr-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--sp-2); margin-top: var(--sp-2); } .dr-c { display: grid; align-content: start; gap: 4px; padding: 10px 12px 12px; border: 1px solid var(--line-strong); border-top: 5px solid var(--t2); border-radius: var(--r-m); background: var(--surface); } .dr-c.first { border-top-color: var(--t1); } .dr-c .n { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 30px; font-weight: 700; line-height: 1.05; } .dr-c .nk { color: var(--ink-2); font-size: var(--fs-foot); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .dr-c ul { margin: 2px 0 4px; padding: 0; list-style: none; font-size: var(--fs-foot); display: grid; gap: 2px; } .dr-c li.warn { color: var(--caution); } .dr-c button { min-height: 40px; margin-top: auto; } .dr-c .rt { font-weight: 600; } .dr-c .rt small { color: var(--ink-2); font-weight: 400; }
  .dr-l { list-style: none; margin: var(--sp-1) 0 0; padding: 0; } .dr-l li { display: grid; grid-template-columns: 30px minmax(0, 1fr) auto; gap: 0 8px; align-items: center; min-height: 52px; border-top: 1px solid var(--line); padding: 4px 0; } .dr-l .p { font-family: var(--font-num); font-stretch: var(--num-stretch); font-weight: 700; color: var(--ink-2); font-size: var(--fs-callout); } .dr-l small { display: block; color: var(--ink-2); font-size: var(--fs-foot); overflow-wrap: anywhere; } .dr-l button { min-height: 40px; min-width: 76px; } .dr-l li.no { opacity: .72; } .dr-l .warn { color: var(--caution); } .dr-l .t1 .p { color: var(--t1); } .dr-lh { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px var(--sp-3); } .dr-lh .chips { margin: 0; }
  .dr-b { list-style: none; margin: var(--sp-1) 0 0; padding: 0; } .dr-b li { display: grid; grid-template-columns: 26px repeat(3, minmax(0, 1fr)); gap: 4px; align-items: center; padding: 3px 0; border-top: 1px solid var(--line); min-height: 40px; font-variant-numeric: tabular-nums; } .dr-b li > b { color: var(--ink-2); font-size: var(--fs-foot); } .dr-b li.on { background: var(--sel); } .dr-b li.on > b { color: var(--ink); } .dr-b .s { min-height: 34px; padding: 0 4px; border-radius: var(--r-s); border: 1px dashed var(--line-strong); display: grid; place-items: center; font-weight: 700; color: var(--ink-3); } .dr-b .s.f { border-style: solid; background: var(--surface-2); color: var(--ink); } .dr-b .s.cap { background: none; border-color: var(--ink-3); } .dr-b .s.maybe { font-weight: 500; font-style: italic; } .dr-b .s.now { border-color: var(--accent); border-style: solid; color: var(--accent); } .dr-b .s.us { background: var(--accent-fill); color: var(--on-accent); border-color: var(--accent-fill); font-style: normal; } .dr-b button.s { cursor: pointer; font-size: inherit; } .dr-h { display: grid; grid-template-columns: 26px repeat(3, minmax(0, 1fr)); gap: 4px; font-size: var(--fs-cap); color: var(--ink-2); text-align: center; margin-top: var(--sp-1); }
  @container (max-width: 899.9px) { .dr-main { display: contents; } .dr > aside { order: 1; } .dr-left { order: 2; } }
  @container (min-width: 900px) { .dr { grid-template-columns: minmax(0, 1fr) 340px; align-items: start; column-gap: var(--sp-4); } .dr > aside { position: sticky; top: calc(var(--tb-h) + 6px); } }
  @container (min-width: 640.1px) { .pkl-t.ed .pkl-tm .pkl-c { display: none; } }   /* the 1st and 2nd buttons of the row say it */
  @container (max-width: 1080px) { .pkl-t .h3 { display: none; } }
  @container (max-width: 900px) { .pkl-t .h2 { display: none; } }
  /* phone rows: number, team and what matters under it, rating, star, more */
  @container (max-width: 640px) {
    .pkl-card { padding: 0 10px; } .pkl-t thead, .pkl-t td.h1, .pkl-t button.grip, .pkl-b, .pkl-cap { display: none; } .pkl-t, .pkl-t tbody { display: block; }
    .pkl-t tr.pr { display: grid; grid-template-columns: 26px minmax(0, 1fr) auto 40px 28px; column-gap: 6px; align-items: center; border-bottom: 1px solid var(--line); min-height: 58px; } .pkl-t tr.pr.open { border-bottom-color: transparent; } .pkl-t tr.pr td { border: 0; padding: 4px 0; } .pkl-t tr.pkl-g, .pkl-t tr.px, .pkl-t tr.px td, .pkl-t tr.pkl-g th { display: block; }
    .pkl-t .c-n { width: auto; padding-left: 8px !important; align-self: stretch; display: flex; align-items: center; } .pkl-t .c-t { width: auto; max-width: none; min-width: 0; grid-column: 2; padding-bottom: 0 !important; } .pkl-t .c-s { display: block; grid-column: 2; grid-row: 2; white-space: normal; padding-top: 0 !important; font-size: var(--fs-foot); color: var(--ink-2); line-height: 1.35; } .c-s .nb { white-space: nowrap; } .c-s .warn { color: var(--caution); } .c-s b { color: var(--ink); } .pkl-t .c-n, .pkl-t .c-r, .pkl-t .c-m, .pkl-t .c-x { grid-row: 1 / 3; } .pkl-t .c-r { grid-column: 3; text-align: right; } .pkl-t .c-r small { display: block; margin: 0; line-height: 1; } .pkl-t .c-m { grid-column: 4; } .pkl-t .c-m .tier, .pkl-t .c-m .tk { display: none; } .pkl-t .c-x { display: block; grid-column: 5; }
    .pkl-ib { width: 40px; height: 44px; } .c-x .pkl-ib { width: 28px; } .px-in { padding-left: 0; } .px-a > button, .px-a > a, .px-a form button, .px-a form input { min-height: 44px; }
    .pkl-in > .pkl-top .actrow { display: none; } .pkl-seg { flex: 1 1 100%; } .pkl-seg button { min-height: 40px; } .pkl-top .pl-st { min-height: 0; }
    .dr-3 { grid-template-columns: minmax(0, 1fr); gap: 0; margin-top: 4px; } .dr-c { grid-template-columns: auto minmax(0, 1fr) auto; column-gap: 10px; align-items: center; border: 0; border-left: 5px solid var(--t2); border-bottom: 1px solid var(--line); border-radius: 0; padding: 6px 0 8px 10px; } .dr-c .n { font-size: 24px; } .dr-c .nk { grid-column: 2; align-self: end; } .dr-c .rt { grid-column: 1; } .dr-c ul { grid-column: 1 / 3; margin: 0; } .dr-c.first { border-left-color: var(--t1); } .dr-c button { grid-column: 3; grid-row: 1 / 4; min-height: 48px; margin: 0; } .dr-c .rt { grid-column: 1 / 3; }
  }
  @media (pointer: coarse) { .pkl-tm > a { position: relative; } .pkl-tm > a::after { content: ""; position: absolute; inset: -9px -6px; } .pkl-out li button, .c-m .pkl-ib { min-height: 44px; } .pkl-seg button { min-height: 44px; } .dr-l button, .dr-c button, .dr-b .s { min-height: 44px; } .pkl-say button { min-height: 40px; } }
  @media (max-width: 760px) { .dr-now { top: calc(var(--tb-h) + 2px); } }
  /* compare */
  .cx { display: grid; gap: var(--sp-3); } .cx > * { min-width: 0; }
  .cx-add { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center; } .cx-add input { flex: 1 1 210px; max-width: 340px; min-width: 0; min-height: 40px; font-size: 16px; } .cx-add button { min-height: 40px; }
  .cx-say { margin: 0; font-size: var(--fs-callout); line-height: 1.5; } .cx-say .muted { font-size: var(--fs-foot); } .cx-w { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; font-size: var(--fs-foot); line-height: 1.45; } .cx-w li { padding-left: 10px; border-left: 4px solid var(--caution); }
  .cx-t { width: 100%; table-layout: fixed; white-space: normal; border-collapse: collapse; font-variant-numeric: tabular-nums; } .cx-t col.l { width: 21%; }
  .cx-t th, .cx-t td { white-space: normal; padding: 7px 8px; border-bottom: 1px solid var(--line); vertical-align: top; text-align: left; overflow-wrap: anywhere; } .cx-t .term { white-space: normal; } .cx-t thead a { overflow-wrap: normal; } .cx-t tbody th { font-weight: 500; color: var(--ink-2); font-size: var(--fs-foot); } .cx-t tbody th { position: static; cursor: default; } .cx-t thead th { position: sticky; top: var(--tb-h); z-index: 3; cursor: default; border-bottom: 2px solid var(--line-strong); vertical-align: bottom; background: var(--surface); } .cx-t thead a { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 26px; font-weight: 700; line-height: 1.1; } .cx-t thead small { display: block; font-weight: 400; color: var(--ink-2); } .cx-t thead .pkl-ib { width: 28px; height: 28px; float: right; }
  .cx-t .big { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: var(--fs-t2); font-weight: 700; line-height: 1.15; } .cx-t td small { color: var(--ink-2); } .cx-t td.best { background: color-mix(in srgb, var(--good) 14%, transparent); box-shadow: inset 3px 0 var(--good); } .cx-t .tie { display: block; font-size: var(--fs-cap); color: var(--ink-3); } .cx-t tr.gr th { padding-top: 16px; font-weight: 700; color: var(--ink); font-size: var(--fs-foot); border-bottom-color: var(--line-strong); }
  .pkl-t .sc-v small { display: block; margin: 0; font-style: normal; line-height: 1.1; } .cx-t .sc-v { white-space: normal; } .cx-t .sc-v small { display: inline; margin-left: 4px; } .cx-t .warn { color: var(--caution); }
  .cx-ch { display: grid; grid-template-columns: repeat(var(--n, 2), minmax(0, 1fr)); gap: var(--sp-3); } .cx-ch figure { margin: 0; min-width: 0; } .cx-ch figcaption { font-weight: 700; font-variant-numeric: tabular-nums; margin-bottom: 4px; }
  @container (max-width: 640px) { .cx-t col.l { width: 25%; } .cx-t th, .cx-t td { padding: 7px 5px; font-size: var(--fs-foot); } .cx-t thead a { font-size: 21px; } .cx-t thead small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .cx-t.four thead small, .cx-t .tie.q { display: none; } .cx-t.four thead .pkl-ib { float: none; display: flex; margin: 0; height: 32px; justify-content: flex-start; } .cx-t .big { font-size: 20px; } .cx-ch { grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr)); } .cx-add input { flex: 1 1 60%; max-width: none; } .cx-t .pk-btns { flex-wrap: wrap; } .cx-t .hlp { display: none; } .cx-add .pkl-xl { display: none; } }
  @media (pointer: coarse) { .cx-t thead a { position: relative; } .cx-t thead a::after { content: ""; position: absolute; inset: -10px -2px; } .cx-t thead .pkl-ib { width: 40px; height: 44px; margin: -8px -8px 0 0; } .cx-add :is(input, button) { min-height: 44px; } }
  /* paper: the list is printed from its own sheet (stars, tiers and do-not-pick in words) */
  .ps { display: none; } #cs-print .ps { display: block; } .ps .ps-h { font-size: 20px; margin: 0; } .ps p { margin: 2px 0 6px; font-size: 12px; } .ps table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; } .ps th { text-align: left; font-size: 11px; border-bottom: 1.5px solid #000; padding: 2px 6px 2px 0; } .ps td { padding: 3px 6px 3px 0; border-bottom: 1px solid #ccc; vertical-align: top; } .ps .g td { font-weight: 700; padding-top: 8px; border-bottom-color: #000; } .ps .no b { font-size: 15px; } .ps h2 { font-size: 14px; margin: 10px 0 2px; }
  @media print { body:not(.printing) .pkl-in { display: none; } body:not(.printing) .pkl > .ps { display: block; } .cx-add, .cx .pk-btns, .cx-t thead .pkl-ib { display: none !important; } }`;
  const css = () => { if (!document.getElementById("pkl-css")) { const s = document.createElement("style"); s.id = "pkl-css"; s.textContent = CSS; document.head.appendChild(s); } };

  // ================================================================== the picklist page
  // what the list can be sorted by; get(r) -> number | null, dir -1 = lower is better. "say" is the line under the chips
  const SORTS = {
    manual: { name: "Our order" },
    blend: { name: "Our rating", get: r => RT(r).blend, say: "By our rating." },
    auto: { name: "Best in auto", get: r => RT(r).auto, show: v => `${n0(v)} in auto`, say: "By the points a match we expect in auto." },
    def: { name: "Best defenders", get: r => denied(r) && denied(r).v, show: v => `${ok(v) ? v.toFixed(1) : "–"} denied`, say: "By the points a match they kept others from scoring. An assumption: single matches vary a lot, so watch the clips on the Defense page." },
    stops: { name: "Fewest stops", get: r => { const s = stopFact(r); return s && s.n >= 3 ? s.kIdle / s.n - s.n / 1000 : null; }, dir: -1, say: "By how rarely they stood still for 15 seconds or more in the matches we tracked." },
    gap: { name: "Better than their rank", get: r => r.gap, show: v => ok(v) ? `${v > 0 ? "+" : ""}${v} places` : "–", say: "Ranked lower than our rating says: robots other alliances may overlook." },
    custom: { name: "My mix", show: v => ok(v) ? v.toFixed(2) : "–", say: "Your own mix. Our rating alone predicts results best; this is for a robot with a special job." },
    epa: { name: "EPA", get: r => RT(r).epa, show: n0, say: "By EPA: from official scores only." },
    opr: { name: "OPR", get: r => r.t.opr, show: n0, say: "By OPR: from official scores only, and noisy with few matches." },
    rank: { name: "Rank", get: r => r.t.rank, dir: -1, say: "By the official ranking." },
    made: { name: "FUEL made", get: r => qv(VID(r, "made_pm")), say: "By FUEL made a match, counted from video." },
    acc: { name: "Accuracy", get: r => qv(VID(r, "acc")), say: "By accuracy, from video." },
    cov: { name: "Video", get: r => cov(r).n || 0, say: "By how many matches we tracked on video." },
  };
  const CHIPS = ["manual", "blend", "auto", "def", "stops", "gap", "custom", "epa", "opr"];
  const MIX = [["blend", "Our rating", r => RT(r).blend, 1], ["made", "FUEL made", r => qv(VID(r, "made_pm")), 1], ["acc", "Accuracy", r => qv(VID(r, "acc")), 1], ["automade", "FUEL in auto", r => qv(VID(r, "auto_made")), 1],
    ["cycle", "Fast cycles", r => qv(VID(r, "cycle_s")), -1], ["climb", "Climb", r => r.s && r.s.climb && r.s.climb.rate, 1], ["defs", "Points denied", r => denied(r) && denied(r).v, 1]];
  const TIER = { 1: ["1st pick", "First picks"], 2: ["2nd pick", "Second picks"] };

  async function picklistPane(el, d, ev, ts) {
    css(); el.classList.add("pkl");
    el.innerHTML = `<div class="loading">Loading the picklist…</div>`;
    const here = CS.here(), us = d.team || await CS.ourTeam(ev);
    let { sd, rows } = await scoutRows(d, ev, ts), st = await plLoad(ev);          // st = the list as drawn; changes go through plEdit and come back with "cs:picklist"
    if (!here() || !el.isConnected) return;
    const edit = plCanEdit(), MK = "cyberscout:plmode:" + ev, WK = "cyberscout:plweights:" + ev, VK = "cs:plview:" + ev;
    let by, flip = false, only = false, openK = null, chosen = false, dragging = false, fresh = 0, mix = lsGet(WK, null), derr = "", lens = "", climbOn, zs, maxB, R, rated = true;
    const ordered = () => st.order.length > 0 || Object.keys(st.tiers).length > 0;          // a 1st or 2nd mark is the start of our order
    by = ordered() ? "manual" : lsGet(MK, "blend"); if (!SORTS[by] || (by === "manual" && !ordered())) by = "blend";
    /** everything worked out from the event's data: again when new results arrive */
    function digest() {
      climbOn = !!(sd && sd.event_stats && sd.event_stats.climb_matters); rated = rows.some(r => ok(RT(r).blend));
      if (!rated) rows = [...rows].sort((a, b) => teamNoOrder(tn(a.k), tn(b.k)));       // before the match schedule nobody has a rating: by team number
      R = Object.fromEntries(rows.map(r => [r.k, r]));
      [...rows].filter(r => ok(RT(r).blend)).sort((a, b) => RT(b).blend - RT(a).blend).forEach((r, i) => { r.place = i + 1; r.gap = r.t.rank ? r.t.rank - r.place : null; });
      maxB = Math.max(1, ...rows.map(r => (RT(r).blend || 0) + (RT(r).sd || 0))); zs = {};
      for (const [k, , g, sg] of MIX) { const v = rows.map(g).filter(ok), m = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length), s = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1)) || 1; zs[k] = r => { const x = g(r); return ok(x) ? sg * (x - m) / s : 0; }; }      // missing = the event's average
    }
    digest();
    const wts = () => plWeights(mix || st.weights), W = k => k === "climb" && !climbOn ? 0 : wts()[k];
    SORTS.custom.get = r => { let s = 0, w = 0; for (const [k] of MIX) { const x = W(k); s += x * zs[k](r); w += x; } return w ? s / w : 0; };
    const ranked = () => rows.filter(r => r.t.rank).sort((a, b) => a.t.rank - b.t.rank).map(r => r.k);
    const board = () => CS.draftBoard(st.taken, ranked(), { us });
    /** who can't be picked any more, and where it is. Nobody is gone before the first pick is marked */
    function gone() {
      const m = new Map(); if (!st.taken.length) return m; if (ts) { st.taken.forEach(k => m.set(k, "taken")); return m; }
      const l = realAlliances(), b = l ? { alliances: l, extra: [] } : board(); for (const a of b.alliances) { if (a.captain) m.set(a.captain, `captain of alliance ${a.n}`); a.picks.forEach(k => m.set(k, `picked by alliance ${a.n}`)); }
      b.extra.forEach(k => m.set(k, "backup")); return m;
    }

    // ---- playoffs already on the schedule: the real alliances (a captain is the best-ranked team of its alliance)
    const quals = (d.matches || []).filter(m => m.level === "qm"), over = !ts && quals.length > 0 && quals.every(m => m.winner || (m.red && m.red.score != null && m.red.score >= 0));
    const realAlliances = () => ts ? null : CS.playoffAlliances(d.matches, Object.fromEntries(rows.map(r => [r.k, r.t.rank || 0])));
    const pv = lsGet(VK, null);
    let view = ts ? "list" : pv && Date.now() - pv.at < 432e5 ? pv.v : over && !realAlliances() ? "draft" : "list";

    // ---- the list, in groups. Our order (as CS.pickOrder gives it to the other pages, but a replay has the ratings of its time):
    // first picks, second picks, the rest of our order, then whoever nobody placed yet, by our rating
    const val = r => { const v = SORTS[by].get ? SORTS[by].get(r) : null; return ok(v) ? v : null; };
    function arrange(m = by) {
      const off = gone(), no = new Set(st.dnp), ix = new Map(st.order.map((k, i) => [k, i])), rate = r => RT(r).blend ?? -1e9;
      let l = rows.filter(r => !no.has(r.k) && !off.has(r.k) && (!only || st.stars.includes(r.k)));
      if (m !== "manual") {
        const s = SORTS[m], g = s.get, dir = (s.dir || 1) * (flip && m === by ? -1 : 1);
        return [{ rows: l.sort((a, b) => { const x = g(a), y = g(b); return !ok(x) && !ok(y) ? rate(b) - rate(a) : !ok(x) ? 1 : !ok(y) ? -1 : (y - x) * dir || rate(b) - rate(a); }) }];
      }
      if (ordered()) l = l.filter(r => r.k !== us);                    // we don't pick ourselves
      l.sort((a, b) => (ix.get(a.k) ?? 1e6) - (ix.get(b.k) ?? 1e6) || rate(b) - rate(a));
      const tier = r => st.tiers[r.k] || 0, any = l.some(tier), t0 = l.filter(r => !tier(r)), placed = t0.filter(r => st.order.includes(r.k)), rest = t0.filter(r => !st.order.includes(r.k));
      return [any && { t: 1, title: TIER[1][1], rows: l.filter(r => tier(r) === 1) }, any && { t: 2, title: TIER[2][1], rows: l.filter(r => tier(r) === 2) },
        { t: 0, title: any && placed.length ? "Also on our list" : "", rows: placed }, { t: 0, rest: true, title: st.order.length || any ? `Not placed yet, by ${rated ? "our rating" : "team number"}` : "", rows: rest }].filter(g => g && g.rows.length);
    }
    const NOT_RATED = "No ratings yet: they show up with the match schedule. Until then this is by team number.";
    /** does a row of group g have a place? Not in a list by team number, only where somebody placed the team */
    const placed = g => rated || (by === "manual" && !g.rest);
    const flat = m => arrange(m).flatMap(g => g.rows).filter(r => r.k !== us).map(r => r.k);
    const set = (k, t, on) => plEdit(ev, [{ k, t, on }]);
    // put team k just before (after = false) or after team t. Between first and second picks a robot takes the group it lands in.
    // The first move starts "Our order" from what's on screen
    function move(k, t, after) {
      const tier = st.tiers[t] || 0, ops = by === "manual" && (st.tiers[k] || 0) !== tier ? [{ k: "tier", t: k, on: tier }] : [];
      if (st.order.includes(k) && st.order.includes(t)) ops.push({ k: "move", t: k, to: t, after });
      else { const l = flat().filter(x => x !== k); l.splice(l.indexOf(t) + (after ? 1 : 0), 0, k); ops.push({ k: "order", v: [...l, ...st.order.filter(x => !l.includes(x) && x !== k)], was: st.order }); }
      by = "manual"; flip = false; plEdit(ev, ops);
    }
    function step(k, up) { const l = flat(), i = l.indexOf(k), t = l[i + (up ? -1 : 1)]; if (t) move(k, t, (st.tiers[k] || 0) === (st.tiers[t] || 0) ? !up : up); }
    function place(k, n) { const l = flat("manual").filter(x => x !== k), i = Math.max(0, Math.min(l.length, Math.round(n) - 1)); if (!l.length) return; if (by !== "manual" && ordered()) { by = "manual"; flip = false; } if (i < l.length) move(k, l[i], false); else move(k, l[l.length - 1], true); }

    // ---- save state: one line beside the views, and a banner when something needs a decision
    const stHtml = () => {
      const s = plSt[ev] || { k: "saved" }, m = plMeta[ev] || {};
      if (!plShared()) return `<span class="pl-st">Kept in this browser only</span>`;
      if (s.k === "saving") return `<span class="pl-st">Saving…</span>`;
      if (s.k === "queued") return `<span class="pl-st warn" title="Kept on this device. It's sent when the connection to the server is back.">Waiting to send</span>`;
      if (s.k === "error" || s.k === "conflict") return `<span class="pl-st bad">Not saved</span>`;
      if (s.k === "loaderr") return `<span class="pl-st bad">Not loaded</span>`;
      if (m.version == null) return edit ? "" : `<span class="pl-st">No team list yet</span>`;
      const f = fresh && fresh === m.at;
      return `<span class="pl-st${f ? " good" : ""}">${f ? "Updated" : "Saved"} · ${H(plWho(m.by))} · ${H(plAgo(m.at))}</span>`;
    };
    const alertHtml = () => {
      const s = plSt[ev] || {}, btn = (a, t, main) => `<button type="button"${main ? ' class="primary"' : ""} data-do="${a}">${t}</button>`;
      if (s.k === "loaderr") return `<div class="pl-alert" role="alert"><p><b>Couldn't load the team's picklist:</b> ${H(plStop(s.why))} This is this device's last copy; nothing can be changed until it loads.</p><div class="acts">${btn("reload", "Try again", 1)}</div></div>`;
      if (s.k === "error") return `<div class="pl-alert" role="alert"><p><b>Your change isn't saved.</b> ${H(plStop(s.why))} It's kept on this device only, so the team doesn't see it yet.</p><div class="acts">${btn("retry", "Try again", 1)}${btn("discard", "Discard my change")}</div></div>`;
      if (s.k === "conflict") {
        const c = s.cur || {}, x = plDiff(st, c.data), what = x.weights ? (x.order ? "order and mix" : "mix") : "order";
        return `<div class="pl-alert" role="alert"><p><b>${H(plWho(c.by))} changed the ${what} ${H(plAgo(c.at))}${plMe(c.by) ? " on another device or tab" : ""}, and so did you.</b> Pick which one the team keeps. Stars, do-not-picks and taken marks from both stay.</p>
          <div class="acts">${btn("theirs", `Keep ${plMe(c.by) ? "that one" : "theirs"}`)}${btn("mine", "Use mine (theirs stays in History)", 1)}</div></div>`;
      }
      return !plShared() || edit ? "" : `<p class="pl-ro">${PL_RO()}${plLocked() ? "" : " You see their stars, do-not-picks and order."}</p>`;
    };
    function paintSt() {
      const a = el.querySelector("#plst"), b = el.querySelector("#plalert"); if (!a || !b) return;
      a.innerHTML = stHtml(); const h = alertHtml(); if (b.__h !== h) { b.innerHTML = h; b.__h = h; }
    }
    // every change comes back here: made on this page, by another strategist, or waiting in the offline outbox (picks.js looks
    // every 20 s). Nothing moves under a row that's being dragged or something being typed.
    let late = false;
    const typing = () => { const a = document.activeElement; return !!a && el.contains(a) && a.matches("input:not([type=range]), textarea") && !!a.value; };
    const busy = () => dragging || typing();
    plHold[ev] = busy;
    function onPl(e) {
      if (!el.isConnected || (e.detail && e.detail.ev !== ev)) return;
      const s = plSt[ev] || {}, now = plNorm(plData[ev]), changed = !plSame(st, now) || !plEq(st.taken, now.taken) || !plEq(st.weights, now.weights);
      if (s.fresh) fresh = (plMeta[ev] || {}).at;
      if (s.k === "saved" && hist.items) { hist.items = null; if (hist.open && !changed) loadHist(); }
      if (!changed && e.type !== "cs:notes") return paintSt();
      st = now;
      if (ordered() && !chosen && by !== "manual") by = "manual";                  // the team's order arrived while this page was open
      if (!busy()) render(); else { late = true; paintSt(); }
    }
    // done typing: show what came meanwhile (after a moment: the tap that left the field has to land on its button first)
    for (const [x, ms] of [["input", 0], ["focusout", 600]]) el.addEventListener(x, () => { if (late) setTimeout(() => { if (late && el.isConnected && !busy()) render(); }, ms); });
    for (const x of ["cs:picklist", "cs:notes"]) { document.addEventListener(x, onPl); cleanup.push(() => document.removeEventListener(x, onPl)); }
    cleanup.push(() => { delete plHold[ev]; });

    // ---- History: who changed what, newest first; strategists can bring any version back (saved as a new one)
    const hist = { open: false, items: null, more: false, busy: false, err: "", n: 8 };
    async function loadHist() {
      hist.busy = true; hist.err = ""; paintHist();
      try {
        const vs = await CS.app("GET", `${plPath(ev)}/versions?limit=${hist.n + 1}`) || [];
        const full = await Promise.all(vs.map(v => CS.app("GET", `${plPath(ev)}/versions/${v.version}`).then(x => x.data, () => null)));
        hist.items = vs.map((v, i) => ({ ...v, data: full[i] })); hist.more = vs.length > hist.n;
      } catch (e) { hist.err = e.status === 404 ? "No saved versions yet." : CS.writeErr ? CS.writeErr(e) : e.message; hist.items = []; }
      hist.busy = false; paintHist();
    }
    function paintHist() {
      const b = el.querySelector("#plhistb"); if (!b) return;
      if (hist.busy && !hist.items) { b.innerHTML = `<p class="small muted">Loading…</p>`; return; }
      if (hist.err || !hist.items || !hist.items.length) { b.innerHTML = `<p class="small muted">${H(hist.err || "No saved versions yet.")}</p>`; return; }
      b.innerHTML = `<ol class="pl-hl">${hist.items.slice(0, hist.n).map((v, i) => { const prev = hist.items[i + 1], what = v.note ? [v.note.replace(/^restored v/, "restored version ")] : !v.data || (prev && !prev.data) ? [] : plChanges(prev ? prev.data : null, v.data);
        return `<li><div class="pl-hv"><b>v${v.version}</b> ${H(plWho(v.updated_by))} · <span title="${H(new Date(v.updated_at * 1000).toLocaleString())}">${H(plAgo(v.updated_at))}</span>${v.current ? ' <span class="pill done">current</span>' : ""}</div>
          <div class="small muted">${H(what.join(" · "))}</div>${edit && plShared() && !v.current ? `<button type="button" class="small" data-do="restore" data-v="${v.version}">Restore</button>` : ""}</li>`; }).join("")}</ol>
        ${hist.more ? `<button type="button" class="small" data-do="older">Show older</button>` : ""}`;
    }
    async function restore(v, btn) {
      const it = (hist.items || []).find(x => x.version === v) || {};
      if (!await CS.ask({ title: `Bring back version ${v}?`, html: `<p style="margin-top:0">${H(plWho(it.updated_by))}, ${H(plAgo(it.updated_at))}. It's saved as a new version, so the current list stays in History.${plDraft(ev) ? " Your unsaved change is dropped." : ""}</p>`, ok: "Restore" })) return;
      btn.disabled = true;
      try { const r = await CS.app("POST", `${plPath(ev)}/versions/${v}/restore`); fresh = 0; plAdopt(ev, r); }
      catch (e) { hist.err = `Not restored: ${CS.writeErr ? CS.writeErr(e) : e.message}`; paintHist(); hist.err = ""; }
    }

    // ---- one row
    const reasons = () => (CS.picksNow(ev) || { reasons: {} }).reasons;
    const chip = (t, cls = "", tip = "") => `<span class="pkl-c ${cls}"${tip ? tipA(tip) : ""}>${H(t)}</span>`;
    const bar = r => { const x = RT(r), X = v => (Math.max(0, Math.min(1, v / maxB)) * 100).toFixed(1); return ok(x.blend) ? `<span class="pkl-b" aria-hidden="true"><i style="width:${X(x.blend)}%"></i><i style="left:${X(x.blend)}%;width:${(X(x.blend + (x.sd || 0)) - X(x.blend)).toFixed(1)}%"></i></span><b>${n0(x.blend)}</b><small>±${n0(x.sd)}</small>` : "–"; };
    function flags(r) {
      const t = trendOf(r), out = [], x = disagree(r);
      if (r.gap >= 8 && r.place <= rows.length * .6) out.push(chip("better than its rank", "good", `Our rating puts it ${ord(r.place)}, the official ranking ${ord(r.t.rank)}. Rank also depends on who it played with.`));
      if (t) out.push(chip(t.diff > 0 ? "▲ Getting better" : "▼ Getting worse", t.diff > 0 ? "good" : "warn", trendTip(t)));
      if (x) out.push(chip(`EPA says ${n0(RT(r).epa)}`, "", `Our rating says ${n0(RT(r).blend)}, EPA (official scores only) says ${n0(RT(r).epa)}. Watch a match before you decide.`));
      return out.join("") + dataFlags(r.s).map(f => chip(f.short, "warn", f.text)).join("");
    }
    function noteLink(r) { const l = notesOf(ev, r.k, +ts || 0); return l.length ? `<a class="pkl-note" href="#/${ev}/notes/${tn(r.k)}">“${H(clip(l[0].text, 70))}”${l.length > 1 ? ` +${l.length - 1}` : ""}</a>` : ""; }
    const stopCell = r => { const s = stopFact(r); return !s ? "–" : `<span${s.kIdle ? ' class="warn"' : ""}${tipA(s.text)}>${s.k}<small> of ${s.n}</small></span>`; };
    const defCell = r => { const x = denied(r), m = VID(r, "def_matches"); return x ? `<span class="${x.sig ? "" : "sc-v grey"}"${tipA(`About ${x.v.toFixed(1)} points a match denied while defending, from ${x.tested} episodes. ${x.sig ? "Some of them are clear on their own; the size is still an assumption." : "An assumption, not measured."}`)}>${x.v.toFixed(1)}</span>` : `<span class="muted"${tipA(m ? `Defended in ${plural(m, "match", "matches")}: too few episodes to say how well.` : "Not seen defending in the tracked matches.")}>${m ? "too few" : "–"}</span>`; };
    const COLS = [["rank", "Rank", r => r.t.rank ?? "–", "h1"], ["auto", "Auto", r => n0(RT(r).auto), "h1"], ["made", "Made", r => sv(VID(r, "made_pm"), "0"), "h1 h2"], ["acc", "Acc.", r => sv(VID(r, "acc"), "p"), "h1 h3"],
      ["def", "Denied", defCell, "h1 h2"], ["stops", "Stopped", stopCell, "h1"], ["cov", "Video", r => covPill(r.s && r.s.coverage, { short: true }), "h1 h2"]];
    const showCol = () => SORTS[by].show && !COLS.some(c => c[0] === by);
    function rowHtml(r, i, g, caps) {
      const k = r.k, n = tn(k), star = st.stars.includes(k), t = st.tiers[k] || 0, me = k === us, isOpen = openK === k, w = warnOf(r), notes = notesOf(ev, k, +ts || 0).length, c = cov(r);
      const grip = edit && !me && !ts && (by === "manual" || !ordered()) && !only, tier2 = [1, 2].map(v => `<button type="button" class="pkl-ib tier${v === 2 ? " two" : ""}${t === v ? " on" : ""}" data-do="tier" data-k="${k}" data-v="${v}" aria-pressed="${t === v}" title="${TIER[v][0]}" aria-label="${n}: ${TIER[v][0]}">${v === 1 ? "1st" : "2nd"}</button>`).join("");
      const sub = [SORTS[by].show && !["manual", "blend"].includes(by) ? `<b>${H(SORTS[by].show(val(r)))}</b>` : "", r.t.rank ? `rank ${r.t.rank}` : "", caps[k] ? `captain ${caps[k]}` : "", c.n ? `video ${c.n}${c.of ? "/" + c.of : ""}` : "no video", w || by === "stops" ? (s => s ? `<span class="${s.kIdle ? "warn" : ""}">stopped ${s.k} of ${s.n}</span>` : "")(stopFact(r)) : "", trendOf(r) ? (trendOf(r).diff > 0 ? "getting better" : "getting worse") : "", ...dataFlags(r.s).slice(-1).map(f => `<span class="warn">${H(f.short)}</span>`), notes ? plural(notes, "note") : ""].filter(Boolean).map(x => `<span class="nb">${x}</span>`).join(" · ");
      return `<tr class="pr${t ? " t" + t : ""}${me ? " us" : ""}${isOpen ? " open" : ""}" data-k="${k}"><td class="c-n">${grip ? `<button type="button" class="grip" data-g="${k}" title="Drag to move" aria-label="Move ${n}: drag, or arrow keys">${CS.icon("grip")}</button>` : ""}${me ? "us" : i || ""}</td>
        <td class="c-t"><div class="pkl-tm"><a href="#/${ev}/t/${k}">${n}</a><span class="nk">${H(r.t.nickname || "")}</span>${t && by !== "manual" ? chip(TIER[t][0], "t" + t) : ""}</div>${caps[k] ? `<small class="pkl-cap"${tipA(`Captain of alliance ${caps[k]} if selection started now.`)}>captain ${caps[k]}</small>` : ""}</td>
        <td class="c-r">${bar(r)}</td>${showCol() ? `<td class="nr h1"><b>${H(SORTS[by].show(val(r)))}</b></td>` : ""}${COLS.map(x => `<td class="nr ${x[3]}">${x[2](r)}</td>`).join("")}
        <td class="c-f h1"><div class="pkl-fl">${flags(r)}</div>${noteLink(r)}</td>
        <td class="c-m">${me ? "" : edit && !ts ? `${tier2}<button type="button" class="pkl-ib star${star ? " on" : ""}" data-do="star" data-k="${k}" aria-pressed="${star}" title="${star ? "Starred" : "Star"}" aria-label="Star ${n}">${CS.icon(star ? "starOn" : "star")}</button><button type="button" class="pkl-ib tk" data-do="open" data-k="${k}" aria-expanded="${isOpen}" aria-label="More about ${n}" title="More">${CS.icon("chevR")}</button>`
          : `${star ? `<span class="pl-mk on" title="Starred">${CS.icon("starOn")}<span class="vh">Starred</span></span>` : ""}<button type="button" class="pkl-ib tk" data-do="open" data-k="${k}" aria-expanded="${isOpen}" aria-label="More about ${n}">${CS.icon("chevR")}</button>`}</td>
        <td class="c-x"><button type="button" class="pkl-ib" data-do="open" data-k="${k}" aria-expanded="${isOpen}" aria-label="More about ${n}">${CS.icon("chevR")}</button></td><td class="c-s">${sub}</td></tr>${isOpen ? more(r, g) : ""}`;
    }
    /** the opened row: the facts in words, and everything you can do with the team */
    function more(r, g) {
      const k = r.k, n = tn(k), t = st.tiers[k] || 0, x = RT(r), s = stopFact(r), q = denied(r), v = (r.s && r.s.video) || {}, l = notesOf(ev, k, +ts || 0), tr = trendOf(r), dis = disagree(r), list = flat("manual"), at = list.indexOf(k);
      const on = (m, t) => m && ok(m.v) && m.n ? `${t} <span class="muted">(${plural(m.n, "match", "matches")})</span>` : "", vid = [on(v.made_pm, `makes ${nv(v.made_pm, "0")} FUEL a match`), on(v.acc, `accuracy ${nv(v.acc, "p")}`), on(v.cycle_s, `a volley every ${nv(v.cycle_s, "1", " s")}`)].filter(Boolean);
      const facts = [ok(x.auto) ? `About <b>${n0(x.auto)}</b> points in auto and <b>${n0(x.teleop)}</b> in teleop. Rank ${r.t.rank ?? "–"}${x.record ? `, ${H(x.record)}` : ""}. EPA ${n0(x.epa)}, OPR ${n0(r.t.opr)}.` : "",
        vid.length ? `On video: ${vid.join(", ")}.` : "No checked video: only official results.", ...dataFlags(r.s).map(f => `<span class="warn">${H(f.text)}</span>`),
        s ? `<span class="${s.kIdle ? "warn" : ""}">${H(s.text)}.</span>` : "",
        q ? `Defends: about ${q.v.toFixed(1)} points a match denied, from ${q.tested} episodes <i>(${q.sig ? "some clear, size assumed" : "assumption"})</i>.` : v.def_matches ? `Defended in ${plural(v.def_matches, "tracked match", "tracked matches")}: too few episodes to say how well.` : "",
        climbOn && r.s && r.s.climb ? `Climbs in ${Math.round((r.s.climb.rate || 0) * 100)}% of matches.` : "", tr ? H(trendTip(tr)) : "", dis ? `Our rating (${n0(x.blend)}) and EPA (${n0(x.epa)}) disagree: watch a match before you decide.` : "",
        ...l.slice(0, 2).map(z => `“${H(clip(z.text, 200))}” <span class="muted">${H((z.author && z.author.display_name) || "a scout")}, ${H(plAgo(z.created_at))}</span>`)].filter(Boolean);
      const b = (a, label, on, extra = "") => `<button type="button" class="${on ? "on" : ""}" data-do="${a}" data-k="${k}" ${on == null ? "" : `aria-pressed="${!!on}"`} ${extra}>${label}</button>`;
      const acts = !edit || ts || k === us ? "" : `${b("tier", "1st pick", t === 1, 'data-v="1"')}${b("tier", "2nd pick", t === 2, 'data-v="2"')}${b("taken", "Taken", null)}${b("dnp", `${CS.icon("ban")}Do not pick`, null)}
        ${by === "manual" || !ordered() ? `${b("up", `${CS.icon("up")}Up`, null, at === 0 && by === "manual" ? "disabled" : "")}${b("down", `${CS.icon("down")}Down`, null, at === list.length - 1 && by === "manual" ? "disabled" : "")}` : ""}<form data-place="${k}"><label for="plto">Move to place</label><input id="plto" type="number" inputmode="numeric" min="1" max="${list.length}" placeholder="${at + 1 || ""}" autocomplete="off"><button type="submit">Move</button></form>`;
      const cmp = CS.compare.get(ev).includes(k);
      return `<tr class="px" data-k="${k}"><td colspan="20"><div class="px-in"><ul class="px-f">${facts.map(f => `<li>${f}</li>`).join("")}</ul><div class="px-a">${acts}${b("cmp", `${CS.icon("compare")}${cmp ? "Comparing" : "Compare"}`, cmp)}<a class="cmp-btn" href="#/${ev}/t/${k}">Team page</a><a class="cmp-btn" href="#/${ev}/notes/${n}">Notes${l.length ? ` (${l.length})` : ""}</a></div></div></td></tr>`;
    }

    function listHtml() {
      const gs = arrange(), bd = board(), off = gone(), caps = Object.fromEntries(bd.alliances.map(a => [a.captain || a.likely, a.n])), why = reasons(); let i = 0;
      const th = (k, label, cls = "") => `<th class="${cls}"${by === k ? ` aria-sort="${(SORTS[k].dir === -1) !== flip ? "ascending" : "descending"}"` : ""}><button type="button" data-do="sort" data-k="${k}" title="Sort by ${H(SORTS[k].name.toLowerCase())}">${label}${by === k && k !== "manual" ? ((SORTS[k].dir === -1) !== flip ? " ▲" : " ▼") : ""}</button></th>`;
      const say = by !== "manual" ? `${rated ? H(SORTS[by].say) : NOT_RATED}${ordered() ? ` ${st.order.length ? "Nothing changes for the team." : "The 1st and 2nd marks are the start of our order."} <button type="button" data-do="sort" data-k="manual">Go to our order</button>` : edit && !ts ? " There is no team order yet: mark a 1st or 2nd pick or move a row to start one." : ""}`
        : ordered() ? "" : `There is no team order yet, so this is by our rating.${edit && !ts ? " Move a row to start one." : ""}`;
      const nStar = st.stars.filter(k => R[k] && !off.has(k)).length, out = k => R[k] ? `<a href="#/${ev}/t/${k}">${tn(k)}</a> ${H(R[k].t.nickname || "")}` : `<b>${tn(k)}</b>`;
      const chips = CHIPS.filter(k => k === "manual" ? ordered() : k !== "gap" || rows.some(r => r.gap >= 5)).map(k => `<button type="button" class="chip${by === k ? " on" : ""}" aria-pressed="${by === k}" data-do="sort" data-k="${k}">${H(SORTS[k].name)}</button>`);
      if (nStar || only) chips.splice(2, 0, `<button type="button" class="chip${only ? " on" : ""}" aria-pressed="${only}" data-do="only">${CS.icon("starOn")}Starred <span class="chipn">${nStar}</span></button>`);
      return `<nav class="qchips" aria-label="Sort the list">${chips.join("")}</nav>${say ? `<p class="pkl-say">${say}</p>` : ""}${by === "custom" ? mixHtml() : ""}
        <section class="card pkl-card"><h2 class="vh">Team picklist</h2><table class="pkl-t${edit && !ts ? " ed" : ""}"><thead><tr><th class="c-n">#</th><th>Team</th>${th("blend", "Our rating")}${showCol() ? th(by, H(SORTS[by].name), "nr h1") : ""}${COLS.map(c => th(c[0], c[1], "nr " + c[3])).join("")}<th class="h1">Flags and notes</th><th class="c-m"><span class="vh">Marks</span></th></tr></thead><tbody>
          ${gs.map(g => `${g.title ? `<tr class="pkl-g${g.t ? " t" + g.t : ""}"><th colspan="20"><i></i>${g.title}<small>${g.rows.length}</small></th></tr>` : ""}${g.rows.map(r => rowHtml(r, r.k === us || !placed(g) ? 0 : ++i, g, caps)).join("")}`).join("") || `<tr class="pr"><td colspan="20" class="muted">${only ? "No starred team is left." : "No team is left."}</td></tr>`}</tbody></table></section>
        ${only ? "" : `${st.dnp.length ? `<section class="card pkl-out"><h2>${CS.icon("ban")}Do not pick <span class="muted small">${st.dnp.length}</span></h2><ul>${st.dnp.map(k => `<li><span>${out(k)}${off.has(k) ? ` (${off.get(k)})` : ""}${why[k] ? `: ${H(why[k])}` : edit ? ` <button type="button" data-do="why" data-k="${k}">Say why</button>` : ""}</span>${edit && !ts ? `<button type="button" data-do="undnp" data-k="${k}">Take off</button>` : ""}</li>`).join("")}</ul></section>` : ""}
        ${off.size ? `<details class="fold card pkl-out"><summary><b>Gone (${off.size})</b><span class="fold-s">${[...off.keys()].map(tn).join(", ")}</span></summary><ul>${[...off].map(([k, w]) => `<li><span>${out(k)}, ${w}</span>${edit && !ts && st.taken.includes(k) ? `<button type="button" data-do="untaken" data-k="${k}">Not taken</button>` : ""}</li>`).join("")}</ul>${edit && !ts ? `<div class="actrow"><button type="button" data-do="cleartaken">Clear all taken marks</button></div>` : ""}</details>` : ""}`}`;
    }
    const mixHtml = () => `<section class="card pkl-mix" aria-label="My mix">${MIX.map(([k, l]) => { const off = k === "climb" && !climbOn; return `<label class="${off ? "off" : ""}"${off ? ' title="Climbing hardly scores at this event, so it is off"' : ""}><span>${l}</span><input type="range" min="0" max="5" step="0.5" value="${wts()[k]}" data-w="${k}"${off ? " disabled" : ""}><b>${W(k)}</b></label>`; }).join("")}<div class="actrow"><span class="small muted" id="plwn"></span>${edit && plShared() ? `<button type="button" data-do="mixteam">Use for the team</button>` : ""}<button type="button" data-do="mixback">Back to the team's mix</button></div></section>`;
    function sayMix() { const n = el.querySelector("#plwn"); if (!n) return; const same = !mix || plEq(plWeights(mix), plWeights(st.weights)); n.textContent = same ? "This is the team's mix. Move a slider to try your own." : "Your own mix, on this device only."; el.querySelectorAll('[data-do^="mix"]').forEach(b => { b.hidden = same; }); }

    // ================================================================ alliance selection: what happens is marked as it is announced
    /** up to three short reasons to take this one now, of the robots still left */
    function whyPick(r, left) {
      const place = (g, dir = 1) => { const v = g(r); return ok(v) ? 1 + left.filter(x => ok(g(x)) && (g(x) - v) * dir > 0).length : 99; }, nth = n => n === 1 ? "Best" : n === 2 ? "Second best" : "Third best", good = [], bad = [];
      const i = flat("manual").indexOf(r.k), t = st.tiers[r.k], a = place(x => RT(x).auto), b = place(x => RT(x).blend), c = place(x => (VID(x, "acc") || {}).tier === "fact" ? VID(x, "acc").v : null), q = denied(r), s = stopFact(r), l = notesOf(ev, r.k);
      if (st.order.includes(r.k) || t) good.push([t ? `Marked ${TIER[t][0]}` : "", i === 0 ? "next in our order" : ""].filter(Boolean).join(", ").replace(/^n/, "N"));
      if (b <= 3) good.push(`${nth(b)} rating left`);
      if (a <= 2) good.push(`${nth(a)} auto left (${n0(RT(r).auto)} points)`);
      if (q && q.v >= 2 && q.tested >= 3 && place(x => denied(x) && denied(x).v) <= 2) good.push(`Defends: about ${n0(q.v)} points a match denied (assumption)`);
      if (c <= 2) good.push(`${nth(c)} accuracy left (${Math.round(VID(r, "acc").v * 100)}%)`);
      if (s && !s.k && s.n >= 5) good.push(`Never stopped in ${s.n} tracked matches`);
      if (countTooLow(r.s)) bad.push("The video missed much of its FUEL"); if (warnOf(r)) bad.push(`Stopped in ${s.kIdle} of ${s.n} tracked matches`);
      if (trendOf(r) && trendOf(r).diff < 0) bad.push("Getting worse"); if (!cov(r).n) bad.push("No video");
      if (l[0] && !/^do not pick/i.test(l[0].text)) bad.push(`Note: “${clip(l[0].text, 60)}”`);
      return { good: good.filter(Boolean).slice(0, i === 0 ? 3 : 2), bad: bad.slice(0, 2) };
    }
    function draftHtml() {
      const real = realAlliances(), bd = real ? null : board(), al = real || bd.alliances, inAl = real ? new Set(real.flatMap(a => [a.captain, ...a.picks])) : bd.gone, why = reasons(), can = edit && !real;
      const caps = Object.fromEntries((real ? [] : al).filter(a => a.likely).map(a => [a.likely, a.n])), order = flat("manual"), rank = new Map(order.map((k, i) => [k, i])), all = rows.filter(r => !inAl.has(r.k) && r.k !== us);
      const left = all.filter(r => !st.dnp.includes(r.k)).sort((a, b) => (rank.get(a.k) ?? 1e6) - (rank.get(b.k) ?? 1e6) || (RT(b).blend ?? -1) - (RT(a).blend ?? -1)), no = all.filter(r => st.dnp.includes(r.k)), dv = r => denied(r) ? denied(r).v : -1, shown = lens ? [...left].sort((a, b) => dv(b) - dv(a)) : left, turn = bd && bd.turn, ours = turn && bd.ours === turn.n;
      const usIn = bd && us && (bd.gone.has(us) ? al.find(a => a.captain === us || a.picks.includes(us)) : null), cap = a => a && (a.captain || a.likely);
      const wait = bd && bd.next.length ? bd.next[0] - turn.pick : null, usRank = R[us] && R[us].t.rank;
      const usLine = real ? "" : ours ? (usIn && usIn.captain !== us ? `Tell our captain (${tn(usIn.captain)})${left[0] ? `. Next on our list: ${tn(left[0].k)}` : ""}` : left[0] ? `Next on our list: ${tn(left[0].k)}` : "") : !turn ? "" : bd.next.length ? `${usIn ? "Our alliance picks" : `We'd be captain of alliance ${bd.ours} and pick`} in ${wait}${bd.next.length > 1 ? `, then at pick ${bd.next[1]}` : ""}` : usIn ? "Our alliance is complete" : us ? `We're ranked ${usRank ?? "–"}, not a captain. If someone picks us, mark ${tn(us)} here` : "";
      const now = real ? `<div><b>Selection is over</b><small>These are the alliances of the playoffs. Below: robots that are free as backup.</small></div>`
        : turn ? `<div><b>${ours ? usIn && usIn.captain !== us ? "Our alliance picks now" : "We pick now" : `Alliance ${turn.n} picks`}</b><small>Pick ${turn.pick} of ${bd.of}, ${turn.round === 1 ? "first" : "second"} round · captain ${tn(cap(al[turn.n - 1])) || "–"}</small>${usLine ? `<small>${H(usLine)}</small>` : ""}</div>`
          : `<div><b>All ${bd.of} picks are in</b><small>${bd.ours ? `We are in alliance ${bd.ours}.` : ""} Below: robots that are free as backup.</small></div>`;
      const undo = can && st.taken.length ? `<button type="button" data-do="undo" aria-label="Take back the last one: ${tn(st.taken[st.taken.length - 1])}">Undo ${tn(st.taken[st.taken.length - 1])}</button>` : "";
      const takeB = (k, main) => can ? `<button type="button" class="${main && ours ? "primary" : ""}" data-do="take" data-k="${k}" aria-label="${ours ? "We pick" : "Taken:"} ${tn(k)}">${ours && main ? "We pick it" : "Taken"}</button>` : "";
      const slot = (k, a, cls) => k ? can && cls === "f" ? `<button type="button" class="s f${k === us ? " us" : ""}" data-do="fix" data-k="${k}" title="Wrong team? Tap to change it">${tn(k)}</button>` : `<span class="s f ${cls}${k === us ? " us" : ""}">${tn(k)}</span>` : "";
      const pickNo = (a, j) => j === 0 ? a.n : 2 * al.length + 1 - a.n;
      const boardHtml = `<aside class="card"><h2>Alliances</h2><div class="dr-h"><span></span><span>Captain</span><span>1st pick</span><span>2nd pick</span></div><ol class="dr-b">${al.map(a => `<li class="${turn && turn.n === a.n ? "on" : ""}"><b>A${a.n}</b>${a.captain ? slot(a.captain, a, "cap") : `<span class="s maybe${a.likely === us ? " us" : ""}" title="If nobody picks them first">${a.likely ? tn(a.likely) : "–"}</span>`}${[0, 1].map(j => a.picks[j] ? slot(a.picks[j], a, real ? "" : "f") : `<span class="s${turn && turn.n === a.n && a.picks.length === j ? " now" : ""}">${real ? "–" : turn && turn.n === a.n && a.picks.length === j ? "now" : `<small>${pickNo(a, j)}</small>`}</span>`).join("")}</li>`).join("")}</ol>
        <p class="pkl-say" style="margin-top:8px">${real ? "" : "Captains come from the ranking and move up by themselves when one is picked. Slanted: not decided yet. "}${can && st.taken.length ? "Wrong team? Tap it to change it. " : ""}${bd && bd.extra.length ? `Backup: ${bd.extra.map(tn).join(", ")}.` : ""}</p>
        <div class="actrow"><button type="button" data-do="copyal">${CS.icon("copy")}Copy alliances</button>${can && st.taken.length ? `<button type="button" data-do="cleartaken">Start over</button>` : ""}</div></aside>`;
      const li = (r, i) => { const t = st.tiers[r.k] || 0, w = warnOf(r), x = RT(r), l = notesOf(ev, r.k); return `<li class="${i < 0 ? "no" : ""}${t ? " t" + t : ""}"><span class="p">${i < 0 ? CS.icon("ban") : i + 1}</span><span><span class="pkl-tm"><a href="#/${ev}/t/${r.k}">${tn(r.k)}</a><span class="nk">${H(clip(r.t.nickname, 24))}</span>${st.stars.includes(r.k) ? `<span class="pl-mk on" style="width:auto">${CS.icon("starOn")}<span class="vh">Starred</span></span>` : ""}${t ? chip(TIER[t][0], "t" + t) : ""}</span>
        <small>${i < 0 ? `Do not pick${why[r.k] ? `: ${H(why[r.k])}` : ""}` : `${lens ? `${denied(r) ? `<b>about ${denied(r).v.toFixed(1)} points denied a match</b>` : VID(r, "def_matches") ? "defended, too few episodes to judge" : "not seen defending"} · ` : ""}${ok(x.blend) ? `${n0(x.blend)} ±${n0(x.sd)}` : "no rating"} · rank ${r.t.rank ?? "–"}${caps[r.k] ? `, captain ${caps[r.k]} if nobody picks it` : ""} · ${cov(r).n ? `video ${cov(r).n}${cov(r).of ? "/" + cov(r).of : ""}` : "no video"}${w ? ` · <span class="warn">stopped ${w.k} of ${w.n}</span>` : ""}${l.length ? ` · ${plural(l.length, "note")}` : ""}`}</small></span>${takeB(r.k)}</li>`; };
      return `<div class="dr"><div class="dr-main"><div class="dr-now${ours ? " mine" : ""}" role="status">${now}${undo}</div>
        ${can && turn ? `<form class="dr-add" data-take><label class="vh" for="drq">Team that was picked</label><input id="drq" class="csin" ${KEYS()} autocomplete="off" enterkeyhint="done" placeholder="Team number they picked"><button type="submit" class="primary">Taken</button></form><p class="dr-err" role="alert">${H(derr)}</p>` : ""}
        ${real ? "" : `<section class="card"><h2>${ours ? "Who we should take" : "Best left for us"}<small>${ordered() ? "in our order" : "by our rating"}</small></h2><div class="dr-3">${left.slice(0, 3).map((r, i) => { const w = whyPick(r, left), x = RT(r); return `<article class="dr-c${i ? "" : " first"}"><a class="n" href="#/${ev}/t/${r.k}">${tn(r.k)}</a><span class="nk">${H(r.t.nickname || "")}</span><span class="rt">${n0(x.blend)} <small>±${n0(x.sd)} points · video ${cov(r).n || 0}${cov(r).of ? "/" + cov(r).of : ""}</small></span><ul>${w.good.map(t => `<li>${H(t)}</li>`).join("")}${w.bad.map(t => `<li class="warn">${H(t)}</li>`).join("")}</ul>${takeB(r.k, true)}</article>`; }).join("") || `<p class="muted">Nobody is left.</p>`}</div></section>`}
        <section class="card dr-left"><div class="dr-lh"><h2>${real ? "Free as backup" : "Who is left"}<small>${left.length}</small></h2><div class="chips" role="group" aria-label="Sort who is left">${[["", ordered() ? "Our order" : "Our rating"], ["def", "Best defenders"]].map(([k, t]) => `<button type="button" class="chip${lens === k ? " on" : ""}" aria-pressed="${lens === k}" data-do="lens" data-k="${k}">${t}</button>`).join("")}</div></div>${lens ? `<p class="pkl-say">${SORTS.def.say}</p>` : ""}<ol class="dr-l">${shown.map(li).join("")}${no.map(r => li(r, -1)).join("")}</ol></section></div>${boardHtml}</div>`;
    }
    // a team here may have a letter in its number (9990B): then the phone's number pad isn't enough
    const KEYS = () => rows.some(r => /[A-Z]$/.test(r.k)) ? 'autocapitalize="characters" spellcheck="false"' : 'inputmode="numeric"';
    /** a pick typed in: "4089", "frc4089", "9990b" */
    function takeTyped(q) {
      const l = typedTeams(q), k = l[0], n = k && tn(k), bd = board(); derr = "";
      if (l.length !== 1) derr = l.length ? "Mark one team at a time." : `“${clip(q, 20)}” isn't a team number.`; else if (!R[k]) derr = `${n} isn't at this event.`; else if (bd.gone.has(k)) { const a = bd.alliances.find(x => x.captain === k || x.picks.includes(k)); derr = a ? `${n} is already in alliance ${a.n}.` : `${n} is already taken.`; }
      const i = () => el.querySelector("#drq") || {}; i().value = ""; if (!derr) set("taken", k, true); render(); if (i().focus) i().focus();
    }
    /** the picks from the first change on are taken back, then marked again: the server keeps marks in the order they reached it */
    async function rewrite(list) {
      let i = 0; while (i < list.length && list[i] === st.taken[i]) i++;
      const off = st.taken.slice(i); if (off.length) { plEdit(ev, off.map(t => ({ k: "taken", t, on: false }))); clearTimeout(plTimers[ev]); plTimers[ev] = 0; if (plShared()) await plSend(ev); }
      plEdit(ev, list.slice(i).map(t => ({ k: "taken", t, on: true })));
    }
    async function fixPick(k) {
      const a = await CS.ask({ title: `Not ${tn(k)}?`, ok: "Change it", cancel: "Keep it", html: `<p style="margin-top:0">Type the team that was picked. Leave it empty to take this pick back: the picks after it move up one.</p><input class="csin" autofocus ${KEYS()} aria-label="Team that was picked" autocomplete="off" style="width:100%;font-size:18px;min-height:44px">`,
        mount: b => { b.querySelector("input").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); b.querySelector("[data-ok]").click(); } }; }, value: b => ({ q: b.querySelector("input").value.trim() }) });
      if (!a) return; const to = typedTeams(a.q)[0];
      if (a.q && (!R[to] || board().gone.has(to))) { if (CS.toast) CS.toast(!R[to] ? `${to ? tn(to) : a.q} isn't at this event.` : `${tn(to)} is already in an alliance.`, { kind: "warn" }); return; }
      rewrite(st.taken.flatMap(t => t === k ? (to ? [to] : []) : [t]));
    }
    const allianceText = () => { const al = realAlliances() || board().alliances; return [`Alliances · ${d.short_name || d.name || ev}`, ...al.map(a => `A${a.n}: ${[a.captain || (a.likely ? `${tn(a.likely)}?` : "–"), ...a.picks].map(tn).join(", ")}`)].join("\n"); };

    // ---- paper and chat
    const orderText = () => `${rated || by === "manual" ? SORTS[by].name : "By team number, no ratings yet"}${only ? ", starred only" : ""}`, ourInfo = () => { const m = plMeta[ev] || {}; return by === "manual" && ordered() && m.by ? { by: m.by.display_name, at: m.at } : { by: "", at: Date.now() / 1000 }; };
    const dataText = () => ts ? `Replay: only what was known ${CS.fmtWhen(+ts, { day: true })}` : sd ? `Data: ${sd.quals_played ?? "?"} quals played, ${(sd.verified_matches || []).length} matches tracked on video` : "";
    const chatText = url => CS.picksText({ title: `${tn(us)} picklist`, event: d.short_name || d.name || ev, us, picks: (p => p && { ...p, taken: new Set(gone().keys()) })(CS.picksNow(ev)), url, order: orderText(), plain: !rated && by !== "manual", ...ourInfo(), data: dataText(),
      list: arrange().flatMap(g => g.rows).map(r => ({ key: r.k, rest: by === "manual" && ordered() && !st.order.includes(r.k) && !st.tiers[r.k], name: r.t.nickname, rating: RT(r).blend, sd: RT(r).sd, n: cov(r).n, of: cov(r).of })) });
    /** one page for the drive coach: marks in words, so it works in black and white */
    function sheet() {
      const p = document.createElement("div"), o = ourInfo(), why = reasons(); let i = 0; p.className = "ps";
      p.innerHTML = `<h2 class="ps-h">${tn(us)} picklist · ${H(d.name || ev)}</h2><p>${H([orderText(), o.by && `set by ${o.by}`, CS.fmtWhen(o.at, { day: true })].filter(Boolean).join(" · "))}. ${H(dataText())}.</p>
        <table><thead><tr><th>#</th><th>Team</th><th>Marks</th><th>Our rating</th><th>Auto</th><th>Rank</th><th>Denied*</th><th>Stopped</th><th>Video</th><th>Careful, newest note</th></tr></thead><tbody>${arrange().map(g => `${g.title ? `<tr class="g"><td colspan="10">${g.title}</td></tr>` : ""}${g.rows.filter(r => r.k !== us).map(r => { const s = stopFact(r), q = denied(r), l = notesOf(ev, r.k, +ts || 0);
        return `<tr><td>${placed(g) ? ++i : ""}</td><td class="no"><b>${tn(r.k)}</b> ${H(clip(r.t.nickname, 22))}</td><td>${H([st.stars.includes(r.k) ? "★ star" : "", st.tiers[r.k] ? TIER[st.tiers[r.k]][0] : ""].filter(Boolean).join(", "))}</td><td><b>${n0(RT(r).blend)}</b>${ok(RT(r).blend) ? ` ±${n0(RT(r).sd)}` : ""}</td><td>${n0(RT(r).auto)}</td><td>${r.t.rank ?? "–"}</td><td>${q ? q.v.toFixed(1) : "–"}</td><td>${s ? `${s.k} of ${s.n}` : "–"}</td><td>${cov(r).n || 0}${cov(r).of ? "/" + cov(r).of : ""}</td><td>${[dataFlags(r.s).map(f => H(f.short)).join(", "), l.length ? H(clip(l[0].text, 60)) : ""].filter(Boolean).join(". ")}</td></tr>`; }).join("")}`).join("")}</tbody></table>
        <h2>Do not pick</h2><p>${st.dnp.length ? st.dnp.map(k => `<b>${tn(k)}</b>${why[k] ? ` (${H(why[k])})` : ""}`).join(", ") : "Nobody marked."}</p>${gone().size ? `<h2>Gone</h2><p>${[...gone()].map(([k, w]) => `${tn(k)} (${w})`).join(", ")}</p>` : ""}
        <p>Our rating = points a match we expect from the robot, ± how unsure. *Denied = points a match kept from others while defending, an assumption. Stopped = stood still for 15 s or more in tracked matches. Video = matches we tracked / played.</p>`;
      return p;
    }

    /** every number of every team, in our order: the Teams page's spreadsheet, then do not pick, who is gone and us */
    async function csv() {
      const D = await CS.teams.data(ev), l = only ? flat("manual") : [...flat("manual"), ...st.dnp, ...gone().keys(), us];
      CS.csv(`${ev}-picklist`, CS.teams.sheet(D, [...new Set(l)].map(k => D.by[k]).filter(Boolean)));
    }

    // ---- drawing, and one handler for every button
    function render() {
      late = false; const half = (el.querySelector("#drq") || {}).value;         // a number half typed stays
      const a = document.activeElement, foc = a && el.contains(a) ? (a.id ? "#" + a.id : a.dataset.do ? `[data-do="${a.dataset.do}"][data-k="${a.dataset.k || ""}"]${a.dataset.v ? `[data-v="${a.dataset.v}"]` : ""}` : a.dataset.g ? `[data-g="${a.dataset.g}"]` : a.dataset.w ? `[data-w="${a.dataset.w}"]` : "") : "", q = el.querySelector(".qchips"), sx = q ? q.scrollLeft : 0;
      if (a && a.dataset && a.dataset.w && el.contains(a)) { sayMix(); const old = el.querySelector(".pkl-card"), t = document.createElement("div"); t.innerHTML = listHtml(); old.replaceWith(t.querySelector(".pkl-card")); wire(); return; }          // a slider under a finger stays
      const seg = (k, t) => `<button type="button" role="radio" aria-checked="${view === k}" data-do="view" data-k="${k}">${t}</button>`, draft = view === "draft" && !ts;
      const acts = `<button type="button" data-do="copy">${CS.icon("copy")}Copy</button><button type="button" data-do="share">${CS.icon("share")}Share</button><button type="button" data-do="print">${CS.icon("print")}Print</button>${ts ? "" : `<button type="button" data-do="csv">Spreadsheet</button>`}${st.stars.length > 1 ? `<a class="cmp-btn" href="${CS.compare.href(ev, st.stars.filter(k => R[k]))}" data-do="cmpstar">${CS.icon("compare")}Compare starred</a>` : ""}`;
      el.innerHTML = `<div class="pkl-in"><div class="pkl-top">${ts ? "" : `<div class="pkl-seg" role="radiogroup" aria-label="View">${seg("list", "Our picklist")}${seg("draft", "Alliance selection")}</div>`}<span id="plst" role="status" aria-live="polite"></span>${draft ? "" : `<div class="actrow">${acts}</div>`}</div>
        ${ts ? `<div class="sc-banner"><b>Replay:</b> numbers and ranks as they were ${H(CS.fmtWhen(+ts, { day: true }))}. The order and the marks are today's, so nothing can be changed here.</div>` : dataBanner()}<div id="plalert"></div>${draft ? draftHtml() : listHtml()}
        ${draft ? "" : `<div class="actrow phone-only">${acts}</div>${plShared() ? `<details class="fold card" id="plhist"${hist.open ? " open" : ""}><summary><b>History</b><span class="fold-s">who changed what, and undo</span></summary><div id="plhistb"></div>${edit && st.order.length ? `<div class="actrow" style="margin-top:12px"><button type="button" data-do="clearorder">Clear our order</button></div>` : ""}</details>` : ""}
        <label class="pkl-say">${CS.help(`<span class="hl"><b>Our order</b> is the team's own ranking, the same for everyone. Strategists drag rows or use Up and Down; looking at another order changes nothing for anyone.</span><span class="hl"><b>1st and 2nd</b> sort robots into the two rounds of selection.</span><span class="hl"><b>Grey italic</b> numbers come from fewer than 3 matches, or are an assumption. ≥ = the real number is at least this.</span><span class="hl"><b>Captain 3</b> = captain of alliance 3 if selection started now.</span><span class="hl"><b>Denied</b> = points a match kept from others while defending: an assumption. Too few = it defended, but too seldom to say how well. – = not seen defending.</span>${climbOn ? "" : `<span class="hl">Climbing isn't listed: it hardly scores at this event.</span>`}`, "How to read the picklist")} How to read this list</label>`}</div>`;
      el.appendChild(sheet());
      paintSt(); sayMix(); wire(); const nq = el.querySelector(".qchips"); if (nq) nq.scrollLeft = sx;
      const h = el.querySelector("#plhist"); if (h) { h.ontoggle = () => { hist.open = h.open; if (h.open && !hist.items && !hist.busy) loadHist(); }; if (hist.open) { if (!hist.items && !hist.busy) loadHist(); else paintHist(); } }
      if (half) (el.querySelector("#drq") || {}).value = half;
      if (foc) { const f = el.querySelector(foc); if (f) f.focus({ preventScroll: true }); }
    }
    function wire() {
      const tb = el.querySelector(".pkl-t tbody"); if (tb && edit) plDrag(tb, flat, move, step, on => { dragging = on; });
      el.querySelectorAll("[data-w]").forEach(i => { i.oninput = () => { mix = { ...wts(), [i.dataset.w]: plWeight(i.value) }; lsSet(WK, mix); i.nextElementSibling.textContent = String(plWeight(i.value)); clearTimeout(render.t); render.t = setTimeout(render, 80); }; });
    }
    const DO = {
      view(k) { view = k; lsSet(VK, { v: k, at: Date.now() }); openK = null; render(); scrollTo(0, 0); },
      sort(k) { flip = k === by && k !== "manual" && !!SORTS[k].get && !flip; by = k; chosen = true; if (!ordered()) lsSet(MK, k); render(); }, lens(k) { lens = k; render(); },
      only() { only = !only; render(); }, open(k) { openK = openK === k ? null : k; render(); },
      star(k) { set("star", k, !st.stars.includes(k)); }, tier(k, b) { const v = +b.dataset.v; if (by !== "manual") chosen = true;          // marking down the list: it stays as it is
        set("tier", k, st.tiers[k] === v ? 0 : v); },
      async dnp(k) {
        openK = null; set("dnp", k, true); await CS.askPickReason(ev, k);
        if (CS.toast) CS.toast(`${tn(k)} is on the Do not pick list, below the others.`, { action: "Undo", fn: () => set("dnp", k, false) });
      }, why(k) { CS.askPickReason(ev, k); }, undnp(k) { set("dnp", k, false); },
      taken(k) { openK = null; set("taken", k, true); if (CS.toast) CS.toast(`${tn(k)} is marked taken.`, { action: "Undo", fn: () => set("taken", k, false) }); }, untaken(k) { set("taken", k, false); },
      take(k) { derr = ""; set("taken", k, true); }, undo() { derr = ""; const k = st.taken[st.taken.length - 1]; if (k) set("taken", k, false); }, fix(k) { fixPick(k); },
      async cleartaken() { if (await CS.ask({ title: "Clear every taken mark?", html: `<p style="margin-top:0">For the whole team: all ${st.taken.length} teams count as free again. Stars, order and do-not-picks stay.</p>`, ok: "Clear them", danger: true })) plEdit(ev, st.taken.map(t => ({ k: "taken", t, on: false }))); },
      async clearorder() { if (await CS.ask({ title: "Clear our order?", html: `<p style="margin-top:0">For the whole team. History can bring it back.</p>`, ok: "Clear it", danger: true })) plEdit(ev, [{ k: "order", v: [], was: st.order }]); },
      up(k) { step(k, true); }, down(k) { step(k, false); }, async cmp(k) { if (CS.compare.get(ev).includes(k)) CS.compare.remove(ev, k); else await CS.compare.add(ev, k); render(); }, cmpstar() { CS.compare.set(ev, st.stars.filter(k => R[k])); return true; },
      mixteam() { const v = wts(); mix = null; try { localStorage.removeItem(WK); } catch (e) { } plEdit(ev, [{ k: "weights", v, was: st.weights || null }]); render(); }, mixback() { mix = null; try { localStorage.removeItem(WK); } catch (e) { } render(); },
      copy(k, b) { CS.copy(CS.shareUrl(location.hash).then(chatText, () => chatText("")), b); }, share(k, b) { CS.share({ title: `${tn(us)} picklist`, text: chatText(""), hash: location.hash }, b); }, print() { CS.print(sheet(), `${tn(us)} picklist, ${d.name || ev}`); }, copyal(k, b) { CS.copy(allianceText(), b); }, csv() { csv().catch(e => CS.toast && CS.toast(`No spreadsheet: ${e.message}`, { kind: "warn" })); },
      reload() { route(false); }, retry() { plRetry(ev); }, discard() { plDiscard(ev); }, theirs() { plChoose(ev, false); }, mine() { plChoose(ev, true); }, restore(k, b) { restore(+b.dataset.v, b); }, older() { hist.n += 8; loadHist(); },
    };
    el.onclick = e => {
      const b = e.target.closest("[data-do]");
      if (b && el.contains(b)) { if (DO[b.dataset.do](b.dataset.k, b) !== true) e.preventDefault(); return; }
      const tr = e.target.closest("tr.pr[data-k]"); if (tr && !e.target.closest("a, button, input, [data-tip], .hlp")) DO.open(tr.dataset.k);
    };
    el.onsubmit = e => {
      e.preventDefault(); const f = e.target, i = f.querySelector("input"), q = i ? i.value.trim() : ""; if (!q) return; i.value = "";
      if (f.dataset.place) { i.blur(); place(f.dataset.place, +q); } else takeTyped(q);
    };
    render();
    if (CS.notesAll) CS.notesAll(ev).then(() => onPl({ type: "cs:notes" }), () => { });
    const before = () => { const old = el.querySelector(":scope > .ps"); if (old) old.replaceWith(sheet()); }; addEventListener("beforeprint", before); cleanup.push(() => removeEventListener("beforeprint", before));
    // new results while the page is open: ranks, ratings and with them the captains
    if (!ts) { const iv = setInterval(async () => { if (document.hidden) return; const n = await api(`${ev}/event.json`).catch(() => null); if (!n || !here() || !el.isConnected || n.updated === d.updated) return; const x = await scoutRows(n, ev); if (!here() || !x.sd) return; d = n; sd = x.sd; rows = x.rows; digest(); if (!busy()) render(); }, 60000); cleanup.push(() => clearInterval(iv)); }
  }
  // Drag to move on the picklist rows: pointer events on the grip (mouse, pen, touch); arrow keys on a focused grip.
  // keys() = the numbered rows in order; move(k, target, after) and step(k, up) redraw; onDrag(true / false) while a row is held.
  function plDrag(tb, keys, move, step, onDrag) {
    tb.querySelectorAll("[data-g]").forEach(g => {
      const k = g.dataset.g;
      g.onkeydown = e => { if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return; e.preventDefault(); step(k, e.key === "ArrowUp"); const f = document.querySelector(`.pkl-t [data-g="${k}"]`); if (f) f.focus(); };
      g.onpointerdown = e => {
        if (e.button) return;
        e.preventDefault(); try { g.setPointerCapture(e.pointerId); } catch (_) { /* synthetic events */ }
        const src = g.closest("tr"), l = new Set(keys()); let tgt = null, after = false; src.classList.add("pl-drag"); onDrag(true);
        const mark = () => tb.querySelectorAll(".pl-before, .pl-after").forEach(r => r.classList.remove("pl-before", "pl-after"));
        g.onpointermove = ev => {
          if (ev.clientY < 90) scrollBy(0, -14); else if (ev.clientY > innerHeight - 70) scrollBy(0, 14);
          tgt = null; mark();
          for (const tr of tb.querySelectorAll("tr.pr")) {
            const b = tr.getBoundingClientRect(); if (ev.clientY < b.top || ev.clientY > b.bottom) continue;
            if (tr !== src && l.has(tr.dataset.k)) { tgt = tr.dataset.k; after = ev.clientY > b.top + b.height / 2; tr.classList.add(after ? "pl-after" : "pl-before"); }
            break;
          }
        };
        g.onpointerup = g.onpointercancel = ev => { g.onpointermove = g.onpointerup = g.onpointercancel = null; mark(); src.classList.remove("pl-drag"); onDrag(false); if (ev.type === "pointerup" && tgt) move(k, tgt, after); };
      };
    });
  }

  // ================================================================== compare: 2 to 4 teams, one row per question
  /** which value is clearly best: index, or -1 = the gap to another one is inside the two ± together (or one of them has none).
   *  l = [{v, se}]; dir -1 = lower is better */
  const clearBest = (l, dir = 1) => {
    if (l.length < 2 || l.some(x => !x || !ok(x.v) || !ok(x.se))) return -1;
    const i = l.reduce((b, x, j) => (x.v - l[b].v) * dir > 0 ? j : b, 0);
    return l.every((x, j) => j === i || (l[i].v - x.v) * dir > Math.hypot(l[i].se, x.se)) ? i : -1;
  };
  /** how unsure an average over matches is: the spread between matches / the root of how many; null under 3 */
  const spread = a => { const v = a.filter(ok), n = v.length; if (n < 3) return null; const m = v.reduce((x, y) => x + y, 0) / n; return Math.sqrt(v.reduce((x, y) => x + (y - m) ** 2, 0) / (n - 1) / n); };
  CS.clearBest = clearBest;

  async function comparePane(el, d, ev, arg) {
    css(); el.classList.add("cx");
    const here = CS.here(), T = Object.fromEntries((d.teams || []).map(t => [t.key, t])), us = d.team || await CS.ourTeam(ev); if (!here()) return;
    if (arg) CS.compare.set(ev, typedTeams(arg).filter(k => T[k]));
    let show = lsGet("cyberscout:cmpshow", "all"), err = "";
    const sel = () => CS.compare.get(ev).filter(k => T[k]);
    // the teams are also in the address, so a comparison can be shared; replaceState keeps the page as it is
    const toUrl = () => { try { history.replaceState(history.state, "", CS.compare.href(ev, sel())); } catch (e) { } };
    async function add(q) {
      const nums = typedTeams(q).filter(k => T[k]), byName = nums.length ? [] : (d.teams || []).filter(t => (t.nickname || "").toLowerCase().includes(q.toLowerCase()));
      err = ""; if (!nums.length && byName.length !== 1) err = byName.length ? `${byName.length} teams match “${q}”: type the number.` : `No team “${q}” at this event.`;
      for (const k of nums.length ? nums : err ? [] : [byName[0].key]) await CS.compare.add(ev, k);
      build();
    }
    async function build() {
      // the team's marks are only for the shortcuts up here: don't hold the comparison for them, take this device's copy and draw again when they come
      const run = build.n = (build.n || 0) + 1, got = CS.picks(ev).catch(() => null); let P = await Promise.race([got, new Promise(r => setTimeout(r, 250, "late"))]); if (!here()) return;
      if (P === "late") { P = CS.picksNow(ev); got.then(x => { if (x && here() && build.n === run && !el.contains(document.activeElement)) build(); }); }
      toUrl(); const l = sel();
      const stars = P ? [...P.stars].filter(k => T[k]) : [], gone = P && P.taken.size ? CS.gone(ev) : new Set();
      const order = P && (P.order.length || Object.keys(P.tiers).length) ? CS.pickOrder(ev).map(x => x.team).filter(k => T[k] && k !== us && !gone.has(k) && !P.dnp.has(k)) : [], best = order.length ? order : (d.teams || []).filter(t => t.rank && t.key !== us).sort((a, b) => a.rank - b.rank).map(t => t.key);
      const same = x => x.length === l.length && x.every(k => l.includes(k)), offer = [stars.length > 1 && !same(stars.slice(0, 4)) && ["stars", `${CS.icon("starOn")}Compare starred (${Math.min(4, stars.length)})`], l.length < 2 && best.length > 2 && ["best", order.length ? "Top 3 of our order" : "Top 3 of the ranking"], us && l.length && l.length < 4 && !l.includes(us) && ["us", `+ us (${tn(us)})`]].filter(Boolean);
      const top = `<h2 class="vh">Compare teams</h2>${dataBanner()}<form class="cx-add"><label class="vh" for="cxq">Add a team</label><input id="cxq" class="csin" list="cxl" autocomplete="off" enterkeyhint="done" placeholder="${l.length ? "Add a team: number or name" : "Type 2 to 4 team numbers"}"${l.length >= 4 ? " disabled" : ""}><datalist id="cxl">${(d.teams || []).filter(t => !l.includes(t.key)).map(t => `<option value="${tn(t.key)} ${H(t.nickname || "")}"></option>`).join("")}</datalist><button type="submit" class="primary"${l.length >= 4 ? " disabled" : ""}>Add</button>
        ${offer.map(([k, t]) => `<button type="button" data-o="${k}">${t}</button>`).join("")}${l.length > 1 ? `<button type="button" data-o="share" class="pkl-xl">${CS.icon("share")}Share</button><button type="button" data-o="print" class="pkl-xl">${CS.icon("print")}Print</button>` : ""}</form>${err ? `<p class="dr-err" role="alert">${H(err)}</p>` : ""}`;
      const wireTop = () => {
        el.querySelector(".cx-add").onsubmit = e => { e.preventDefault(); const q = el.querySelector("#cxq").value.trim(); if (q) add(q); };
        el.querySelectorAll("[data-o]").forEach(b => b.onclick = async () => { const o = b.dataset.o;
          if (o === "share") return CS.share({ title: `${l.map(tn).join(", ")} compared`, text: chat(), hash: CS.compare.href(ev, l) }, b);
          if (o === "print") return CS.print(el.querySelector(".cx-body"), `${l.map(tn).join(" · ")} compared, ${d.name || ev}`);
          if (o === "us") await CS.compare.add(ev, us); else CS.compare.set(ev, o === "stars" ? stars : best.slice(0, 3)); err = ""; build(); });
        el.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => { CS.compare.remove(ev, b.dataset.rm); build(); });
      };
      let chat = () => "";
      if (l.length < 2) { el.innerHTML = `${top}<div class="empty"><b>${l.length ? `${tn(l[0])} is in. Add at least one more team` : "Put two to four teams side by side"}</b>Type their numbers here, or tap ${CS.icon("compare", "ico")} on any team in Teams, on the Picklist or on its own page.</div>`; wireTop(); return; }
      const [files, sd] = await Promise.all([Promise.all(l.map(k => getTeam(ev, k).catch(() => null))), scoutData(ev)]); if (!here() || !el.isConnected || String(sel()) !== String(l)) return;
      const rs = l.map((k, i) => ({ k, t: T[k], f: files[i] || {}, s: (sd && sd.by[k]) || null })), climbOn = !!(sd && sd.event_stats && sd.event_stats.climb_matters);
      const per = (r, g) => { const ks = new Set(cov(r).keys || []); return ((r.f.matches) || []).filter(m => ks.has(m.match)).map(m => g((m.analytics && m.analytics.scoring) || {})); };
      const fact = m => m && m.tier === "fact" && !m.lower_bound && !m.undercount, seen = (r, k) => !countTooLow(r.s) && fact(VID(r, k));          // seen: and the video caught its shots
      // [name, cells, how sure each number is, lower is better]: a number is only marked best when the gap is bigger than both ± together
      const rows = [], row = (name, f, o = {}) => { const c = rs.map(f); if (c.some(x => x && x !== "–")) rows.push({ name, c, ...o, best: o.num ? clearBest(rs.map(o.num), o.dir) : null }); }, group = t => rows.push({ g: t });
      const rate = (key, sdKey) => r => ok(RT(r)[key]) ? { v: RT(r)[key], se: RT(r)[sdKey || "sd"] } : null;
      group("Points a match we expect");
      row(CS.term("rating"), r => ok(RT(r).blend) ? `<span class="big">${n0(RT(r).blend)}</span> <small>±${n0(RT(r).sd)}</small>` : "–", { id: "rating", num: rate("blend") });
      row(`In auto ${CS.help("The auto and teleop parts have no ± of their own, so the rating's ± is used to tell if a difference is real.", "How sure the auto and teleop numbers are")}`, r => ok(RT(r).auto) ? `<span class="big">${n0(RT(r).auto)}</span>` : "–", { id: "auto", num: rate("auto") });
      row("In teleop", r => ok(RT(r).teleop) ? `<span class="big">${n0(RT(r).teleop)}</span>` : "–", { id: "teleop", num: rate("teleop") });
      group("From video we checked");
      row("Careful", r => dataFlags(r.s).map(f => `<span class="warn"${tipA(f.text)}>${H(f.short)}</span>`).join("<br>") || "–");
      row(CS.term("made"), r => sv(VID(r, "made_pm"), "0"), { id: "FUEL made", num: r => { const m = VID(r, "made_pm"); return seen(r, "made_pm") ? { v: m.v, se: spread((m.per_match || []).filter(x => x.gate !== "under").map(x => x.scaled)) } : null; } });
      row(CS.term("accuracy"), r => { const m = VID(r, "acc"); return sv(m, "p") + (m && m.undercount ? `<small> of the shots the video could credit</small>` : ""); }, { id: "accuracy", num: r => fact(VID(r, "acc")) ? { v: VID(r, "acc").v, se: spread(per(r, s => s.accuracy)) } : null });
      row(CS.term("cycle"), r => sv(VID(r, "cycle_s"), "1", " s"), { id: "cycle time", dir: -1, num: r => seen(r, "cycle_s") ? { v: VID(r, "cycle_s").v, se: spread(per(r, s => s.cycle_s)) } : null });
      row("Pace, hub on", r => dataFlags(r.s).some(f => f.k === "no_reconciled") ? "–" : sv(VID(r, "pts_active_min"), "0", " FUEL a minute"));
      row("Hub on", r => { const h = hubPhaseSummary(r.f.analytics && r.f.analytics.hub); return h && h.on.n ? `${H(h.on.label)} <small>${plural(h.on.n, "match", "matches")}</small>` : "–"; }); row("Hub off", r => { const h = hubPhaseSummary(r.f.analytics && r.f.analytics.hub); return h && h.off.n ? `${H(h.off.label)} <small>${plural(h.off.n, "match", "matches")}</small>` : "–"; });
      group("Can we count on it?");
      row(CS.term("stops"), r => { const s = stopFact(r); return s ? `<span class="${s.kIdle ? "warn" : ""}">${s.k}</span> <small>of ${s.n} matches${s.text.includes(": ") ? `: ${H(s.text.split(": ")[1])}` : ""}</small>` : "–"; });
      row("Lately", r => { const t = trendOf(r); return t ? `<span class="${t.diff > 0 ? "" : "warn"}"${tipA(trendTip(t))}>${t.diff > 0 ? "▲ getting better" : "▼ getting worse"}</span>` : r.s && r.s.trend && r.s.trend.tba ? "no clear trend" : "–"; });
      row(CS.term("coverage", { short: true }), r => covPill(r.s && r.s.coverage, { short: true }));
      group("Defense");
      row("Plays it", r => { const n = cov(r).n; return n ? `${VID(r, "def_matches") || 0} <small>of ${n} matches</small>` : "–"; });
      row(`Points denied a match <span class="tie">assumption</span>`, r => { const x = denied(r); return x ? `<span class="sc-v grey">${x.v.toFixed(1)}</span> <small>${x.tested} episodes</small>` : "–"; });
      row("Gets defended", r => { const m = r.f.analytics && r.f.analytics.defended && r.f.analytics.defended.time_s; return m && ok(m.v) && m.n ? `${n0(m.v)} s <small>a match, ${plural(m.n, "match", "matches")}</small>` : "–"; });
      group("Results");
      row("Rank", r => `${r.t.rank ?? "–"} <small>${H(RT(r).record || "")}</small>`); if (climbOn) row(CS.term("climb"), r => r.s && r.s.climb ? pct(r.s.climb.rate) : "–");
      row(`${CS.term("epa")}`, r => n0(RT(r).epa)); row(`${CS.term("opr")}`, r => n0(RT(r).opr ?? r.t.opr));
      group("Our picklist");
      row("Newest note", r => { const n = notesOf(ev, r.k); return n.length ? `“${H(clip(n[0].text, 90))}” <small>${H((n[0].author && n[0].author.display_name) || "a scout")}</small>${n.length > 1 ? ` <a href="#/${ev}/notes/${tn(r.k)}">${n.length - 1} more</a>` : ""}` : `<span class="muted">none</span>`; });
      rows.push({ name: "Marks", c: rs.map(r => { const t = P && P.tiers[r.k]; return r.k === us ? "us" : `${t ? `<span class="pkl-c t${t} no-print">${TIER[t][0]}</span> ` : ""}${gone.has(r.k) ? `<span class="no-print">already in an alliance</span> ` : ""}<span data-pb="${r.k}"></span><span class="print-only">${P ? [P.stars.has(r.k) && "star", t && TIER[t][0], P.dnp.has(r.k) && "do not pick", gone.has(r.k) && "already in an alliance"].filter(Boolean).join(", ") || "none" : ""}</span>`; }) });
      // the answer in words, from the same rows
      const by = (id, w) => { const x = rows.find(r => r.id === id); return x && x.best >= 0 ? `${w || id} (${tn(l[x.best])})` : ""; }, main = rows.find(r => r.id === "rating"), rt = rs.map(r => RT(r)), srt = rs.filter(r => ok(RT(r).blend)).sort((a, b) => RT(b).blend - RT(a).blend);
      const wins = ["auto", "teleop", "FUEL made", "accuracy", "cycle time"].map(x => by(x)).filter(Boolean), stopW = rs.map(r => [r, stopFact(r)]).filter(([r]) => warnOf(r));
      const top1 = main && main.best >= 0 ? rs[main.best] : null, EP = r => RT(r).epa, flip = top1 && ok(EP(top1)) ? rs.filter(r => ok(EP(r)) && EP(r) >= EP(top1) + 5).sort((a, b) => EP(b) - EP(a))[0] : null;          // official scores alone say another one is stronger
      const careful = rs.flatMap(r => dataFlags(r.s).map(f => `<b>${tn(r.k)}:</b> ${H(f.text)}`));
      const say = [!main || srt.length < 2 ? "No rating for these teams yet." : main.best >= 0 ? `<b>${flip ? `Our rating puts ${tn(l[main.best])} first:` : `${tn(l[main.best])} is clearly the strongest:`}</b> we expect ${n0(rt[main.best].blend)} ±${n0(rt[main.best].sd)} points a match; next is ${tn(srt[1].k)} with ${n0(RT(srt[1]).blend)} ±${n0(RT(srt[1]).sd)}.` : `<b>Too close to call on our rating:</b> ${srt.slice(0, 2).map(r => `${tn(r.k)} ${n0(RT(r).blend)} ±${n0(RT(r).sd)}`).join(" and ")}.`,
        flip ? `EPA, from official scores only, ranks them the other way: ${tn(flip.k)} ${n0(EP(flip))}, ${tn(top1.k)} ${n0(EP(top1))}. Watch a match of both before you decide.` : "",
        wins.length ? `Clear differences: ${wins.join(", ")}.` : "Nothing else is clearly different.", stopW.length ? `Careful: ${stopW.map(([r, s]) => `${tn(r.k)} stopped in ${s.kIdle} of ${s.n}`).join(", ")} tracked matches.` : ""].filter(Boolean);
      chat = () => [`${l.map(tn).join(" · ")} compared, ${d.short_name || d.name || ev}`, ...[...say, ...careful].map(s => s.replace(/<[^>]*>/g, ""))].join("\n");
      const vids = new Set(((sd && sd.verified_matches) || []).map(shortKey)); if (!SHOW_CHIPS.some(c => c[0] === show)) show = "all";
      el.innerHTML = `${top}<div class="cx-body" style="display:grid;gap:12px"><p class="cx-say">${say.join(" ")} <span class="muted">Green = better by more than the two ± together.</span></p>${careful.length ? `<ul class="cx-w" aria-label="Careful with these numbers">${careful.map(t => `<li>${t}</li>`).join("")}</ul>` : ""}
        <div class="card" style="padding:4px 10px 10px"><table class="cx-t${l.length > 3 ? " four" : ""}"><colgroup><col class="l">${l.map(() => "<col>").join("")}</colgroup><thead><tr><th><span class="vh">What</span></th>${rs.map(r => `<th scope="col"><button type="button" class="pkl-ib" data-rm="${r.k}" aria-label="Take ${tn(r.k)} out" title="Take out">${CS.icon("close")}</button><a href="#/${ev}/t/${r.k}">${tn(r.k)}</a><small>${H(r.t.nickname || "")}</small></th>`).join("")}</tr></thead><tbody>
          ${rows.filter((x, i) => !x.g || (rows[i + 1] && !rows[i + 1].g)).map(x => x.g ? `<tr class="gr"><th colspan="${l.length + 1}">${x.g}</th></tr>` : `<tr><th scope="row">${x.name}${x.num && x.best < 0 ? `<span class="tie q">${rs.map(x.num).every(z => z && ok(z.se)) ? "too close to call" : "can't tell"}</span>` : ""}</th>${x.c.map((c, i) => `<td class="${x.best === i ? "best" : ""}">${c}${x.best === i ? '<span class="vh"> (clearly best)</span>' : ""}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
        <section class="card"><h2>Where they shoot from</h2><div class="chipbar no-print" style="align-items:center"><div class="chips" id="cmpsc"></div>${shotLegend()}</div><div class="cx-ch" style="--n:${l.length};margin-top:8px">${rs.map((r, i) => `<figure><figcaption>${tn(r.k)}</figcaption><div data-c="${i}"></div></figure>`).join("")}</div></section>
        <section class="card"><h2>Their autos</h2><div class="cx-ch" style="--n:${l.length}">${rs.map((r, i) => `<figure><figcaption>${tn(r.k)}</figcaption><div data-a="${i}"></div></figure>`).join("")}</div><p class="small muted">Tracked matches only: ${rs.map(r => `${tn(r.k)} ${(cov(r).keys || []).map(shortKey).join(", ") || "none"}`).join("; ")}.</p></section></div>`;
      wireTop(); el.querySelectorAll("[data-pb]").forEach(s => s.replaceWith(CS.pickButtons(ev, s.dataset.pb, { compact: true, only: ["star", "dnp"] })));
      const charts = rs.map((r, i) => liveCanvas(el.querySelector(`[data-c="${i}"]`), F => drawShotChart(F, (r.f.shots_map || []).filter(p => vids.has(p.m)), "both", "all", show)));
      chipRow(el.querySelector("#cmpsc"), SHOW_CHIPS, show, k => { show = k; lsSet("cyberscout:cmpshow", k); charts.forEach(F => F.redraw()); });
      rs.forEach((r, i) => liveCanvas(el.querySelector(`[data-a="${i}"]`), F => { const ks = (cov(r).keys || []).map(shortKey); F.bg(.6); (r.f.autos || []).filter(a => vids.has(a.short) && ks.includes(a.short)).forEach((a, j) => drawPath(F, a.xy, PALETTE[j % PALETTE.length], { alpha: .8, obs: a.obs })); }));
    }
    el.innerHTML = `<div class="loading">Loading…</div>`; await build();
    if (CS.notesAll) CS.notesAll(ev).then(() => { if (here() && el.isConnected && sel().length > 1 && !(document.activeElement && document.activeElement.id === "cxq") && sel().some(k => notesOf(ev, k).length)) build(); }, () => { });
  }
  CS.picklistPane = picklistPane; CS.comparePane = comparePane;
})();
