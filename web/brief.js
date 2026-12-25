"use strict";
/* brief.js: what matters about a match or a team in ten seconds. One object per match / team, drawn the same everywhere
 * (Dashboard, match page, team page, one printed page, a chat message), so no two pages can say different things.
 *   CS.matchBrief(ev, key, {asof, plan, d}) -> Promise<object>     d / plan: dashboard JSON and its plans[i], when the page has them
 *                                                      b.late = a promise while files are still coming: b is then complete, elements redraw themselves
 *   CS.matchBriefEl(b, {size: "card"|"full"|"print"}) -> element   card = top of a page, full = the brief page, print = one Letter page
 *   CS.matchBriefText(b) -> plain text for chat (about 800 characters)
 *   CS.teamBrief(ev, team, {asof, match}) -> Promise<object>;  CS.teamBriefEl(b, {size: "card"|"full"});  CS.teamBriefText(b)
 *   #/<ev>/brief[/<match>][/<replay ts>] = the page (no match: the event on one page)
 * Numbers: the win chance and scores are the simulator's (plans[].prediction), nothing else. Every line carries what it rests on
 * (basis) and keeps its reasons behind one tap. Replay (asof): only that moment's snapshot is read. Results, notes and files that
 * describe the whole event (t/, spec/, mp/) stay out. */
