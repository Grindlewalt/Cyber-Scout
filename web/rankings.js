"use strict";
/* rankings.js: #/<ev>/rankings. Where we stand and where we'll finish on top, then the ranking with its projected ranges (our row
 * always in sight) and district points; the season goal is folded (odds, points needed, cutoff, value of each remaining match).
 * Also the router of #/<ev>/selection/<picklist | compare | odds | defense>.
 * Data: api/<ev>/rankings.json (contract: live/strategy/README.md, "District points, season goals ..."). Missing blocks hide. */
(function () {
  const H = s => esc(s);
  const n0 = (v, d = 0) => v == null ? "–" : Number(v).toFixed(d);
  // one display policy for simulated probabilities (Rankings and Selection): whole percent, "<1%" / ">99%" at the ends (a
  // simulation that never saw it isn't proof it can't happen)
  const P = v => v == null ? "–" : v >= 0.995 ? ">99%" : v < 0.005 ? "<1%" : Math.round(v * 100) + "%";
  const tn = k => (k || "").replace("frc", "");
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const fmtT = ts => { if (!ts) return ""; const d = new Date(ts * 1000); return DAYS[d.getDay()] + " " + d.toTimeString().slice(0, 5); };
  const fmtD = ts => { const d = new Date(ts * 1000); return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + ", " + d.toTimeString().slice(0, 5); };
  const sgn = v => v == null ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v * 100).toFixed(1) + " pts";
  let S = null;

  function css() {
    if (document.getElementById("rk-css")) return;
    const st = document.createElement("style"); st.id = "rk-css";
    st.textContent = `
.rk,.rk>*,.rk .card{min-width:0;max-width:100%}.rk .card{overflow:hidden}.rk .tablewrap{max-width:100%;overflow-x:auto}.rk .vrow>*{min-width:0}
.rk .dtop{margin-bottom:12px}
.rk .goalf{margin-bottom:var(--sp-4)}.rk .goalf .goalcard{border:0;padding:0;background:none;box-shadow:none}
.rk .goalcard{display:grid;grid-template-columns:minmax(190px,240px) 1fr;gap:18px;align-items:start}
.rk .bigp{font-family:var(--font-num);font-stretch:var(--num-stretch);font-size:52px;font-weight:700;line-height:1;font-variant-numeric:tabular-nums}
.rk .bigp small{display:block;font-family:var(--font);font-stretch:100%;font-size:var(--fs-foot);font-weight:500;color:var(--ink-2);margin-top:var(--sp-2)}
.rk .gbar{position:relative;height:10px;background:var(--surface-3);border-radius:5px;margin:12px 0 4px;overflow:hidden}
.rk .gbar i{position:absolute;top:0;bottom:0;background:var(--good);opacity:.85}
.rk .gbar b{position:absolute;top:-2px;bottom:-2px;width:2px;background:var(--ink)}
.rk .tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:var(--sp-4) var(--sp-5)}
.rk .tile{background:none;border:0;border-top:1px solid var(--line);border-radius:0;padding:var(--sp-2) 0 0}
.rk .tile .k{font-size:var(--fs-cap);color:var(--ink-2)}
.rk .tile .v{font-family:var(--font-num);font-stretch:var(--num-stretch);font-size:var(--fs-t2);font-weight:600;font-variant-numeric:tabular-nums;margin-top:2px}
.rk .tile .v small{font-size:12px;font-weight:400;color:var(--muted);margin-left:4px}
.rk h3{font-size:var(--fs-foot);color:var(--ink-2);margin:var(--sp-4) 0 var(--sp-2);font-weight:600}
.rk .vrow{display:grid;grid-template-columns:92px 1fr 230px;gap:10px;align-items:center;padding:4px 0;font-size:13px}
.rk .vbar{position:relative;height:14px;background:var(--surface-2);border-radius:3px}
.rk .vbar .mid{position:absolute;left:50%;top:0;bottom:0;width:1px;background:var(--line)}
.rk .vbar i{position:absolute;top:2px;bottom:2px;border-radius:2px}
.rk .vbar i.up{background:var(--good)} .rk .vbar i.dn{background:var(--bad)}
.rk .evrow{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;padding:5px 0;border-bottom:1px solid var(--line);font-size:13px}
.rk .evrow:last-child{border:0}
.rk .evrow .nm{min-width:130px}
.rk .tag{font-size:11px;padding:0 6px;border-radius:var(--r-tag);border:1px solid var(--line);color:var(--muted)}
.rk .tag.live{color:var(--good);border-color:currentColor} .rk .tag.future{color:var(--ink);border-style:dashed} .rk .tag.off{opacity:.55}
.rkx{container-type:inline-size;display:grid;gap:var(--sp-3);min-width:0}.rkx>*{min-width:0;margin:0}.rkx .qchips{margin:0}.rk-old{font-size:var(--fs-foot);border-left:3px solid var(--caution);padding:4px 0 4px var(--sp-3)}.rkx .card{overflow:visible}
.rkx-us{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:2px 16px;align-items:center;padding:12px 16px;border-radius:var(--r-m);border:1px solid var(--line-strong);border-left:6px solid var(--accent);background:var(--surface)}
.rkx-us .n{grid-row:1/3;font-family:var(--font-num);font-stretch:var(--num-stretch);font-size:44px;font-weight:700;line-height:1}.rkx-us .n sup{font-size:.45em;vertical-align:.8em;margin-left:1px}.rkx-us b{font-size:var(--fs-callout)}.rkx-us small{grid-column:2;color:var(--ink-2);font-size:var(--fs-foot);line-height:1.45}.rkx-us button{grid-column:3;grid-row:1/3;min-height:40px}
.rkx-t{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}.rkx-t th,.rkx-t td{padding:7px 8px;border-bottom:1px solid var(--line);white-space:nowrap;text-align:left}.rkx-t .num{text-align:right}
.rkx-t thead th{position:sticky;top:var(--tb-h);z-index:3;background:var(--surface);cursor:pointer}.rkx-t thead th.sorted{color:var(--ink)}.rkx-t .rkx-n{font-family:var(--font-num);font-stretch:var(--num-stretch);font-size:var(--fs-t3);font-weight:700;width:64px}.rkx-t th.rkx-n{font:inherit;font-weight:600}.rkx-t th.rkx-tm{max-width:none}
.rkx-t .rkx-tm{width:34%;max-width:0}.rkx-tm a{display:flex;gap:6px;align-items:baseline;min-width:0}.rkx-tm b{font-family:var(--font-num);font-stretch:var(--num-stretch);font-size:18px}.rkx-tm span{color:var(--ink-2);font-size:var(--fs-foot);overflow:hidden;text-overflow:ellipsis}.rkx-tm small{display:none;color:var(--ink-2)}
.rkx-t tr.cut td{border-bottom:2px solid var(--accent)}
.rkx-t tbody tr.usrow td{position:sticky;top:calc(var(--tb-h) + 33px);bottom:0;z-index:2;background:linear-gradient(var(--sel),var(--sel)) var(--surface);font-weight:600}
.rkx-p{position:relative;display:inline-block;height:10px;width:96px;background:var(--surface-3);border-radius:5px;vertical-align:middle;margin-right:8px}.rkx-p i{position:absolute;top:0;bottom:0;background:color-mix(in srgb,var(--good) 55%,var(--surface-3));border-radius:5px}.rkx-p b{position:absolute;top:-2px;bottom:-2px;width:3px;margin-left:-1px;background:var(--ink);border-radius:1px}
.rkx .muted{font-weight:400}
.rk .pitch-l{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:4px 0 6px}.rk .pitch-l dt{font-size:var(--fs-cap);color:var(--ink-2);font-weight:600;padding-top:2px}.rk .pitch-l dd{margin:0;font-weight:500}
.rk .pitch-d summary{cursor:pointer;font-size:var(--fs-cap);color:var(--ink-2);min-height:28px;display:flex;align-items:center;gap:6px;list-style:none}.rk .pitch-d summary::-webkit-details-marker{display:none}.rk .pitch-d summary::before{content:"";width:5px;height:5px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg)}.rk .pitch-d[open] summary::before{transform:rotate(45deg)}.rk .pitch-d[open] summary{margin-bottom:4px}.rk .pitch-d ul{margin:4px 0 0;padding-left:18px}
.rk .sel-empty{text-align:left;display:grid;gap:8px;max-width:70ch}
.rk th[tabindex]:focus-visible{outline-offset:-2px}
@media (max-width:900px){.rk .goalcard{grid-template-columns:1fr}.rk .nick{display:none}.rk .vrow{grid-template-columns:62px 1fr 150px}}
@media (max-width:760px){.rkx-t tbody tr.usrow td{bottom:calc(58px + env(safe-area-inset-bottom))}}
@container (max-width:1000px){.rkx-t .w3{display:none}}
@container (max-width:640px){.rkx .card{padding:2px 10px 8px}.rkx-t .w2{display:none}.rkx-t th,.rkx-t td{padding:7px 4px}.rkx-t{table-layout:fixed}.rkx-t .rkx-n{width:36px}.rkx-t .rkx-tm{width:auto;max-width:none;overflow:hidden}.rkx-tm small{display:block;font-weight:400;overflow:hidden;text-overflow:ellipsis}.rkx-t .rkx-pr{width:116px}.rkx-t .rkx-8{width:48px}.rkx-p{width:44px;margin-right:6px}.rkx-us{padding:10px 12px;gap:2px 12px}.rkx-us .n{font-size:38px}.rkx-us button{grid-column:1/4;grid-row:auto;margin-top:6px;min-height:44px}}
@media (pointer:coarse){.rkx-tm a,.dash .muted>a{position:relative}.rkx-tm a::after,.dash .muted>a::after{content:"";position:absolute;inset:-10px -6px}.rkx-t thead th{height:44px}.rkx-t tbody tr.usrow td{top:calc(var(--tb-h) + 44px)}}
@media print{.rkx-t th,.rkx-t td{position:static!important}.rkx-us{border-width:1px}.rkx-us button{display:none}}
`;
    document.head.appendChild(st);
  }


  function goalPanel(d) {
    const g = d.goal; if (!g) return "";
    const p = g.p_goal, ci = g.p_goal_ci || [p, p], cut = g.cutoff || {}, cp = cut.projected || {}, pp = g.projected_points || {};
    const pn = g.points_needed || {};
    const col = p >= 0.75 ? "pos" : p <= 0.25 ? "neg" : "";
    const goalName = { dcmp: "District Championship", worlds: "World Championship" }[String(g.goal).toLowerCase()] || (String(g.goal).startsWith("rank") ? "District rank ≤ " + String(g.goal).split(":")[1] : g.goal);
    const scaleMax = Math.max(cp.p90 || 0, pp.p90 || 0, g.current_points || 0, 1) * 1.1;
    const X = v => (Math.min(v, scaleMax) / scaleMax * 100).toFixed(1) + "%";
    const bar = `<div class="gbar" title="your projected points (green range) vs projected cutoff (yellow)"><i style="left:${X(pp.p10 || 0)};width:${(parseFloat(X(pp.p90 || 0)) - parseFloat(X(pp.p10 || 0))).toFixed(1)}%"></i><b style="left:${X(cp.mean || 0)}"></b></div>`;
    const evs = (g.events || []).map(e => {
      const pt = e.points;
      const val = pt == null ? "–" : typeof pt === "number" ? `<b>${pt}</b> pts` : `<b>${n0(pt.mean)}</b> pts <small class="muted">${n0(pt.p10)}–${n0(pt.p90)}${pt.rank_mean ? " · rank ~" + n0(pt.rank_mean) : ""}</small>`;
      return `<div class="evrow"><span class="nm"><b>${H(e.name || e.event)}</b></span><span class="tag ${e.status === "done" ? "" : e.status}">${e.status === "done" ? "played" : e.status}</span>${e.counts ? "" : '<span class="tag off" title="only a team\'s first two district events count">not counted</span>'}<span>${val}</span></div>`;
    }).join("");
    const v = g.value || {};
    const maxd = Math.max(0.02, ...(v.matches || []).map(m => Math.abs(m.delta || 0)));
    const vm = (v.matches || []).map(m => {
      const w = Math.abs(m.delta || 0) / maxd * 50;
      return `<div class="vrow"><span><a href="#/${S.ev}/match/${m.key}">${H(m.label)}</a><div class="muted small">${fmtT(m.time)}</div></span>
        <div class="vbar"><span class="mid"></span><i class="${(m.delta || 0) >= 0 ? "up" : "dn"}" style="${(m.delta || 0) >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`}"></i></div>
        <span class="small"><b class="${(m.delta || 0) >= 0 ? "pos" : "neg"}">${sgn(m.delta)}</b> <span class="muted">win ${P(m.p_if_win)} · loss ${P(m.p_if_loss)}</span></span></div>`;
    }).join("");
    const vev = (v.events || []).map(e => {
      const evn = (g.events || []).find(x => x.event === e.event);
      const rows = (e.by_rank || []).map(r => `<tr><td>${H(r.outcome)}</td><td class="num">${P(r.share)}</td><td class="num"><b>${P(r.p_goal)}</b></td></tr>`).join("");
      const rows2 = (e.by_points || []).map(r => `<tr><td>${H(r.outcome)}</td><td class="num">${n0(r.points)} pts</td><td class="num"><b>${P(r.p_goal)}</b></td></tr>`).join("");
      return `<div class="tablewrap"><div class="small"><b>${H(evn?.name || e.event)}</b> ${CS.help("Goal odds given how this event goes: conditional, not causal.", "How to read these odds")}</div>
        <table class="mini"><thead><tr><th>Outcome</th><th class="num">Chance</th><th class="num">P(goal)</th></tr></thead><tbody>${rows}${rows2}</tbody></table></div>`;
    }).join("");
    // one line until it's opened (remembered on this device), so the table is on the first screen
    const need = g.points_still_needed;
    return `<details class="fold card goalf"${lsGet("cs:goalopen", false) ? " open" : ""}><summary><b>Season goal: ${H(goalName)}</b> <span class="${col}">${P(p)}</span><span class="fold-s wide-only">${need > 0 ? `${n0(need)} more points for an even chance` : `${n0(g.current_points)} points now`}</span></summary><section class="goalcard">
      <div><div class="muted small">${tn(g.team)}'s chance ${CS.help(`${g.dcmp ? `<span class="hl">DCMP capacity ${g.dcmp.capacity} (about ${n0(g.dcmp.points_slots_mean)} places left for points after award pre-qualifiers).</span>` : ""}<span class="hl">Model: ${H(g.model?.theta || "")}; ${g.model?.sims} simulated seasons, alliance score sd ${n0(g.model?.sigma_alliance)}. District points follow the game manual (first two events + DCMP).</span><span class="hl">Bar: green = your projected points (10–90%), yellow = projected cutoff.</span>`, "How the season goal is projected")}</div>
        <div class="bigp ${col}">${P(p)}<small>${g.awards ? H(g.awards.headline) + " · " : ""}90% range ${P(ci[0])}–${P(ci[1])}${g.p_dcmp != null ? ` · DCMP ${P(g.p_dcmp)}` : ""}${g.dcmp?.is_prequalified ? " · pre-qualified by award" : ""}</small></div>
        ${g.awards ? `<div class="small" style="margin-top:6px" title="${H(g.awards.note)}">${g.awards.contender ? `without awards ${P(g.awards.p_no_awards)}` : `+ random awards: <b>${P(g.awards.p_with_awards)}</b>`} · if we win Impact/EI: ${P(g.awards.p_if_impact_or_ei)}</div>` : ""}${bar}</div>
      <div>
        <div class="tiles">
          <div class="tile"><div class="k">Points now</div><div class="v">${n0(g.current_points)}</div></div>
          <div class="tile"><div class="k">Projected final</div><div class="v">${n0(pp.mean)}<small>${n0(pp.p10)}–${n0(pp.p90)}</small></div></div>
          <div class="tile"><div class="k">Projected cutoff</div><div class="v">${n0(cp.mean)}<small>${n0(cp.p10)}–${n0(cp.p90)}</small></div></div>
          <div class="tile"><div class="k">Cutoff today</div><div class="v">${n0(cut.now)}</div></div>
          <div class="tile"><div class="k">Still needed</div><div class="v">${n0(g.points_still_needed)}<small>pts for 50%</small></div></div>
          <div class="tile"><div class="k">For 80% / 95%</div><div class="v">${n0(pn.p80?.still_needed)}<small>/ ${n0(pn.p95?.still_needed)} pts</small></div></div>
        </div>
        <h3>Events</h3>${evs || '<div class="muted small">No registered events.</div>'}
        ${vm ? `<h3>Value of each remaining qual ${CS.help("Change in goal odds if we win vs lose that qual.", "What this value means")}</h3>${vm}` : ""}
        ${vev ? `<h3>What each event is worth</h3><div class="grid2">${vev}</div>` : ""}
      </div></section></details>`;
  }

  // ---- the ranking. Each question is a column to sort by; [key, header, value, class, best first = 1 (small) / -1 (big)]
  const COLS = [
    ["rank", "#", r => r.rank, "rkx-n", 1], ["team", "Team", r => r.number, "rkx-tm", 1], ["rec", "W-L-T", r => r.record ? parseInt(r.record) : null, "num w2", -1],
    ["rs", "RP a match", r => r.rs, "num w2", -1], ["rp", "RP", r => r.rp, "num w2", -1], ["bl", "Our rating", r => r.blend, "num w2", -1], ["gap", "vs. rating", r => r.gap, "num w3", -1],
    ["pr", "Will finish", r => r.projection?.rank_mean, "rkx-pr", 1], ["t8", "Top 8", r => r.projection?.p_top8, "num rkx-8", -1],
    ["dn", "District pts", r => r.district?.current, "num w2", -1], ["dp", "Projected pts", r => r.district?.projected, "w3", -1], ["dc", "DCMP", r => r.district?.p_dcmp, "num w2", -1]];
  const ASK = { rank: "Now", pr: "Where they'll finish", t8: "Who makes the top 8", rs: "Most ranking points a match", gap: "Better than their rank", dc: "Who makes districts" };
  const over = d => !!d.quals_total && d.quals_played >= d.quals_total;
  const ordi = n => { const t = n % 100; return (t > 10 && t < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"); };
  // projections say nothing once every qual is played, and district points exist only at district events (MATCH-21, MATCH-36)
  const colsOf = d => { const t = d.teams || [], has = { bl: r => r.blend != null, gap: r => r.gap != null, dn: r => r.district, dp: r => r.district, dc: r => r.district };
    return COLS.filter(c => ["pr", "t8"].includes(c[0]) ? !over(d) && t.some(r => r.projection) : !has[c[0]] || t.some(has[c[0]])); };
  const sorted = d => { const c = COLS.find(x => x[0] === S.sort.k) || COLS[0]; return [...(d.teams || [])].sort((a, b) => { const x = c[2](a), y = c[2](b); return x == null && y == null ? 0 : x == null ? 1 : y == null ? -1 : (c[0] === "team" ? teamNoOrder(x, y) : x - y) * S.sort.dir || (a.rank || 99) - (b.rank || 99); }); };

  /** us, in one sentence: now, where we'll finish, and what our rating says */
  function usCard(d) {
    const r = (d.teams || []).find(x => x.team === d.team); if (!r || !r.rank) return "";
    const p = r.projection, done = over(d);
    const now = `${r.record ? H(r.record) + ", " : ""}${n0(r.rs, 2)} ranking points a match`;
    const next = done ? (r.rank <= 8 ? "We're a captain or a first pick of the top 8." : `${8 - r.rank < 0 ? `${r.rank - 8} place${r.rank === 9 ? "" : "s"} below the top 8` : ""}: other alliances have to pick us.`)
      : p ? `We'll likely finish <b>${n0(p.rank_mean)}${ordi(Math.round(p.rank_mean))}</b> (${p.rank_p10} to ${p.rank_p90}). Top 8: <b>${CS.say.wp5(p.p_top8)}</b>.` : "";
    return `<section class="rkx-us" aria-label="Us"><span class="n">${r.rank}<sup>${ordi(r.rank)}</sup></span><span><b>${done ? "Our final rank" : "Our rank now"}</b> <span class="muted">${now}</span></span><small>${next}${r.gap != null && Math.abs(r.gap) >= 4 ? ` By our rating we'd be ${r.place}${ordi(r.place)}.` : ""}</small></section>`;
  }
  /** before the first result nobody has a rank; "" once somebody does */
  const noRank = d => (d.teams || []).some(r => r.rank != null) ? "" : d.quals_played ? "No ranking yet: it comes with The Blue Alliance's next update." : "No ranking yet: no qualification match has been played.";
  function table(d) {
    if (!(d.teams || []).length) return "";
    const cols = colsOf(d), rows = sorted(d), N = rows.length, key = S.sort.k, byRank = key === "rank" && S.sort.dir > 0, maxDp = Math.max(1, ...rows.map(r => r.district?.p90 || 0));
    const th = c => `<th data-k="${c[0]}" class="${c[3]}${c[0] === key ? " sorted" : ""}" tabindex="0" aria-sort="${c[0] === key ? (S.sort.dir > 0 ? "ascending" : "descending") : "none"}">${c[1]}${c[0] === key ? (S.sort.dir > 0 ? " ▲" : " ▼") : ""}</th>`;
    const range = (lo, mid, hi, X, text, tip) => `<span class="rkx-p" title="${tip}"><i style="left:${X(lo).toFixed(1)}%;width:${Math.max(5, X(hi) - X(lo)).toFixed(1)}%"></i><b style="left:${X(mid).toFixed(1)}%"></b></span><span>${text}</span>`;
    const cell = { rank: r => r.rank ?? "–", team: r => `<a href="#/${S.ev}/t/${r.team}"><b>${r.number}</b><span>${H(r.nickname || "")}</span></a><small>${key === "gap" && r.gap != null ? `${r.gap > 0 ? "+" : ""}${r.gap} places · rating ${n0(r.blend)}` : r.district && ["dn", "dp", "dc"].includes(key) ? `districts ${P(r.district.p_dcmp)} · ${n0(r.district.current)} points` : `${H(r.record || "")}${r.rs != null ? ` · ${n0(r.rs, 2)} RP/match` : ""}`}</small>`,
      rec: r => H(r.record || "–"), rp: r => n0(r.rp), rs: r => n0(r.rs, 2), bl: r => r.blend == null ? "–" : `${n0(r.blend)} <span class="muted small">±${n0(r.sd)}</span>`,
      gap: r => r.gap == null ? "–" : `<span class="${r.gap >= 8 ? "pos" : "muted"}">${r.gap > 0 ? "+" : r.gap < 0 ? "−" : ""}${Math.abs(r.gap)}</span>`,
      pr: r => { const p = r.projection; return p ? range(p.rank_p10, p.rank_mean, p.rank_p90, v => (v - 1) / Math.max(1, N - 1) * 100, `<b>${n0(p.rank_mean)}</b> <span class="muted small">${p.rank_p10}–${p.rank_p90}</span>`, `most likely around ${n0(p.rank_mean)}; 8 of 10 times between ${p.rank_p10} and ${p.rank_p90}`) : "–"; },
      t8: r => CS.say.wp5(r.projection?.p_top8), dn: r => r.district ? n0(r.district.current) : "–", dc: r => r.district ? P(r.district.p_dcmp) : "–",
      dp: r => { const q = r.district; return q && q.projected != null ? range(q.p10, q.projected, q.p90, v => v / maxDp * 100, `${n0(q.projected)} <span class="muted small">${n0(q.p10)}–${n0(q.p90)}</span>`, `projected ${n0(q.projected)}; 8 of 10 times between ${n0(q.p10)} and ${n0(q.p90)}`) : "–"; } };
    return `<table class="rkx-t"><thead><tr>${cols.map(th).join("")}</tr></thead><tbody>${rows.map((r, i) => `<tr class="${r.team === d.team ? "usrow" : ""}${byRank && i === 7 && N > 8 ? " cut" : ""}">${cols.map(c => `<td class="${c[3]}">${cell[c[0]](r)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  }
  const rkText = d => { const r = (d.teams || []).find(x => x.team === d.team), p = r && r.projection; return [`Rankings after ${d.quals_played} of ${d.quals_total} quals`, noRank(d), r && !noRank(d) ? `${r.number}: rank ${r.rank}${r.record ? `, ${r.record}` : ""}${!over(d) && p ? `, likely finish ${n0(p.rank_mean)} (${p.rank_p10} to ${p.rank_p90}), top 8 ${CS.say.wp5(p.p_top8)}` : ""}` : "", "",
    ...sorted({ teams: d.teams }).slice(0, noRank(d) ? 0 : 12).map((x, i) => `${S.sort.k === "rank" ? x.rank : i + 1}. ${x.number} ${x.nickname || ""}${S.sort.k === "rank" ? "" : ` (rank ${x.rank})`}${x.record ? `, ${x.record}` : ""}`)].filter((x, i) => x || i === 3).join("\n").trim(); };
  const rkCsv = d => [["Rank", "Team", "Name", "W-L-T", "RP", "RP a match", "Our rating", "±", "Likely finish", "Finish low", "Finish high", "Top 8 chance", "District points", "Projected points", "DCMP chance"],
    ...sorted(d).map(r => { const p = r.projection || {}, q = r.district || {}, f = (v, n = 0) => v == null ? "" : Number(v).toFixed(n); return [r.rank, r.number, r.nickname || "", r.record || "", f(r.rp), f(r.rs, 2), f(r.blend), f(r.sd), f(p.rank_mean, 1), p.rank_p10 ?? "", p.rank_p90 ?? "", f(p.p_top8, 3), f(q.current), f(q.projected), f(q.p_dcmp, 3)]; })];

  CS.route("rankings", async function (ev) {
    css();
    const here = CS.here();
    S = { ev, sort: (S && S.ev === ev && S.sort) || { k: "rank", dir: 1 } };
    crumbs([[ev, `#/${ev}`], ["Rankings"]]);             // this page's title even if its data fails to load (MATCH-8)
    const [d, evj, sd] = await Promise.all([api(`${ev}/rankings.json`), api(`${ev}/event.json`).catch(() => null), scoutData(ev)]);
    if (!here()) return;
    const name = evj && evj.name || ev;
    for (const r of d.teams || []) { const x = sd && sd.by[r.team] && sd.by[r.team].rating; if (x && x.blend != null) { r.blend = x.blend; r.sd = x.sd; } }
    [...(d.teams || [])].filter(r => r.blend != null).sort((a, b) => b.blend - a.blend).forEach((r, i) => { r.place = i + 1; r.gap = r.rank ? r.rank - r.place : null; });
    if (!colsOf(d).some(c => c[0] === S.sort.k)) S.sort = { k: "rank", dir: 1 };
    // asof: the worker built these with data up to that time (a finished event), not a replay of this page
    crumbs([[name, `#/${ev}`], ["Rankings"]]); $updated.textContent = d.asof ? "data as of " + fmtD(d.asof) : ago(d.generated);
    const old = sd && sd.quals_played > d.quals_played;       // the two files are made one after the other
    const sub = `${H(name)} · ${over(d) ? `final, all ${d.quals_total} quals played` : `${d.quals_played} of ${d.quals_total} quals played`}${d.district ? " · district " + H(d.district) : ""}`;
    $app.innerHTML = `<div class="dash rk"><div class="dtop"><div><h1>Rankings</h1><div class="sub">${sub}</div></div></div>
      <div class="rkx">${dataBanner()}${old ? `<p class="rk-old" role="status">Older than the other pages: ranks and records here are from after ${d.quals_played} quals, the other pages have ${sd.quals_played}.</p>` : ""}${usCard(d)}${goalPanel(d)}<nav class="qchips" aria-label="Sort the ranking" id="rkask"></nav><section class="card" id="rktab"><h2 class="vh">Ranking</h2>${noRank(d) ? `<p class="muted" style="margin:0">${H(noRank(d))}</p>` : ""}</section>
      <div class="actrow"><button type="button" data-a="copy">${CS.icon("copy")}Copy</button><button type="button" data-a="share">${CS.icon("share")}Share</button><button type="button" data-a="print">${CS.icon("print")}Print</button><button type="button" data-a="csv">Spreadsheet</button>
        <span class="small muted">${CS.help(`<span class="hl">The <b>thick line</b> is under rank 8: the top 8 lead the alliances. If one of them picks another, the next in line moves up.</span><span class="hl"><b>RP a match</b> (ranking points a match) decides the official ranking.</span>${over(d) ? "" : `<span class="hl"><b>Will finish</b>: we play the remaining quals thousands of times on the computer. The line is the average; the green band holds 8 of 10 results.</span>`}<span class="hl"><b>vs. rating</b>: places a robot is better (+) or worse than its rank by our rating. Rank also depends on who it played with.</span>${d.district ? `<span class="hl"><b>District points</b> count a team's first two district events plus the rookie bonus; the event being played counts once it's finished.</span>` : ""}`, "How to read the rankings")} How to read this</span></div></div></div>`;
    const card = $app.querySelector("#rktab"), ask = $app.querySelector("#rkask"), cols = colsOf(d).map(c => c[0]);
    const draw = focus => {
      ask.innerHTML = Object.entries(ASK).filter(([k]) => cols.includes(k) && (k !== "gap" || (d.teams || []).some(r => r.gap >= 5))).map(([k, t]) => `<button type="button" class="chip${S.sort.k === k ? " on" : ""}" aria-pressed="${S.sort.k === k}" data-q="${k}">${t}</button>`).join("");
      card.querySelector("table")?.remove(); card.insertAdjacentHTML("beforeend", table(d));
      if (focus) { const f = $app.querySelector(focus); if (f) f.focus({ preventScroll: true }); }
    };
    const sortBy = (k, sel, chip) => { const dir = COLS.find(c => c[0] === k)[4]; S.sort = { k, dir: !chip && S.sort.k === k ? -S.sort.dir : dir }; draw(sel); };
    ask.onclick = e => { const b = e.target.closest("[data-q]"); if (b) sortBy(b.dataset.q, `[data-q="${b.dataset.q}"]`, true); };
    card.onclick = e => { const t = e.target.closest("th[data-k]"); if (t) sortBy(t.dataset.k, `th[data-k="${t.dataset.k}"]`); };
    card.onkeydown = e => { const t = e.target.closest("th[data-k]"); if (t && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); t.click(); } };
    $app.querySelectorAll("[data-a]").forEach(b => b.onclick = () => ({ copy: () => CS.copy(rkText(d), b), share: () => CS.share({ title: `Rankings, ${name}`, text: rkText(d), hash: `#/${ev}/rankings` }, b), csv: () => CS.csv(`${ev}-rankings`, rkCsv(d)),
      print: () => { const x = document.createElement("div"); x.className = "rkx"; x.innerHTML = usCard(d) + table(d); CS.print(x, `Rankings, ${name}, ${d.quals_played} of ${d.quals_total} quals`); } })[b.dataset.a]());
    const gf = $app.querySelector(".goalf"); if (gf) gf.ontoggle = () => lsSet("cs:goalopen", gf.open);
    draw(); if (!(d.teams || []).length) $app.querySelectorAll("#rkask, .rkx > .actrow").forEach(x => x.remove());       // nothing to sort, copy or print
    const iv = setInterval(async () => { try { const n = await api(`${ev}/rankings.json`); if (here() && n.generated !== d.generated && !document.querySelector("dialog[open]")) route(false); } catch (e) { } }, 90000);
    cleanup.push(() => clearInterval(iv));
  });
  CS.nav({ key: "rankings", href: ev => `#/${ev}/rankings` });

  // ================================================================== Odds (#/<ev>/selection/odds[/<ts>])
  // Data: api/<ev>/selection.json (live) or selection/<ts>.json (replay snapshot, goals --asof <ts>), index in
  // selection/index.json. Contract: live/strategy/README.md "selection.json".
  const ROLE_SHORT = { captain: "captain", "first pick": "R1 pick", "second pick": "R2 pick", "not selected": "not picked" };
  const fmtDT = ts => { if (!ts) return "end of data"; const d = new Date(ts * 1000); return DAYS[d.getDay()] + " " + d.toTimeString().slice(0, 5); };
  const P5 = P;
  // difference of two shown percentages, from the rounded values so it always matches what's printed next to it
  const dpp = (a, b) => { if (a == null || b == null) return "–"; const d = Math.round(a * 100) - Math.round(b * 100);
    return d ? `<b class="${d > 0 ? "pos" : "neg"}">${d > 0 ? "+" : "−"}${Math.abs(d)} pp</b>` : `<b class="muted">0 pp</b>`; };

  function selPage(ev, d, times, ts, name) {
    const u = d.us, tm = tn(d.team);
    const head = `<div class="dtop"><div><h1>Alliance selection odds</h1><div class="sub">${H(name || ev)} · us = ${tm} · projection ${d.asof ? "as of " + fmtDT(d.asof) : "on all data"} · ${d.quals_played ?? "?"}/${d.quals_total ?? "?"} quals played${d.asof ? " · replay snapshot: only data posted before that time" : ""}</div></div></div>`;
    if (d.status !== "projected" && d.status !== "fixed" || !u) {
      if (d.actual) return head + `<section class="card"><h3 style="margin-top:0">Actual alliances (event finished)</h3>
        ${d.actual_us ? `<div class="need">${tm}: ${d.actual_us.seed ? `A${d.actual_us.seed} ${ROLE_SHORT[d.actual_us.role] || d.actual_us.role}` : "not selected"} · ${n0(d.actual_us.event_points)} event pts · DCMP ${P5(d.actual_us.p_dcmp)}</div>` : ""}
        <div class="tablewrap"><table class="mini"><thead><tr><th>Seed</th><th>Captain</th><th data-pri="800">R1</th><th data-pri="700">R2</th><th data-pri="300">Backup</th><th data-pri="600">Result</th></tr></thead><tbody>
        ${d.actual.map(a => `<tr><td>A${a.seed}</td>${[0, 1, 2, 3].map(i => { const t = a.picks[i]; return `<td class="${t === d.team ? "pos" : ""}">${t ? `<b>${tn(t)}</b> <span class="muted small">${n0(a.points[t])} pts</span>` : "–"}</td>`; }).join("")}<td>${H(a.status || "")}</td></tr>`).join("")}</tbody></table></div>
        <div class="small muted">Pick an earlier time in the toolbar to see the projection as it stood before selection.</div></section>`;
      return head + `<section class="card"><div class="empty">${d.status === "done" ? "This event is finished: district points are final, so there is no draft left to project. Pick an earlier time in the toolbar to see the projection as it stood." : "No selection projection for this event (not a district event, or the simulation was unavailable)."}</div></section>`;
    }
    const nd = u.need;
    const who = (u.picked_by || []).map(x => `<tr><td><a href="#/${S.ev}/t/${x.captain}"><b>${tn(x.captain)}</b></a> <span class="muted small">${H((d.teams.find(t => t.team === x.captain) || {}).nickname || "").slice(0, 22)}</span></td><td class="small wrapc">${(x.slots || [x]).map(z => `A${z.seed} ${ROLE_SHORT[z.role]}`).join(", ")}</td><td class="num"><span class="hbar" style="width:${Math.round(x.p * 90)}px"></span>${P5(x.p)}</td></tr>`).join("");
    const outs = (u.outcomes || []).filter(o => o.share >= 0.01).map(o => {
      const pl = o.playoffs || {};
      return `<tr><td><b>${o.seed ? "A" + o.seed + " " : ""}${ROLE_SHORT[o.role]}</b></td><td class="num">${P5(o.share)}</td><td class="num">${n0(o.event_points)}</td>
        <td class="num">${o.p_dcmp == null ? `<span class="muted" title="fewer than 15 simulated seasons">thin</span>` : `<b>${P5(o.p_dcmp)}</b>`}</td><td class="small">${o.seed ? (o.needs ? (o.needs === "out early" ? "any" : H(o.needs)) : "✕") : ""}</td>
        <td class="small muted">${o.playoffs ? `win ${P5(pl.win)} · final ${P5(pl.finalist)} · top-4 ${P5(pl["top 4 (13)"])}` : ""}</td></tr>`; }).join("");
    const cell = c => !c || !c.result ? `<td class="cell-no" title="even winning gives ${c ? c.points : "?"} pts">✕</td>`
      : `<td class="${c.result === "out early" ? "cell-ok" : (c.p_result ?? 0) >= 0.25 ? "cell-ok" : "cell-hard"}" title="${c.points} pts; P(alliance does at least this) ${P5(c.p_result)}">${c.result === "out early" ? "any" : H(c.result)}<span class="sc-sd">${P5(c.p_result)}</span></td>`;
    const grid = nd ? `<table class="mini"><thead><tr><th>Alliance</th><th>as captain</th><th>as R1 pick</th><th>as R2 pick</th></tr></thead><tbody>
      ${nd.grid.map(g => `<tr><td>A${g.seed}</td>${cell(g.captain)}${cell(g["first pick"])}${cell(g["second pick"])}</tr>`).join("")}</tbody></table>` : "";
    // pitch cards (MATCH-33): the argument first, in two short lines; the simulation numbers and fit facts folded below
    const pitches = (u.pitches || []).map(p => { const R = p.resim, alt = R && R.alt && R.alt[0] ? tn(R.alt[0].team) : "their next best";
      return `<div class="pitch"><h4>Pitch to ${tn(p.captain)} <span class="muted small">${H((p.nickname || "").slice(0, 28))} · A${p.seed} ${ROLE_SHORT[p.role]} · ${P5(p.p)} of sims</span></h4>
      <dl class="pitch-l"><dt>We bring</dt><dd>${H(p.we_bring)}</dd><dt>They lack</dt><dd>${H(p.lacks)}</dd></dl>
      <details class="pitch-d"><summary>Simulation and fit</summary>
        ${R ? `<div class="small">If ${tn(p.captain)} takes ${tm} instead of ${alt}: alliance wins the event ${P5(R.take.p_win)} vs ${P5(R.next.p_win)} (${dpp(R.take.p_win, R.next.p_win)}); our DCMP ${P5(R.take.p_dcmp)} vs ${P5(R.next.p_dcmp)} (${dpp(R.take.p_dcmp, R.next.p_dcmp)}).</div>
          <div class="small muted">${R.n} simulated events where they captain and ${tm} is still available.</div>` : `<div class="small">${H(p.pitch)}</div>`}
        ${(p.fit || []).length ? `<ul class="small muted">${p.fit.map(f => `<li>${H(f)}</li>`).join("")}</ul>` : ""}</details></div>`; }).join("") || `<div class="muted small">No likely captain.</div>`;
    const seeds = (d.seeds || []).map(sd => `<tr><td>A${sd.seed}</td><td>${sd.captain.map(c => `<span class="${c.team === d.team ? "pos" : ""}">${tn(c.team)}</span> <span class="muted small">${P5(c.p)}</span>`).join(" · ")}</td>
      <td>${sd.first_pick.map(c => `<span class="${c.team === d.team ? "pos" : ""}">${tn(c.team)}</span> <span class="muted small">${P5(c.p)}</span>`).join(" · ")}</td><td class="num">${P5(sd.playoffs.win)}</td><td class="num">${P5(sd.playoffs.finalist)}</td></tr>`).join("");
    const trows = (d.teams || []).slice(0, 32).sort((a, b) => a.rank_mean - b.rank_mean).map(t => `<tr class="${t.team === d.team ? "usrow" : ""}"><td><a href="#/${S.ev}/t/${t.team}"><b>${t.number}</b></a> <span class="muted small nick">${H((t.nickname || "").slice(0, 20))}</span></td>
      <td class="num">${n0(t.rank_mean, 1)} <span class="muted small">${t.rank_p10}–${t.rank_p90}</span></td><td class="num">${n0(t.rating)}<span class="sc-sd">±${n0(t.rating_sd)}</span></td>
      <td class="num">${P5(t.p_captain)}</td><td class="num">${P5(t.p_r1)}</td><td class="num">${P5(t.p_r2)}</td><td>${t.likely_captain ? `${tn(t.likely_captain.team)} <span class="muted small">${P5(t.likely_captain.p)}</span>` : "–"}</td><td class="num">${P5(t.p_dcmp)}</td></tr>`).join("");
    return head + `<div class="sc-sel">
      <section class="card"><div class="grid"><div>
        <div class="muted small">${tm} at selection · ${d.sims} simulated events</div>
        <div class="kpis" style="margin-top:6px"><div class="kpi"><div class="k">Captain</div><div class="v">${P5(u.p_captain)}</div></div><div class="kpi"><div class="k">R1 pick</div><div class="v">${P5(u.p_r1)}</div></div>
          <div class="kpi"><div class="k">R2 pick</div><div class="v">${P5(u.p_r2)}</div></div><div class="kpi"><div class="k">Not picked</div><div class="v">${P5(u.p_unpicked)}</div></div>
          <div class="kpi" title="headline: no award for us at the remaining events; + awards = with random awards"><div class="k">DCMP (no awards)</div><div class="v">${P5(u.p_dcmp)}</div><div class="small muted">+awards ${P5(u.p_dcmp_with_awards)}</div></div><div class="kpi"><div class="k">Proj. rank</div><div class="v">${n0(u.rank_mean, 1)}</div></div></div>
        ${nd ? `<h3>DCMP need, in pick terms ${CS.help(`<span class="hl">Season so far ${nd.current_points} pts; median projected cutoff ${n0(nd.final_points)} → ${n0(nd.need_here)} needed here, qual points ~${n0(nd.qual_points_median)} (median rank). ${H(nd.note)}.</span><span class="hl">Grid cell = least playoff result that reaches the need from that slot (✕ = not even a win); % = chance that alliance seed gets at least that far in the simulation.</span>`, "How the need is computed")}</h3><div class="need"><b>${H(nd.text)}</b></div>${grid}` : ""}
      </div><div>
        <h3>Who picks ${tm}</h3><div class="tablewrap"><table class="mini"><thead><tr><th>Captain</th><th data-pri="500">As (most likely first)</th><th class="num" data-pri="950">Chance</th></tr></thead><tbody>${who || '<tr><td colspan="3" class="muted">nobody in the simulation</td></tr>'}</tbody></table></div>
        <h3>Pitch cards</h3>${pitches}
      </div></div></section>
      <div style="height:14px"></div>
      <section class="card"><div class="grid"><div><h3 style="margin-top:0">DCMP odds by outcome ${CS.help("Conditional, not causal: share of simulated seasons with that outcome (and no award for us) that reached DCMP (thin = fewer than 15 sims). Needs = least playoff result from that slot that reaches the need (grid above).", "How to read DCMP odds by outcome")}</h3><div class="tablewrap"><table class="mini"><thead><tr><th>Outcome</th><th class="num">Chance</th><th class="num" data-pri="400">Event pts</th><th class="num" data-pri="800">P(DCMP)</th><th data-pri="300">Needs</th><th data-pri="200">Playoffs from that slot</th></tr></thead><tbody>${outs}</tbody></table></div></div>
        <div><h3 style="margin-top:0">If this captain takes ${tm} vs their next best ${CS.help(`Full re-simulation (draft + playoffs + district points) with the pick forced vs forbidden, same random numbers; only seasons where that team captains and ${tm} is still available. Δ win in percentage points.`, "How this comparison is simulated")}</h3>
        <div class="tablewrap"><table class="mini"><thead><tr><th>Captain</th><th>Next best</th><th class="num">Alliance wins<br>take / next</th><th class="num">Δ win</th><th class="num">Our DCMP<br>take / next</th></tr></thead><tbody>
        ${(u.captains || []).map(c => `<tr><td><b>${tn(c.captain)}</b> <span class="muted small">A${c.seed_mode}</span></td><td>${c.alt.map(a => tn(a.team)).join(" / ")}</td>
          <td class="num">${P5(c.take.p_win)} / ${P5(c.next.p_win)}</td><td class="num">${dpp(c.take.p_win, c.next.p_win)}</td>
          <td class="num">${P5(c.take.p_dcmp)} / ${P5(c.next.p_dcmp)}</td></tr>`).join("") || '<tr><td colspan="5" class="muted">no likely captain</td></tr>'}</tbody></table></div></div></div></section>
      <div style="height:14px"></div>
      <section class="card"><h3 style="margin-top:0">Projected seeds</h3><div class="tablewrap"><table class="mini"><thead><tr><th>Seed</th><th>Captain (most likely)</th><th data-pri="800">R1 pick (most likely)</th><th class="num" data-pri="700">Win</th><th class="num" data-pri="600">Finalist</th></tr></thead><tbody>${seeds}</tbody></table></div></section>
      <div style="height:14px"></div>
      <section class="card"><h3 style="margin-top:0">Draft odds by team ${CS.help(`${H(d.model?.draft || "")}. Real captains decline, scout for fit and pick defenders; treat these as base rates. Ratings in points per match (incl. foul share).`, "How draft odds are simulated")}</h3><div class="tablewrap"><table class="mini"><thead><tr><th>Team</th><th class="num">Final rank (10–90%)</th><th class="num" data-pri="300">Rating ± sd</th><th class="num" data-pri="700">Captain</th><th class="num" data-pri="650">R1</th><th class="num" data-pri="600">R2</th><th data-pri="200">Most likely captain picking them</th><th class="num" data-pri="800">DCMP</th></tr></thead><tbody>${trows}</tbody></table></div></section></div>`;
  }

  // no selection file (not a district event, the simulation hasn't run, or no snapshot at that replay time): say why
  // instead of an error page (MATCH-7)
  function selEmpty(ev, name, times, ts) {
    const near = ts ? [...times].sort((a, b) => Math.abs(a - ts) - Math.abs(b - ts)).slice(0, 3).sort((a, b) => a - b) : [];
    const stall = CS.buildStall ? CS.buildStall(CS.platform && CS.user && CS.can("admin")) : "";      // paused / no TBA key / worker quiet (app.js)
    return `<div class="dtop"><div><h1>Alliance selection odds</h1><div class="sub">${H(name)}</div></div></div>
      <section class="card"><div class="empty sel-empty">${ts
        ? `<b>No selection projection at ${H(fmtDT(+ts))}.</b>${near.length ? ` Snapshots near that time: ${near.map(t => `<a href="#/${ev}/selection/odds/${t}">${H(fmtDT(t))}</a>`).join(" · ")}.` : " This competition has no selection snapshots."}
          <span class="muted">The latest projection (if there is one) is on <a href="#/${ev}/selection/odds">Odds without a replay time</a>.</span>`
        : `<b>No alliance-selection projection for this competition.</b> It's built with the strategy data for district events and needs the
          simulation to have run. This competition may not be a district event, or the server hasn't built it yet.${stall ? " " + stall : ""}
          <span class="muted">Rankings, the Picklist, Compare and Defense still work: <a href="#/${ev}/rankings">Rankings</a> · <a href="#/${ev}/selection/picklist">Picklist</a>.</span>`}</div></section>`;
  }

  // ---- Picks: the Picklist, Compare and (where the event has it) Odds; Defense is a Match day page at an address of the same family.
  // #/<ev>/selection/picklist[/<ts>], /compare[/<teams>], /odds[/<ts>], /defense[/<team|defenders|team>]. Bare #/<ev>/selection
  // is the Picklist and #/<ev>/selection/<ts> is Odds (app.js oldLink).
  const TITLE = { picklist: "Picklist", compare: "Compare", odds: "Alliance selection odds", defense: "Defense" };
  // Odds exist only for some events (district events, once the simulation ran): is there a live file or any replay snapshot?
  // Remembered per device so the navigation doesn't jump; asked again after 10 minutes, or a day when it's there.
  const oddsAsked = {};
  function hasOdds(ev) {
    const c = lsGet("cs:odds:" + ev, null), now = Date.now();
    if (!oddsAsked[ev] && !(c && now - c.at < (c.v ? 864e5 : 6e5))) {
      oddsAsked[ev] = true;
      (async () => {
        // (made only at district events, and rankings.json says whether this is one: asking for a file that is never there fills the log with 404s)
        const has = async () => { const r = await api(`${ev}/rankings.json`).catch(e => { if (/\b404\b/.test(e.message)) return {}; throw e; }); if (!r.district) return false;
          try { const x = await api(`${ev}/selection/index.json`); if ((x.times || []).length) return true; } catch (e) { if (!/\b404\b/.test(e.message)) throw e; }
          try { await api(`${ev}/selection.json`); return true; } catch (e) { if (!/\b404\b/.test(e.message)) throw e; return false; } };
        await new Promise(r => setTimeout(r, 1500));                 // after the page's own files
        const v = await has(); lsSet("cs:odds:" + ev, { v, at: now });
        if (v !== !!(c && c.v)) CS.redrawNav();
      })().catch(() => { }).finally(() => setTimeout(() => { oddsAsked[ev] = false; }, 6e4));
    }
    return !!(c && c.v);
  }
  CS.hasOdds = hasOdds;
  CS.nav({ key: "defense", href: ev => `#/${ev}/selection/defense` });
  CS.nav({ key: "picklist", href: (ev, ts) => `#/${ev}/selection/picklist${ts ? "/" + ts : ""}`, replay: true });
  CS.nav({ key: "compare", href: ev => `#/${ev}/selection/compare` });
  CS.nav({ key: "odds", href: (ev, ts) => `#/${ev}/selection/odds${ts ? "/" + ts : ""}`, replay: true, show: hasOdds });

  CS.route("selection", async function (ev, tab, arg) {
    css();
    const here = CS.here();
    S = S && S.ev === ev ? S : { ev };             // Rankings keeps its sort while you look at the picklist
    const ts = (tab === "odds" || tab === "picklist") && /^\d{9,12}$/.test(arg || "") ? arg : "", nav = CS.navItems.find(i => i.key === tab);
    crumbs([[ev, `#/${ev}`], [nav.label]]);             // this page's title even if its data fails to load (MATCH-8)
    const evj = await api(`${ev}/event.json`), name = evj && evj.name || ev;
    if (!here()) return;
    crumbs([[name, `#/${ev}`], [nav.label]]); $updated.textContent = "";
    $app.innerHTML = `<div class="selx">${tab === "odds" ? "" : `<h1>${TITLE[tab]}</h1>`}
      <div id="selbody"><div class="loading">Loading…</div></div></div>`;
    const host = document.getElementById("selbody");
    if (tab === "picklist") { return CS.picklistPane(host, evj, ev, ts); }
    if (tab === "compare") { return CS.comparePane(host, evj, ev, arg || ""); }
    if (tab === "defense") {
      host.innerHTML = `<div id="dxhost"><div class="loading">Loading defense…</div></div>`;
      const dx = document.getElementById("dxhost");
      if (!CS.defensePane) throw new ReferenceError("defense.js is missing");
      try { await CS.defensePane(ev, arg || "", dx); }
      catch (e) { if (!/404/.test(e.message)) throw e; if (!here()) return; host.innerHTML = `<div class="empty"><b>No defense data for ${H(name)} yet</b>Defense is found in tracked matches, so it appears once some matches are tracked.${CS.buildStall ? " " + CS.buildStall(CS.platform && CS.user && CS.can("admin")) : ""}</div>`; }
      return;
    }
    // Odds
    const idxP = api(`${ev}/selection/index.json`).catch(() => ({ times: [] }));
    let d = null;
    try { d = await api(ts ? `${ev}/selection/${ts}.json` : `${ev}/selection.json`); }
    catch (e) { if (!/404/.test(e.message)) throw e; }
    const idx = await idxP;
    if (!here()) return;
    if (!d) { host.innerHTML = `<div class="dash rk">${selEmpty(ev, name, idx.times || [], ts ? +ts : 0)}</div>`; return; }
    $updated.textContent = d.asof ? "replay " + fmtDT(d.asof) : ago(d.generated);
    host.innerHTML = `<div class="dash rk">${selPage(ev, d, idx.times || [], ts, name)}</div>`;
  });
})();
