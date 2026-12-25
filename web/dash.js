"use strict";
/* dash.js: the Dashboard (#/<ev>/dash[/<ts|live>[/<q51>]]): what now? First one card for the moment: our next match (brief.js draws
 * it), the picklist when quals are done, who we can meet next in the playoffs, or how it went. Then what our last match taught us,
 * all our matches in one strip (a tap on one to come puts its plan in the card), and the rest folded. Data: dashboard.json, or
 * dash/<ts>.json in replay (docs/DATA.md). Every block is optional: older files have fewer. */
(function () {
  const H = s => esc(s), tn = t => num(t);          // (this file loads before app.js)
  const n0 = (v, d = 0) => v == null ? "–" : Number(v).toFixed(d).replace(/^-(?=[0.]+$)/, "");
  const other = a => a === "red" ? "blue" : "red";
  const plansOf = d => d.plans || (d.next_match ? [d.next_match] : []);
  const isOpen = id => { try { return localStorage.getItem("cs:dash:" + id) === "1"; } catch (e) { return false; } };
  const setOpen = (id, v) => { try { v ? localStorage.setItem("cs:dash:" + id, "1") : localStorage.removeItem("cs:dash:" + id); } catch (e) { } };
  let S = null;   // page state
  let W = {};     // the words the briefs use (CS.say, brief.js): odds in 5% steps, shifts, clock times

  // "now" only while the data is current: under 30 min old, processing running, the worker checking in
  const fresh = d => { const pr = CS.processing, t = d.event?.now;
    return !d.event?.asof && t != null && Date.now() / 1000 - t < 1800 && !(pr && pr.paused) && !(CS.workerDown && CS.workerDown(pr)); };
  const qualsDone = d => !!(d.event?.quals_total && d.event.quals_played >= d.event.quals_total);
  const at = (d, ts) => W.clock(ts, d.event?.asof);
  /** what the first card is about: match (a match of ours is still to come, or a plan was asked for), wait (our quals are over, others still play), selection, playoffs
   *  (our next opponent is open), out, done, over (older files: nothing left to play), early (no schedule yet) */
  const phaseOf = d => S.tab >= 0 ? "match" : d.phase && d.phase !== "quals" ? d.phase : qualsDone(d) ? "over" : (d.schedule || []).some(s => s.played) ? "wait" : "early";

  // a result dashboard.json doesn't have yet: read off the livestream, or newer than the last build (event.json rows; live view only)
  const newRes = s => {
    const L = !s.played && S.live && S.live[s.key]; if (!L || !s.alliance) return null;
    const us = s.alliance, op = other(us), a = L[us] && L[us].score, b = L[op] && L[op].score;
    return a == null || b == null ? null : { [us]: a, [op]: b, won: L.winner === us, tie: L.winner === "tie" || (!L.winner && a === b), row: L };
  };
  /** the result of one of our matches, whoever said it: {ours, theirs, won, tie, rp, row} or null */
  const resOf = s => { const r = (s.played && s.result) || newRes(s); return r ? { ours: r[s.alliance], theirs: r[other(s.alliance)], won: r.won, tie: r.tie, rp: r.rp, row: r.row } : null; };
  /** a plan whose match has a result: the file still lists it until it is made again */
  const donePlan = (d, p) => { const s = (d.schedule || []).find(x => x.key === p.key); return s ? !!resOf(s) : !!(S.live && S.live[p.key]); };
  const verb = r => r.tie ? "tied" : r.won ? "won" : "lost";
  const recT = r => `<span class="nb">${H(r)}</span>`;       // 5-7-0 stays on one line
  const tag = r => `<span class="res ${r.tie ? "" : r.won ? "w" : "l"}">${r.tie ? "T" : r.won ? "W" : "L"}</span>`;
  const matchUrl = key => `#/${S.ev}/match/${key}`, briefUrl = key => `#/${S.ev}/brief/${key}${S.ts ? "/" + S.ts : ""}`, teamUrl = t => `#/${S.ev}/t/${t}`;
  const teamLinks = l => (l || []).map(t => `<a href="${teamUrl(t)}">${tn(t)}</a>`).join(" ");

  // ---------------------------------------------------------------- the first card
  function matchCard(d) {
    const p = plansOf(d)[S.tab], next = plansOf(d)[S.first];
    return `<section class="q-m" id="plans" aria-labelledby="q-h"><div class="q-top"><h2 id="q-h">${donePlan(d, p) ? "Just played" : p === next ? "Next match" : "Later match"}</h2>
      <div class="actrow">${p === next ? "" : next ? `<button type="button" data-i="${S.first}">Back to ${H(next.short)}</button>` : `<a class="cmp-btn" href="#/${S.ev}/dash${S.ts ? "/" + S.ts : ""}">What's next</a>`}<a class="cmp-btn" href="${matchUrl(p.key)}">Match page</a><button type="button" data-print>${CS.icon("print")}Print</button><button type="button" data-copy>${CS.icon("copy")}Copy</button></div></div>
      <div id="q-b" data-key="${H(p.key)}"><div class="q-wait muted" role="status">Loading the plan for ${H(p.short || p.label)}…</div></div></section>`;
  }
  function fillMatch(d, was) {
    const p = plansOf(d)[S.tab], my = S; if (!p) return;
    keep("q-b", was);
    const b = S.brief = CS.matchBrief(S.ev, p.key, { asof: S.ts, d, plan: p });
    S.link = CS.shareUrl ? CS.shareUrl(briefUrl(p.key)).catch(() => "") : null;       // looked up now: phones only allow copying during the tap
    b.then(b => CS.matchBriefEl(b, { size: "card" }), () => null).then(el => {
      const box = document.getElementById("q-b"); if (S !== my || !box || box.dataset.key !== p.key) return;
      if (el) box.replaceChildren(el); else box.innerHTML = `<div class="q-wait muted">The plan for ${H(p.short)} didn't load. <a href="${matchUrl(p.key)}">Open the match</a></div>`;
    });
  }

  /** the page refreshed itself: what the reader is looking at stays until the new one is ready, so the page doesn't jump */
  const keep = (id, was) => { const a = was && was[id], b = document.getElementById(id); if (a && b && a.dataset.key && (b.dataset.key || a.dataset.key) === a.dataset.key) { b.replaceChildren(...a.childNodes); return true; } return false; };

  const me = d => (d.ratings || []).find(r => r.team === d.team) || {};
  const place = d => { const r = me(d); return r.rank != null ? `${W.ord(r.rank)}${(d.ratings || []).length ? ` of ${d.ratings.length}` : ""}` : ""; };
  /** wins and losses in the playoffs (the ranking's own record covers the quals) */
  const playoffs = d => { const l = (d.schedule || []).filter(s => s.comp_level && s.comp_level !== "qm").map(resOf).filter(Boolean), w = l.filter(r => r.won).length, t = l.filter(r => r.tie).length; return l.length ? `${w}-${l.length - w - t}${t ? `-${t}` : ""}` : ""; };

  function captains(d) {
    const l = (d.ratings || []).filter(r => r.rank != null && r.rank <= 8).sort((a, b) => a.rank - b.rank); if (l.length < 8) return "";
    return `<div><h3>The top 8${qualsDone(d) ? " pick" : " right now"}</h3><ol class="q-cap">${l.map(r => `<li><a href="${teamUrl(r.team)}"><small>${r.rank}</small><b>${tn(r.team)}</b></a></li>`).join("")}</ol></div>`;
  }
  /** the best robots still free: our list's order, else our rating; the top 8 only when we pick before them */
  function free(d) {
    const P = CS.picksNow && CS.picksNow(S.ev), { list, ordered, group } = CS.bestPicks(d, P, S.ev), gone = (CS.gone && CS.gone(S.ev)) || (P && P.taken), r = me(d).rank, R = Object.fromEntries((d.ratings || []).map(x => [x.team, x]));
    const top = t => R[t].rank <= 8 && !(r < R[t].rank), l = list.filter(t => !(gone && gone.has(t)) && !top(t)).slice(0, 6); if (!l.length) return "";
    return `<div><h3>${ordered ? "Next on our list" : "Best robots by our rating"}${list.some(top) ? ", without the top 8" : ""}</h3><div class="lrows">${l.map((t, i) => { const x = R[t], b = x.blend || {};
      return `<a class="lrow" href="${teamUrl(t)}"><span class="lr-a">${i + 1}</span><span class="lr-m"><b>${tn(t)}${P && P.stars && P.stars.has(t) ? ` <span class="q-star">${CS.icon("starOn")}<span class="vh">starred</span></span>` : ""} ${H(x.nickname || "")}</b><small>${[/\d/.test(group[t]) ? `our ${group[t]} pick` : "", x.rank != null ? `rank ${x.rank}` : "", b.auto != null ? `auto ${n0(b.auto)}, teleop ${n0(b.teleop)}` : ""].filter(Boolean).join(", ")}</small></span><span class="lr-v">${n0(b.total)}${b.sd != null ? `<small>±${n0(b.sd)}</small>` : ""}</span></a>`; }).join("")}</div></div>`;
  }
  const listUrl = () => `#/${S.ev}/selection/picklist${S.ts ? "/" + S.ts : ""}`, eventUrl = () => `#/${S.ev}/brief${S.ts ? "/" + S.ts : ""}`;
  function pickCard(d, wait) {
    const r = me(d), pj = r.projection || {};
    const say = wait ? `Our quals are played: ${place(d)}${r.record ? `, ${recT(r.record)}` : ""}. ${pj.rank_p10 != null ? `We will likely finish ${W.ord(pj.rank_p10)} to ${W.ord(pj.rank_p90)}; top 8 in ${W.wp5(pj.p_top8)} of simulations.` : ""}`
      : `We finished ${place(d)}${r.record ? `, ${recT(r.record)}` : ""}. ${r.rank == null ? "" : r.rank <= 8 ? "We are in the top 8, so we pick: have the list open." : r.rank <= 16 ? "The top 8 pick. When a captain joins another alliance everyone below moves up, so we may still get to pick." : "The top 8 pick. The captain that picks us may ask who to take next, so keep the list open."}`;
    return card(wait ? "Get the picklist ready" : "Alliance selection is next", say, [[listUrl(), "Open the picklist"], [eventUrl(), "Event brief"], [teamUrl(d.team), "Our numbers"]], `<div class="q-cols">${free(d)}${captains(d)}</div>`);
  }
  function openCard(d) {
    const x = d.next_playoff, R = Object.fromEntries((d.ratings || []).map(r => [r.team, r])), c = (x && x.candidates) || [];
    const s = (d.schedule || []).filter(resOf).pop(), r = s && s.comp_level !== "qm" && resOf(s), just = r ? `Just played: <a href="${matchUrl(s.key)}">${H(s.short)}</a>, ${verb(r)} ${r.ours} to ${r.theirs}. ` : "";
    if (!x) return card("Our next playoff match isn't set yet", `${just}We are waiting for our next opponent: it shows up here as soon as The Blue Alliance has it.`, [[`#/${S.ev}/schedule`, "Schedule"], [eventUrl(), "Event brief"]]);
    const say = `We play ${x.feeders && x.feeders.length ? `the ${H(W.listed(x.feeders))}` : "a team that isn't known yet"}${c.length ? `: ${c.map(a => a.alliance ? `alliance ${a.alliance}` : H((a.teams || []).map(tn).join(", "))).join(" or ")}` : ""}.`;
    return card(`${H(x.label || `Playoff ${x.set}`)} is next${x.time ? `, ${H(at(d, x.time))}` : ""}`, say, [[eventUrl(), "Event brief"], [`#/${S.ev}/schedule`, "Schedule"]],
      c.length ? `<div class="q-cols">${c.map(a => { const l = (a.teams || []).map(t => [t, R[t] || {}]).sort((p, q) => (q[1].blend?.total ?? -1) - (p[1].blend?.total ?? -1));
        return `<div><h3>If it's ${a.alliance ? `alliance ${a.alliance}` : "these teams"}</h3><div class="lrows">${l.map(([t, r]) => `<a class="lrow" href="${teamUrl(t)}"><span class="lr-m"><b>${tn(t)} ${H(r.nickname || "")}</b><small>${[r.rank != null ? `rank ${r.rank} in quals` : "", r.blend ? `auto ${n0(r.blend.auto)}, teleop ${n0(r.blend.teleop)}` : ""].filter(Boolean).join(", ")}</small></span><span class="lr-v">${n0(r.blend?.total)}${r.blend?.sd != null ? `<small>±${n0(r.blend.sd)}</small>` : ""}</span></a>`).join("")}</div></div>`; }).join("")}</div><p class="muted small">The number is ${CS.term("rating")}.</p>` : "");
  }
  function overCard(d, ph) {
    const r = me(d), po = playoffs(d), L = d.last_match, won = L && L.won && /_f\d/.test(L.key || ""), best = (d.schedule || []).map(s => ({ s, r: resOf(s) })).filter(x => x.r && x.r.ours != null).sort((a, b) => b.r.ours - a.r.ours)[0];
    const say = `${tn(d.team)} finished the quals ${place(d) || "without a rank"}${r.record ? ` with ${recT(r.record)}` : ""}${po ? ` and went ${recT(po)} in the playoffs` : ph === "over" ? "" : " and wasn't in the playoffs"}.${best ? ` Our best score: <a href="${matchUrl(best.s.key)}">${best.r.ours} in ${H(best.s.short)}</a>.` : ""}`;
    return card(won && ph !== "over" ? "We won the event" : { out: "We are out of the playoffs", done: "The event is over", over: "No match of ours left to play" }[ph], say, [[eventUrl(), "Event brief"], [teamUrl(d.team), "Our numbers"], [`#/${S.ev}/rankings`, "Rankings"]], ourNumbers(d));
  }
  const card = (h, say, acts, body = "") => `<section class="qcard" id="plans" aria-labelledby="q-h"><h2 id="q-h">${h}</h2><p class="q-say">${say}</p><div class="actrow">${acts.map(([u, t], i) => `<a class="cmp-btn${i ? "" : " primary"}" href="${u}">${t}</a>`).join("")}</div>${body}</section>`;
  function firstCard(d) {
    const ph = phaseOf(d);
    return ph === "match" ? matchCard(d) : ph === "selection" || ph === "wait" ? pickCard(d, ph === "wait") : ph === "playoffs" ? openCard(d)
      : ph === "early" ? card("No matches yet", "The plan for our first match shows up here once The Blue Alliance has the schedule.", [[`#/${S.ev}/teams`, "Teams"], [`#/${S.ev}/schedule`, "Schedule"]]) : overCard(d, ph);
  }

  // ---------------------------------------------------------------- what the last match taught us
  function lastMatch(d) {
    let L = d.last_match || null;
    const s = (d.schedule || []).filter(resOf).pop(), r = s && resOf(s);
    if (s && (!L || (L.key !== s.key && s.time > L.time))) L = { key: s.key, short: s.short, won: r.won, tie: r.tie, ours: r.ours, theirs: r.theirs, lines: [], row: r.row };
    if (!L || L.ours == null || (!(L.lines || []).length && phaseOf(d) === "playoffs" && !d.next_playoff)) return "";          // (the first card says it)
    return `<section class="card lm" aria-labelledby="lm-h"><h2 id="lm-h">Last match: ${H(L.short)}, ${verb(L)} ${L.ours} to ${L.theirs}${s && s.key === L.key && s.comp_level === "qm" && r.rp != null ? `, ${r.rp} RP` : ""}${L.row ? CS.liveTag(L.row) : ""}</h2>
      ${(L.lines || []).length ? `<ul>${L.lines.map(x => `<li>${H(x)}</li>`).join("")}</ul>` : ""}<a class="lm-a" href="${matchUrl(L.key)}">Open ${H(L.short)}${CS.icon("chevR")}</a></section>`;
  }

  // ---------------------------------------------------------------- our matches in one strip: results, now, plans to come
  function strip(d) {
    const ps = plansOf(d), items = (d.schedule || []).length ? d.schedule : ps.map(p => ({ key: p.key, short: p.short, time: p.time, alliance: p.alliance }));
    if (!items.length) return "";
    let nowDone = ["out", "done", "over"].includes(phaseOf(d)) && !d.event?.asof;          // it's over: nothing left to mark
    const mark = `<li class="rl-now"><span>${d.event?.asof ? "replay" : fresh(d) ? "now" : "as of"}<b>${H(at(d, d.event?.now))}</b></span></li>`;
    const cells = items.map(s => {
      const r = resOf(s), i = ps.findIndex(p => p.key === s.key), pre = !r && !nowDone ? (nowDone = true, mark) : "";
      if (r) { const t = `${s.label || s.short}: ${verb(r)} ${r.ours} to ${r.theirs} as ${s.alliance}${CS.isStream(r.row) ? ", score from the livestream" : ""}. Open the match`;
        return `<li><a class="rl-p ${s.alliance}" href="${matchUrl(s.key)}" title="${H(t)}" aria-label="${H(t)}"><span class="rl-k">${H(s.short)}</span>${tag(r)}<span class="rl-sc">${r.ours}–${r.theirs}</span>${r.row ? CS.liveTag(r.row) : ""}</a></li>`; }
      const p = ps[i], g = p?.queue?.mode === "goal", when = at(d, p?.start_est || s.time);
      if (!p) return `${pre}<li><a class="rl-m later ${s.alliance || ""}" href="${matchUrl(s.key)}"><span class="rl-k">${H(s.short)}<small>${H(when)}</small></span><span class="rl-r">${W.wp5(s.win_prob)}</span></a></li>`;
      return `${pre}<li><button type="button" id="rt-${i}" class="rl-m upc ${p.alliance}${i === S.tab ? " on" : ""}" data-i="${i}" aria-pressed="${i === S.tab}" aria-controls="plans" title="${H(`${p.label || p.short}: we are ${p.alliance}, we win ${W.wp5(p.prediction?.win_prob)}. Show its plan`)}">
        <span class="rl-k">${H(p.short)}<small>${H(when)}</small></span><span class="rl-r"><b>${W.wp5(p.prediction?.win_prob)}</b>${g ? `<span class="rpg" title="Play for the ${H(W.bonus(p.queue.lever?.bonus))} RP">RP</span>` : ""}</span></button></li>`;
    }).join("") + (nowDone ? "" : mark);
    // the ranking's record: a match that doesn't count for it (or isn't in it yet) is said, so the strip and the record agree
    const rec = me(d).record, po = playoffs(d), n = (d.schedule || []).filter(s => s.comp_level === "qm" && s.played && s.result).length, k = String(rec || "").split("-").reduce((a, x) => a + (+x || 0), 0), odd = rec && n > k ? ` (${n - k} more not in the ranking)` : "";
    return `<nav class="ourm" aria-label="Our matches"><div class="rl-h"><h2>Our matches</h2><span class="muted">${[rec ? `${H(rec)} in quals${odd}` : "", po ? `${po} in playoffs` : ""].filter(Boolean).join(", ")}</span></div><ol class="rl">${cells}</ol></nav>`;
  }

  // ---------------------------------------------------------------- the open plan's folds: the field and points per period; defense, autos, climbs
  const fold = (id, title, sum, body, open) => `<details class="fold card dsec" id="sec-${id}" data-sec="${id}"${open ?? isOpen(id) ? " open" : ""}><summary><b>${title}</b><span class="fold-s">${sum}</span></summary><div class="ds-b">${body}</div></details>`;
  function planFolds(d) {
    const p = plansOf(d)[S.tab]; if (!p) return "";
    const sc = p.prediction?.score, more = planDetails(d, p);
    return fold("field", "Field and score by period", sc ? `we expect ${n0(sc[p.alliance]?.mean)} to ${n0(sc[other(p.alliance)]?.mean)}` : "", `<div id="pf"></div>`) + (more ? fold("more", "Defense, autos and climbs", "every option for this match", more) : "");
  }
  /** drawn when the fold is opened. The field file knows every match up to this one: in replay that is more than was known then, so only the bars show */
  async function fillField(d, was) {
    const box = document.getElementById("pf"), p = plansOf(d)[S.tab], my = S; if (!box || box.dataset.key === p.key) return;
    box.dataset.key = p.key; if (!keep("pf", was)) box.innerHTML = `<div class="muted small" role="status">Loading…</div>`;
    const [mp, calib] = await Promise.all([api(`${S.ev}/mp/${p.key}.json`).catch(() => null), CS.mpCalib(S.ev)]);
    if (S !== my || !box.isConnected || box.dataset.key !== p.key) return;
    box.innerHTML = `<div class="pf-p">${CS.matchPeriods(null, { sim: p }) || `<p class="muted small">No points per period for this match yet.</p>`}</div>`;
    if (!mp || !mp.robots) return;
    const el = document.createElement("div"), asof = d.event?.asof; box.append(el);
    if (asof && !(mp.as_of <= asof)) el.innerHTML = `<p class="muted small">The field view uses matches from after this replay time, so it's left out.</p>`;
    else CS.matchField(el, mp, { sim: p, us: d.team, asof, calib });
  }
  function planDetails(d, p) {
    const pd = p.plan || {}, us = p.teams?.[p.alliance] || [], all = pd.defend || [], defs = all.filter(x => (x.expected_gain_fuel ?? 0) >= 2), small = all.filter(x => !defs.includes(x)), kept = all.find(x => x.rate_retained)?.rate_retained;
    const D = defs.map(x => `<a class="lrow" href="#/${S.ev}/selection/defense/${x.target}"><span class="lr-m"><b>Defend ${tn(x.target)} in ${H(W.shifts(x.when))}</b><small>${[x.where?.zone_ours ? `${H(x.where.zone_ours)}${x.where.share ? `, ${pct(x.where.share)} of the FUEL we saw it make` : ""}` : "no trusted shot locations yet"].join("")}</small></span><span class="lr-v">${n0(x.expected_gain_fuel)}<small>${x.basis === "measured" ? "measured" : "assumption"}</small></span></a>`).join("");
    const hist = p.queue?.auto?.history || {}, mu = pd.auto?.matchups || [];
    const A = mu.map(x => `<tr><td><a href="${teamUrl(x.team)}"><b>${tn(x.team)}</b></a> <span class="muted small">${us.includes(x.team) ? "us" : "them"}</span></td><td class="num">${n0(x.expected_fuel)}</td><td>${H(CS.say.start(p.robots?.[x.team]?.start)) || "–"}</td><td class="num">${(hist[x.team] || []).map(h => `<span title="${H(h.match)}">${n0(h.alliance_auto)}</span>`).join(", ") || "–"}</td></tr>`).join("");
    const cl = (pd.endgame || []).filter(x => (x.p_any || 0) >= .05).map(x => `${tn(x.team)} (${us.includes(x.team) ? "us" : "them"}) ${pct(x.p_any)}`);
    if (!D && !A && !cl.length) return "";
    return `<div><h3 class="first">Whom to defend, by FUEL denied ${CS.help(`What the target scores while its hub is on, times what a defender takes away. Until defense is measured at this event that part is an assumption: ${kept ? `a defended robot keeps about ${pct(kept)} of its shot rate, and ` : ""}the defender is on it 70% of the time.`, "How FUEL denied is worked out")}</h3>${D ? `<div class="lrows q-wrap">${D}</div>` : `<p class="muted small">No opponent is worth a defender: each would lose under 2 FUEL.</p>`}${D && small.length ? `<p class="muted small">Not worth it, under 2 FUEL: ${small.map(x => tn(x.target)).join(", ")}</p>` : ""}</div>
      <div>${A ? `<h3>Autos</h3><div class="tablewrap"><table class="mini"><thead><tr><th>Team</th><th class="num">FUEL we expect</th><th>Starts, seen from our driver station</th><th class="num">Its alliance's last 4</th></tr></thead><tbody>${A}</tbody></table></div>` : ""}<h3>Climbs</h3><p class="small">${cl.length ? H(cl.join(", ")) : "Nobody in this match usually climbs."}</p></div>`;
  }

  // ---------------------------------------------------------------- how our event is going
  const LAB = { cycle_s: "Cycle time (s)", accuracy: "Accuracy", fire_rate: "Fire rate (FUEL a second)", auto_fuel: "Auto points in our rating", teleop_fuel: "Teleop points in our rating", volley_size: "Average volley (FUEL)", on_move_rate: "Shoots while driving", climb: "Climbs", dead_rate: "Matches we stopped in" };
  const LOW = new Set(["cycle_s", "dead_rate"]), PCTS = new Set(["accuracy", "climb", "on_move_rate", "dead_rate"]);
  const levText = (l, v) => v == null ? "–" : PCTS.has(l.name) ? pct(v) : n0(v, /^(auto|teleop)_/.test(l.name) ? 0 : 1);
  // the worker says what to work on first (most points to gain); the numbers next to it are the ones on the Teams page (its fields)
  const FIELD_OF = { cycle_s: "cycle", accuracy: "acc", fire_rate: "fire", auto_fuel: "auto", teleop_fuel: "teleop", on_move_rate: "on_move", climb: "climb", dead_rate: "stops" };
  function leversOf(d) {
    const F = (CS.teams && CS.teams.fields) || [], sc = (S && S.scout) || {};
    return (d.our_team?.levers || []).filter(l => l.gap_rank != null).sort((a, b) => a.gap_rank - b.gap_rank).map(l => {
      const f = F.find(x => x.id === FIELD_OF[l.name]), all = !f ? [] : (d.ratings || []).map(r => ({ t: r.team, m: f.get({ sc: sc[r.team] || null, blend: r.blend, coverage: r.coverage }) })).filter(x => x.m && x.m.v != null), me = all.find(x => x.t === d.team);
      const l3 = all.filter(x => x.m.n == null || x.m.n >= 3).sort((a, b) => LOW.has(l.name) ? a.m.v - b.m.v : b.m.v - a.m.v), h = l3.length >> 1; if (!me || l3.length < 4) return l;
      return { ...l, ours: me.m.v, n_eff: me.m.n ?? null, event_best: l3[0].m.v, event_best_team: l3[0].t, event_median: l3.length % 2 ? l3[h].m.v : (l3[h - 1].m.v + l3[h].m.v) / 2 };
    });
  }
  /** our rating with its trend, and the biggest thing to work on */
  function ourNumbers(d) {
    const r = me(d), b = r.blend || {}, tr = (d.our_team?.trend || []).filter(x => x.blend_total != null), lv = leversOf(d)[0], pl = b.total == null ? null : 1 + d.ratings.filter(x => (x.blend?.total ?? -1) > b.total).length;
    return `${b.total != null ? `<div class="oe-row">${CS.term("rating")} for ${tn(d.team)} <b>${n0(b.total)}</b> <small class="muted">± ${n0(b.sd)}, ${pl > 1 ? W.ord(pl) + " " : ""}best here</small> ${covPill(r.coverage || null)}</div>` : ""}
      ${tr.length >= 2 ? `<div class="oe-spark">${spark(tr, "blend_total")}<div class="small muted">${n0(tr[0].blend_total)} after ${H(tr[0].short)}, ${n0(tr[tr.length - 1].blend_total)} after ${H(tr[tr.length - 1].short)}</div></div>` : ""}
      ${lv ? `<div class="oe-lever"><span class="muted small">Most to gain</span><div><b>${H(LAB[lv.name] || lv.name)}</b> ${levText(lv, lv.ours)}, best here ${levText(lv, lv.event_best)} (${tn(lv.event_best_team)})</div><button type="button" class="linkbtn" data-open="levers">What to work on</button></div>` : ""}`;
  }
  function ourEvent(d) {
    const r = me(d), pj = r.projection || {}, done = qualsDone(d), po = playoffs(d), N = (d.ratings || []).length, ev = d.event || {};
    if (!r.team) return "";
    const F = [[done ? "Quals rank" : "Rank now", r.rank ?? "–", N ? ` of ${N}` : ""], ["Quals", H(r.record || "–"), r.rp != null ? ` ${W.plural(Math.round(r.rp), "RP", "RP")}` : ""],
      ...(done ? (po ? [["Playoffs", po, ""]] : []) : pj.rank_p10 != null ? [["Likely finish", pj.rank_p10 === pj.rank_p90 ? W.ord(pj.rank_p10) : `${pj.rank_p10} to ${pj.rank_p90}`, ""], ["Top 8", W.wp5(pj.p_top8), " odds"]] : [])];
    return `<section class="side card" aria-labelledby="oe-h"><h2 id="oe-h">Our event</h2><dl class="oe">${F.map(([k, v, s]) => `<div><dt>${k}</dt><dd>${v}<small>${s}</small></dd></div>`).join("")}</dl>
      ${done ? "" : `<div class="oe-row muted">${ev.quals_played ?? "–"} of ${ev.quals_total ?? "–"} quals posted${pj.rp_mean != null ? `. At the end we expect ${n0(pj.rp_mean)} RP, ${n0(pj.rs_mean, 2)} a match.` : "."}</div>`}${ourNumbers(d)}<a class="lm-a" href="${eventUrl()}">Our event on one page${CS.icon("chevR")}</a></section>`;
  }
  function spark(pts, key, w = 260, h = 48) {
    const v = pts.map(p => p[key]), lo = Math.min(...v), sp = Math.max(...v) - lo || 1, X = i => 4 + i / (pts.length - 1) * (w - 8), Y = y => h - 4 - (y - lo) / sp * (h - 8);
    return `<svg viewBox="0 0 ${w} ${h}" class="spark" preserveAspectRatio="none" role="img" aria-label="${n0(v[0], 1)} to ${n0(v[v.length - 1], 1)}"><polyline fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" points="${v.map((y, i) => X(i).toFixed(1) + "," + Y(y).toFixed(1)).join(" ")}"/></svg>`;
  }

  // ---------------------------------------------------------------- what to work on, for the pit
  function lever(l) {
    const low = LOW.has(l.name), vals = [l.ours, l.event_best, l.event_median].filter(v => v != null), lo = Math.min(...vals) * .9, hi = Math.max(...vals) * 1.05, x = v => ((v - lo) / (hi - lo || 1) * 100).toFixed(1) + "%", mid = levText(l, l.event_median), better = low ? l.ours <= l.event_median : l.ours >= l.event_median;
    return `<div class="lev"><div class="lh"><b>${H(LAB[l.name] || l.name)}</b><span class="lv-ours">${levText(l, l.ours)}</span><span class="small muted">${mid === levText(l, l.ours) ? "right in the middle" : `${better ? "better" : "worse"} than most (middle ${mid})`}, best ${levText(l, l.event_best)} by <a href="${teamUrl(l.event_best_team)}">${tn(l.event_best_team)}</a>${l.n_eff != null ? `. From ${W.plural(Math.round(l.n_eff), "match", "matches")}${l.n_eff < 3 ? ": a hint only" : ""}` : ""}</span></div>
      <div class="ltrack" aria-hidden="true"><i class="med" style="left:${x(l.event_median)}"></i><i class="best" style="left:${x(l.event_best)}"></i><i class="we" style="left:${x(l.ours)}"></i></div></div>`;
  }
  function levers(d) {
    // FUEL per match: the credited count, like on our team page
    const pm = Object.fromEntries((((S.scout || {})[d.team]?.video?.made_pm || {}).per_match || []).map(x => [x.m, x.made])), l = leversOf(d), tr = (d.our_team?.trend || []).map(x => ({ ...x, fuel_made: pm[x.short] ?? x.fuel_made })).filter(x => x.fuel_made != null); if (!l.length) return "";
    return `<div class="small muted lv-legend"><span class="lk"><i class="we"></i>us</span><span class="lk"><i class="med"></i>the middle team</span><span class="lk"><i class="best"></i>the best</span></div>${l.map(lever).join("")}
      ${tr.length >= 2 ? `<div class="oe-spark"><h3>FUEL we made, match by match, in ${W.plural(tr.length, "tracked match", "tracked matches")}</h3>${spark(tr, "fuel_made")}<div class="small muted">${n0(tr[0].fuel_made)} in ${H(tr[0].short)}, ${n0(tr[tr.length - 1].fuel_made)} in ${H(tr[tr.length - 1].short)}</div></div>` : ""}`;
  }

  // ---------------------------------------------------------------- all our matches
  function schedule(d) {
    const ps = plansOf(d);
    return `<div class="tablewrap"><table class="sched"><thead><tr><th>Match</th><th data-pri="800">Time</th><th data-pri="700">We are</th><th data-pri="500">With</th><th data-pri="600">Against</th><th class="num" data-pri="650">We win</th><th data-pri="900">Result</th><th class="num" data-pri="400">RP</th></tr></thead><tbody>${(d.schedule || []).map(s => {
      const r = resOf(s), i = ps.findIndex(p => p.key === s.key), rp = s.comp_level && s.comp_level !== "qm" ? "" : r && r.rp != null ? r.rp : s.bonus_probs?.rp_mean != null ? `<span class="muted" title="expected">${n0(s.bonus_probs.rp_mean, 1)}</span>` : "";
      return `<tr class="${ps[S.first]?.key === s.key ? "nextrow" : ""}"><td><a href="${matchUrl(s.key)}"><b>${H(s.short)}</b></a></td><td>${H(fmtDay(s.time))}</td><td><span class="adot ${s.alliance}" aria-hidden="true"></span> ${H(s.alliance || "")}</td><td>${teamLinks(s.partners)}</td><td>${teamLinks(s.opponents)}</td>
        <td class="num">${W.wp5(s.win_prob)}</td><td>${r ? `${tag(r)} ${r.ours}–${r.theirs}${r.row ? CS.liveTag(r.row) : ""}` : i >= 0 ? `<button type="button" class="linkbtn" data-i="${i}">Show the plan</button>` : `<span class="muted">not played</span>`}</td><td class="num">${rp}</td></tr>`; }).join("")}</tbody></table></div>`;
  }

  // ---------------------------------------------------------------- every team by our rating, as of this moment
  const COLS = [["rank", "Rank", r => r.rank, "num"], ["team", "Team", r => +tn(r.team), ""], ["rec", "Record", r => parseInt(r.record) || 0, "num"], ["bt", "Our rating", r => r.blend?.total, "num bld"], ["et", "EPA", r => r.epa?.total, "num"], ["df", "Difference", r => r.disagree?.diff, "num"],
    ["ba", "Auto", r => r.blend?.auto, "num g2"], ["bo", "Teleop", r => r.blend?.teleop, "num g2"], ["be", "Climb", r => r.blend?.endgame, "num g2"], ["vn", "Video", r => r.coverage?.n, ""], ["pr", "Likely finish", r => r.projection?.rank_mean, ""], ["t8", "Top 8", r => r.projection?.p_top8, "num"]];
  function ratings(d) {
    const rows = d.ratings || [], N = rows.length, done = qualsDone(d), climbs = rows.some(r => (r.blend?.endgame || 0) >= 1), cols = COLS.filter(c => (climbs || c[0] !== "be") && !(done && c[0] === "pr"));
    const key = S.sort.k, col = cols.find(c => c[0] === key) || cols[0], sorted = [...rows].sort((a, b) => ((col[2](a) ?? -1e9) - (col[2](b) ?? -1e9)) * S.sort.dir), L = v => ((v - 1) / Math.max(1, N - 1) * 100).toFixed(1);
    const cell = { rank: r => r.rank ?? "–", team: r => `<a href="${teamUrl(r.team)}"><b>${tn(r.team)}</b> <span class="muted nick">${H(r.nickname)}</span></a>`, rec: r => H(r.record), bt: r => `${n0(r.blend?.total)}<small class="muted"> ±${n0(r.blend?.sd)}</small>`, et: r => n0(r.epa?.total),
      df: r => { const v = r.disagree?.diff == null ? null : Math.round(r.disagree.diff); return v == null ? "" : `<span class="${r.disagree.flag ? "q-flag" : "muted small"}"${r.disagree.flag ? ` title="They disagree by more than 15 points: treat both with care"` : ""}>${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)}</span>`; },
      ba: r => n0(r.blend?.auto), bo: r => n0(r.blend?.teleop), be: r => n0(r.blend?.endgame), vn: r => covPill(r.coverage, { short: true }), t8: r => done && (r.projection?.p_top8 === 0 || r.projection?.p_top8 === 1) ? (r.projection.p_top8 ? "yes" : "no") : W.wp5(r.projection?.p_top8),
      pr: r => { const p = r.projection; return !p ? "" : `<div class="prcell"><div class="prb"><i class="rg" style="left:${L(p.rank_p10)}%;width:${Math.max(1, L(p.rank_p90) - L(p.rank_p10))}%"></i><i class="mn" style="left:${L(p.rank_mean)}%"></i></div><span class="small">${p.rank_p10} to ${p.rank_p90}</span></div>`; } };
    return `<div class="tablewrap"><table class="rate"><thead><tr>${cols.map(c => `<th data-k="${c[0]}" class="${c[3]}${c === col ? " sorted" : ""}" aria-sort="${c === col ? (S.sort.dir > 0 ? "ascending" : "descending") : "none"}" tabindex="0">${c[1]}${c === col ? (S.sort.dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}</tr></thead>
      <tbody>${sorted.map(r => `<tr class="${r.team === d.team ? "usrow" : ""}">${cols.map(c => `<td class="${c[0] === "team" ? "tm" : c[3]}">${cell[c[0]](r)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }
  function ratingsHelp(d) {
    const vw = (d.ratings || []).map(r => r.video_weight || 0), src = d.model?.epa_source?.display === "statbotics" ? "from Statbotics" : "worked out here from official results, as of this moment";
    return CS.help(`<span class="hl"><b>${H(CS.terms.rating.name)}</b>: ${H(CS.terms.rating.how)} Here video is about ${Math.round(vw.reduce((a, b) => a + b, 0) / Math.max(1, vw.length) * 100)}% of the information.</span><span class="hl"><b>EPA</b>: ${H(CS.terms.epa.how)} These are ${src}.</span><span class="hl"><b>Difference</b>: our rating minus EPA.</span><span class="hl"><b>${H(CS.terms.coverage.name)}</b>: ${H(CS.terms.coverage.how)}</span>`, "How the ratings are made");
  }

  // ---------------------------------------------------------------- the win chance's track record: one honest line, the method behind "?"
  function trust(d) {
    const b = d.model?.backtest_asof; if (!b) return "";
    if (!b.n || b.n < (b.min_n || 8)) return `<section class="dmodel"><b>Can you trust the win %?</b> ${b.n ? `Only ${W.plural(b.n, "qual")} posted so far: too few` : "No quals posted yet:"} ${b.n ? "to check it, so " : ""}treat every number as a rough guide.</section>`;
    const f3 = v => v == null ? "–" : Number(v).toFixed(3), br = b.brier || {}, dx = b.blend_minus_epa, vi = b.video_increment, ci = x => x ? ` (90% sure it is between ${f3(-x.ci90[1])} and ${f3(-x.ci90[0])})` : "", sure = x => x && x.ci90[1] < 0 ? "better" : x && x.ci90[0] > 0 ? "worse" : "";
    const help = `<span class="hl">Checked on the ${b.n} quals posted by then (through ${H(b.through)}), each predicted only from the matches before it.</span>
      <span class="hl">Brier score, 0 is perfect and 0.250 is a coin flip: ours ${f3(br.blend)}, EPA ${f3(br.epa)}, ours without video ${f3(br.no_video)}.</span>
      ${dx ? `<span class="hl">Ours is ${f3(-dx.mean)} better than EPA${ci(dx)}: ${sure(dx) ? `measurably ${sure(dx)}` : "too close to call"}.</span>` : ""}${vi ? `<span class="hl">Video adds ${f3(-vi.mean)}${ci(vi)}: ${sure(vi) === "better" ? "a real gain" : "too little to be sure"}.</span>` : ""}
      ${b.auto_bias_recent ? `<span class="hl">Auto FUEL per alliance from ${H(b.auto_bias_recent.from)} to ${H(b.auto_bias_recent.to)} came out ${n0(Math.abs(b.auto_bias_recent.mean), 1)} ${b.auto_bias_recent.mean > 0 ? "above" : "below"} what we expected.</span>` : ""}
      <span class="hl">Not in it: defense, robots getting in each other's way, fouls per team.</span>`;
    return `<section class="dmodel"><b>Can you trust the win %?</b> Over ${b.n} quals it picked the winner ${pct(b.accuracy?.blend)} of the time, EPA ${pct(b.accuracy?.epa)}. Its odds were ${sure(dx) ? `measurably ${sure(dx)} than EPA's` : "too close to EPA's to call a winner"}. ${CS.help(help, "How the win % is checked")} ${b.rp?.text ? H(b.rp.text) : "The RP odds haven't been checked this way yet."}</section>`;
  }

  // ---------------------------------------------------------------- page
  function render(d, was) {
    const ph = phaseOf(d), sc = d.schedule || [], lv = leversOf(d), left = sc.filter(s => !resOf(s)).length;
    $app.innerHTML = `<div class="dash db${d.event?.asof ? " isreplay" : ""}"><h1 class="vh">Dashboard, ${H(d.event?.name || S.ev)}</h1>
      ${!d.event?.asof && S.lsrec && CS.liveRecorder ? CS.liveRecorder.line(S.lsrec, S.ev) : ""}
      <div class="db-grid"><div class="db-main">${firstCard(d)}${lastMatch(d)}${strip(d)}${ph === "match" ? `<div class="dsecs" id="pfolds">${planFolds(d)}</div>` : ""}</div>${["match", "wait", "playoffs"].includes(ph) ? `<div class="db-side">${ourEvent(d)}</div>` : ""}</div>
      <div class="dsecs">${sc.length ? fold("sched", "Every match of ours", `${sc.length - left} played${left ? `, ${left} to play` : ""}`, schedule(d)) : ""}${lv.length ? fold("levers", "What to work on", `most to gain: ${H(LAB[lv[0].name] || lv[0].name).toLowerCase()}`, levers(d)) : ""}
        ${(d.ratings || []).length ? fold("ratings", "All teams by our rating", W.plural(d.ratings.length, "team"), `<div class="ds-hl">${ratingsHelp(d)}</div><div id="rt">${ratings(d)}</div>`) : ""}</div>
      ${trust(d)}</div>`;
    const root = $app.querySelector(".db");
    if (ph === "match") fillMatch(d, was);
    else if (ph === "selection" || ph === "wait") {      // the list may still be loading, and other people edit it
      const again = () => { const x = document.getElementById("plans"); if (x && x.isConnected) x.outerHTML = firstCard(d); }, on = e => { if (!e.detail || !e.detail.ev || e.detail.ev === S.ev) again(); };
      if (CS.picks && !CS.picksNow(S.ev)) CS.picks(S.ev).then(again, () => { });
      document.addEventListener("cs:picklist", on); cleanup.push(() => document.removeEventListener("cs:picklist", on));
    }
    wireFolds(d, was); seeLast();
    const sort = th => { const k = th.dataset.k; S.sort = S.sort.k === k ? { k, dir: -S.sort.dir } : { k, dir: ["rank", "team", "pr"].includes(k) ? 1 : -1 }; document.getElementById("rt").innerHTML = ratings(d); document.querySelector(`#rt th[data-k="${k}"]`)?.focus(); };
    root.onclick = e => {
      const x = e.target.closest("[data-i], [data-copy], [data-print], [data-open], th[data-k]"); if (!x) return;
      if (x.dataset.i) show(d, +x.dataset.i);
      else if (x.dataset.open) { const s = document.getElementById("sec-" + x.dataset.open); if (s) { s.open = true; s.scrollIntoView({ block: "start" }); } }
      else if (x.dataset.k) sort(x);
      else if (x.dataset.print != null) S.brief.then(b => CS.print(CS.matchBriefEl(b, { size: "print" }), `${b.short} brief, ${d.event?.name || S.ev}`), () => { });
      else CS.copy(Promise.all([S.brief, S.link]).then(([b, u]) => CS.matchBriefText(b) + (u ? "\n" + u : "")), x);
    };
    root.onkeydown = e => {
      const b = e.target.closest(".rl-m.upc"), th = e.target.closest("th[data-k]");
      if (th && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); sort(th); }
      const to = b && { ArrowRight: 1, ArrowLeft: -1 }[e.key], n = to && document.getElementById("rt-" + (+b.dataset.i + to)); if (n) { e.preventDefault(); show(d, +n.dataset.i); n.focus(); }
    };
  }
  /** phones: the strip is one row, moved so the last result is the first thing in it, or further when the open match would be out of sight */
  function seeLast() {
    const rl = document.querySelector(".rl"), l = rl && [...rl.querySelectorAll(".rl-p")].pop(), on = rl && rl.querySelector(".on"); if (!rl || rl.scrollWidth <= rl.clientWidth) return;
    const x = el => el.closest("li").offsetLeft - rl.offsetLeft, a = l ? x(l) : 0; rl.scrollLeft = on && x(on) + on.offsetWidth > a + rl.clientWidth ? x(on) - 40 : a;
  }
  function wireFolds(d, was) {
    document.querySelectorAll("details.dsec").forEach(x => { x.ontoggle = () => { setOpen(x.dataset.sec, x.open); if (x.open && x.dataset.sec === "field") fillField(d); }; if (x.open && x.dataset.sec === "field") fillField(d, was); });
  }
  /** put another match of ours in the first card (and in the address), and make sure the reader sees it */
  function show(d, i) {
    const p = plansOf(d)[i]; if (!p) return;
    S.tab = i; try { history.replaceState(null, "", `#/${S.ev}/dash/${S.ts || "live"}/${String(p.short || i).toLowerCase()}`); } catch (e) { }
    document.getElementById("plans").outerHTML = matchCard(d); document.getElementById("pfolds").innerHTML = planFolds(d);
    document.querySelectorAll(".rl-m.upc").forEach(b => { const on = +b.dataset.i === i; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
    fillMatch(d); wireFolds(d);
    const top = document.getElementById("plans"), y = top.getBoundingClientRect().top; if (y < 0 || y > innerHeight / 3) top.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  function injectStyle() {
    if (document.getElementById("dash-m-style")) return;
    const st = document.createElement("style"); st.id = "dash-m-style";
    st.textContent = `
.db { gap: 14px; }
/* the first card over the full width; below it our matches, with our event beside them */
.db-grid { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 14px; align-items: start; } .db-grid:not(:has(> .db-side)) { grid-template-columns: minmax(0, 1fr); }
.db-main { display: contents; } .db-main > * { grid-column: 1; min-width: 0; } .db-main > #plans { grid-column: 1 / -1; } .db-side { grid-column: 2; grid-row: 2 / span 3; min-width: 0; }
@media (max-width: 1000px) { .db-grid { grid-template-columns: minmax(0, 1fr); } .db-side { grid-column: 1; grid-row: auto; } }
/* Command layout (themes.css pins the schedule and the ratings open): the moment on the left, the numbers on the right; on very wide screens our event gets a column of its own */
@media (min-width: 1200px) {
  html[data-style][data-layout="command"] .dash.db { grid-template-columns: minmax(0, 1fr) minmax(0, 1.06fr); grid-template-rows: auto auto 1fr auto; grid-template-areas: "line line" "main side" "main secs" "model model"; }
  html[data-layout="command"] .db > .lsline { grid-area: line; } html[data-layout="command"] .db-main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  html[data-style][data-layout="command"] .db > .dsecs { display: grid; grid-area: secs; align-content: start; } html[data-style][data-layout="command"] :is(#sec-sched, #sec-levers, #sec-ratings) { grid-area: auto; }
  html[data-style][data-layout="command"] .side { display: block; } html[data-style][data-layout="command"] .side > .oe { grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); }
  html[data-style][data-layout="command"] #sec-sched .tablewrap { max-height: none; } html[data-layout="command"] :is(#sec-sched, #sec-ratings) > summary::after { display: none; }
}
@media (min-width: 1720px) { html[data-style][data-layout="command"] .dash.db { grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr) minmax(320px, .62fr); grid-template-rows: auto; grid-template-areas: "line line line" "main secs side" "model model model"; } }
@media (min-width: 1200px) { html[data-style][data-layout="command"] .dash.db:not(:has(.db-side)) { grid-template-columns: minmax(0, 1fr) minmax(0, 1.06fr); grid-template-rows: auto; grid-template-areas: "line line" "main secs" "model model"; } }
#plans, .dsec { scroll-margin-top: calc(var(--tb-h) + 12px); }
.db .dsec { padding: 0; } .dsec > summary { padding: 4px 16px; } .ds-b { padding: 0 16px 14px; } .dsecs { display: grid; gap: 10px; } .dsecs > * { min-width: 0; }
.ds-hl { display: flex; justify-content: flex-end; padding: 4px 0; }
/* the first card */
.q-m { display: grid; gap: 8px; } .q-m > * { min-width: 0; }
.q-top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; } .q-top h2 { margin: 0; font-size: var(--fs-t2); font-weight: 700; } .q-top .actrow { margin-left: auto; }
.q-wait { min-height: 460px; padding: 16px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--surface); }
.qcard { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-m); padding: 16px; display: grid; gap: 12px; } .qcard > * { min-width: 0; margin: 0; }
.dash .qcard h2 { margin: 0; font-size: var(--fs-t2); font-weight: 700; } .q-say { font-size: var(--fs-callout); line-height: 1.45; max-width: 70ch; text-wrap: pretty; }
.nb { white-space: nowrap; }
.q-cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 28px; } .q-cols > div { min-width: 0; } .q-cols h3:first-child, .dash h3.first { margin-top: 0; }
.q-cap { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; } .q-cap a { display: flex; align-items: baseline; gap: 6px; min-height: 44px; align-items: center; padding: 0 10px; border: 1px solid var(--line); border-radius: var(--r-p); color: var(--ink); text-decoration: none; }
.q-cap a:hover { border-color: var(--ink-3); } .q-cap small { color: var(--ink-2); } .q-cap b { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 18px; }
.q-wrap .lr-m :is(b, small) { white-space: normal; }
.q-star { color: var(--accent); } .q-star svg { width: 14px; height: 14px; vertical-align: -2px; }
.q-flag { color: var(--caution); font-weight: 700; }
/* last match */
.lm { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 16px; align-items: baseline; } .dash .lm h2 { margin: 0; } .lm ul { margin: 0; padding-left: 18px; display: grid; gap: 3px; grid-column: 1 / -1; line-height: 1.45; }
.lm-a { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-foot); font-weight: 600; } .lm-a svg { width: 13px; height: 13px; }
/* our matches: one strip, results then now then plans */
.ourm { display: grid; gap: 8px; min-width: 0; } .rl-h { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; font-size: var(--fs-foot); } .dash .rl-h h2 { margin: 0; }
.rl { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; } .rl > li { display: flex; }
.rl-p, .rl-m { display: flex; flex-direction: column; justify-content: space-between; gap: 2px; min-height: 52px; padding: 5px 10px 7px; border: 1px solid var(--line); border-top: 3px solid var(--line-strong); border-radius: var(--r-p); background: var(--surface); color: var(--ink); text-decoration: none; font: inherit; text-align: left; }
.rl-p { display: grid; grid-template-columns: auto auto; gap: 2px 8px; align-items: center; align-content: space-between; background: transparent; } .rl-p .res { justify-self: end; } .rl-p .rl-sc { grid-column: 1 / -1; font-size: var(--fs-foot); color: var(--ink-2); font-variant-numeric: tabular-nums; white-space: nowrap; } .rl-p .livetag { grid-column: 1 / -1; margin: 0; }
.rl-p.red, .rl-m.red { border-top-color: var(--red-fill); } .rl-p.blue, .rl-m.blue { border-top-color: var(--blue-fill); } .rl-p:hover, .rl-m:hover { border-color: var(--ink-3); } .rl-p.red:hover, .rl-m.red:hover { border-top-color: var(--red-fill); } .rl-p.blue:hover, .rl-m.blue:hover { border-top-color: var(--blue-fill); }
.rl-m.later { background: transparent; border-style: dashed; border-top-style: solid; color: var(--ink-2); }
.rl-k { font-size: var(--fs-foot); font-weight: 650; display: flex; gap: 6px; align-items: baseline; white-space: nowrap; } .rl-k small { font-weight: 400; color: var(--ink-2); font-size: var(--fs-cap); }
.rl-r { display: flex; gap: 6px; align-items: center; font-size: var(--fs-cap); } .rl-r b { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 18px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; }
.rl-m.upc { cursor: pointer; } .rl-m.upc.on { background: var(--accent-tint); border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); } .rl-m.upc.on.red { border-top-color: var(--red-fill); } .rl-m.upc.on.blue { border-top-color: var(--blue-fill); }
.rl-now { padding: 0 4px; } .rl-now span { border-left: 2px solid var(--accent); padding-left: 8px; display: flex; flex-direction: column; justify-content: center; font-size: var(--fs-cap); font-weight: 600; color: var(--ink-2); white-space: nowrap; } .rl-now b { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: var(--fs-body); font-weight: 700; color: var(--ink); font-variant-numeric: tabular-nums; }
.isreplay .rl-now span { border-color: var(--caution); color: var(--caution); }
.rpg { font-size: 11px; font-weight: 700; color: var(--caution); border: 1px solid var(--caution-line); border-radius: var(--r-tag); padding: 0 4px; line-height: 15px; background: var(--surface); }
/* our event */
.oe { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 12px; margin: 0 0 10px; } .oe div { min-width: 0; } .oe dt { font-size: var(--fs-cap); color: var(--ink-2); } .oe dd { margin: 0; font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 24px; font-weight: 700; line-height: 1.1; font-variant-numeric: tabular-nums; white-space: nowrap; } .oe dd small { font-family: var(--font); font-stretch: normal; font-size: var(--fs-cap); font-weight: 400; color: var(--ink-2); }
.oe-row { font-size: var(--fs-foot); padding: 8px 0; border-top: 1px solid var(--line); } .oe-spark { padding: 0 0 8px; } .oe-spark .spark { width: 100%; height: 40px; display: block; }
.oe-lever { font-size: var(--fs-foot); padding-top: 8px; border-top: 1px solid var(--line); display: grid; gap: 2px; } .qcard .oe-spark { max-width: 420px; }
.linkbtn { justify-self: start; background: none; border: 0; padding: 4px 0; min-height: 28px; color: var(--ink); font-weight: 600; text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 2px; } button.linkbtn:hover { background: none; text-decoration-color: currentColor; }
/* what to work on */
.lev { padding: 7px 0; } .lh { display: flex; gap: 2px 8px; align-items: baseline; flex-wrap: wrap; font-size: var(--fs-foot); } .lv-ours { font-weight: 700; }
.ltrack { position: relative; height: 6px; background: var(--surface-3); border-radius: 3px; margin: 8px 0 2px; } .ltrack i, .lk i { position: absolute; top: -4px; width: 2px; height: 14px; margin-left: -1px; border-radius: 1px; }
.ltrack .med, .lk .med { background: var(--ink-3); } .ltrack .best, .lk .best { background: transparent; border: 2px solid var(--ink); width: 8px; margin-left: -4px; border-radius: 2px; } .ltrack .we, .lk .we { width: 12px; height: 12px; top: -3px; border-radius: 50%; margin-left: -6px; background: var(--accent-fill); box-shadow: 0 0 0 2px var(--surface); }
.lk { position: relative; display: inline-block; padding-left: 16px; margin-right: 14px; } .lk i { left: 6px; top: 1px; } .lk .we { top: 3px; }
.dmodel { padding: 10px 14px; border: 1px dashed var(--line-strong); border-radius: var(--r-m); font-size: var(--fs-foot); line-height: 1.6; color: var(--ink-2); } .dmodel b { color: var(--ink); }
.pf-p { max-width: 760px; margin-bottom: 14px; }
@media (max-width: 760px) {
  .q-cols { grid-template-columns: minmax(0, 1fr); } .dsec > summary { padding: 2px 12px; } .ds-b { padding: 0 12px 12px; } .dash.db .card.lm, .dash.db .card.side, .qcard { padding: 12px; }
  .rl { flex-wrap: nowrap; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none; margin-right: calc(-1 * var(--gut)); padding-right: var(--gut); } .rl::-webkit-scrollbar { display: none; } .rl > li { flex: none; }
}
@media (max-width: 480px) { .q-top h2 { font-size: var(--fs-t3); } .q-top .actrow { gap: 6px; } .q-top .actrow > * { padding: 6px 10px; font-size: var(--fs-foot); } .q-top .actrow svg { display: none; } }
@media (pointer: coarse) { .linkbtn, .lm-a { min-height: 44px; } :is(.q-say, .db td, .lev) a:not([class]) { position: relative; } :is(.q-say, .db td, .lev) a:not([class])::after { content: ""; position: absolute; inset: -14px -8px; } }
@media print { .ourm, #sec-ratings { break-inside: avoid; } }`;
    document.head.appendChild(st);
  }

  // The recorder line: its own timer (15 s while the recorder is starting or has a message to show, else 60 s), inserted when it
  // wasn't there at load, removed (not hidden) when the recorder has nothing to say.
  function recorderLine(ev, d) {
    if (!CS.liveRecorder || d.event?.asof) return;
    const my = S; let tm = 0, dead = false;
    const fast = st => !!st && (st.state === "starting" || (st.state === "recording" && !!st.message));
    const tick = async () => {
      let st = null;
      try { st = await CS.liveRecorder.load(ev); } catch (e) { }
      if (dead || S !== my) return;
      if (st) {
        S.lsrec = st;
        const html = CS.liveRecorder.line(st, ev), db = document.querySelector(".db"), cur = db && db.querySelector(":scope > .lsline");
        if (!db) return;
        if (!html) { if (cur) cur.remove(); }
        else if (cur) cur.outerHTML = html;
        else { const h = db.querySelector(":scope > h1.vh"); if (h) h.insertAdjacentHTML("afterend", html); }
      }
      tm = setTimeout(tick, fast(st) ? 15000 : 60000);
    };
    tm = setTimeout(tick, S.lsrec ? (fast(S.lsrec) ? 15000 : 60000) : 300);
    cleanup.push(() => { dead = true; clearTimeout(tm); });
  }

  window.dashPage = async function (ev, ts) {
    const here = CS.here(); W = CS.say;
    if (ts === "live") ts = null;          // #/<ev>/dash/live/<plan> = the latest data with a plan open
    const my = S = { ev, ts, tab: 0, first: 0, sort: S && S.ev === ev ? S.sort : { k: "bt", dir: -1 } };
    injectStyle(); crumbs([[ev, `#/${ev}`], ["Dashboard"]]); $updated.textContent = "";      // this page's title even if its data fails to load
    const load = () => api(ts ? `${ev}/dash/${ts}.json` : `${ev}/dashboard.json`), liveP = ts ? null : api(`${ev}/event.json`).catch(() => null);
    // recorder status in parallel with the page data (its only fallback is event.json, which api() shares)
    const lsP = !ts && CS.liveRecorder ? CS.liveRecorder.load(ev).catch(() => null) : null;
    const [d, evj, sc] = await Promise.all([load(), liveP, ts ? api(`${ev}/scout/${ts}.json`).catch(() => null) : scoutData(ev)]);
    if (!here()) return;
    S.scout = Object.fromEntries(((sc && sc.teams) || []).map(t => [t.team, t]));
    if (evj) {
      S.live = Object.fromEntries((evj.matches || []).filter(m => [m.red, m.blue].every(a => a && a.score != null && a.score >= 0)).map(m => [m.key, m]));
      // the recorder line has its own timer (below); the first status is used when it arrives within a moment
      const late = {}, st = await Promise.race([lsP, new Promise(r => setTimeout(r, 250, late))]); if (st && st !== late) my.lsrec = st;
      if (!here()) return;
    }
    // the plan to open: the one in the address (q51, or its index), else the first one nobody has a score for yet
    const want = (location.hash.split("/")[4] || "").toLowerCase(), ps = plansOf(d), named = ps.findIndex(p => (p.short || "").toLowerCase() === want);
    S.first = ps.findIndex(p => !donePlan(d, p));            // -1: every plan here has been played
    S.tab = named >= 0 ? named : /^\d+$/.test(want) && +want < ps.length ? +want : S.first;
    CS.markActive && CS.markActive("dash");
    crumbs([[d.event?.name || ev, `#/${ev}`], ["Dashboard"]]);
    render(d, Object.fromEntries(["q-b", "pf"].map(id => [id, document.getElementById(id)])));
    // processing paused or resumed, the worker went quiet: the strip's "now" follows without a reload
    const onPr = () => { const n = document.querySelector(".rl-now"), t = document.createElement("div"); if (!n) return; t.innerHTML = strip(d); const m = t.querySelector(".rl-now"); if (m) n.replaceWith(m); };
    addEventListener("cs:processing", onPr); cleanup.push(() => removeEventListener("cs:processing", onPr));
    if (!ts) {   // live: refresh every 60s without losing scroll
      const iv = setInterval(async () => { if (document.querySelector("dialog[open]")) return;            // (a redraw would close what is being filled in)
        try { const n = await load(); if (JSON.stringify(n.event) !== JSON.stringify(d.event) || n.next_match?.key !== d.next_match?.key) return route(false);
        const e2 = evj && await api(`${ev}/event.json`); if (e2 && e2.updated !== evj.updated) return route(false);
        } catch (e) { } }, 60000);
      cleanup.push(() => clearInterval(iv));
      recorderLine(ev, d);
    }
  };
})();