(function () {
  const H = s => esc(s), tn = num;
  const n0 = v => v == null ? "–" : String(Math.round(v));
  const cap = s => { const t = String(s || ""); return t ? t[0].toUpperCase() + t.slice(1) : ""; };
  // win and bonus odds go in 5% steps: the model is not finer than that. Files give 3 or 4 decimals: cut to 3 first, or one chance shows as two
  const wp5 = v => { const p = v == null ? null : Math.round(v * 1000) / 1000; return p == null ? "–" : p < 0.05 ? "<5%" : p > 0.95 ? ">95%" : Math.round(p * 20) * 5 + "%"; };
  const ord = n => { const t = n % 100; return n + (t > 10 && t < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"); };
  const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
  const other = a => a === "red" ? "blue" : "red";
  const plansOf = d => (d && (d.plans || (d.next_match ? [d.next_match] : []))) || [];
  const listed = a => a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
  const term = (k, fallback) => (CS.terms && CS.terms[k] && CS.terms[k].name) || fallback;
  // a clock time, with the day when it isn't the day the reader is on (the replayed day in replay)
  const clock = (ts, ref) => ts == null ? "–" : new Date(ts * 1000).toDateString() === new Date((ref || Date.now() / 1000) * 1000).toDateString()
    ? new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : fmtDay(ts);
  // notes, stars and the files that aren't kept on the device (the plan from before a match, where robots start) are extras: a slow or
  // missing server never holds the brief back, it is redrawn when they arrive
  const SOON = 250, soon = (p, late = null) => Promise.race([Promise.resolve(p).catch(() => null), new Promise(r => setTimeout(r, SOON, late))]);
  const file = p => api(p).catch(() => null);
  /** ["shift2", "shift4", "endgame"] (or s2, s4) -> "shifts 2+4 and endgame" */
  const shifts = ws => {
    const n = [], rest = [], at = w => (/^(auto|trans)/i.test(w) ? 0 : /^end/i.test(w) ? 2 : 1);
    for (const w of (ws || []).slice().sort((x, y) => at(x) - at(y))) { const m = /^s(?:hift)? ?(\d)$/.exec(String(w).toLowerCase()); if (m) n.push(m[1]); else rest.push(String(w).toLowerCase()); }
    const k = rest.filter(x => !/^end/.test(x));
    return listed([...k, ...(n.length ? [(n.length > 1 ? "shifts " : "shift ") + n.sort().join("+")] : []), ...rest.filter(x => !k.includes(x))]);
  };
  const PER = { auto: "auto", transition: "transition", s1: "shift 1", s2: "shift 2", s3: "shift 3", s4: "shift 4", endgame: "endgame" };
  const perKey = k => String(k || "").toLowerCase().replace("shift", "s");
  const BONUS = { energized: "ENERGIZED", supercharged: "SUPERCHARGED", traversal: "TRAVERSAL" };
  /** the planned time, and the running estimate of it (the first there is; hours off = an old estimate): {time, est, late in min} */
  const startAt = (time, ...said) => { const s = said.find(Boolean), est = s && time && Math.abs(s - time) < 4 * 3600 ? s : null; return { time: time || null, est: est || time || null, late: est ? Math.round((est - time) / 60) : 0 }; };
  /** has it passed? Up to 6 min after the start it is being played: "now"; after that somebody is waiting for a result: "due" */
  const passed = (est, now) => { const s = (now || Date.now() / 1000) - est; return !est || s <= 30 ? "" : s < 360 ? "now" : "due"; };
  CS.say = { wp5, ord, plural, listed, clock, shifts, startAt, passed, bonus: k => BONUS[k] || k || "" };       // for the pages around a brief
  /** the teams worth picking, best first: the Picklist page's own order (CS.pickOrder, picks.js; group = our 1st and 2nd picks), else our
   *  rating; without us and do-not-pick.  P = CS.picks() */
  CS.bestPicks = (d, P, ev) => {
    const l = ev && CS.pickOrder && CS.pickOrder(ev), at = new Set(((d && d.ratings) || []).map(r => r.team)), ok = (l || []).filter(x => at.has(x.team) && x.team !== d.team && !(P && P.dnp && P.dnp.has(x.team)));
    if (ok.length) return { ordered: ok.some(x => x.group !== "rest") || !!(P && (P.order || []).length), list: ok.map(x => x.team), group: Object.fromEntries(ok.map(x => [x.team, x.group])) };
    const all = ((d && d.ratings) || []).slice().sort((x, y) => ((y.blend || {}).total ?? -1) - ((x.blend || {}).total ?? -1)).map(r => r.team), order = P && P.order && P.order.length ? P.order.filter(t => all.includes(t)) : null;
    return { ordered: !!order, group: {}, list: (order ? [...order, ...all.filter(t => !order.includes(t))] : all).filter(t => t !== d.team && !(P && P.dnp && P.dnp.has(t))) };
  };

  // ---------------------------------------------------------------- what we know about one robot
  const covOf = c => !c || !c.n ? { t: "no video", tier: "none", n: 0 } : { t: `video ${c.n}${c.of ? "/" + c.of : ""}`, tier: c.tier || (c.n < 3 ? "grey" : "fact"), n: c.n };
  /** what it does while its hub is off, with how often we saw it: "passes FUEL (about 60 a minute, 6 matches)", "unclear, it varied (6 matches)" */
  const habit = o => { if (!o || !o.text) return ""; const t = o.unclear && /no clear job/.test(o.text) ? "unclear, it varied" : o.text, n = o.n ? plural(o.n, "match", "matches") : "";
    return !n || /\d+ (of|match)/.test(t) ? t : /\)$/.test(t) ? `${t.slice(0, -1)}, ${n})` : `${t} (${n})`; };
  const offText = o => o && !o.unclear ? habit(o) : "";
  CS.say.habit = habit;
  const newestNote = (N, team, asof) => {
    const l = ((N && N.byTeam && N.byTeam[team]) || []).filter(x => x && x.text && !(asof && x.created_at > asof)).sort((a, b) => b.created_at - a.created_at);
    return l.length ? { text: l[0].text, by: (l[0].author && l[0].author.display_name) || "a scout", at: l[0].created_at, more: l.length - 1 } : null;
  };
  /** notes and star / do-not-pick marks onto the robots: at build time, and again (now: from what's in memory) when they changed */
  async function people(b, now) {
    const [N, P] = now && CS.notesNow && CS.picksNow ? [CS.notesNow(b.ev), CS.picksNow(b.ev)] : await Promise.all([CS.notesAll ? soon(CS.notesAll(b.ev)) : null, CS.picks ? soon(CS.picks(b.ev)) : null]);
    const pk = P || (CS.picksNow && CS.picksNow(b.ev)) || null, on = (s, t) => !!(s && s.has && s.has(t));
    for (const r of b.robots || [b]) {
      if (N) r.note = newestNote(N, r.team, b.asof);
      // marks are the team's list as it is now; the reason is a note like any other, so replay leaves it out
      if (pk) { r.star = on(pk.stars, r.team); r.dnp = on(pk.dnp, r.team); r.reason = (!b.asof && pk.reasons && pk.reasons[r.team]) || null; }
    }
    if (N && b.key) b.notes = ((N.byMatch && N.byMatch[b.key]) || []).filter(x => x && x.text && !(b.asof && x.created_at > b.asof))
      .sort((a, c) => c.created_at - a.created_at).slice(0, 2).map(x => ({ text: x.text, by: (x.author && x.author.display_name) || "a scout", at: x.created_at }));
    return b;
  }

  // ---------------------------------------------------------------- match brief: the object
  /** the plan as it stood before a match that has been played: the newest snapshot from before its start that has it */
  async function planBefore(ev, key, time, asof) {
    const ix = await file(`${ev}/dash/index.json`), ts = (ix || []).map(x => x.ts).filter(t => t <= Math.min(time, asof || Infinity)).slice(-2).reverse();
    for (const t of ts) { const p = plansOf(await file(`${ev}/dash/${t}.json`)).find(x => x.key === key); if (p) return p; }
    return null;
  }

  /** the most dangerous opponent. Newer data says it in fields (plan.watch); older snapshots only in the key-factor sentence */
  function threat(pl, op) {
    const w = (pl.watch || [])[0], spot = t => ((pl.plan && pl.plan.defend || []).find(x => x.target === t) || {}).where;
    if (w && w.team) return { team: w.team, fuel: w.fuel, share: w.share, periods: w.periods, where: typeof w.where === "string" ? w.where : w.where && w.where.zone_ours, text: w.text, next: (pl.watch || []).slice(1) };
    const f = (pl.plan && pl.plan.key_factors || []).find(x => x.kind === "top_scorer" && x.alliance === op); if (!f) return null;
    const m = /carries ~(\d+) of \w+'s (\d+) expected FUEL \((\d+)%\)(?:, mostly in ([^;.]+))?/.exec(f.text || "");
    return { team: f.team, fuel: m ? +m[1] : null, total: m ? +m[2] : null, share: m ? m[3] / 100 : null, periods: m && m[4] ? (m[4].match(/shift \d|auto|transition|endgame/g) || []) : [], where: (spot(f.team) || {}).zone_ours, text: m ? null : f.text, next: [] };
  }

  function watchLine(pl, op, R) {
    const w = threat(pl, op); if (!w) return null;
    const c = covOf(R[w.team] && R[w.team].coverage), t = tn(w.team), why = [];
    const text = w.fuel != null && w.share ? `${t}: about ${n0(w.fuel)} of their ${n0(w.total || w.fuel / w.share)} FUEL (${pct(w.share)})${w.periods && w.periods.length ? `, mostly ${shifts(w.periods)}` : ""}${w.where ? `, from ${w.where}` : ""}.` : w.text;
    const off = pl.robots && pl.robots[w.team] && pl.robots[w.team].hub_off, pass = (pl.plan && pl.plan.key_factors || []).find(x => x.kind === "inactive_behaviour" && x.team === w.team);
    if (offText(off)) why.push(`While its hub is off: ${offText(off)}.`); else if (pass) why.push(pass.text);
    const dfd = (pl.plan && pl.plan.defend || []).find(x => x.target === w.team);
    if (dfd && dfd.where && dfd.where.share) why.push(`${pct(dfd.where.share)} of the FUEL we saw it make came from ${dfd.where.zone_ours}.`);
    w.next.slice(0, 2).forEach(x => x.team && x.fuel != null && why.push(`Next: ${tn(x.team)}, about ${n0(x.fuel)} FUEL${x.share ? ` (${pct(x.share)})` : ""}.`));
    why.push(c.n ? `From official scores and ${plural(c.n, "tracked match", "tracked matches")}.` : "No trusted video of this robot yet: its share comes from match scores only, so it is less certain.");
    return { k: "watch", label: "Watch", team: w.team, text, basis: c.n ? { t: `model + ${c.t}`, tier: c.tier } : { t: "model, no video yet", tier: "none" }, why, card: true };
  }

  function autoLine(pl, starts) {
    const a = (pl.queue && pl.queue.auto) || {}, p = a.p_win_auto; if (p == null) return null;
    const won = shifts(a.if_won && a.if_won.our_active), lost = shifts(a.if_lost && a.if_lost.our_active), exp = a.our_expected != null ? `, ${n0(a.our_expected)} FUEL to ${n0(a.their_expected)}` : "", alt = t => t.replace(/^shifts? /, "");
    const text = p >= .55 ? `We likely win it: ${wp5(p)}${exp}. Our hub is then on in ${won} (${alt(lost)} if we lose auto).`
      : p <= .45 ? `We likely lose it: ${wp5(p)} to win${exp}. Our hub is then on in ${lost} (${alt(won)} if we win auto).`
        : `Close: ${wp5(p)} to win${exp}. Win it and our hub is on in ${won}; lose it, ${alt(lost)}.`;
    const why = [], h = a.history_alliance_avg;
    if (a.caution) why.push(a.caution);
    if (a.if_won && a.if_lost && a.if_won.win_prob != null) why.push(`Our win chance is ${wp5(a.if_won.win_prob)} if we win auto and ${wp5(a.if_lost.win_prob)} if we lose it.`);
    if (h && h.us != null) why.push(`These robots' alliances made ${n0(h.us)} (ours) and ${n0(h.them)} (theirs) auto FUEL on average in their last matches.`);
    if (starts.length) why.push(`Where our robots started before: ${startText(starts, true)}`);
    return { k: "auto", label: "Auto", text, basis: { t: "simulation", tier: "model" }, why, card: true };
  }

  // how firmly to say it: an order only for a defender worth something, "consider" for a small gain, "no defender" in goal mode or under 5 FUEL
  const strengthOf = (df, their) => df.strength || (df.goal_note || df.skip_note || df.denied_fuel < 5 ? "skip" : df.basis === "measured" || (df.denied_fuel >= 8 && df.denied_fuel >= .03 * (their || 0)) ? "order" : "option");
  /** " (1+3 if we win auto)": the defender's shifts when auto goes the other way */
  const swap = (pl, df) => { const a = (pl.queue && pl.queue.auto) || {}, w = a.if_won || {}, d = w.defend_in, off = w.our_active; if (!(df.when_alt && df.when_alt.length)) return "";
    const won = d ? shifts(d) === shifts(df.when) : off ? shifts(off) !== shifts(df.when) : a.p_win_auto >= .5; return ` (${shifts(df.when_alt).replace(/^shifts? /, "")} if we ${won ? "lose" : "win"} auto)`; };
  /** how much of its shot rate a defended robot keeps, as the assumption behind the gain says it: from this event's video when there is any, else the server's rule of thumb */
  CS.say.keeps = (pl, kept) => { const q = (pl && pl.queue) || {}, e = q.defense_effect || (q.defenders && q.defenders.effect) || {}, seen = e.measured != null ? !!e.measured : e.retained != null, k = kept ? `about ${pct(kept)} of its shot rate` : "";
    return seen ? `defense has not been shown to slow scorers at this event${k ? ` (a defended robot kept ${k})` : ""}` : `no defense has been measured at this event yet${k ? `, so this is a rule of thumb (a defended robot keeps ${k})` : ""}`; };
  function defendLine(pl, op, R) {
    const df = pl.queue && pl.queue.defend; if (!df || !df.target) return null;
    const st = strengthOf(df, pl.prediction && pl.prediction.score && pl.prediction.score[op] && pl.prediction.score[op].mean);
    const by = tn(df.defender), on = tn(df.target), at = df.where && df.where.zone_ours ? `, ${df.where.zone_ours}` : "", when = shifts(df.when) + swap(pl, df), gain = df.denied_fuel != null ? `about ${n0(df.denied_fuel)} FUEL` : "";
    const text = st === "order" ? `${by} defends ${on} in ${when}${at}. Worth ${gain}.`
      : st === "option" ? `Consider ${by} on ${on} in ${when}${at}. Worth ${gain}.`
        : `No defender: keep all three robots scoring.${df.denied_fuel >= 2 ? ` If you want one: ${by} on ${on} in ${when}, ${gain}.` : df.denied_fuel != null ? " No opponent is worth one." : ""}`;
    const why = [], sug = pl.plan && pl.plan.suggested_defender, d1 = (pl.plan && pl.plan.defend || []).find(x => x.target === df.target);
    if (df.goal_note || df.skip_note) why.push(df.goal_note || df.skip_note);
    if (df.when_alt && df.when_alt.length) why.push("Those are the shifts their hub is on, which auto decides.");
    if (df.where && df.where.share) why.push(`${pct(df.where.share)} of the FUEL we saw ${on} make came from ${df.where.zone_ours || "one spot"} (${covOf(R[df.target] && R[df.target].coverage).t}).`); else if (!df.where) why.push(`No trusted shot locations for ${on} yet, so there is no spot to name.`);
    why.push(df.basis === "measured" ? "The gain is measured from defended matches at this event." : `The gain is an assumption: ${CS.say.keeps(pl, d1 && d1.rate_retained)}.`);
    if (sug && sug.why && sug.team === df.defender) why.push(`Why ${by}: ${sug.why.replace(new RegExp(`^${by} `), "it ")}.`);
    if (df.alt && df.alt.text) why.push(df.alt.text);
    return { k: "defend", label: "Defend", text, strength: st, target: df.target, field: df.where && df.where.field, basis: df.basis === "measured" ? { t: "measured", tier: "fact" } : { t: "assumption", tier: "guess" }, why, card: true };
  }

  /** the server's own sentences in the words the pages use */
  const said = t => String(t ?? "").replace(/^Goal mode: /, "").replace(/^Expect defense from /, "Expect it from ").replace(/verified match/g, "tracked match").replace(/no verified video/g, "no tracked match yet").replace(/no verified passing data/g, "no passing seen on video").replace(/hub is inactive/g, "hub is off").replace(/~(\d+) passes\/min on video/g, "about $1 passes a minute on video");
  function theirDLine(pl) {
    const dd = pl.queue && pl.queue.defenders; if (!dd || !dd.text) return null;
    const ns = (dd.teams || []).map(x => x.n_video || 0), lo = Math.min(...ns, 99), hi = Math.max(...ns, 0), why = (dd.teams || []).map(x => `${tn(x.team)}: ${x.label}.`);
    // the "if they defend us" odds come from their own small simulation: worth saying only when the drop is bigger than its noise
    const i = dd.if_defended, wp = pl.prediction && pl.prediction.win_prob;
    if (i && i.drop != null && dd.ignores) why.push(dd.ignores);
    else if (i && i.win_prob != null && wp != null) why.push(wp - i.win_prob >= .05 ? `The win chance leaves their defense out. If ${tn(i.defender)} shuts down our ${tn(i.target)} it drops to ${wp5(i.win_prob)}.` : `The win chance leaves their defense out; it would barely change it.`);
    return { k: "theird", label: "Their defense", text: dd.text, basis: !hi ? { t: "no video yet", tier: "none" } : { t: lo === hi ? `video ${lo} each` : `video ${lo} to ${hi} each`, tier: lo < 3 ? "grey" : "fact" }, why, card: !!(dd.likely && dd.likely.length) };
  }

  /** what the shown bonuses take ("100 and 360 FUEL"); guess = those no result of this event has settled yet: the odds rest on them, so the line itself says so */
  const takes = (l, rp, name) => { const unit = k => k === "traversal" ? "tower points" : "FUEL", say = k => `${n0(rp.need[k].need)}`, one = new Set(l.map(unit)).size === 1;
    return listed(l.map(k => `${name ? `${BONUS[k] || k} takes ` : ""}${say(k)}${one ? "" : ` ${unit(k)}`}`)) + (one ? ` ${unit(l[0])}` : ""); };
  function rpLine(pl, goal) {
    const rp = pl.queue && pl.queue.rp; if (!rp || !rp.us || !(rp.shown || []).length) return null;
    const why = [], known = rp.shown.filter(k => rp.need && rp.need[k] && rp.need[k].need != null), guess = known.filter(k => rp.need[k].need_basis === "assumed"), sure = known.filter(k => !guess.includes(k));
    if (sure.length) why.push(`${takes(sure, rp, true)}, by this event's results.`);
    if (guess.length) why.push(`We assume that ${takes(guess, rp, true)}: no result here has settled it yet.`);
    if (rp.us.rp_mean != null) why.push(`Expected ranking points: us ${fx(rp.us.rp_mean)}, them ${fx(rp.them && rp.them.rp_mean)}.`);
    if (rp.us.fuel) why.push(`Our counted FUEL: about ${n0(rp.us.fuel.mean)} (${n0(rp.us.fuel.lo)} to ${n0(rp.us.fuel.hi)} in 8 of 10 simulations).`);
    if (rp.hidden_why) why.push(`TRAVERSAL is left out: ${rp.hidden_why}.`);
    return { k: "rp", label: "RP", text: rp.shown.map(x => `${BONUS[x] || x}: us ${wp5(rp.us[x])}, them ${wp5(rp.them && rp.them[x])}.`).join(" "), basis: guess.length ? { t: `assumes ${takes(guess, rp, sure.length > 0)}`, tier: "guess" } : { t: "simulation", tier: "model" }, why, card: !goal };
  }
  function foulLine(pl, us) {
    const fl = pl.queue && pl.queue.fouls, f = fl && (fl.flag || []).includes(us) && (fl.teams || []).find(x => x.team === us); if (!f) return null;
    return { k: "fouls", label: "Careful", text: `We give away ${n0(f.avg_given)} foul points a match (average ${n0(fl.event_avg)}).`, basis: { t: `whole alliance, ${plural(f.n, "match", "matches")}`, tier: "fact" }, why: [`${cap(fl.note || "Foul points are counted per alliance, so a partner may have made them")}.`], card: true };
  }

  /** one sentence: what decides this match */
  function swingOf(pl, goal) {
    const a = (pl.queue && pl.queue.auto) || {}, pr = pl.prediction || {}, w = a.if_won && a.if_won.win_prob, l = a.if_lost && a.if_lost.win_prob, out = [];
    if (w != null && l != null) {
      if (Math.abs(w - l) >= .1 && wp5(w) !== wp5(l)) out.push(`Auto swings our win chance most: ${wp5(w)} if we win it, ${wp5(l)} if we lose it`);
      else if (pr.win_prob != null && (pr.win_prob < .1 || pr.win_prob > .9)) out.push(pr.win_prob < .5 ? `Winning auto alone doesn't turn this one (${wp5(w)} at best)${goal ? `, so the ${BONUS[goal.bonus] || goal.bonus} RP is what we can still get` : ""}` : `Even losing auto we stay at ${wp5(l)}${goal ? `, so play for the ${BONUS[goal.bonus] || goal.bonus} RP too` : ""}`);
      else out.push("Auto alone doesn't decide it");
    }
    const P = [["auto", /^auto/], ["the transition", /^trans/], ["the shifts", /^s/], ["endgame", /^end/]].map(([n, re]) => { const l = (pr.periods || []).filter(x => re.test(x.k)), sum = k => l.reduce((a, x) => a + (x[k] || 0), 0); return { n, o: sum("ours"), t: sum("theirs") }; }).sort((x, y) => (x.o - x.t) - (y.o - y.t));
    const say = (x, how) => out.push(`${how} ${x.n} (${n0(x.o)} to ${n0(x.t)})`), lo = P[0], hi = P[3];
    if (lo.o - lo.t <= -8) say(lo, "we lose the most ground in"); if (hi.o - hi.t >= 8) say(hi, "we gain the most in");
    return out.length ? cap(out.join("; ")) + "." : "";
  }

  /** "left 2, centre 2, right 2 of 6": every start the video saw, counted like on the team page, from our driver station. more = also what it
   *  did from the station it has in this match. Older files only know the half of the field, often of one station: said as just that */
  const SPOT = ["left", "centre", "right"], spots = s => `${SPOT.filter(k => s[k]).map(k => `${k} ${s[k]}`).join(", ")} of ${s.of}`;
  const startOf = (s, more) => !s || !s.of ? "" : s.centre != null ? spots(s) + (more && s.station && s.station.of && s.station.of < s.of ? ` (from station ${s.station.no}: ${spots(s.station)})` : "")
    : `${s.text.replace(/^our /, "").replace(/ side$/, " half")} (${/either/.test(s.text) ? `${s.of} seen` : `${s.n} of ${s.of}`}${/any/.test(s.at || "") ? ", other stations" : /\d/.test(s.at || "") ? " from this station" : ""})`;
  CS.say.start = startOf;
  /** where it started in most of its tracked matches, or null; a half of the field can't tell (a robot in the middle is in one too) */
  const mostly = s => (s && s.centre != null && SPOT.find(k => s[k] * 2 > s.of)) || null;
  const sameSide = st => { for (const s of SPOT) { const l = st.filter(x => x.most === s); if (l.length > 1) return `${listed(l.map(x => tn(x.team)))} ${l.length > 2 ? "all" : "both"} mostly start ${s === "centre" ? "in the middle" : s}: agree on spots.`; } return ""; };
  const startText = (st, more) => `${st.map(s => `${tn(s.team)} ${more ? s.long : s.text}`).join("; ")}. ${sameSide(st)}`.trim();
  /** where our robots start, from the plan (robots[].start) or the field file, which knows everything up to the match (so never in replay) */
  function startsOf(pl, mp, teams, asof) {
    const out = [], M = mp && !(asof && !(mp.as_of <= asof)) ? mp : null;
    for (const t of teams) {
      const s = pl && pl.robots && pl.robots[t] && pl.robots[t].start, r = M && (M.robots || []).find(x => x.team === t), rs = r && r.start;
      const seen = rs && !rs.stand_in && /side in (\d+) of (\d+)/.exec(rs.basis || ""), side = rs && { L: "left", R: "right", C: "centre" }[rs.side];
      if (s && s.text) { if (s.of) out.push({ team: t, text: startOf(s), long: startOf(s, true), most: mostly(s), n: s.of, xy: seen ? rs.xy : null }); }
      else if (seen && side) { const text = `${side} half (${seen[1]} of ${seen[2]})`; out.push({ team: t, text, long: text, most: null, n: +seen[2], xy: rs.xy }); }
    }
    return out;
  }

  /** a robot's one-word reasons to care, the most useful first */
  function tagsOf(t, us, pl, w, sc) {
    const out = [], likely = (((pl && pl.queue && pl.queue.defenders) || {}).likely || []).some(x => (x.team || x) === t), q = (pl && pl.queue) || {}, st = robotStops(sc), dd = ((q.defenders || {}).teams || []).find(x => x.team === t), fl = ((q.fouls || {}).flag || []).includes(t) && (q.fouls.teams || []).find(x => x.team === t);
    if (w && w.team === t) out.push({ t: `Top scorer${w.share ? `, ${pct(w.share)}` : ""}`, c: "hot" });
    // the count every other page shows; the plan's own only when there is no scouting data
    const [dk, dn] = sc && sc.video && sc.video.def_matches != null && sc.coverage && sc.coverage.n ? [sc.video.def_matches, sc.coverage.n] : dd ? [dd.n_defended, dd.n_video] : [0, 0], def = dk && (likely || dk >= .25 * dn) ? { t: `Defends in ${dk} of ${dn}`, c: "", tip: "Tracked matches in which it played defense." } : null;
    if (def && likely) out.push(def);
    if (st && st.idle) out.push({ t: `Stopped in ${st.k} of ${st.n}`, c: "warn", tip: `${st.text}. It stood still for 15 s or more: broken, blocked or waiting, the video can't say which.` });
    if (fl) out.push({ t: `Fouls: ${n0(fl.avg_given)} a match`, c: "warn", tip: `Foul points its alliances gave away per match (the event average is ${n0(q.fouls.event_avg)}). Counted for the whole alliance, not this robot alone.` });
    if (def && !likely) out.push(def);
    const e = (pl && pl.plan && pl.plan.endgame || []).find(x => x.team === t), top = !us && ((pl && pl.plan && pl.plan.key_factors) || []).find(x => x.kind === "top_scorer" && x.team === t);
    if (e && e.p_any >= .15) out.push({ t: `Climbs ${pct(e.p_any)}`, c: "" });
    if (!out.length && top) out.push({ t: "Top scorer", c: "hot" });
    return out;
  }

  /** result against the plan: the biggest gaps first */
  function lessons(b, pl, mp, d, sc) {
    const out = [], r = b.result, us = b.alliance, op = other(us), lm = d && d.last_match, q = (pl && pl.queue) || {}, goal = q.lever && q.lever.bonus, hit = goal && r.bonus ? r.bonus[goal] : null;
    const went = hit == null ? [] : [`We went for the ${BONUS[goal] || goal} RP and ${hit ? "got it" : "missed it"} (the plan said ${wp5(q.lever.p)}).`];
    if (lm && lm.key === b.key && (lm.lines || []).length) return [...lm.lines.slice(0, 5), ...(lm.lines.some(x => /\bRP\b/.test(x)) ? [] : went)];           // the server compared every period already
    if (!pl) return out;
    const S = (pl.prediction && pl.prediction.score) || {}, A = mp && mp.played && mp.alliances;
    const range = (v, s) => v < s.lo ? ", below the range" : v > s.hi ? ", above the range" : ", inside the range";
    const add = (gap, t) => out.push([Math.abs(gap), t]);
    if (S[us] && r.ours != null) add(r.ours - S[us].mean, `We scored ${r.ours}; the plan said ${n0(S[us].mean)} (${n0(S[us].lo)} to ${n0(S[us].hi)})${range(r.ours, S[us])}.`);
    if (S[op] && r.theirs != null) add(r.theirs - S[op].mean, `They scored ${r.theirs}; the plan said ${n0(S[op].mean)} (${n0(S[op].lo)} to ${n0(S[op].hi)})${range(r.theirs, S[op])}.`);
    const act = al => A && A[al] && A[al].actual, pa = act(us), pt = act(op), per = (pl.prediction && pl.prediction.periods) || [];
    const got = (x, k) => { const p = x && (x.periods || []).find(y => perKey(y.period) === k); return p ? p.pts : null; };
    if (pa && pt && q.auto && q.auto.our_expected != null && pa.auto != null) add(Math.max(Math.abs(pa.auto - q.auto.our_expected), Math.abs(pt.auto - q.auto.their_expected)), `Auto: ${n0(pa.auto)} to ${n0(pt.auto)}; the plan said ${n0(q.auto.our_expected)} to ${n0(q.auto.their_expected)}.`);
    // (not the shifts: what to expect there depends on who won auto, and the plan averages over both)
    for (const p of per) { const k = perKey(p.k), g = got(pa, k), t = got(pt, k); if (/^(tr|end)/.test(k) && g != null && t != null) add(Math.max(Math.abs(g - p.ours), Math.abs(t - p.theirs)), `${cap(PER[k] || k)}: ${n0(g)} to ${n0(t)}; the plan said ${n0(p.ours)} to ${n0(p.theirs)}.`); }
    const tops = out.sort((x, y) => y[0] - x[0]).filter(x => x[0] >= 5).slice(0, 3).map(x => x[1]);
    const wp = b.odds && b.odds.p;
    if (wp != null && !r.tie && ((r.won && wp < .4) || (!r.won && wp > .6))) tops.unshift(`Our win chance was ${wp5(wp)}, and we ${r.won ? "won" : "lost"}.`);
    tops.push(...went);
    for (const x of b.robots) { const s = sc[x.team] && sc[x.team].video && sc[x.team].video.stops, m = (s || []).find(y => shortKey(y.m) === b.short); if (m && !(m.shots >= .4 * m.s)) tops.push(`${x.number} stopped for ${n0(m.s)} s.`); }
    return tops.slice(0, 5);
  }

  /** a match only event.json has so far (schedule.json is made less often: a playoff match that was just announced), as a schedule.json row */
  CS.matchRow = (e, us) => { const t = s => (e[s] && e[s].teams) || []; return { key: e.key, short: e.short || shortKey(e.key), label: String(e.label || e.short || "").replace("Playoff Match", "Playoff"), comp_level: e.level || "qm", time: e.time || null, played: false, red: t("red"), blue: t("blue"), us: t("red").includes(us) ? "red" : t("blue").includes(us) ? "blue" : null }; };

  CS.matchBrief = async (ev, key, o = {}) => {
    let asof = +o.asof || (o.d && o.d.event && o.d.event.asof) || null, d = o.d, miss = null;
    if (!d) d = await api(asof ? `${ev}/dash/${asof}.json` : `${ev}/dashboard.json`).catch(e => { miss = e; return null; });
    const live = !asof, ref = asof || Date.now() / 1000;
    const row = ((d && d.schedule) || []).find(x => x.key === key) || null, now = o.plan || plansOf(d).find(p => p.key === key) || null;
    const evP = live ? file(`${ev}/event.json`) : null, [scJ, sd, evj] = await Promise.all([now ? null : file(`${ev}/schedule.json`), asof ? file(`${ev}/scout/${asof}.json`) : scoutData(ev), evP]);
    if (!d && !scJ) throw miss;
    const us = (d && d.team) || (scJ && scJ.team) || null, er = ((evj && evj.matches) || []).find(x => x.key === key) || null, sm = ((scJ && scJ.matches) || []).find(x => x.key === key) || (er && er.red && er.red.teams && CS.matchRow(er, us)) || null;
    const m0 = now || row || sm;
    const b = { v: 1, ev, key, short: (m0 && m0.short) || shortKey(key), label: (m0 && m0.label) || shortKey(key), event: (d && d.event && d.event.name) || "", asof, us, robots: [], lines: [], phase: "none" };
    // replay: who plays whom in the playoffs is news too, until our own schedule or 25 minutes before the match shows it
    if (!m0 || (asof && !now && !row && sm.comp_level !== "qm" && sm.time - 1500 > asof)) { b.missing = asof && m0 ? "This match wasn't on the schedule yet at this replay time." : "This match isn't on the schedule."; return b; }

    const teams = (now && now.teams) || (sm && { red: sm.red, blue: sm.blue }) || (row && row.alliance ? { [row.alliance]: [us, ...(row.partners || [])], [other(row.alliance)]: row.opponents || [] } : { red: [], blue: [] });
    b.teams = teams;
    b.ours = !!us && [...(teams.red || []), ...(teams.blue || [])].includes(us);
    b.alliance = b.ours ? ((teams.red || []).includes(us) ? "red" : "blue") : null;
    if (b.ours && (now || sm)) b.station = teams[b.alliance].indexOf(us) + 1 || null;

    // ---- played? our schedule row at this moment, the full schedule (replay: only well after the match), or the livestream's result screen
    const good = v => v == null || v < 0 ? null : v;
    const S = er && er.red && good(er.red.score) != null && er.blue && good(er.blue.score) != null ? { red: er.red.score, blue: er.blue.score, winner: er.winner, stream: CS.isStream(er) } : null;
    const res = row && row.played && row.result ? row.result : (!row || live) && sm && sm.played && sm.result && !(asof && sm.time + 600 > asof) ? sm.result : S;
    if (res) {
      const al = b.alliance || "red", op = other(al), w = res.winner !== undefined ? res.winner : res.tie ? "tie" : res.won ? al : op, tie = w === "tie" || (!w && res.red === res.blue);
      b.result = { red: good(res.red), blue: good(res.blue), ours: good(res[al]), theirs: good(res[op]), winner: tie ? "tie" : w, won: b.ours ? w === al : null, tie, rp: res.rp && typeof res.rp === "object" ? res.rp[al] : res.rp, bonus: res.bonus && res.bonus[al] ? res.bonus[al] : res.bonus || null, stream: !!res.stream };
    }
    b.phase = b.result ? "after" : "before";
    const extras = Promise.all([!b.ours ? null : b.result ? planBefore(ev, key, m0.time, asof) : now, b.ours && (live || b.result) ? file(`${ev}/mp/${key}.json`) : null]), got = await soon(extras, "late");
    const R = Object.fromEntries(((d && d.ratings) || []).map(r => [r.team, r])), SC = (sd && (sd.by || Object.fromEntries((sd.teams || []).map(t => [t.team, t])))) || {};
    function fill(pl, mp) {
      b.plan = pl; b.lines = []; b.lessons = [];

      // ---- start time: The Blue Alliance's running estimate when there is one, and how late that is
      const at = startAt(m0.time, ...(b.result ? [] : [pl && pl.start_est, live && er && er.pred])), late = at.late;
      b.start = { ...at, late: Math.abs(late) >= 3 ? late : 0, text: m0.time ? clock(at.est, ref) : "time not set" };
      b.start.note = b.start.late ? `running ${Math.abs(late)} min ${late > 0 ? "late" : "early"}` : "";
      b.as_of = (!b.result && pl && pl.as_of) || (d && d.event ? { ts: d.event.now, quals_played: d.event.quals_played } : null);

      // ---- one win chance and the simulator's scores
      const pr = (pl && pl.prediction) || {}, q = (pl && pl.queue) || {}, al = b.alliance, op = al && other(al);
      if (b.ours) {
        const p = (b.result && row ? row.win_prob : null) ?? pr.win_prob ?? (row ? row.win_prob : null) ?? null,      // played: the dashboard's number for that match, so both pages say the same
          epa = q.win_prob_epa ?? pr.win_prob_epa ?? null;
        b.odds = p == null ? null : { p, text: wp5(p), epa, epa_text: epa == null ? null : wp5(epa), disagree: !!(q.models_disagree || pr.models_disagree) };
        b.score = pr.score && pr.score[al] ? { ours: pr.score[al], theirs: pr.score[op] } : null;
        b.goal = q.mode === "goal" && q.lever ? { bonus: q.lever.bonus, p: q.lever.p, text: q.lever.text, expected: q.lever.expected, needed: q.lever.needed, assumed: q.lever.need_basis === "assumed", lo: q.lever.lo, hi: q.lever.hi, unit: q.lever.unit || "FUEL", likely: p >= .5 } : null;
      } else if (!b.result && live && sm && sm.pred && sm.pred.p_red != null) {
        b.odds = { p: sm.pred.p_red, text: wp5(sm.pred.p_red), epa: null, epa_text: null };
        b.pred = sm.pred.score || null;
      }

      // ---- six robots, the other side first, strongest first
      const w = pl && threat(pl, op), rate = t => (R[t] && R[t].blend && R[t].blend.total) ?? (SC[t] && SC[t].rating && SC[t].rating.blend) ?? null;
      const side = (s, who) => (teams[s] || []).map((t, i) => {
        const r = R[t] || {}, sc = SC[t] || null, bl = r.blend || (sc && sc.rating && { total: sc.rating.blend, sd: sc.rating.sd, auto: sc.rating.auto, teleop: sc.rating.teleop }) || {}, x = (pl && pl.robots && pl.robots[t]) || {};
        const tags = tagsOf(t, t === us, pl, w, r.coverage && !r.coverage.n ? null : sc);          // (a replay's scouting file can be one match ahead of its plan)
        return { team: t, number: tn(t), nickname: r.nickname || (sc && sc.nickname) || "", side: who, alliance: s, station: now || sm ? i + 1 : null, start: who === "us" ? startOf(x.start) : "", us: t === us, rank: r.rank ?? null, record: r.record || "",
          rating: bl.total ?? null, sd: bl.sd ?? null, auto: bl.auto ?? null, teleop: bl.teleop ?? null, fuel: x.fuel ?? null, fuel_sd: x.fuel_sd ?? null, hub_off: x.hub_off || null, tags, tag: tags[0] || null, coverage: r.coverage || (sc && sc.coverage) || null, note: null, star: false, dnp: false };
      }).sort((x, y) => (rate(y.team) ?? -1) - (rate(x.team) ?? -1));
      b.robots = b.ours ? [...side(op, "them"), ...side(al, "us")] : [...side("red", "red"), ...side("blue", "blue")];

      if (pl) {
        b.starts = startsOf(pl, mp, teams[al], asof);
        b.lines = [watchLine(pl, op, R), autoLine(pl, b.starts), defendLine(pl, op, R), theirDLine(pl), rpLine(pl, b.goal), foulLine(pl, us)].filter(Boolean).map(l => ({ ...l, text: said(l.text), why: (l.why || []).map(said) }));
        b.swing = swingOf(pl, b.goal);
      } else if (!b.ours) {
        const best = s => b.robots.find(x => x.side === s && x.rating != null), sum = s => b.robots.filter(x => x.side === s && x.rating != null).reduce((a, x) => a + x.rating, 0);
        if (best("red") && best("blue")) b.lines.push({ k: "watch", label: "Best robots", text: ["red", "blue"].map(s => `${cap(s)}: ${best(s).number}, ${n0(best(s).rating)} points a match.`).join(" "), basis: { t: "our rating", tier: "model" }, why: [], card: true },
          { k: "sum", label: "On paper", text: `Our ratings add up to ${n0(sum("red"))} for red and ${n0(sum("blue"))} for blue.`, basis: { t: "a sum, not a simulation", tier: "guess" }, why: [], card: true });
      }
      if (b.result && b.ours) b.lessons = lessons(b, pl, mp, d, SC);
    }
    if (got !== "late") fill(...(got || [null, null]));
    else { fill(b.result ? null : now, null); b.late = extras.then(async x => { fill(...x); await people(b, true); b.late = null; return b; }); }
    return people(b);
  };

  // ---------------------------------------------------------------- match brief: words
  const headline = b => {
    if (b.result) {
      const r = b.result, src = r.stream ? " (from the livestream, not official yet)" : "";
      if (!b.ours) return `${r.winner === "tie" ? "Tied" : `${cap(r.winner)} won`}: red ${r.red ?? "–"}, blue ${r.blue ?? "–"}${src}`;
      return `${r.tie ? "Tied" : r.won ? "Won" : "Lost"} ${r.ours ?? "–"} to ${r.theirs ?? "–"}${src}`;
    }
    return "";
  };
  const goalText = g => `${g.likely ? "Win likely: get" : "Win unlikely: play for"} ${BONUS[g.bonus] || g.bonus} RP${g.likely ? " too" : ""} (${wp5(g.p)})`;
  const goalWhy = g => g.expected != null ? `We expect ${n0(g.expected)} ${String(g.unit).replace(/\bpts\b/, "points")} (${n0(g.lo)} to ${n0(g.hi)}); it takes ${n0(g.needed)}${g.assumed ? " (assumed: no result here has settled it yet)" : ""}.` : g.text || "";
  const scoreText = s => `${n0(s.ours.mean)} (${n0(s.ours.lo)} to ${n0(s.ours.hi)}) vs ${n0(s.theirs.mean)} (${n0(s.theirs.lo)} to ${n0(s.theirs.hi)})`;
  // a weekday is enough during the event; numbers from another week carry their date
  const dated = (ts, asof) => asof || Math.abs(Date.now() / 1000 - ts) < 5 * 86400 ? fmtDay(ts) : new Date(ts * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const asOfText = b => b.as_of && b.as_of.ts ? `${b.asof ? "Replay: as" : "As"} of ${dated(b.as_of.ts, b.asof)}${b.as_of.quals_played != null ? `, ${plural(b.as_of.quals_played, "qual")} posted` : ""}${b.result && b.plan && b.plan.as_of ? `. The plan is from ${dated(b.plan.as_of.ts, b.asof)}` : ""}` : "";
  const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : t; };
  const byline = (n, ref) => `${n.by}, ${clock(n.at, ref)}${n.more ? `, ${n.more} more` : ""}`;

  /** a finished message for the drive team or an alliance partner: short lines, the honesty words kept. Partners read it too, so it
   *  leaves out what our scouts wrote about our own side, and the do-not-pick marks. */
  /** what to say beside the start time, at the moment it is read (a page stays open): how late it runs, and once it has passed that no result came */
  const startNote = b => { const p = b.result ? "" : passed(b.start.est, b.asof); return p === "due" ? "was due then, no result yet" : p === "now" ? "" : b.start.note; };
  const lateText = b => { const n = startNote(b); return n + (n && b.start.late ? ` (scheduled ${clock(b.start.time, b.asof)})` : ""); };
  CS.matchBriefText = b => {
    if (b.missing) return `${b.short}: ${b.missing}`;
    const L = [], who = s => b.robots.filter(r => r.side === s).map(r => `${r.number}${r.rating != null ? ` (${n0(r.rating)})` : ""}`).join(", ");
    const sn = startNote(b), at = b.start.time ? `, ${b.start.text}${sn ? ` (${sn})` : ""}` : "";
    L.push(b.ours ? `${b.short}${at}. We are ${b.alliance.toUpperCase()}${b.station ? `, station ${b.station}` : ""}.` : `${b.short}${at}`);
    if (b.result) L.push(`${headline(b)}.`, ...(b.lessons || []));
    if (b.ours) L.push(`Against ${who("them")}. With ${b.robots.filter(r => r.side === "us" && !r.us).map(r => `${r.number}${r.rating != null ? ` (${n0(r.rating)})` : ""}`).join(", ")}. (our rating)`);
    else L.push(`Red ${who("red")}. Blue ${who("blue")}. (our rating)`);
    if (!b.result) {
      if (b.odds) L.push(b.ours ? `Win ${b.odds.text}${b.odds.epa_text ? ` (EPA says ${b.odds.epa_text})` : ""}${b.score ? `. Score ${scoreText(b.score)}` : ""}` : `Red wins ${b.odds.text}`);
      if (b.goal) L.push(`GOAL: ${goalText(b.goal)}. ${goalWhy(b.goal)}`);
      for (const x of b.lines) {
        if ((x.k === "rp" && b.goal) || (x.k === "theird" && !x.card)) continue;      // said by the goal line; nobody expected to defend
        const honest = /^(assum|no video|whole alliance)/.test(x.basis.t) || x.basis.tier === "grey" ? ` [${x.basis.t}]` : "";
        L.push(`${x.label.toUpperCase()}: ${x.text}${honest}`);
      }
      if ((b.starts || []).length) L.push(`STARTS: ${startText(b.starts)}`);
      b.robots.filter(r => r.side === "them" && r.note && !/^do not pick/i.test(r.note.text)).slice(0, 2).forEach(r => L.push(`NOTE ${r.number}: ${clip(r.note.text, 70)}`));
    }
    const a = asOfText(b); if (a) L.push(a + ".");
    return L.join("\n");
  };

  // ---------------------------------------------------------------- drawing
  function css() {
    if (document.getElementById("br-css")) return;
    const st = document.createElement("style"); st.id = "br-css";
    st.textContent = `
.br { container-type: inline-size; min-width: 0; color: var(--ink); font-size: var(--fs-body); line-height: 1.4; --side: var(--line-strong); }
.br.red { --side: var(--red-fill); } .br.blue { --side: var(--blue-fill); }
.br-in { border: 1px solid var(--line); border-radius: var(--r-m); background: var(--surface); overflow: clip; }
.br-h { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; padding: 8px 14px; background: var(--side); color: #fff; font-weight: 600; min-height: 44px; }
.br-h.plain { background: var(--surface-2); color: var(--ink); border-bottom: 1px solid var(--line); }
.br-h .br-m { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 24px; font-weight: 700; line-height: 1.1; color: inherit; text-decoration: none; }
.br-h .br-t { margin-left: auto; text-align: right; font-variant-numeric: tabular-nums; } .br-h .br-t small { font-weight: 500; font-size: var(--fs-foot); }
.br-late { flex: 1 0 100%; text-align: right; font-weight: 500; font-size: var(--fs-foot); line-height: 1.2; }
.br-six { display: flex; border-bottom: 1px solid var(--line); } .br-six > div { flex: 1 1 0; display: flex; position: relative; } .br-six .red { background: var(--red-tint); } .br-six .blue { background: var(--blue-tint); }
.br-six small { position: absolute; left: 12px; top: 3px; font-size: 11px; line-height: 14px; color: var(--ink-2); pointer-events: none; }
.br-six a { flex: 1 1 0; min-height: 44px; padding: 16px 0 3px; text-align: center; font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 19px; font-weight: 700; line-height: 25px; color: var(--ink); text-decoration: none; } .br-six a:hover { text-decoration: underline; }
.br-b { display: grid; gap: 10px; padding: 10px 14px 12px; }
.br-b > * { min-width: 0; }
.br-col { display: grid; gap: 10px; align-content: start; min-width: 0; }
.br-odds { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 14px; align-items: center; }
.br-big { font-family: var(--font-num); font-stretch: var(--num-stretch); font-weight: 700; font-size: 40px; line-height: 1; font-variant-numeric: tabular-nums; white-space: nowrap; }
.br-big small { display: block; font-family: var(--font); font-stretch: 100%; font-size: var(--fs-foot); font-weight: 500; color: var(--ink-2); margin-top: 2px; }
.br-sc { font-size: var(--fs-foot); color: var(--ink-2); font-variant-numeric: tabular-nums; } .br-sc > span { white-space: nowrap; } .br-sc b { color: var(--ink); font-size: var(--fs-callout); }
.br-bar { grid-column: 1 / -1; display: flex; height: 6px; border-radius: 3px; overflow: hidden; margin-top: 4px; background: var(--surface-3); }
.br-bar i { display: block; height: 100%; } .br-bar i.red { background: var(--red-fill); } .br-bar i.blue { background: var(--blue-fill); }
.br-goal { padding: 8px 10px; border-radius: var(--r-p); background: var(--accent-tint); font-size: var(--fs-foot); } .br-goal b { display: block; font-size: var(--fs-body); }
.br-res { font-size: var(--fs-t3); font-weight: 650; } .br-les { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
.br-l { border-top: 1px solid var(--line); } .br-l:first-child { border-top: 0; }
.br-l summary, .br-l > div.s { display: grid; grid-template-columns: 74px minmax(0, 1fr) auto; gap: 2px 10px; align-items: baseline; padding: 7px 0; min-height: 44px; align-content: center; list-style: none; cursor: pointer; }
.br-l > div.s { cursor: default; } .br-l summary::-webkit-details-marker { display: none; }
.br-l summary:hover .br-more { color: var(--ink); text-decoration: underline; }
.br-lab { font-weight: 650; } .br-l.s-skip .br-lab, .br-l.s-option .br-lab { color: var(--ink-2); }
.br-bs { display: inline-block; font-size: var(--fs-cap); line-height: 17px; padding: 0 6px; border: 1px solid var(--line-strong); border-radius: var(--r-tag); color: var(--ink-2); white-space: nowrap; }
.br-bs.guess, .br-bs.none, .br-bs.grey { border-style: dashed; border-color: var(--caution-line); color: var(--caution); }
.br-more { font-size: var(--fs-foot); color: var(--ink-2); white-space: nowrap; } .br-more svg { width: 12px; height: 12px; vertical-align: -1px; transition: transform .15s var(--ease); } .br-l[open] .br-more svg { transform: rotate(90deg); }
.br-why { margin: 0 0 10px 84px; padding: 0 0 0 14px; color: var(--ink-2); font-size: var(--fs-foot); display: grid; gap: 4px; }
.br-tb { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.br-tb th, .br-tb td { padding: 3px 6px 3px 0; border: 0; text-align: right; background: none; font-size: var(--fs-body); vertical-align: baseline; white-space: nowrap; }
.br-tb th:first-child { text-align: left; } .br-tb td:last-child, .br-tb th:last-child { padding-right: 0; }
.br-tb thead th { font-size: var(--fs-cap); font-weight: 500; color: var(--ink-2); position: static; } .br-tb thead th:first-child { white-space: normal; }
.br-tb .br-sd th { padding-top: 8px; font-size: var(--fs-foot); font-weight: 650; color: var(--ink); border-bottom: 2px solid var(--line-strong); } .br-tb .br-sd.red th { border-color: var(--red-fill); } .br-tb .br-sd.blue th { border-color: var(--blue-fill); }
.br-tb tbody.rb { border-bottom: 1px solid var(--line); } .br-tb tbody.rb:last-child { border-bottom: 0; }
.br-tb tbody.rb th { width: 100%; max-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: 400; color: var(--ink-2); padding-top: 5px; } .br-tb tbody.rb td { padding-top: 5px; }
.br-tb .n { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 18px; font-weight: 700; color: var(--ink); } .br-tb tr.us .n { text-decoration: underline; text-decoration-thickness: 2px; text-decoration-color: var(--accent); }
.br-tb td b { font-weight: 650; } .br-tb td small { color: var(--ink-2); font-size: var(--fs-cap); }
.br-tb tr.x td { text-align: left; white-space: normal; padding: 0 0 6px; font-size: var(--fs-foot); color: var(--ink-2); }
.br-tag { display: inline-block; font-size: var(--fs-cap); font-weight: 600; line-height: 18px; padding: 0 7px; margin: 0 6px 2px 0; border-radius: var(--r-tag); background: var(--surface-3); color: var(--ink); white-space: nowrap; }
.br-tag.warn { background: var(--caution-tint); color: var(--caution); } .br-tag.hot { background: var(--ink); color: var(--surface); }
.br-star { margin-left: 5px; color: var(--accent); } .br-star svg { width: 14px; height: 14px; vertical-align: -2px; } .br-tag.dnp { background: none; border: 1px solid var(--bad); color: var(--bad); line-height: 16px; } .br-tag.dnp svg { width: 11px; height: 11px; vertical-align: -1px; margin-right: 3px; }
.br-nt { color: var(--ink); overflow-wrap: anywhere; } .br-nt small { color: var(--ink-2); font-size: var(--fs-cap); }
.br-sw { font-weight: 550; border-left: 3px solid var(--accent); padding-left: 10px; }
.br-ft { font-size: var(--fs-cap); color: var(--ink-2); }
.br-f { width: 132px; height: auto; display: block; } .br-f text { font: 600 8px var(--font); fill: var(--ink-2); text-anchor: middle; } .br-f .bg { fill: var(--surface-2); stroke: var(--line-strong); }
.br-f .z.red { fill: var(--red-fill); opacity: .16; } .br-f .z.blue { fill: var(--blue-fill); opacity: .16; } .br-f .mid { stroke: var(--line-strong); stroke-dasharray: 3 3; }
.br-f circle.red { fill: var(--red-fill); } .br-f circle.blue { fill: var(--blue-fill); } .br-f .on { fill: #fff; font-size: 7px; font-weight: 700; } .br-f .rg { fill: none; stroke: var(--ink); stroke-width: 1.5; stroke-dasharray: 2 2; }
.br-fw { display: grid; grid-template-columns: 132px minmax(0, 1fr); gap: 14px; align-items: start; font-size: var(--fs-foot); color: var(--ink-2); } .br-fw p { margin: 0 0 6px; } .br-fw b { color: var(--ink); }
.br-kv { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 5px 10px; margin: 0; } .br-kv dt { color: var(--ink-2); font-size: var(--fs-foot); padding-top: 1px; } .br-kv dd { margin: 0; overflow-wrap: anywhere; }
.br-say { font-size: var(--fs-callout); font-weight: 550; margin: 0; text-wrap: pretty; }
.br-off { padding: 14px; color: var(--ink-2); }
@container (min-width: 780px) { .br-six { display: none; } .br-b.two { grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr); gap: 10px 26px; } }
@container (max-width: 480px) { .br-l summary, .br-l > div.s { grid-template-columns: minmax(0, 1fr) auto; } .br-l .br-lab { grid-column: 1; } .br-l .br-meta { grid-column: 2; grid-row: 1; } .br-l .br-tx { grid-column: 1 / -1; } .br-l summary, .br-l > div.s { padding: 5px 0; } .br-why { margin-left: 0; } .br-h { padding: 6px 12px; column-gap: 9px; font-size: var(--fs-foot); letter-spacing: -.01em; } .br-b { gap: 8px; padding: 8px 12px 10px; } .br-col { gap: 8px; } .br-goal { padding: 6px 10px; } }
@media (pointer: coarse) { .br-tb tbody.rb th a { display: inline-block; padding: 11px 5px 11px 0; margin: -11px 0; } .br-why a, .br-kv a { display: inline-block; padding: 14px 8px 14px 0; margin: -10px 0; } .br-h a.br-m { padding: 9px 6px 9px 0; margin: -9px 0; } }
/* the page */
.br-page { display: grid; gap: 12px; } .br-page > * { min-width: 0; }
.br-top { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; } .br-top .br-acts { display: flex; gap: 8px; margin-left: auto; }
.br-top button, .br-tabs a { min-height: 40px; display: inline-flex; align-items: center; gap: 6px; } .br-top svg { width: 16px; height: 16px; }
.br-tabs { display: flex; flex-wrap: wrap; gap: 6px; } .br-tabs a { padding: 0 12px; border: 1px solid var(--line-strong); border-radius: 99px; background: var(--surface); text-decoration: none; font-weight: 600; font-size: var(--fs-foot); } .br-tabs a[aria-current] { border-color: var(--accent); background: var(--accent-tint); }
.br-tabs a.red::before, .br-tabs a.blue::before { content: ""; width: 9px; height: 9px; border-radius: 50%; background: var(--red-fill); } .br-tabs a.blue::before { background: var(--blue-fill); }
.br-rp { display: flex; flex-wrap: wrap; gap: 0 12px; align-items: center; padding: 2px 12px; border: 1px solid var(--caution-line); background: var(--caution-tint); border-radius: var(--r-p); font-size: var(--fs-foot); } .br-rp a { display: inline-flex; align-items: center; min-height: 32px; font-weight: 600; }
.br-page > .br-print { display: none; }
@media (pointer: coarse), (max-width: 760px) { .br-top button, .br-tabs a, .br-rp a { min-height: 44px; } }
@media (max-width: 480px) { .br-top .br-acts { width: 100%; } .br-top .br-acts button { flex: 1; justify-content: center; } }
/* paper: black on white, one Letter page, the alliance in words and a thick border (a mono printer loses the colour) */
.br-print, .br-print * { color-scheme: light; }
.br-print { --ink: #000; --ink-2: #333; --ink-3: #444; --surface: #fff; --surface-2: #f3f3f3; --surface-3: #e6e6e6; --line: #bbb; --line-strong: #777; --accent: #000; --accent-tint: #f0f0f0; --caution: #000; --caution-tint: #eee; --caution-line: #777; --bad: #000;
  --red-fill: #b3261f; --blue-fill: #1f57b6; --fs-body: 12px; --fs-foot: 11px; --fs-cap: 10px; --fs-callout: 13px; --fs-t3: 15px; background: #fff; color: #000; line-height: 1.32; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.br-print .br-in { border: 3px solid var(--side); border-radius: 0; } .br-print .br-b { gap: 9px; padding: 8px 12px 10px; }
.br-print .br-l summary, .br-print .br-l > div.s { min-height: 0; padding: 4px 0; grid-template-columns: 84px minmax(0, 1fr) auto; } .br-print .br-l .br-meta, .br-print .br-l .br-lab, .br-print .br-l .br-tx { grid-column: auto; grid-row: auto; }
.br-print .br-tb .n { font-size: 15px; } .br-print .br-tb tbody.rb th, .br-print .br-tb tbody.rb td { padding-top: 3px; vertical-align: middle; } .br-print .br-tb tr.x td { padding-bottom: 3px; } .br-print .br-big { font-size: 34px; }
.br-print .sc-cov { border-color: #777; color: #000; background: none; } .br-print .br-tag { border: 1px solid #777; background: none; color: #000; line-height: 14px; }
.br-print .br-b.two { grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); gap: 9px 22px; }
.br-side { display: grid; grid-template-columns: minmax(0, 1fr) 132px; gap: 18px; align-items: start; } .br-side .br-fw { grid-template-columns: 1fr; gap: 4px; padding-top: 16px; } .br-side .br-fw p { margin: 0 0 3px; }
.br-pen { display: grid; gap: 20px; padding: 14px 0 2px; } .br-pen i { display: block; border-bottom: 1px solid #999; }
@media print { .br-page { display: block; } .br-page > :not(.br-print) { display: none !important; } .br-page > .br-print { display: block; } .br-print :is(.br-l, tr, .br-fw) { break-inside: avoid; } }`;
    document.head.appendChild(st);
  }

  const OPEN = new Set();       // "why" sections the reader opened: a page that redraws itself (auto-refresh) keeps them open
  const basisHtml = x => `<span class="br-bs ${x.tier || ""}">${H(x.t)}</span>`;
  function lineHtml(b, x, size) {
    const id = `${b.key}:${x.k}`, body = `<span class="br-lab">${H(x.label)}</span><span class="br-tx">${H(x.text)}</span>`;
    if (size === "print" || !(x.why || []).length) return `<div class="br-l${x.strength ? " s-" + x.strength : ""}"><div class="s">${body}<span class="br-meta">${basisHtml(x.basis)}</span></div></div>`;
    return `<details class="br-l${x.strength ? " s-" + x.strength : ""}" data-id="${H(id)}" data-k="${x.k}"${OPEN.has(id) ? " open" : ""}><summary>${body}<span class="br-meta">${basisHtml(x.basis)} <span class="br-more">Why ${CS.icon("chevR")}</span></span></summary>
      <ul class="br-why">${x.why.map(t => `<li>${H(cap(t))}</li>`).join("")}${x.target || x.team ? `<li><a href="#/${b.ev}/${x.target ? "selection/defense" : "t"}/${H(x.target || x.team)}">${x.target ? `How to defend ${tn(x.target)}` : `All about ${tn(x.team)}`}</a></li>` : ""}</ul>${size === "card" && x.k === "defend" ? fieldHtml(b) : ""}</details>`;
  }
  const starHtml = r => r.star ? `<span class="br-star" title="Starred by our team">${CS.icon("starOn")}<span class="vh">starred</span></span>` : "";
  const dnpHtml = r => r.dnp ? `<span class="br-tag dnp">${CS.icon("ban")}Do not pick</span>` : "";
  const noteHtml = (n, ref, max) => `<span class="br-nt">“${H(clip(n.text, max))}” <small>${H(byline(n, ref))}</small></span>`;
  function robotsHtml(b, size) {
    const ref = b.asof, big = size !== "card", tab = b.ours ? [["them", `Against us, ${other(b.alliance).toUpperCase()}`, other(b.alliance)], ["us", `With us, ${b.alliance.toUpperCase()}`, b.alliance]] : [["red", "RED", "red"], ["blue", "BLUE", "blue"]];
    const row = r => {
      const bits = dnpHtml(r) + r.tags.slice(0, big ? 3 : 2).map(t => `<span class="br-tag ${t.c}"${t.tip && size !== "print" ? tipA(t.tip) : ""}>${H(t.t)}</span>`).join("")
        + (!big && r.start ? `<span>Started ${H(r.start)}. </span>` : "")
        + (big && r.side === "them" && offText(r.hub_off) && !/^defends/.test(r.hub_off.text) ? `<span>Hub off: ${H(offText(r.hub_off))}. </span>` : "")
        + (r.dnp && r.reason && size !== "print" && !(r.note && r.note.text.includes(r.reason)) ? `<span>${H(clip(r.reason, 80))}. </span>` : "") + (r.note ? noteHtml(r.note, ref, size === "full" ? 150 : 90) : "");
      const cov = size === "print" ? H(covOf(r.coverage).t.replace("video ", "")) : covPill(r.coverage, { short: true });
      return `<tbody class="rb"><tr class="${r.us ? "us" : ""}"><th scope="row"><a class="n" href="#/${b.ev}/t/${H(r.team)}">${H(r.number)}</a>${starHtml(r)} ${r.us ? "us" : H(r.nickname)}</th>
        <td><b>${n0(r.rating)}</b>${r.sd != null ? `<small> ±${n0(r.sd)}</small>` : ""}</td><td>${n0(r.auto)}</td><td>${n0(r.teleop)}</td><td>${cov}</td></tr>${bits ? `<tr class="x"><td colspan="5">${bits}</td></tr>` : ""}</tbody>`;
    };
    const T = k => CS.terms && CS.terms[k] ? `<span class="hl"><b>${H(CS.terms[k].name)}</b>: ${H(CS.terms[k].how)}</span>` : "";
    const help = size === "print" || !CS.terms ? "" : " " + CS.help(T("rating") + T("coverage"), "What these numbers are");
    return `<table class="br-tb"><thead><tr><th scope="col"><span class="vh">Team</span></th><th scope="col">${H(term("rating", "Our rating"))}${help}</th><th scope="col">Auto</th><th scope="col">Teleop</th><th scope="col">Video</th></tr></thead>
      ${tab.map(([s, t, c]) => `<tbody><tr class="br-sd ${c}"><th colspan="5" scope="rowgroup">${H(t)}</th></tr></tbody>${b.robots.filter(r => r.side === s).map(row).join("")}`).join("")}</table>`;
  }
  /** the field from our driver station: whom to meet where, and where our robots usually start */
  function fieldHtml(b) {
    const df = b.lines.find(x => x.k === "defend" && x.field), al = b.alliance, op = other(al), W = 72, L = 148, X = u => (Math.min(.9, Math.max(.1, u)) * W).toFixed(1), Y = v => (L - v * L).toFixed(1);
    const st = (b.starts || []).filter(s => s.xy).map(s => ({ t: tn(s.team), u: al === "red" ? s.xy[1] / WID : 1 - s.xy[1] / WID, v: al === "red" ? (LEN - s.xy[0]) / LEN : s.xy[0] / LEN }));
    if (!df && !st.length) return "";
    return `<div class="br-fw"><svg class="br-f" viewBox="-6 -14 ${W + 12} ${L + 28}" role="img" aria-label="The field from our driver station"><rect class="bg" width="${W}" height="${L}" rx="4"/><rect class="z ${op}" width="${W}" height="${(.244 * L).toFixed(1)}"/><rect class="z ${al}" y="${Y(.244)}" width="${W}" height="${(.244 * L).toFixed(1)}"/><line class="mid" x2="${W}" y1="${L / 2}" y2="${L / 2}"/>
      <text x="${W / 2}" y="-5">Their wall</text><text x="${W / 2}" y="${L + 10}">Our wall</text>${df ? `<circle class="rg" cx="${X(df.field[0])}" cy="${Y(df.field[1])}" r="12"/><circle class="${op}" cx="${X(df.field[0])}" cy="${Y(df.field[1])}" r="9"/><text class="on" x="${X(df.field[0])}" y="${+Y(df.field[1]) + 2.5}">${tn(df.target)}</text>` : ""}
      ${st.map(s => `<circle class="${al}" cx="${X(s.u)}" cy="${Y(s.v)}" r="9"/><text class="on" x="${X(s.u)}" y="${+Y(s.v) + 2.5}">${H(s.t)}</text>`).join("")}</svg>
      <div>${df ? `<p><b>${tn(df.target)}</b> shoots most from the ringed spot.</p>` : ""}${(b.starts || []).length ? `<p>Where ours started before: ${b.starts.map(s => `<b>${tn(s.team)}</b> ${H(s.text)}`).join("; ")}. ${H(sameSide(b.starts))}</p>` : ""}<p>Seen from our driver station.</p></div></div>`;
  }

  /** the six numbers first: who is with us and against us. Where the table is beside the plan (wide), it isn't needed */
  const sixHtml = b => `<div class="br-six">${(b.ours ? [["us", "With", b.alliance], ["them", "Against", other(b.alliance)]] : [["red", "Red", "red"], ["blue", "Blue", "blue"]]).map(([s, t, c]) => { const l = b.robots.filter(r => r.side === s && !r.us); return `<div class="${c}" role="group" style="flex-grow:${l.length}" aria-label="${t}${b.ours ? " us" : ""}"><small aria-hidden="true">${t}</small>${l.map(r => `<a href="#/${b.ev}/t/${H(r.team)}">${H(r.number)}</a>`).join("")}</div>`; }).join("")}</div>`;
  function headHtml(b, size) {
    const t = b.start, link = size === "card", m = `<${link ? `a href="#/${b.ev}/match/${H(b.key)}"` : "span"} class="br-m">${H(b.short)}</${link ? "a" : "span"}>`;
    return `<header class="br-h${b.ours ? "" : " plain"}">${m}${b.ours ? `<span>${b.result ? "We were" : "We are"} ${b.alliance.toUpperCase()}${b.station ? `, station ${b.station}` : ""}</span>` : ""}
      <span class="br-t">${H(t.text)}${b.result || size === "print" ? "" : ` <small class="br-cd" data-t="${t.est || ""}"></small>`}</span>${b.result || !t.est ? "" : `<small class="br-late"${lateText(b) ? "" : " hidden"}>${H(lateText(b))}</small>`}</header>${size === "print" || b.result ? "" : sixHtml(b)}`;
  }
  function oddsHtml(b) {
    if (!b.odds) return b.ours && !b.result ? `<div class="br-sc">No win chance yet for this match.</div>` : "";
    const p = b.odds.p, al = b.alliance || "red";
    return `<div class="br-odds"><div class="br-big">${H(b.odds.text)}<small>${b.ours ? "we win" : "red wins"}</small></div>
      <div class="br-sc">${b.odds.epa_text ? `EPA says ${H(b.odds.epa_text)}${b.odds.disagree ? ` <span class="br-bs guess">the two disagree</span>` : ""}<br>` : ""}${b.score ? [["Score", "ours"], ["vs", "theirs"]].map(([w, k]) => `<span>${w} <b>${n0(b.score[k].mean)}</b> (${n0(b.score[k].lo)} to ${n0(b.score[k].hi)})</span>`).join(" ")
        : b.pred && b.pred.red != null ? `Score red <b>${n0(b.pred.red.mean ?? b.pred.red)}</b>, blue <b>${n0(b.pred.blue.mean ?? b.pred.blue)}</b>` : ""}</div>
      <div class="br-bar" role="img" aria-label="${H(`${b.ours ? "We win" : "Red wins"} ${b.odds.text}`)}"><i class="${al}" style="width:${(p * 100).toFixed(1)}%"></i><i class="${other(al)}" style="width:${(100 - p * 100).toFixed(1)}%"></i></div></div>
      ${b.goal ? `<div class="br-goal"><b>${H(goalText(b.goal))}</b>${H(goalWhy(b.goal))}</div>` : ""}`;
  }
  function matchHtml(b, size) {
    if (b.missing) return `<div class="br-in"><div class="br-off"><b>${H(b.short)}</b> ${H(b.missing)}</div></div>`;
    const print = size === "print", card = size === "card", lines = (card ? b.lines.filter(x => x.card) : b.lines).map(x => lineHtml(b, x, size)).join("");
    const swing = b.swing ? `<div class="br-sw">${H(b.swing)}</div>` : "", notes = !card && (b.notes || []).length ? `<div>${b.notes.map(n => `<div>${noteHtml(n, b.asof, 200)}</div>`).join("")}</div>` : "";
    const plan = `${oddsHtml(b)}${lines ? `<div>${lines}</div>` : ""}`;
    const left = b.result ? `<div class="br-res">${H(headline(b))}${b.result.rp != null && b.key.includes("_qm") ? ` <span class="br-sc">${b.ours ? `${b.result.rp} RP for us` : ""}</span>` : ""}</div>
        ${(b.lessons || []).length ? `<ul class="br-les">${b.lessons.map(x => `<li>${H(x)}</li>`).join("")}</ul>` : b.ours ? `<div class="br-sc">No saved plan from before this match to compare with.</div>` : ""}
        ${print && b.plan ? `<div><b>What the plan said before the match</b></div>${plan}` : !card && b.plan ? `<details class="br-l" data-id="${H(b.key)}:plan"${OPEN.has(b.key + ":plan") ? " open" : ""}><summary><span class="br-lab">Plan</span><span class="br-tx">What the plan said before the match</span><span class="br-meta br-more">Show ${CS.icon("chevR")}</span></summary>${plan}</details>` : ""}` : plan;
    const field = !card && !b.result && b.plan ? fieldHtml(b) : "", bots = robotsHtml(b, size), under = !print && b.robots.filter(r => r.note).length > 2;
    return `<div class="br-in">${headHtml(b, size)}<div class="br-b${print || (b.result && !b.ours) ? "" : " two"}"><div class="br-col">${left}${print || b.result ? "" : swing}${under ? field : ""}</div><div class="br-col">${print && field ? `<div class="br-side">${bots}${field}</div>${notes}` : bots + notes + (under ? "" : field)}</div>
      ${print ? (b.result ? "" : swing) : ""}${print ? `<div class="br-pen" aria-hidden="true"><i></i><i></i><i></i></div>` : ""}<div class="br-ft">${print && b.event ? H(b.event) + ". " : ""}${H(asOfText(b))}${b.odds && b.ours ? ". Win chance and scores: our simulation of the match. Ranges hold 8 of 10 simulations." : "."}</div></div></div>`;
  }
  /** redraw when notes or stars change, until the page goes away */
  function alive(b, paint) {
    const on = e => { if (!e.detail || !e.detail.ev || e.detail.ev === b.ev) people(b, true).then(paint); }, evs = ["cs:notes", "cs:picklist"];
    evs.forEach(x => document.addEventListener(x, on)); cleanup.push(() => evs.forEach(x => document.removeEventListener(x, on)));
    if (b.late) b.late.then(paint, () => { });
  }
  const why = async (b, box) => {          // the defending advice describes the whole event, so it is fetched on demand and never in replay
    const x = b.lines.find(y => y.k === "defend"), ul = box.querySelector(".br-why"); if (!x || b.asof || ul.dataset.more) return;
    ul.dataset.more = "1"; const s = await file(`${b.ev}/spec/${x.target}.json`);
    CS.say.meetIt(s, "them").forEach(t => { const li = document.createElement("li"); li.textContent = t; ul.insertBefore(li, ul.lastElementChild); });
  };
  // the spec sheet's sentences that say where or when to meet it; seat: whose left and right (adviceText)
  CS.say.meetIt = (s, seat) => ((s && s.defense && s.defense.advice) || []).filter(t => /^(Returns to|Starts most)/.test(t)).slice(0, 2).map(t => adviceText(t, seat));

  CS.matchBriefEl = (b, o = {}) => {
    css();
    const size = o.size || "card", el = document.createElement("section");
    el.className = `br br-${size} ${b.ours ? b.alliance : ""}`; el.setAttribute("aria-label", `Brief for ${b.label || b.short}`);
    const tick = () => {
      if (b.missing) return;
      const p = b.result ? "" : passed(b.start.est, b.asof), note = lateText(b);
      el.querySelectorAll(".br-cd").forEach(c => { const t = +c.dataset.t; if (!t) return;
        const s = Math.round((t - (b.asof || Date.now() / 1000)) / 60); c.textContent = p === "now" || s === 0 ? "about now" : p || s > 2880 ? "" : s >= 90 ? `in ${Math.floor(s / 60)} h ${s % 60} min` : `in ${s} min`; });
      el.querySelectorAll(".br-late").forEach(c => { c.hidden = !note; c.textContent = note; });
    };
    const paint = () => { el.innerHTML = matchHtml(b, size); tick();
      el.querySelectorAll("details[data-id]").forEach(x => { x.ontoggle = () => { if (x.open) OPEN.add(x.dataset.id); else OPEN.delete(x.dataset.id); if (x.open && x.dataset.k === "defend") why(b, x); }; }); };
    paint(); alive(b, paint);
    if (!b.asof && !b.result) { const iv = setInterval(tick, 15000); cleanup.push(() => clearInterval(iv)); }
    return el;
  };

  // ---------------------------------------------------------------- team brief
  const fact = m => m && m.v != null && m.n >= 3 && !m.lower_bound && m.tier !== "grey" ? m.v : null;
  // what "strong" and "weak" are read from: name, value (null = not enough to rank on), 1 = more is better
  const RANKED = [["auto", s => s.rating && s.rating.auto, 1], ["teleop", s => s.rating && s.rating.teleop, 1], ["FUEL made", s => fact(s.video && s.video.made_pm), 1], ["accuracy", s => fact(s.video && s.video.acc), 1], ["scoring pace", s => fact(s.video && s.video.pts_active_min), 1],
    ["time between volleys", s => fact(s.video && s.video.cycle_s), -1], ["fire rate", s => fact(s.video && s.video.fire), 1], ["volley size", s => fact(s.video && s.video.hopper), 1], ["top speed", s => fact(s.video && s.video.speed_p95), 1]];
  function standings(teams, me) {
    const out = [];
    for (const [name, get, dir] of RANKED) {
      const v = get(me); if (v == null) continue;
      const all = teams.map(get).filter(x => x != null); if (all.length < 8) continue;
      out.push({ name, place: 1 + all.filter(x => (x - v) * dir > 0).length, of: all.length });
    }
    const say = x => `${x.name} (${ord(x.place)} of ${x.of})`;
    return { strong: out.filter(x => x.place <= Math.ceil(x.of / 4)).sort((a, b) => a.place / a.of - b.place / b.of).slice(0, 3).map(say), weak: out.filter(x => x.place > x.of * .75).sort((a, b) => b.place / b.of - a.place / a.of).slice(0, 3).map(say) };
  }

  CS.teamBrief = async (ev, team, o = {}) => {
    const asof = +o.asof || null;
    const [d, sd, sc, tj, sp, ej] = await Promise.all([file(asof ? `${ev}/dash/${asof}.json` : `${ev}/dashboard.json`), asof ? file(`${ev}/scout/${asof}.json`) : scoutData(ev), file(`${ev}/schedule.json`), asof ? null : getTeam(ev, team).catch(() => null), asof ? null : file(`${ev}/spec/${team}.json`), asof ? null : file(`${ev}/event.json`)]);
    const teams = (sd && sd.teams) || [], s = teams.find(x => x.team === team) || {}, rs = (d && d.ratings) || [], r = rs.find(x => x.team === team) || {}, v = s.video || {}, rt = s.rating || {}, bl = r.blend || {};
    const us = (d && d.team) || (sc && sc.team) || null, ref = asof || Date.now() / 1000;
    if (!r.team && !s.team && !(tj && tj.key)) return { v: 1, ev, team, number: tn(team), asof, missing: "No data for this team at this event yet." };
    const b = { v: 1, ev, team, number: tn(team), nickname: r.nickname || s.nickname || (tj && tj.nickname) || "", asof, us: team === us, rank: r.rank ?? s.rank ?? null, of: rs.length || teams.length || null, record: r.record || rt.record || "",
      rating: bl.total ?? rt.blend ?? null, sd: bl.sd ?? rt.sd ?? null, auto: bl.auto ?? rt.auto ?? null, teleop: bl.teleop ?? rt.teleop ?? null, epa: (r.epa && r.epa.total) ?? rt.epa ?? null, coverage: r.coverage || s.coverage || null, note: null, star: false, dnp: false };
    b.place = b.rating == null || !rs.length ? null : 1 + rs.filter(x => x.blend && x.blend.total > b.rating).length;

    // ---- one sentence on what it does
    const hp = tj && typeof hubPhaseSummary === "function" && !(tj.verified_only === false) ? hubPhaseSummary(tj.analytics && tj.analytics.hub) : null, seen = hp && hp.on.n ? hp : null, low = t => t[0].toLowerCase() + t.slice(1), out = [];
    if (seen) out.push(`${seen.on.label} while its hub is on, ${low(seen.off.label)} while it is off (${plural(Math.max(seen.on.n, seen.off.n), "match", "matches")}${seen.on.thin || seen.off.thin ? ", little video" : ""}).`);
    if (b.auto != null && b.teleop != null) out.push(`About ${n0(b.auto)} points in auto and ${n0(b.teleop)} in teleop.`);
    b.does = out.join(" ");
    const st = standings(teams, s); b.strong = st.strong; b.weak = st.weak;

    // ---- facts: defends, stops, climbs only when it matters here, trend only when it isn't flat
    b.watch = CS.say.meetIt(sp, b.us ? "us" : "");
    const n = (s.coverage && s.coverage.n) || 0;
    b.defends = n && v.def_matches != null ? (v.def_matches ? `Played defense in ${v.def_matches} of ${n} tracked matches${v.def_secs ? `, ${n0(v.def_secs)} s in all` : ""}` : `Never seen defending in ${plural(n, "tracked match", "tracked matches")}`) : "";
    const sp1 = robotStops(s); b.stops = sp1 ? sp1.text : "";
    const cl = s.climb, matters = sd && sd.event_stats && sd.event_stats.climb_matters;
    b.climb = cl && cl.n && (cl.rate > 0 || matters) ? (cl.rate > 0 ? `Climbed in ${Math.round(cl.rate * cl.n)} of ${plural(cl.n, "qual")}${cl.levels ? ` (${Object.entries(cl.levels).filter(([l, c]) => +l > 0 && c).map(([l, c]) => `level ${l} ${c === 1 ? "once" : c + " times"}`).join(", ")})` : ""}` : `Hasn't climbed in ${plural(cl.n, "qual")}`) : "";
    const tr = s.trend && s.trend.tba;
    b.trend = tr && tr.verdict && tr.verdict !== "flat" && tr.diff != null ? `${tr.diff > 0 ? "Getting better" : "Getting worse"}: its alliances ${tr.diff > 0 ? "gained" : "lost"} about ${n0(Math.abs(tr.diff))} points in the last ${tr.last_n} matches (${n0(tr.ci && tr.ci[0])} to ${n0(tr.ci && tr.ci[1])})` : "";
    b.flags = dataFlags(s).map(f => f.text);                              // (quant.js: the same words on every page)

    // ---- next and last match (replay: only quals are known ahead, results only well after the match)
    const ms = ((sc && sc.matches) || []).filter(m => [...(m.red || []), ...(m.blue || [])].includes(team)).sort((x, y) => x.time - y.time), done = m => m.played && m.result && !(asof && m.time + 600 > asof);
    const side = m => (m.red || []).includes(team) ? "red" : "blue", rel = m => b.us || !us ? "" : [...m[side(m)]].includes(us) ? "with us" : (m[other(side(m))] || []).includes(us) ? "against us" : "";
    const say = m => done(m) ? m.time : startAt(m.time, (plansOf(d).find(p => p.key === m.key) || {}).start_est, (((ej && ej.matches) || []).find(e => e.key === m.key) || {}).pred).est;       // when it really starts: the Dashboard's and the Schedule's time
    const one = m => m && { key: m.key, short: m.short, time: m.time, when: clock(say(m), ref), alliance: side(m), rel: rel(m), result: done(m) ? { ours: m.result[side(m)], theirs: m.result[other(side(m))], won: m.result.winner === side(m), tie: m.result.winner === "tie" || (!m.result.winner && m.result.red === m.result.blue) } : null };
    b.next = one(ms.find(m => !done(m) && !(asof && m.comp_level !== "qm" && m.time - 1500 > asof))) || null; b.last = one(ms.filter(done).pop()) || null;
    const np = b.us && !b.next && d && d.next_playoff; if (np) b.open = `${np.label || `Playoff ${np.set}`}${np.time ? `, ${clock(np.time, ref)}` : ""}, opponent not set yet`;
    const x = o.match && ms.find(m => m.key === o.match); b.match = x ? one(x) : null;
    if (us && !b.us) b.meets = ms.filter(m => rel(m) && !done(m) && !(asof && m.comp_level !== "qm")).map(m => ({ key: m.key, short: m.short, rel: rel(m) }));
    b.as_of = d && d.event ? { ts: d.event.now, quals_played: d.event.quals_played } : null;
    return people(b);
  };
  const standText = b => [b.rank != null ? `${ord(b.rank)}${b.of ? ` of ${b.of}` : ""}` : "", b.record].filter(Boolean).join(", ");
  const resText = m => `${m.short} ${m.result.tie ? "tied" : m.result.won ? "won" : "lost"} ${m.result.ours} to ${m.result.theirs}`;
  const nextText = m => `${m.short}, ${m.when}, ${m.alliance}${m.rel ? `, ${m.rel}` : ""}`;
  // the facts of a team brief, in order: [name, text]; both the page and the message read this one list
  const teamFacts = b => [["Strong", b.strong.length ? cap(listed(b.strong)) : ""], ["Weak", b.weak.length ? cap(listed(b.weak)) : ""], ["Watch for", b.watch.join(" ")], ["Defense", b.defends], ["Stops", b.stops], ["Climb", b.climb], ["Trend", b.trend], ["Careful", b.flags.join(" ")]].filter(x => x[1]);
  CS.teamBriefText = b => {
    if (b.missing) return `${b.number}: ${b.missing}`;
    const c = covOf(b.coverage), L = [`${b.number}${b.nickname ? ` ${b.nickname}` : ""}: ${standText(b)}${b.dnp ? ". DO NOT PICK" : b.star ? ". Starred" : ""}`,
      `Our rating ${n0(b.rating)}${b.sd != null ? ` ± ${n0(b.sd)}` : ""}${b.place ? ` (${b.place > 1 ? ord(b.place) + " " : ""}best here)` : ""}, ${c.t}${b.does ? `. ${b.does}` : ""}`];
    teamFacts(b).forEach(([k, t]) => L.push(`${k}: ${t}`));
    if (b.note) L.push(`Note: ${clip(b.note.text, 160)} (${b.note.by})`);
    if (b.last) L.push(`Last: ${resText(b.last)}`); if (b.next || b.open) L.push(`Next: ${b.next ? nextText(b.next) : b.open}`);
    const a = asOfText(b); if (a) L.push(a + ".");
    return L.join("\n");
  };
  CS.teamBriefEl = (b, o = {}) => {
    css();
    const size = o.size || "card", el = document.createElement("section"); el.className = `br br-${size} br-team`; el.setAttribute("aria-label", `Brief for team ${b.number}`);
    const paint = () => {
      if (b.missing) { el.innerHTML = `<div class="br-in"><div class="br-off"><b>${H(b.number)}</b> ${H(b.missing)}</div></div>`; return; }
      const mk = m => `<a href="#/${b.ev}/match/${H(m.key)}">${H(m.short)}</a>`, x = b.match, rows = teamFacts(b).map(([k, t]) => `<dt>${H(k)}</dt><dd>${H(t)}</dd>`);
      if (b.note || size === "full") rows.push(`<dt>Newest note</dt><dd>${b.note ? noteHtml(b.note, b.asof, 240) : `<span class="muted">No notes yet</span>`}</dd>`);
      if (b.dnp && b.reason && !(b.note && b.note.text.includes(b.reason))) rows.push(`<dt>Do not pick</dt><dd>${H(b.reason)}</dd>`);
      if (b.last) rows.push(`<dt>Last match</dt><dd>${mk(b.last)}${H(resText(b.last).slice(b.last.short.length))}</dd>`);
      rows.push(`<dt>Next match</dt><dd>${b.next ? `${mk(b.next)}${H(nextText(b.next).slice(b.next.short.length))}` : b.open ? H(b.open) : `<span class="muted">None on the schedule</span>`}</dd>`);
      if ((b.meets || []).length && size === "full") rows.push(`<dt>Meets us</dt><dd>${b.meets.map(m => `${mk(m)} ${m.rel}`).join(", ")}</dd>`);
      el.innerHTML = `<div class="br-in"><header class="br-h plain"><a class="br-m" href="#/${b.ev}/t/${H(b.team)}">${H(b.number)}</a><span>${H(b.nickname)}</span>${starHtml(b)}${dnpHtml(b)}<span class="br-t">${H(standText(b))}${x && x.rel ? `<br><small>${H(cap(x.rel))} in ${H(x.short)}</small>` : ""}</span></header>
        <div class="br-b"><div class="br-odds"><div class="br-big">${n0(b.rating)}<small>${H(term("rating", "Our rating"))}</small></div><div class="br-sc">${b.sd != null ? `± ${n0(b.sd)} points a match` : "points a match"}${b.place ? `, ${b.place > 1 ? ord(b.place) + " " : ""}best here` : ""}<br>${covPill(b.coverage, {})}${b.epa != null ? ` EPA ${n0(b.epa)}` : ""}</div></div>
        ${b.does ? `<p class="br-say">${H(b.does)}</p>` : ""}<dl class="br-kv">${rows.join("")}</dl>${b.asof ? `<div class="br-ft">${H(asOfText(b))}.</div>` : ""}</div></div>`;
    };
    paint(); alive(b, paint);
    return el;
  };

  // ---------------------------------------------------------------- event brief: our event on one page
  async function eventBrief(ev, asof) {
    const d = await api(asof ? `${ev}/dash/${asof}.json` : `${ev}/dashboard.json`), us = d.team, ref = asof || Date.now() / 1000;
    const [P, N] = await Promise.all([CS.picks ? soon(CS.picks(ev)) : null, CS.notesAll ? soon(CS.notesAll(ev)) : null]);
    const rs = d.ratings || [], me = rs.find(r => r.team === us) || {}, ours = d.schedule || [], ps = plansOf(d);
    const over = d.phase ? d.phase !== "quals" : !!(d.event && d.event.quals_total && d.event.quals_played >= d.event.quals_total), pj = (d.our_team && d.our_team.projection) || me.projection;
    const has = (s, t) => !!(s && s.has && s.has(t)), R = Object.fromEntries(rs.map(r => [r.team, r])), { list, ordered, group } = CS.bestPicks(d, P, ev), gone = (CS.gone && CS.gone(ev)) || (P && P.taken);
    const vid = rs.map(r => (r.coverage && r.coverage.n) || 0), quals = ours.filter(s => s.comp_level === "qm" && s.played && s.result).length, ranked = String(me.record || "").split("-").reduce((a, x) => a + (+x || 0), 0);
    return { v: 1, ev, asof, us, name: (d.event && d.event.name) || ev, rank: me.rank ?? null, of: rs.length || null, record: me.record || "", unranked: me.record ? Math.max(0, quals - ranked) : 0, rp: me.rp ?? null, rating: me.blend || null, projection: !over && pj && pj.rank_mean != null ? pj : null, over, phase: d.phase || null, open: d.next_playoff || null, ref,
      as_of: { ts: d.event && d.event.now, quals_played: d.event && d.event.quals_played, quals_total: d.event && d.event.quals_total },
      next: ours.filter(s => !s.played).map(s => { const p = ps.find(x => x.key === s.key), a = p && p.alliance || s.alliance, all = (p && p.teams) || null; return { key: s.key, short: s.short, when: clock((p && p.start_est) || s.time, ref), alliance: a, with: (all ? all[a] : [us, ...(s.partners || [])]).filter(t => t !== us), against: all ? all[other(a)] : s.opponents || [], win: wp5((p && p.prediction && p.prediction.win_prob) ?? s.win_prob), goal: p && p.queue && p.queue.mode === "goal" && p.queue.lever ? p.queue.lever.bonus : null }; }),
      results: ours.filter(s => s.played && s.result).map(s => ({ key: s.key, short: s.short, alliance: s.alliance, ours: s.result[s.alliance], theirs: s.result[other(s.alliance)], won: s.result.won, tie: s.result.tie, rp: s.comp_level === "qm" ? s.result.rp : null })),
      picks: list.slice(0, 14).map(t => ({ team: t, number: tn(t), nickname: R[t].nickname || "", rank: R[t].rank, rating: (R[t].blend || {}).total, sd: (R[t].blend || {}).sd, auto: (R[t].blend || {}).auto, coverage: R[t].coverage, star: has(P && P.stars, t), taken: has(gone, t), group: /\d/.test(group[t]) ? group[t] : "" })), ordered, picks_by: P && P.updated_by ? (P.updated_by.display_name || P.updated_by) : null,
      dnp: P && P.dnp ? [...P.dnp].map(t => ({ number: tn(t), reason: (!asof && P.reasons && P.reasons[t]) || "" })) : [],
      notes: ((N && N.list) || []).filter(x => x && x.text && !(asof && x.created_at > asof)).sort((x, y) => y.created_at - x.created_at).slice(0, 5).map(x => ({ team: x.team ? tn(x.team) : null, match: x.match ? shortKey(x.match) : null, text: x.text, by: (x.author && x.author.display_name) || "a scout", at: x.created_at })),
      video: vid.length ? { lo: Math.min(...vid), hi: Math.max(...vid), none: vid.filter(x => !x).length } : null };
  }
  const evStand = b => `${b.rank != null ? `${ord(b.rank)}${b.of ? ` of ${b.of}` : ""}` : "No rank yet"}${b.record ? `, ${b.record}${b.unranked ? ` (${b.unranked} more not in the ranking)` : ""}` : ""}${b.rp != null ? `, ${plural(Math.round(b.rp), "ranking point")}` : ""}`;
  const evProj = b => b.projection ? `Likely to finish ${ord(Math.round(b.projection.rank_p10))} to ${ord(Math.round(b.projection.rank_p90))}; top 8 in ${wp5(b.projection.p_top8)} of simulations.` : "";
  const evVideo = b => !b.video ? "" : `Tracked video per team: ${b.video.lo === b.video.hi ? b.video.lo : `${b.video.lo} to ${b.video.hi}`} matches${b.video.none ? `; ${plural(b.video.none, "team")} with none` : ""}.`;
  const goalShort = g => g ? BONUS[g] || g : "";
  function eventText(b) {
    const L = [`${tn(b.us)} at ${b.name}: ${evStand(b)}`]; if (evProj(b)) L.push(evProj(b));
    b.next.forEach(m => L.push(`${m.short} ${m.when} ${m.alliance.toUpperCase()}: with ${m.with.map(tn).join(", ")}, against ${m.against.map(tn).join(", ")}. Win ${m.win}${m.goal ? `, play for ${goalShort(m.goal)}` : ""}`));
    if (!b.next.length && b.results.length) L.push(b.results.map(m => `${m.short} ${m.tie ? "T" : m.won ? "W" : "L"} ${m.ours}-${m.theirs}`).join(", "));
    L.push(`${b.ordered ? "Our pick order (for our team only)" : "Best by our rating"}: ${b.picks.slice(0, 12).map(p => `${p.number}${p.group || p.taken || p.star ? ` (${[p.group && `${p.group} pick`, p.taken && "taken", !p.group && p.star && "starred"].filter(Boolean).join(", ")})` : ""}`).join(", ")}`);
    if (b.dnp.length) L.push(`Do not pick: ${b.dnp.map(x => x.number + (x.reason ? ` (${clip(x.reason, 50)})` : "")).join(", ")}`);
    L.push(asOfText(b) + ".");
    return L.join("\n");
  }
  function eventEl(b, size) {
    css();
    const el = document.createElement("section"), print = size === "print", tms = l => l.map(t => `<a href="#/${b.ev}/t/${H(t)}">${tn(t)}</a>`).join(", ");
    el.className = `br br-${size}`; el.setAttribute("aria-label", "Event brief");
    const x = b.open, wait = x ? `<div><b>${H(x.label || `Playoff ${x.set}`)}</b>${x.time ? `, ${H(clock(x.time, b.ref))}` : ""}: ${x.candidates && x.candidates.length ? `we play ${x.candidates.map(c => `${c.alliance ? `alliance ${c.alliance} ` : ""}(${tms(c.teams || [])})`).join(" or ")}` : `we play the ${H(listed(x.feeders || []))}`}.</div>` : "";
    const mt = b.next.length ? `<table class="br-tb"><thead><tr><th scope="col">Next matches</th><th scope="col">Win</th></tr></thead>${b.next.map(m => `<tbody class="rb"><tr><th scope="row"><a class="n" href="#/${b.ev}/brief/${H(m.key)}${b.asof ? "/" + b.asof : ""}">${H(m.short)}</a> ${H(m.when)}, we are <b>${m.alliance.toUpperCase()}</b></th><td><b>${H(m.win)}</b></td></tr>
        <tr class="x"><td colspan="2">With ${tms(m.with)}. Against ${tms(m.against)}.${m.goal ? ` <span class="br-tag">Play for ${H(goalShort(m.goal))}</span>` : ""}</td></tr></tbody>`).join("")}</table>`
      : wait ? "" : `<div class="br-sc">${{ out: "We are out of the playoffs.", done: "The event is over.", selection: "Quals are done. Alliance selection is next.", playoffs: "Our next playoff match isn't set yet." }[b.phase] || (b.over ? "All our quals are played." : "No match of ours is planned at the moment.")}</div>`;
    const rs = b.results.length ? `<table class="br-tb"><thead><tr><th scope="col">Results</th><th scope="col">Us</th><th scope="col">Them</th><th scope="col">RP</th></tr></thead>${b.results.slice(print ? -14 : -20).map(m => `<tbody class="rb"><tr><th scope="row"><a class="n" href="#/${b.ev}/match/${H(m.key)}">${H(m.short)}</a> ${m.tie ? "Tied" : m.won ? "Won" : "Lost"}</th><td><b>${m.ours}</b></td><td>${m.theirs}</td><td>${m.rp ?? "–"}</td></tr></tbody>`).join("")}</table>` : "";
    const pk = `<table class="br-tb"><thead><tr><th scope="col">${b.ordered ? `Our pick order${b.picks_by ? `, last changed by ${H(b.picks_by)}` : ""}` : "Best robots by our rating (no team pick order yet)"}</th><th scope="col">${H(term("rating", "Our rating"))}</th><th scope="col">Auto</th><th scope="col">Rank</th><th scope="col">Video</th></tr></thead>
      ${b.picks.map((p, i) => `<tbody class="rb"><tr><th scope="row">${i + 1}. <a class="n" href="#/${b.ev}/t/${H(p.team)}">${H(p.number)}</a>${starHtml(p)}${p.group ? ` <span class="br-tag">${H(p.group)} pick</span>` : ""}${p.taken ? ` <span class="br-tag">Taken</span>` : ""} ${H(p.nickname)}</th><td><b>${n0(p.rating)}</b>${p.sd != null ? `<small> ±${n0(p.sd)}</small>` : ""}</td><td>${n0(p.auto)}</td><td>${p.rank ?? "–"}</td><td>${print ? H(covOf(p.coverage).t.replace("video ", "")) : covPill(p.coverage, { short: true })}</td></tr></tbody>`).join("")}</table>
      ${b.dnp.length ? `<div><b>Do not pick:</b> ${b.dnp.map(x => H(x.number + (x.reason ? ` (${clip(x.reason, 60)})` : ""))).join(", ")}</div>` : ""}`;
    el.innerHTML = `<div class="br-in"><header class="br-h plain"><span class="br-m">${tn(b.us)}</span><span>${H(b.name)}</span><span class="br-t">${H(evStand(b))}</span></header>
      <div class="br-b two"><div class="br-col">${evProj(b) ? `<div class="br-sw">${H(evProj(b))}</div>` : ""}${wait}${mt}${rs}</div><div class="br-col">${pk}${b.notes.length ? `<div><b>Newest notes</b>${b.notes.map(n => `<div>${n.team || n.match ? `<b>${H([n.team, n.match].filter(Boolean).join(", "))}</b> ` : ""}${noteHtml(n, b.asof, 120)}</div>`).join("")}</div>` : ""}</div>
      <div class="br-ft">${H(asOfText(b))}. ${H(evVideo(b))}</div></div></div>`;
    return el;
  }

  // ---------------------------------------------------------------- page: #/<ev>/brief[/<match>][/<replay ts>]
  const isTs = x => /^\d{9,12}$/.test(x || "");
  CS.route("brief", async (ev, a, c) => {
    crumbs([[ev, `#/${ev}`], ["Brief"]]); $updated.textContent = "";
    css(); const at = location.hash;
    // the Dashboard is on a replay time: stay on it. A match's brief gets it in its address, so a copied link shows the same thing
    const want = isTs(a) ? null : a || null, held = CS.asofGet && CS.asofGet(ev), ts = isTs(a) ? a : isTs(c) ? c : held;
    if (want && !c && held) { location.replace(`#/${ev}/brief/${want}/${held}`); return; }
    const d = await api(ts ? `${ev}/dash/${ts}.json` : `${ev}/dashboard.json`), up = plansOf(d), tail = ts ? "/" + ts : "", back = isTs(a) ? tail : "";       // back = to the event brief
    const key = want && !want.includes("_") && CS.matchKeyOf ? CS.matchKeyOf(ev, want) || want : want;       // q43 works too
    let b = key ? await CS.matchBrief(ev, key, { asof: ts, d }) : await eventBrief(ev, ts);
    if (location.hash !== at) return;                    // another page was opened meanwhile
    const hash = `#/${ev}/brief${key ? "/" + key + tail : back}`, name = key ? `${b.short} brief` : "Event brief";
    crumbs([[(d.event && d.event.name) || ev, `#/${ev}`], [name]]);
    const root = document.createElement("div"); root.className = "br-page"; root.innerHTML = `<h1 class="vh">${H(name)}</h1><div class="br-top"><nav class="br-tabs" aria-label="Briefs"><a href="#/${ev}/brief${back}"${key ? "" : ' aria-current="page"'}>Event</a>${up.map(p => `<a class="${p.alliance}" href="#/${ev}/brief/${H(p.key)}${tail}"${p.key === key ? ' aria-current="page"' : ""}>${H(p.short)}</a>`).join("")}${key && !up.some(p => p.key === key) ? `<a href="${H(hash)}" aria-current="page">${H(b.short)}</a>` : ""}</nav>
      <div class="br-acts"><button type="button" data-a="print">${CS.icon("print")}Print</button><button type="button" data-a="copy">${CS.icon("copy")}Copy</button><button type="button" data-a="share">${CS.icon("share")}Share</button></div></div>
      ${ts ? `<div class="br-rp"><span><b>Replay:</b> what we knew at ${H(fmtDay(+ts))}.</span><a href="#/${ev}/brief${key ? "/" + key : ""}" data-now>Show the latest</a></div>` : ""}`;
    let full, sheet;
    const draw = () => { const x = key ? ["full", "print"].map(size => CS.matchBriefEl(b, { size })) : ["full", "print"].map(size => eventEl(b, size)); if (full) { full.replaceWith(x[0]); sheet.replaceWith(x[1]); } else root.append(...x); [full, sheet] = x; };
    draw(); $app.replaceChildren(root);
    if (!key) {      // stars, order or notes changed (a match's brief redraws itself)
      const mine = x => JSON.stringify([x.picks, x.dnp, x.notes]), on = async e => { if (e.detail && e.detail.ev !== ev) return; const n = await eventBrief(ev, ts).catch(() => null); if (n && root.isConnected && mine(n) !== mine(b)) { b = n; draw(); } };
      for (const x of ["cs:notes", "cs:picklist"]) { document.addEventListener(x, on); cleanup.push(() => document.removeEventListener(x, on)); }
    }
    // Ctrl+P: a sheet with many notes is shrunk to one page (the Print button's CS.print does the same with its own copy)
    const fit = () => { sheet.style.cssText = "display:block;position:absolute;visibility:hidden;width:716px"; const z = Math.min(1, Math.sqrt(940 / sheet.scrollHeight)); sheet.style.cssText = z < 1 ? `zoom:${(z * .98).toFixed(3)}` : ""; }, unfit = () => { sheet.style.cssText = ""; };
    addEventListener("beforeprint", fit); addEventListener("afterprint", unfit); cleanup.push(() => { removeEventListener("beforeprint", fit); removeEventListener("afterprint", unfit); });
    const link = CS.shareUrl ? CS.shareUrl(hash).catch(() => "") : null;            // looked up now: phones only allow copying during the tap
    const text = () => key ? CS.matchBriefText(b) : eventText(b), now = root.querySelector("[data-now]"), title = `${name}, ${(d.event && d.event.name) || ev}`;
    if (now) now.onclick = () => { CS.asofSet(ev, null); if (now.hash === location.hash) route(false); };
    root.querySelector(".br-acts").onclick = async e => {
      const x = e.target.closest("button"); if (!x) return;
      if (x.dataset.a === "print") { if (CS.print) CS.print(sheet, title); else window.print(); }      // Ctrl+P prints the same sheet (css above)
      else if (x.dataset.a === "share" && CS.share) CS.share({ title, text: text(), hash }, x);
      else if (CS.copy) CS.copy(Promise.resolve(link).then(u => text() + (u ? "\n" + u : "")), x);
      else CS.toast(await plCopy(text()) ? "Copied." : "This browser won't copy. Select the text yourself.");
    };
    if (!ts) {      // live: new data redraws the page where it is
      const sig = JSON.stringify(d.event), iv = setInterval(async () => { if (document.querySelector("dialog[open]")) return; const n = await file(`${ev}/dashboard.json`); if (n && root.isConnected && JSON.stringify(n.event) !== sig) route(false); }, 60000);
      cleanup.push(() => clearInterval(iv));
    }
  });
})();
