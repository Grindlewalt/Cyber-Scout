"use strict";
/* schedule.js: the Schedule and the one page every match has.
 *   #/<ev>/schedule[/<match>]  the list: Ours / All / one team or match; opens at the next match; a row is one link to the match page
 *   #/<ev>/match/<match>       before the match: the brief. After it: the result against the plan, what each robot did, notes, the field,
 *                              the video. The replay viewer (player.js, #/<ev>/m/<match>) is one button on it.
 * Both follow the replay time of the Dashboard: a result that wasn't known then isn't shown.
 *   CS.matchRobots(m/<match>.json) -> the six robots of a tracked match: label, colour, ID, shots, stops (also used by player.js)
 *   CS.matchTrust(row)             -> how far to trust its video numbers (event.json id_low, fuel_seen_share)
 *   CS.whyUntracked(row, event)    -> {text, mark, href, label, next}: why a match has no robot tracking, who can change that; mark = the same in
 *                                     two or three words, next = an admin can have it tracked next
 *   CS.fixButton(button, box, note, ev, key, tracks, teams, closed)   "Wrong team?" with its form (notes.js), also in player.js
 * Data: schedule.json, event.json, dash/<ts>.json (replay), m/<match>.json, mp/<match>.json (matchfield.js), brief.js. */
(function () {
  const H = s => esc(s), tn = num;
  const n0 = v => v == null ? "–" : String(Math.round(v));
  const cap = s => s ? s[0].toUpperCase() + s.slice(1) : "";
  const good = v => v == null || v < 0 ? null : v;
  const wp5 = p => CS.say.wp5(p);
  const other = a => a === "red" ? "blue" : "red";
  const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
  const clock = ts => ts ? new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "no time yet";
  const day = ts => ts ? new Date(ts * 1000).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" }) : "Time not set yet";
  const offline = () => !!(CS.sync && CS.sync.isOffline());
  const by = (l, k = "key") => Object.fromEntries((l || []).map(x => [x[k], x]));
  const file = p => api(p).catch(() => null);
  /** "in 12 min", "in 1 h 5 min", "due now"; nothing when it is another day */
  const until = (t, ref) => { const s = Math.round((t - ref) / 60); return !t || s > 720 || s < -45 ? "" : s >= 90 ? `in ${Math.floor(s / 60)} h ${s % 60} min` : s > 0 ? `in ${s} min` : "due now"; };

  // ================================================================ what we know about a match
  const FEW = .5, NONE = .1, OVER = 1.15;
  CS.matchTrust = r => { const s = r && r.fuel_seen_share, i = r && r.id_low;
    return { seen: s ?? null, none: s != null && s < NONE, few: s != null && s >= NONE && s < FEW, over: s != null && s > OVER, id: i != null && i < IDC.hi ? i : null }; };

  /** the schedule as it was known at `asof` (null = now) */
  function matchesAt(sc, evj, dj, asof) {
    const er = by(evj && evj.matches), dr = by(dj && dj.schedule), pl = by(dj && (dj.plans || (dj.next_match ? [dj.next_match] : [])));
    // replay: who plays whom in the playoffs is news too, until our own schedule or 25 minutes before the match shows it
    const have = new Set((sc.matches || []).map(m => m.key)), more = ((evj && evj.matches) || []).filter(e => !have.has(e.key) && e.red && e.red.teams && e.blue).map(e => CS.matchRow(e, sc.team));
    return [...(sc.matches || []), ...more].sort((a, b) => more.length ? (a.time || 9e9) - (b.time || 9e9) : 0).filter(m => !(asof && m.comp_level !== "qm" && m.time - 1500 > asof && !dr[m.key])).map(m => {
      const e = er[m.key] || null, d = dr[m.key], time = (d && d.time) || m.time || null;
      // the result: from the schedule, our own schedule or the video list, whichever has it (they are made at different times)
      const x = e && e.red && e.blue && good(e.red.score) != null && good(e.blue.score) != null ? { red: e.red.score, blue: e.blue.score, winner: e.winner } : null, o = d && d.played && d.result, u = m.us, v = u === "red" ? "blue" : "red";
      const known = !asof || (d ? !!d.played : m.time + 600 <= asof), stream = !asof && CS.isStream(e) && !(m.played && m.result) && !o;
      const s = !known ? null : (m.played && m.result) || (o && u ? { red: o.red, blue: o.blue, winner: o.tie ? "tie" : o.won ? u : v, rp: o.rp != null && o.rp_them != null ? { [u]: o.rp, [v]: o.rp_them } : null } : null) || (asof && CS.isStream(e) ? null : x), red = s && good(s.red), blue = s && good(s.blue);
      const res = s && red != null && blue != null ? { red, blue, winner: s.winner || (red === blue ? "tie" : red > blue ? "red" : "blue"), rp: s.rp || null, stream } : null;
      const own = res || !m.us ? null : d ? d.win_prob : (!asof && m.breakdown && m.breakdown.win_prob) ?? null;
      const p = res ? null : own != null ? (m.us === "red" ? own : 1 - own) : !asof && m.pred ? m.pred.p_red ?? null : null;
      const say = res ? null : (pl[m.key] && pl[m.key].start_est) || (!asof && e && e.pred) || null, est = say && time && Math.abs(say - time) < 4 * 3600 ? say : null;
      return { key: m.key, short: m.short, label: m.label || m.short, qual: m.comp_level === "qm", time, start: est || time, late: est && time ? Math.round((est - time) / 60) : 0, red: m.red || [], blue: m.blue || [],
        us: m.us || null, res, p, row: e, tracked: !!(res && e && e.state === "done"), trust: res ? CS.matchTrust(e) : {}, video: m.video || {}, mp: m.mp, pred: !asof && m.pred || null };
    });
  }
  const sideOf = (m, t) => t && m.red.includes(t) ? "red" : t && m.blue.includes(t) ? "blue" : null;
  const wl = (m, t) => { const s = m.res && sideOf(m, t); return !s ? null : m.res.winner === "tie" ? "T" : m.res.winner === s ? "W" : m.res.winner ? "L" : null; };

  /** the matches being tracked right now (older files: only how many) */
  const tracking = evj => { const l = evj && evj.queue && evj.queue.tracking; return Array.isArray(l) ? l : []; };
  /** why a played match has no robot tracking: said once here, for the Schedule, the match page and the viewer */
  CS.whyUntracked = (row, evj) => {
    const pr = CS.processing, w = (row && row.wait) || "", L = (row && row.live) || {}, m = CS.globalRoutes.machines ? { href: "#/machines", label: "See the machines" } : {};
    const failed = w === "failed" || (row && (row.state === "failed" || row.state === "error"));
    if (!row) return { text: offline() ? "Whether it was tracked isn't saved on this device." : "The server has no video information about it." };
    if (offline()) return { text: "It wasn't tracked yet when this copy was saved." };
    if (failed && row.state !== "error") return { text: "Tracking it failed, so there are no robot numbers.", mark: "tracking failed", ...m };
    if (pr && pr.paused) return { text: "It waits: tracking is paused on the server until an admin turns it back on.", mark: "waits", ...m };
    if (CS.workerDown && CS.workerDown(pr)) return { text: "It waits: this server's tracker isn't running.", mark: "waits", ...m };
    if (tracking(evj).includes(row.key)) return { text: "It's being tracked right now. The robots show up here when it's done.", mark: "tracking now", ...m };
    if (w === "queued") return { text: "It waits its turn: matches are tracked in order.", mark: "waits its turn", next: true, ...m };
    if (w === "setup" || (!w && evj && evj.queue && evj.queue.setup)) return { text: "It waits for the camera set-up of this competition.", mark: "waits for set-up", ...(CS.can("admin") ? { href: `#/${row.key.split("_")[0]}/sources`, label: "Set up the video" } : {}) };
    if (w === "retry" || row.state === "error") return { text: "Tracking it failed once; it is tried again.", mark: "tried again soon", next: true, ...m };
    if (w === "stream" || (!w && row.state === "waiting_live")) return { text: "It waits for its clip of the livestream.", mark: "waits for video" };
    if (w === "model") return { text: "It waits for the robot detector to be ready.", mark: "waits", ...m };
    if (w === "video" || L.tracking === "uploads" || row.state === "no_video") return { text: L.clip ? "The livestream doesn't show the whole field, so it waits for the match's own video." : "There is no video of it yet.", mark: "no video yet" };
    return { text: "It waits its turn: matches are tracked in order.", mark: "waits its turn", next: true, ...m };
  };

  // ================================================================ the Schedule
  const MEM = new Map(), LAST = {};      // what was chosen, per history entry (Back finds the list as it was); LAST: the chip last used per event
  function css() {
    if (document.getElementById("sc-css")) return;
    const st = document.createElement("style"); st.id = "sc-css";
    st.textContent = `
.sc { container-type: inline-size; } .sc > .card { padding: var(--sp-2) var(--sp-3); }
.sc-bar { display: flex; gap: var(--sp-2); align-items: center; margin-bottom: var(--sp-2); } .sc-bar .qchips { margin: 0; flex: none; } .sc-bar input { flex: 1 1 0; min-width: 0; max-width: 320px; min-height: 36px; }
.sc-bar .chip small { color: var(--ink-2); font-size: inherit; font-weight: 400; }
.sc-team { display: flex; flex-wrap: wrap; gap: 2px 12px; align-items: baseline; margin: 2px 0 var(--sp-2); font-size: var(--fs-foot); color: var(--ink-2); } .sc-team b { color: var(--ink); font-size: var(--fs-body); }
.dash .sc-d { font-size: var(--fs-foot); font-weight: 600; color: var(--ink-2); margin: var(--sp-3) 0 2px; } .dash .sc-d:first-child { margin-top: 2px; }
.sc-more { width: 100%; min-height: 40px; border-style: dashed; color: var(--ink-2); font-size: var(--fs-foot); }
.sc-r { display: grid; grid-template-columns: auto auto minmax(0, 1fr) auto; align-items: center; gap: 5px 8px; padding: 8px var(--sp-1); min-height: 60px; border-bottom: 1px solid var(--line); text-decoration: none; color: inherit; scroll-margin: 40vh 0; }
.sc-list > :last-child { border-bottom: 0; } .sc-r:hover { background: var(--hover); text-decoration: none; } .sc-r:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.sc-r.next { background: var(--sel); box-shadow: inset 3px 0 0 var(--accent); padding-left: 10px; } .sc-r.hit { background: var(--accent-tint); }
.sc-n { font-family: var(--font-num); font-stretch: var(--num-stretch); font-weight: 700; font-size: 18px; min-width: 38px; } .sc-t { color: var(--ink-2); font-size: var(--fs-foot); white-space: nowrap; font-variant-numeric: tabular-nums; }
.sc-g { display: flex; gap: 6px; min-width: 0; overflow: hidden; } .sc-g span { font-size: var(--fs-cap); line-height: 18px; padding: 0 7px; border-radius: var(--r-tag); background: var(--surface-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sc-g .mute { background: none; color: var(--ink-2); padding: 0; } .sc-g .now { background: var(--accent-fill); color: var(--on-accent); font-weight: 600; } .sc-g .warn { background: var(--caution-tint); color: var(--caution); }
.sc-val { display: flex; align-items: center; justify-content: flex-end; gap: 8px; font-variant-numeric: tabular-nums; white-space: nowrap; } .sc-val .score { font-size: 17px; } .sc-val .r { color: var(--red); } .sc-val .b { color: var(--blue); } .sc-val small { color: var(--ink-2); font-size: var(--fs-foot); } .sc-val .pc { font-size: var(--fs-body); font-weight: 650; }
.sc-al { grid-column: 1 / -1; display: flex; gap: 8px; } .sc-al > span { flex: 1 1 0; display: flex; justify-content: space-around; gap: 2px; padding: 2px 3px; border-radius: var(--r-s); font-size: 14px; font-variant-numeric: tabular-nums; } .sc-al .r { background: var(--red-soft); color: var(--red); } .sc-al .b { background: var(--blue-soft); color: var(--blue); }
.sc-al i { font-style: normal; padding: 0 3px; border-radius: 4px; } .sc-al i.us { font-weight: 700; box-shadow: 0 0 0 2px var(--accent); }
.sc-f { font-size: var(--fs-foot); color: var(--ink-2); margin: var(--sp-3) var(--sp-1) var(--sp-2); line-height: 1.5; } .sc-f a { white-space: nowrap; }
@container (max-width: 779.9px) { .sc-r.two .sc-g { grid-area: 2 / 1 / 3 / -1; } .sc-r.two .sc-val { grid-area: 1 / 4; } .sc-r.two .sc-al { grid-row: 3; } }
@container (min-width: 780px) { .sc-r { grid-template-columns: 52px 76px minmax(0, 330px) minmax(170px, auto) minmax(0, 1fr); min-height: 46px; padding-block: 5px; } .sc-al { grid-column: 3; grid-row: 1; } .sc-val { grid-column: 4; grid-row: 1; } .sc-g { grid-column: 5; grid-row: 1; } }
@media (pointer: coarse) { .sc-bar input, .sc-more { min-height: 44px; } .sc-f a { display: inline-block; padding: 12px 0; margin: -12px 0; } }`;
    document.head.appendChild(st);
  }
  const chip = r => `<span class="res ${r === "W" ? "w" : r === "L" ? "l" : ""}" title="${r === "W" ? "won" : r === "L" ? "lost" : "tied"}">${r}</span>`;
  const RES = { W: "won", L: "lost", T: "tied" };

  function rowHtml(m, o) {
    const t = o.focus, s = sideOf(m, t), r = m.res, w = wl(m, t), al = (c, l) => `<span class="${c}">${l.map(k => `<i${k === t ? ' class="us"' : ""}>${tn(k)}</i>`).join("")}</span>`;
    const p = m.p == null ? null : s === "blue" ? 1 - m.p : m.p, tags = [], T = m.trust, on = !r && m.start && o.ref - m.start > -30 && o.ref - m.start < 360;      // (about: the start is an estimate)
    if (on) tags.push(["now", "on the field about now"]);
    else if (o.next === m.key) tags.push(["now", `Next${until(m.start, o.ref) ? ", " + until(m.start, o.ref) : ""}`]);
    if (o.next === m.key && Math.abs(m.late) >= 3) tags.push(["warn", `running ${Math.abs(m.late)} min ${m.late > 0 ? "late" : "early"}`]);
    if (r && r.stream) tags.push(["", "not official yet"]);
    if (m.tracked && T.none) tags.push(["warn", "shots not tracked"]); else if (m.tracked && T.few && !o.mostFew) tags.push(["warn", "few shots seen"]);
    if (m.tracked && T.id != null) tags.push(["warn", "check a robot"]);
    const why = r && !m.tracked && m.row && !o.asof ? CS.whyUntracked(m.row, o.evj) : null; if (why && why.mark) tags.push([/failed/.test(why.mark) ? "warn" : "mute", why.mark]);
    const val = r ? `${w ? chip(w) : ""}<span><b class="score r${r.winner === "red" ? " win" : ""}">${r.red ?? "–"}</b> <small>–</small> <b class="score b${r.winner === "blue" ? " win" : ""}">${r.blue ?? "–"}</b></span>`
      : p == null ? "" : `<span><b class="pc">${H(wp5(p))}</b> <small>${s ? (t === o.us ? "we win" : `${tn(t)} wins`) : "red wins"}</small></span>`;
    const say = `${m.label}, ${m.start ? CS.fmtWhen(m.start) : "no time yet"}. Red ${m.red.map(tn).join(", ")}${r ? `: ${r.red ?? "no score"}` : ""}. Blue ${m.blue.map(tn).join(", ")}${r ? `: ${r.blue ?? "no score"}` : ""}.${w ? ` ${t === o.us ? "We" : tn(t)} ${RES[w]}.` : p != null ? ` ${wp5(p)} that ${s ? (t === o.us ? "we win" : `${tn(t)} wins`) : "red wins"}.` : ""}${tags.length ? ` ${cap(tags.map(x => x[1]).join(", "))}.` : ""}`;
    return `<a class="sc-r${tags.length > 1 || on ? " two" : ""}${o.next === m.key ? " next" : ""}${o.hit === m.key ? " hit" : ""}" id="r-${H(m.key)}" href="#/${o.ev}/match/${H(m.key)}" aria-label="${H(say)}"><b class="sc-n">${H(m.short)}</b><span class="sc-t">${H(clock(m.start))}</span>
      <span class="sc-g">${tags.map(([c, x]) => `<span${c ? ` class="${c}"` : ""}>${H(x)}</span>`).join("")}</span><span class="sc-val">${val}</span><span class="sc-al">${al("r", m.red)}${al("b", m.blue)}</span></a>`;
  }

  /** "2412", "robototes", "Q12", "sf 3" -> which matches, and whose results to show */
  function search(ms, q, evj) {
    const x = q.trim().toLowerCase(), flat = x.replace(/[\s-]+/g, ""); if (!x) return null;
    const code = /^(qm|q|qual|sf|f)\d/.test(flat) ? flat.replace(/^(qual|qm)/, "q") : null;
    if (code) { const l = ms.filter(m => m.short.toLowerCase().replace(/[\s-]+/g, "").startsWith(code)), e = l.filter(m => m.short.toLowerCase().replace(/[\s-]+/g, "") === code); return { list: e.length ? e : l, team: null }; }
    const seen = new Set(ms.flatMap(m => [...m.red, ...m.blue])), names = by(evj && evj.teams), num0 = /^\d+$/.test(flat);
    const hits = [...seen].filter(k => num0 ? tn(k).startsWith(flat) : ((names[k] && names[k].nickname) || "").toLowerCase().includes(x)), team = hits.find(k => tn(k) === flat) || (hits.length === 1 ? hits[0] : null);
    const want = team ? [team] : hits, l = ms.filter(m => want.some(k => sideOf(m, k)));
    // 12 can also be a match number
    return { list: l.length || !num0 ? l : ms.filter(m => m.short.toLowerCase() === "q" + flat), team, name: team && names[team] && names[team].nickname };
  }

  /** the line under the list: how much is on video and what is happening to the rest; only what is true right now */
  function statusLine(ms, evj, asof) {
    if (!evj || asof) return "";
    const done = ms.filter(m => m.res), un = done.filter(m => !m.tracked), n = done.length - un.length, few = done.filter(m => m.tracked && (m.trust.few || m.trust.none)).length, out = [];
    if (!done.length) return "";
    out.push(`Robots tracked on video in <b>${n} of ${done.length}</b> played matches.`);
    if (n && few > n / 2) out.push("In most of them the video saw under half of the FUEL that scored, so shot counts here are too low.");
    if (un.length && !offline()) {
      const pr = CS.processing, q = evj.queue || {}, now = tracking(evj).map(shortKey), stop = pr && pr.paused ? "tracking is paused on the server" : CS.workerDown && CS.workerDown(pr) ? "this server's tracker isn't running" : "";
      if (stop) out.push(`${un.length === 1 ? "The other one waits" : `The other ${un.length} wait`}: ${stop}.`);
      else {
        if (now.length) out.push(`Tracking ${H(now.join(" and "))} now.`);
        const f = un.filter(m => m.row && (m.row.wait === "failed" || m.row.state === "failed")).length, w = un.length - now.length - f;
        if (q.setup) out.push("The camera isn't set up for this competition yet."); else if (w > 0 && now.length) out.push(w === 1 ? "The other one waits its turn." : `The other ${w} wait their turn.`);
        if (f) out.push(`Tracking failed for ${f}.`);
      }
      if (CS.globalRoutes.machines) out.push('<a href="#/machines">See the machines</a>');
    }
    return `<p class="sc-f">${out.join(" ")}</p>`;
  }
  const replayBar = (ts, word = "Replay") => `<div class="sc-banner"><b>${word}:</b> what we knew at ${H(fmtDay(+ts))}. <a href="${H(location.hash)}" data-now>Show the latest</a></div>`;
  function wireNow(ev, root) { const a = root.querySelector("[data-now]"); if (a) a.onclick = e => { e.preventDefault(); CS.asofSet(ev, null); route(false); }; }
  async function read(ev) {
    const asof = +(CS.asofGet && CS.asofGet(ev)) || null;
    const [sc, evj, dj] = await Promise.all([api(`${ev}/schedule.json`), file(`${ev}/event.json`), asof ? file(`${ev}/dash/${asof}.json`) : null]);
    return { sc, evj, dj, asof, us: sc.team || null, ms: matchesAt(sc, evj, dj, asof) };
  }

  CS.route("schedule", async function (ev, key) {
    const here = CS.here(), id = (history.state || {}).csn || ev;
    css(); crumbs([[ev, `#/${ev}`], ["Schedule"]]); $updated.textContent = "";
    const D = await read(ev); if (!here()) return;
    const { ms, us, asof, evj } = D, name = (evj && evj.name) || ev, ours = ms.some(m => sideOf(m, us));
    crumbs([[name, `#/${ev}`], ["Schedule"]]);
    let S = MEM.get(ev + id); const fresh = !S;
    if (!S) { S = { f: ours && LAST[ev] !== "all" ? "ours" : "all", q: "", all: false }; MEM.set(ev + id, S); if (MEM.size > 60) MEM.delete(MEM.keys().next().value); }
    if (fresh && key && !ms.some(m => m.key === key && (S.f === "all" || sideOf(m, us)))) S.f = "all";       // a link to a match we aren't in
    const ref = () => asof || Date.now() / 1000;
    $app.innerHTML = `<div class="dash sc"><div class="dtop"><div><h1>Schedule<span class="print-only"> ${H(name)}</span></h1></div></div>${asof ? replayBar(asof) : ""}
      <section class="card"><div class="sc-bar">${ours ? `<nav class="qchips" aria-label="Which matches">${[["ours", "Ours", ms.filter(m => sideOf(m, us)).length], ["all", "All", ms.length]].map(([k, t, n]) => `<button type="button" class="chip" data-f="${k}">${t} <small>${n}</small></button>`).join("")}</nav>` : ""}
        <input type="search" class="csin" id="scQ" placeholder="Team or match" aria-label="Show one team or match: 2412 or Q12" autocomplete="off" spellcheck="false" value="${H(S.q)}"></div><div class="sc-list" id="scL"></div><div id="scF"></div></section></div>`;
    wireNow(ev, $app);
    const list = document.getElementById("scL"), q = document.getElementById("scQ");
    let shown = [];
    function draw() {
      const f = search(ms, S.q, evj), focus = f ? f.team : us, now = ref();
      let l = shown = f ? f.list : S.f === "ours" ? ms.filter(m => sideOf(m, us)) : ms;
      $app.querySelectorAll("[data-f]").forEach(b => { const on = !f && b.dataset.f === S.f; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
      // where the event is: after the last match with a result. Only the last two results stay above it, the rest is one tap away
      const at = l.reduce((a, m, i) => m.res ? i + 1 : a, 0), hide = !f && !S.all && l.length > at && at > 3 && !(key && l.findIndex(m => m.key === key) < at - 2) ? at - 2 : 0;
      const next = l.slice(at).find(m => sideOf(m, focus || us)) || l[at], sure = l.filter(m => m.tracked), few = sure.filter(m => m.trust.few || m.trust.none).length;
      const o = { ev, evj, asof, us, focus: focus || us, next: next && next.key, ref: now, hit: key, mostFew: few > sure.length / 2 };
      const old = l.slice(0, hide), rec = x => { const c = { W: 0, L: 0, T: 0 }; x.forEach(m => { const r = wl(m, focus); if (r) c[r]++; }); return c.W + c.L + c.T ? `${c.W} won, ${c.L} lost${c.T ? `, ${c.T} tied` : ""}` : ""; };
      let d = null;
      list.innerHTML = (f && f.team ? `<div class="sc-team"><b>${tn(f.team)} ${H(f.name || "")}</b><span>${plural(l.length, "match", "matches")}${rec(l) ? `: ${rec(l)}` : ""}</span><a href="#/${ev}/t/${H(f.team)}">All about ${tn(f.team)}</a></div>` : "")
        + (hide ? `<button type="button" class="sc-more" id="scAll">Show ${plural(hide, "earlier match", "earlier matches")}${rec(old) ? ` (${rec(old)})` : ""}</button>` : "")
        + l.slice(hide).map(m => { const x = day(m.start), h = x !== d ? `<h2 class="sc-d">${H(x)}</h2>` : ""; d = x; return h + rowHtml(m, o); }).join("")
        + (l.length ? "" : `<div class="empty"><b>${f ? `Nothing here matches “${H(S.q.trim())}”` : "No matches yet"}</b>${f ? "Type a team number or name, or a match like Q12." : "The match list shows up here once it is posted."}</div>`);
      const b = document.getElementById("scAll"); if (b) b.onclick = () => { S.all = true; const y = list.querySelector(".sc-r"), top = y.getBoundingClientRect().top, k = y.id; draw(); window.scrollBy(0, document.getElementById(k).getBoundingClientRect().top - top); };
      document.getElementById("scF").innerHTML = f ? "" : statusLine(ms, evj, asof);
    }
    draw();
    $app.querySelectorAll("[data-f]").forEach(b => b.onclick = () => { S.f = LAST[ev] = b.dataset.f; S.q = q.value = ""; S.all = false; key = null; draw(); });
    q.oninput = () => { S.q = q.value; key = null; draw(); };
    q.onkeydown = e => { if (e.key === "Enter" && S.q.trim() && shown.length === 1) location.hash = `#/${ev}/match/${shown[0].key}`; };
    if (key && fresh) setTimeout(() => { const r = here() && document.getElementById("r-" + key); if (r) r.scrollIntoView({ block: "center" }); }, 60);
    const again = async () => { if (document.querySelector("dialog[open]")) return; const n = await file(`${ev}/event.json`); if (n && here() && n.updated !== (evj && evj.updated) && document.activeElement !== q) route(false); };
    const iv = setInterval(again, 60000), tick = setInterval(() => { if (document.activeElement !== q && !document.activeElement?.closest(".sc-list")) draw(); }, 30000), pr = () => { document.getElementById("scF").innerHTML = S.q.trim() ? "" : statusLine(ms, evj, asof); };
    addEventListener("cs:processing", pr); cleanup.push(() => { clearInterval(iv); clearInterval(tick); removeEventListener("cs:processing", pr); });
  });
  CS.nav({ key: "schedule", href: ev => `#/${ev}/schedule` });
  CS.scheduleParts = { matchesAt, search, statusLine, rowHtml };       // tests/test_match_pages.py

  // ================================================================ the six robots of a tracked match
  const PER = [[0, "auto"], [20, "transition"], [30, "shift 1"], [55, "shift 2"], [80, "shift 3"], [105, "shift 4"], [130, "endgame"]];
  const perOf = t => PER.reduce((a, [x, n]) => t >= x ? n : a, "auto");
  /** match seconds (the pause before teleop doesn't count) -> seconds in the match's video */
  const vtOf = (d, mt) => mt < 20 ? d.t_start + mt : d.t_start - .5 + d.t_teleop_start + (mt - 20);
  // Shots: only the ones credited to this robot (we knew who it was at launch), so they add up to the team pages' numbers.
  // analytics.scoring also counts the unsure ones, which can hand a robot dozens of shots it never took.
  CS.matchRobots = d => (d.tracks || []).map((t, i) => {
    const k = d.tracks.filter(x => x.alliance === t.alliance).indexOf(t), a = (d.analytics && d.analytics[i]) || {}, df = a.defense || {}, e = a.endgame || {}, rel = a.reliability || {};
    const l = (d.shots || []).filter(x => !x.unattributed && x.shooter && x.shooter.track_idx === i), n = (o, p) => l.filter(x => o.includes(x.outcome) && (!p || x.period === p)).length, made = n(["made"]), shots = n(["made", "missed"]), auto = n(["made", "missed"], "auto");
    return { i, idx: t.idx ?? i, alliance: t.alliance, team: t.team || "", label: t.team ? tn(t.team) : `${t.alliance === "red" ? "R" : "B"}${k + 1}`, color: COLORS[t.alliance][k % 3], tc: tconf(t), manual: !!t.manual,
      made: d.shots ? made : null, shots, acc: shots ? made / shots : null, passes: n(["pass"]), auto: auto ? { made: n(["made"], "auto"), shots: auto } : null, def_s: df.time_s || 0, contacts: df.contacts || 0,
      climb: e.level ? `climbed to level ${e.level}` : e.attempted && e.status === "failed_attempt" ? "tried to climb" : "", role: a.role_basis === "events" ? a.role : null,
      stops: (rel.stops || []).filter(x => x.s >= 15).map(x => ({ s: x.s, at: perOf(x.t0), t: vtOf(d, x.t0), parked: x.shots >= .4 * x.s })), seen: (a.coverage && a.coverage.observed) ?? (t.stats && t.stats.observed) ?? null };
  });
  const sentence = l => { const t = l.join(", "); return t.replace(/^((?:<a [^>]*>)?)([a-z])/, (_, a, c) => a + c.toUpperCase()) + "."; };
  /** the numbers of one robot in words; shots only when the video saw enough of them */
  function did(r, trust, watch) {
    const out = [], add = (t, vt) => out.push(vt != null && watch ? `<a href="${watch(r, vt)}">${H(t)}</a>` : H(t));
    if (!trust.none && r.made != null) {
      if (r.shots) add(r.shots < 10 ? `${r.made} of ${plural(r.shots, "shot")} went in` : `${pct(r.acc)} of ${r.shots} shots went in`); else if (!hardly(r)) add("no shots seen");
      if (r.auto) add(`${r.auto.made} of ${r.auto.shots} in auto`); if (r.passes >= 5) add(`passed ${r.passes}`);
    }
    if (r.role === "defender" && r.def_s) add(`mostly played defense (${n0(r.def_s)}\u00a0s seen)`); else if (r.def_s >= 3) add(`played defense for ${n0(r.def_s)}\u00a0s`);
    if (r.climb) add(r.climb);
    r.stops.forEach(s => add(`stopped ${n0(s.s)}\u00a0s in ${s.at}${s.parked ? " while shooting" : ""}`, Math.max(0, s.t - 2)));
    if (r.seen != null && r.seen < .5 && r.seen >= .3) add(`on camera ${pct(r.seen)} of the match`);
    return out;
  }
  const hardly = r => r.seen != null && r.seen < .3 ? `Hardly on camera (${pct(r.seen)} of the match).` : "";
  const footage = d => d && d.feed_ok != null && d.feed_ok < .9 ? `the field camera was on screen for ${pct(d.feed_ok)} of the match` : "";
  const seenText = (T, d) => {
    const t = ["red", "blue"].map(a => (d && d.reconcile && d.reconcile[a] && d.reconcile[a].total) || {}), tba = t.reduce((a, x) => a + (x.tba || 0), 0), got = t.reduce((a, x) => a + (x.traced_made || 0), 0), n = tba ? `${got} of ${tba.toLocaleString()} FUEL` : pct(T.seen) + " of the FUEL", cam = footage(d);
    return T.none ? `The video saw only ${n}${cam && ` (${cam})`}, so shots are left out for this match.` : T.few ? `The video saw ${n}${cam && ` (${cam})`}, so these counts are too low.` : T.over ? `The video counted more FUEL than officially scored (${got} against ${tba}), so these counts are too high.` : "";
  };
  CS.matchSeenText = seenText;

  CS.fixButton = (btn, box, note, ev, key, tracks, teams, closed) => {
    const fx = btn && CS.idFix && CS.idFix.mount(box, ev, key, tracks, teams); if (!fx) { if (btn) btn.remove(); return; }
    let open = false;
    // a fix that waits for review is said here too, so nobody sends the same one again
    const sent = () => CS.app("GET", `events/${encodeURIComponent(ev)}/overrides`, undefined, { quiet: true }).then(r => {
      const l = ((r && r.pending) || []).filter(p => p.match === key), my = l.find(p => p.by && CS.user && p.by.id === CS.user.id), p = my || l[0]; note.hidden = open || !p; if (!p) return;
      note.innerHTML = `<b>${my ? "You" : H((p.by && p.by.display_name) || "Someone")} sent a fix for this match.</b> It waits for a strategist.${CS.can("strategist") ? ` <a href="#/${H(ev)}/fixes">Look at it</a>` : ""}`;
    }, () => { });
    btn.onclick = () => fx.toggle(btn);
    // the form reads what was fixed before, so it is there a moment after the tap: then it is brought into view
    new MutationObserver(() => {
      const now = !box.hidden && !!box.firstChild; if (now === open) return;
      open = now; btn.setAttribute("aria-expanded", String(now));
      if (!now) { sent(); if (closed) closed(); return; }
      note.hidden = true; const r = box.getBoundingClientRect(); if (r.top < 60 || r.bottom > innerHeight - 70) box.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }).observe(box, { attributes: true, attributeFilter: ["hidden"], childList: true });
    sent();
  };

  // ================================================================ the match page
  function mcss() {
    css(); if (document.getElementById("gm-css")) return;
    const st = document.createElement("style"); st.id = "gm-css";
    st.textContent = `
.gm { display: grid; gap: var(--sp-3); container-type: inline-size; } .gm > *, .gm-a > *, .gm-b > * { min-width: 0; margin: 0; } .gm .card { overflow: hidden; }
.gm-top { display: flex; align-items: center; gap: var(--sp-2); } .gm-top > span { flex: 1; } .gm-top :is(a, button) { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 38px; padding: 0 12px; }
.gm-top svg { width: 17px; height: 17px; flex: none; } .gm-top a { border: 1px solid var(--line-strong); border-radius: var(--r-p); background: var(--surface); text-decoration: none; font-weight: 600; font-size: var(--fs-foot); white-space: nowrap; }
.gm-g { display: grid; gap: var(--sp-3); } .gm-a, .gm-b { display: grid; gap: var(--sp-3); align-content: start; min-width: 0; }
.gm-res { padding: 0 !important; } .gm-h { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 12px; padding: 7px 14px; background: var(--surface-2); font-weight: 600; } .gm-h.red { background: var(--red-fill); color: #fff; } .gm-h.blue { background: var(--blue-fill); color: #fff; }
.gm-h b { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 22px; line-height: 1.2; } .gm-h time { margin-left: auto; font-variant-numeric: tabular-nums; }
.gm-in { padding: 12px 14px 14px; display: grid; gap: 10px; } .gm-in > * { margin: 0; min-width: 0; }
.gm-sc { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; } .gm-sc > div { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 6px 12px; border-radius: var(--r-p); font-weight: 600; border: 2px solid transparent; }
.gm-sc b { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 34px; line-height: 1.1; } .gm-sc .red { background: var(--red-soft); color: var(--red); } .gm-sc .blue { background: var(--blue-soft); color: var(--blue); } .gm-sc .red.w { border-color: var(--red-fill); } .gm-sc .blue.w { border-color: var(--blue-fill); }
.gm-say { font-size: var(--fs-callout); font-weight: 600; } .gm-say small { font-weight: 400; color: var(--ink-2); font-size: var(--fs-foot); }
.gm-les { padding-left: 18px; display: grid; gap: 4px; } .gm-les li::marker { color: var(--accent); } .gm h3 { font-size: var(--fs-foot); font-weight: 600; color: var(--ink-2); }
.gm h2 { margin: 0; } .gm-hd { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; } .gm-hd .gm-fix { margin-left: auto; }
.gm-sd { font-weight: 600; font-size: var(--fs-foot); border-bottom: 2px solid var(--red-fill); padding-bottom: 3px; margin-top: 10px; } .gm-sd.blue { border-color: var(--blue-fill); }
.gm-r { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 0 10px; align-items: center; padding: 7px 0; border-bottom: 1px solid var(--line); } .gm-r:last-child { border-bottom: 0; }
.gm-r .who { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-2); } .gm-r .who a { font-family: var(--font-num); font-stretch: var(--num-stretch); font-size: 18px; font-weight: 700; color: var(--ink); display: inline-block; padding: 2px 4px 2px 0; } .gm-r.us .who a { text-decoration-thickness: 2px; text-decoration-color: var(--accent); }
.gm-r .sw { width: 10px; height: 10px; border-radius: 50%; display: inline-block; margin-right: 7px; border: 0; } .gm-r .v { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; } .gm-r .v b { font-size: 18px; font-family: var(--font-num); font-stretch: var(--num-stretch); } .gm-r .v small { color: var(--ink-2); font-size: var(--fs-cap); }
.gm-r .go { display: inline-flex; align-items: center; justify-content: center; width: 38px; height: 38px; border: 1px solid var(--line-strong); border-radius: 50%; color: var(--ink); } .gm-r .go svg { width: 16px; height: 16px; }
.gm-r p { grid-column: 1 / 3; margin: 0; font-size: var(--fs-foot); color: var(--ink-2); line-height: 1.45; } .gm-r:not(:has(.go)) { grid-template-columns: minmax(0, 1fr) auto; } .gm-r .go { grid-row: 1 / 3; grid-column: 3; } .gm-r p a { color: var(--ink); } .gm-r p .mk { color: var(--caution); font-weight: 600; } .gm-r .idp { vertical-align: 2px; }
.gm-w { padding: 7px 10px; border-radius: var(--r-p); background: var(--caution-tint); border: 1px solid var(--caution-line); font-size: var(--fs-foot); line-height: 1.45; } .gm-w.plain { background: var(--surface-2); border-color: var(--line); color: var(--ink-2); }
.gm-vid video, .gm-vid iframe { width: 100%; aspect-ratio: 16 / 9; border: 0; border-radius: var(--r-p); background: #000; display: block; } .gm-vid .play { width: 100%; aspect-ratio: 16 / 9; display: flex; align-items: center; justify-content: center; gap: 8px; background: var(--surface-3); font-weight: 600; }
.gm-ft { font-size: var(--fs-foot); color: var(--ink-2); display: flex; flex-wrap: wrap; gap: 4px 16px; } .gm-fold { padding-block: 4px !important; } .gm-fold .br-in { border: 0; }
#gmV:empty { display: none; } .gm-w button { min-height: 36px; margin: 6px 0 0; display: block; } .gm-fx { display: grid; gap: 14px; } .gm-fx > * { min-width: 0; } .gm-p { order: -1; }
@container (min-width: 860px) { .gm-g.two { grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); align-items: start; } .gm-fx.two { grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); align-items: start; } .gm-fx.two .gm-p { order: 0; } }
@media (pointer: coarse) { .gm-top :is(a, button) { min-height: 44px; } .gm-r .go { width: 44px; height: 44px; } .gm-r .who a { padding: 9px 8px 9px 0; margin: -7px 0; } .gm-r p a { position: relative; display: inline-block; padding: 6px 0; margin: 0; } .gm-r p a::after { content: ""; position: absolute; inset: -7px -4px; } .gm-ft a { display: inline-block; padding: 12px 0; margin: -12px 0; } }
@media (max-width: 760px) { .gm-top button span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); } .gm-top button { width: 44px; padding: 0; } }`;
    document.head.appendChild(st);
  }

  function resultHtml(b, m, canWatch) {
    const r = m.res, W = r.winner, us = b.ours ? b.alliance : null, box = a => `<div class="${a}${W === a ? " w" : ""}"><span>${cap(a)}${us === a ? ", us" : ""}</span><b>${r[a] ?? "–"}</b></div>`;
    const gap = r.red != null && r.blue != null ? Math.abs(r.red - r.blue) : null, won = W === "tie" ? "Tied" : !W ? "" : us ? (W === us ? "We won" : "We lost") : `${cap(W)} won`, rp = m.qual && r.rp && r.rp.red != null ? r.rp : null;
    const bon = b.result && b.result.bonus && us ? Object.keys(b.result.bonus).filter(k => b.result.bonus[k]).map(k => k.toUpperCase()) : [];
    const rps = !rp ? (m.qual && us && b.result && b.result.rp != null ? `${plural(b.result.rp, "ranking point")} for us` : "") : us ? `${plural(rp[us], "ranking point")} for us${bon.length ? ` (with ${bon.join(" and ")})` : ""}, ${rp[other(us)]} for them` : `Ranking points: red ${rp.red}, blue ${rp.blue}`;
    return `<section class="card gm-res" aria-label="Result"><div class="gm-h ${us || ""}"><b>${H(m.short)}</b>${us ? `<span>We were ${us.toUpperCase()}${b.station ? `, station ${b.station}` : ""}</span>` : ""}<time>${H(fmtDay(m.time))}</time></div>
      <div class="gm-in"><div class="gm-sc">${box("red")}${box("blue")}</div>
        <p class="gm-say">${won}${gap && W !== "tie" ? ` by ${gap}` : ""}. <small>${H(rps)}${rps ? "." : ""}${r.stream ? " Read off the livestream; not official yet." : ""}</small></p>
        ${(b.lessons || []).length ? `<h3>Against the plan</h3><ul class="gm-les">${b.lessons.map(x => `<li>${H(x)}</li>`).join("")}</ul>` : us && b.late ? `<p class="small muted" role="status">Looking for the plan from before this match…</p>` : us ? `<p class="small muted">${offline() ? "The plan from before this match isn't saved on this device." : "The server has no plan from before this match to compare it with."}</p>` : ""}
        ${canWatch ? `<div class="actrow"><a class="cmp-btn primary" href="#/${b.ev}/m/${H(b.key)}">${CS.icon("play")}Watch the replay</a></div>` : ""}</div></section>`;
  }
  /** the six robots in the order the coach reads them: ours first (red first when it isn't our match) */
  const sides = b => b.ours ? [[b.alliance, `With us, ${b.alliance.toUpperCase()}`], [other(b.alliance), `Against us, ${other(b.alliance).toUpperCase()}`]] : [["red", "RED"], ["blue", "BLUE"]];

  function robotsHtml(b, m, d, usual) {
    const canFix = !!(CS.idFix && CS.platform && CS.user && CS.can("scout"));
    const T = m.trust.seen == null && d ? { ...m.trust, ...CS.matchTrust({ fuel_seen_share: shareOf(d) }) } : m.trust, R = CS.matchRobots(d), nick = by(b.robots, "team"), watch = (r, t) => `#/${b.ev}/m/${H(b.key)}?r=${r.i}${t != null ? `&t=${t.toFixed(1)}` : ""}`;
    const un = R.filter(r => r.tc != null && r.tc < IDC.hi && !r.manual), note = seenText(T, d), foot = footage(d) && !T.none && !T.few ? footage(d).replace("the", "The") + "." : "";
    const help = CS.help(`<span class="hl">Counted from the video by the tracking, so they can differ from the official score.</span><span class="hl"><b>Made</b>: FUEL that went into a hub from this robot. <b>Usual</b>: its average over its well-tracked matches at this event.</span><span class="hl">${esc(UNATTR_TIP)}</span>`, "Where these numbers come from");
    const row = r => {
      const x = nick[r.team] || {}, u = usual[r.team], low = r.tc != null && r.tc < IDC.hi && !r.manual, facts = did(r, T, watch), v = T.none || r.made == null || (!r.made && hardly(r)) ? null : r.made;
      return `<div class="gm-r${x.us ? " us" : ""}"><span class="who"><span class="sw" style="background:${r.color}"></span>${r.team ? `<a href="#/${b.ev}/t/${H(r.team)}">${H(r.label)}</a>` : `<b>Unknown robot</b>`} ${low ? idPill(r.tc) + " " : ""}${x.us ? "us" : H(x.nickname || "")}</span>
        <span class="v">${v == null ? "" : `<b>${v}</b> <small>made</small>`}</span><a class="go" href="${watch(r)}" aria-label="Watch ${H(r.label)} in the replay" title="Watch ${H(r.label)} in the replay">${CS.icon("play")}</a>
        <p>${[low ? "Might be another robot." : "", hardly(r)].filter(Boolean).map(x => `<span class="mk">${x}</span> `).join("")}${u && v != null && !low ? `<b>${H(u)}</b> ` : ""}${facts.length ? sentence(facts) : hardly(r) ? "" : "Nothing else seen."}</p></div>`;
    };
    // made shots nobody gets: the robot couldn't be told apart when it shot
    const lost = a => { const l = (d.shots || []).filter(x => x.outcome === "made" && x.shooter && x.shooter.kind !== "human" && ((x.shooter.alliance || (R[x.shooter.track_idx] || {}).alliance) === a)), n = l.filter(x => x.unattributed || x.shooter.track_idx == null).length; return n >= 10 && n >= .1 * l.length && !T.none ? `<p class="small muted" style="padding:6px 0 0">${n} more were made by a ${a} robot we couldn't tell from the others.</p>` : ""; };
    return `<section class="card" aria-labelledby="gmRob"><div class="gm-hd"><h2 id="gmRob">What each robot did</h2>${help}${canFix ? `<button type="button" class="gm-fix" id="gmFix" aria-expanded="false" aria-controls="gmFixBox">Wrong team?</button>` : ""}</div>
      <div id="gmFixBox" hidden></div><p class="gm-w plain" id="gmFixSay" style="margin:8px 0 0" hidden></p>${[note, un.length ? `We aren't sure about ${un.map(r => r.label).join(" and ")}: ${canFix ? `watch ${un.length === 1 ? "it" : "them"}, and tap “Wrong team?” if the number is wrong.` : "check the bumper number in the replay."}` : "", foot].filter(Boolean).map(t => `<p class="gm-w" style="margin:8px 0 0">${H(t)}</p>`).join("")}
      ${sides(b).map(([a, t]) => `<div class="gm-sd ${a}">${t}</div>${R.filter(r => r.alliance === a).sort((x, y) => T.none ? 0 : (y.made ?? -1) - (x.made ?? -1)).map(row).join("")}${lost(a)}`).join("")}</section>`;
  }
  const shareOf = d => { const t = ["red", "blue"].map(a => (d.reconcile && d.reconcile[a] && d.reconcile[a].total) || {}), tba = t.reduce((a, x) => a + (x.tba || 0), 0); return tba && t.some(x => x.traced_made != null) ? t.reduce((a, x) => a + (x.traced_made || 0), 0) / tba : null; };
  /** not tracked: who they are and what to expect of them, and the reason there is nothing more */
  function teamsHtml(b, why) {
    const row = r => `<div class="gm-r${r.us ? " us" : ""}"><span class="who"><a href="#/${b.ev}/t/${H(r.team)}">${H(r.number)}</a> ${r.us ? "us" : H(r.nickname)}</span><span class="v">${r.rating == null ? "" : `<b>${n0(r.rating)}</b> <small>±${n0(r.sd)}</small>`}</span>${r.tags.length ? `<p>${r.tags.map(t => H(t.t)).join(", ")}</p>` : ""}</div>`;
    return `<section class="card" aria-labelledby="gmRob"><div class="gm-hd"><h2 id="gmRob">The six robots</h2>${CS.terms && CS.terms.rating ? CS.help(`<span class="hl"><b>${H(CS.terms.rating.name)}</b>: ${H(CS.terms.rating.how)}</span>`, "What the number is") : ""}</div>
      <p class="gm-w plain" style="margin:8px 0 0"><b>No robot tracking for this match${why.gone ? " here" : " yet"}.</b> ${H(why.text)}${why.href ? ` <a href="${H(why.href)}">${H(why.label)}</a>.` : ""} The number is each robot's usual rating, not what it did here.${why.next && CS.can("admin") ? `<button type="button" data-next>Track this one next</button>` : ""}</p>
      ${sides(b).map(([a, t]) => `<div class="gm-sd ${a}">${t}</div>${b.robots.filter(r => r.alliance === a).map(row).join("")}`).join("")}</section>`;
  }
  /** "More than its usual 168.": between numbers counted the same way (scout.json's per-match counts), and only when it stands out */
  function usualOf(sd, short) {
    const out = {};
    for (const t of (sd && sd.teams) || []) {
      const p = t.video && t.video.made_pm, x = p && p.v != null && p.n >= 3 && !p.lower_bound && p.tier !== "grey" && (p.per_match || []).find(y => y.m === short && y.gate === "ok"); if (!x || !p.v) continue;
      const v = x.scaled ?? x.made; if (Math.abs(v - p.v) >= Math.max(10, .25 * p.v)) out[t.team] = `${v > p.v ? "More" : "Less"} than its usual ${n0(p.v)}.`;
    }
    return out;
  }
  const ytId = v => typeof v === "string" && /^[A-Za-z0-9_-]{11}$/.test(v) ? v : null;
  function videoOf(m) { const L = (m.row && m.row.live) || {}, v = m.video, src = CS.mediaUrl(v.local) || CS.mediaUrl(L.clip) || CS.mediaUrl(v.clip); return { src, at: src && src === CS.mediaUrl(L.clip) && L.auto_start_in_clip != null ? Math.max(0, L.auto_start_in_clip - 2) : 0, yt: ytId(v.youtube) }; }
  function videoHtml(m) {
    const v = videoOf(m); if (!v.src && !v.yt) return "";
    return `<section class="card gm-vid" id="gmVid" aria-labelledby="gmVidH"><div class="gm-hd" style="margin-bottom:8px"><h2 id="gmVidH">Match video</h2></div>${v.src ? `<video controls playsinline preload="metadata" src="${H(v.src)}" data-at="${v.at}" aria-label="Video of ${H(m.label)}"></video>` : `<button type="button" class="play" data-yt="${v.yt}">${CS.icon("play")}<span>Play the YouTube video</span></button>`}</section>`;
  }
  function wireVideo(root, m) {
    const v = root.querySelector(".gm-vid video"), b = root.querySelector("[data-yt]"), yt = videoOf(m).yt;
    const tube = el => { const f = document.createElement("iframe"); f.src = `https://www.youtube.com/embed/${yt}?autoplay=1`; f.title = "Match video"; f.allow = "autoplay; encrypted-media; picture-in-picture"; f.allowFullscreen = true; f.referrerPolicy = "strict-origin-when-cross-origin"; el.replaceWith(f); };
    if (b) b.onclick = () => tube(b);
    if (v) { v.addEventListener("loadedmetadata", () => { if (!v.currentTime && +v.dataset.at) v.currentTime = +v.dataset.at; }, { once: true });
      v.addEventListener("error", () => { const p = document.createElement("p"); p.className = "gm-w plain"; p.textContent = offline() ? "The video isn't saved on this device: it plays when you're connected to the server." : "This video can't be played here."; v.replaceWith(p); }, { once: true }); }
  }

  CS.route("match", async function (ev, key) {
    const here = CS.here(); mcss();
    crumbs([[ev, `#/${ev}`], ["Schedule", `#/${ev}/schedule`], [shortKey(key)]]); $updated.textContent = "";
    let D, b, m, d = null, gone = null;
    // the plan from before a match and the starting spots aren't kept on the device: the page doesn't wait for them, it is drawn again when they come
    let drawn = false; const follow = x => x.late && x.late.then(() => { if (drawn && here() && b === x && !x.missing) { paintTop(); rest(); } }, () => { });
    async function load() {
      D = await read(ev);
      b = await CS.matchBrief(ev, key, { asof: D.asof, ...(D.dj ? { d: D.dj } : {}) }); follow(b);
      m = D.ms.find(x => x.key === key) || null;
      if (m && m.res && !b.result && D.asof) m.res = null;              // (the brief is stricter in a replay)
    }
    await load(); if (!here()) return;
    const name = (D.evj && D.evj.name) || ev, all = D.ms, i = all.findIndex(x => x.key === key), near = i < 0 ? [] : [all[i - 1], all[i + 1]], hash = `#/${ev}/match/${key}`;
    crumbs([[name, `#/${ev}`], ["Schedule", `#/${ev}/schedule`], [(m && m.label) || b.label]]);
    const step = (x, w) => x ? `<a href="#/${ev}/match/${H(x.key)}" aria-label="${w === "L" ? "Match before" : "Match after"}: ${H(x.label)}" title="${w === "L" ? "The match before" : "The match after"}, in the order they were played">${w === "L" ? CS.icon("chevL") : ""}${H(x.short)}${w === "R" ? CS.icon("chevR") : ""}</a>` : "";
    const root = document.createElement("div"); root.className = "gm";
    root.innerHTML = `<h1 class="vh">${H((m && m.label) || b.label)}</h1><nav class="gm-top no-print" aria-label="This match">${step(near[0], "L")}${step(near[1], "R")}<span></span>${b.missing ? "" : `
        <button type="button" data-a="copy" aria-label="Copy as text" title="Copy as text">${CS.icon("copy")}<span>Copy</span></button><button type="button" data-a="print" aria-label="Print one page" title="Print one page">${CS.icon("print")}<span>Print</span></button><button type="button" data-a="share" aria-label="Share" title="Share">${CS.icon("share")}<span>Share</span></button>`}</nav>
      ${D.asof ? replayBar(D.asof) : ""}<div class="gm-g"><div class="gm-a" id="gmA"></div><div class="gm-b" id="gmB"><section id="gmNotes"></section></div></div><div id="gmRest" class="gm-g"></div>`;
    $app.replaceChildren(root); wireNow(ev, root);
    const $ = id => document.getElementById(id), grid = root.querySelector(".gm-g"), usual = {};
    if (b.missing || !m) { grid.innerHTML = `<div class="empty"><b>${H(b.short)}</b>${H(b.missing || "This match isn't on the schedule.")}<div class="acts"><a class="cmp-btn" href="#/${ev}/schedule">Open the schedule</a></div></div>`; return; }

    // ---- the answer first: the brief before the match, the result after it
    let shownV = null, shownR = null, stale = false;          // the video and the robots on the page; stale: new robots came while the form was open
    function paintTop() {
      const A = $("gmA"); grid.classList.toggle("two", !!m.res);
      if (!m.res) { A.replaceChildren(CS.matchBriefEl(b, { size: "full" })); return; }
      const canWatch = !!d || (m.tracked && !gone), top = A.querySelector(".gm-res"), html = resultHtml(b, m, canWatch), v = canWatch ? "" : videoHtml(m);
      if (top) top.outerHTML = html; else { A.innerHTML = `${html}<div id="gmR"></div><div id="gmV"></div>`; shownV = null; }
      if (v !== shownV) { shownV = v; $("gmV").innerHTML = v; wireVideo($("gmV"), m); }            // (a video that plays goes on)
      paintRobots();
    }
    function paintRobots() {
      const R = $("gmR"); if (!R) return;
      if (d) {
        const box = $("gmFixBox"), l = CS.matchRobots(d), who = JSON.stringify(l.map(r => [r.idx, r.alliance, r.team])), al = a => (d[a] && d[a].teams) || (a === "red" ? m.red : m.blue);
        if (box && !box.hidden && who === shownR) { stale = true; return; }                          // somebody is fixing a robot: the rest waits until the form is closed
        shownR = who; stale = false; R.innerHTML = robotsHtml(b, m, d, usual);
        CS.fixButton($("gmFix"), $("gmFixBox"), $("gmFixSay"), ev, key, l, { red: al("red"), blue: al("blue") }, () => { if (stale) paintRobots(); });
      } else if (m.tracked && !gone) R.innerHTML = `<section class="card"><h2>What each robot did</h2><div class="loading">Reading the tracking…</div></section>`;
      else R.innerHTML = teamsHtml(b, gone === "offline" ? { gone: true, text: "It was tracked, but its robots aren't saved on this device: they show when you're connected to the server." } : gone ? { text: "The server says it was tracked, but its file isn't there yet." } : CS.whyUntracked(m.row, D.evj));
      const nx = R.querySelector("[data-next]");
      if (nx) nx.onclick = () => { nx.disabled = true; CS.app("PUT", "machines/next", { event: ev, match: key }).then(r => { nx.textContent = "Goes next"; CS.toast(r && r.note ? CS.sentence(r.note) : `${m.short} is tracked next.`, { kind: r && r.note ? "warn" : "good" }); }, () => { nx.disabled = false; }); };
    }
    async function robots() {
      if (!m.res || !m.tracked) return;
      const [j, sd] = await Promise.all([api(`${ev}/m/${key}.json`).catch(e => { gone = /\b404\b/.test(e.message) ? "missing" : "offline"; return null; }), D.asof ? file(`${ev}/scout/${D.asof}.json`) : scoutData(ev)]);
      if (!here()) return;
      d = j && (j.tracks || []).length ? j : null; if (j && !d) gone = "missing"; Object.assign(usual, usualOf(sd, m.short));
      if (gone) paintTop(); else paintRobots();
    }

    // ---- below: the plan it was compared with, where the robots went, points per period
    const fold = (id, t, s, open) => `<details class="fold card gm-fold" id="${id}"${open ? " open" : ""}><summary><b>${H(t)}</b><span class="fold-s">${H(s)}</span></summary><div class="gm-c"></div></details>`;
    let stop = null;
    async function field(box) {
      box.innerHTML = '<div class="loading">Loading the field…</div>'; let miss = null;
      const [mp, calib] = await Promise.all([m.mp === false ? null : api(`${ev}/mp/${key}.json`).catch(e => { miss = e; return null; }), CS.mpCalib(ev)]);
      if (!here() || !box.isConnected) return;
      const sim = b.plan || m.pred || null, opts = { us: D.us, asof: D.asof, calib, sim };
      if (!mp || !mp.robots) { box.innerHTML = `${m.res ? "" : CS.matchPeriods(null, opts)}<p class="muted small">${miss && !/\b404\b/.test(miss.message) ? "The field view of this match isn't saved on this device." : "The server hasn't made a field view for this match."}</p>`; return; }
      if (D.asof && !m.res && !(mp.as_of <= D.asof)) { box.innerHTML = `<p class="muted small">The field view uses matches from after this replay time, so it's left out.</p>`; return; }
      box.innerHTML = `<div class="gm-fx two"><div class="gm-f"></div><div class="gm-p"></div></div>`;
      const pe = box.querySelector(".gm-p"), f = CS.matchField(box.querySelector(".gm-f"), mp, { ...opts, onChange: st => { const h = CS.matchPeriods(mp, { ...opts, view: st.view }); pe.innerHTML = h; pe.parentNode.classList.toggle("two", !!h); } });
      stop = f && f.destroy;
    }
    function rest() {
      const p = b.plan && b.plan.prediction, wide = matchMedia("(min-width: 1000px)").matches, s = p && p.score, O = new Set([...$("gmRest").querySelectorAll("details[open]")].map(x => x.id)), first = !$("gmRest").firstChild;
      if (stop) { stop(); stop = null; }
      $("gmRest").innerHTML = fold("gmField", m.res ? "Where the robots went" : "The field", m.res ? "and points per period" : "where they usually start", first ? wide && m.mp !== false : O.has("gmField"))
        + (m.res ? fold("gmPlan", b.plan ? "The plan before the match" : "Ratings of the six robots", b.plan && b.odds ? `${b.odds.text} to win${s && b.alliance ? `, ${n0(s[b.alliance].mean)} to ${n0(s[other(b.alliance)].mean)}` : ""}` : "what they usually do", O.has("gmPlan")) : "")
        + `<p class="gm-ft"><a href="https://www.thebluealliance.com/match/${H(key)}" target="_blank" rel="noopener">Official result on The Blue Alliance<span class="vh"> (opens a new tab)</span></a>${m.tracked && videoOf(m).yt ? `<a href="https://youtu.be/${videoOf(m).yt}" target="_blank" rel="noopener">Video on YouTube<span class="vh"> (opens a new tab)</span></a>` : ""}</p>`;
      for (const x of $("gmRest").querySelectorAll("details")) {
        const go = () => { const c = x.querySelector(".gm-c"); if (!x.open || c.firstChild) return;
          if (x.id === "gmField") field(c); else c.append(CS.matchBriefEl({ ...b, result: null, lessons: [], notes: [], start: { ...b.start, est: null, note: "" } }, { size: "full" })); };       // the brief as it read before the match
        x.addEventListener("toggle", go); go();
      }
    }
    paintTop(); rest(); drawn = true;
    if (CS.notes) CS.notes.mount($("gmNotes"), ev, { match: key, teams: [...m.red, ...m.blue] }); else $("gmB").remove();
    robots();

    // ---- take it along
    const link = CS.shareUrl ? CS.shareUrl(hash).catch(() => "") : null, title = `${m.label}, ${name}`;       // looked up now: phones only allow copying during the tap
    const words = () => { const T = m.trust, R = d && m.res ? CS.matchRobots(d) : [], div = document.createElement("div");
      const line = r => { div.innerHTML = did(r, T).join(", "); return `${r.label}${r.tc != null && r.tc < IDC.hi && !r.manual ? ` (${pct(r.tc)} sure it is this robot)` : ""}: ${!T.none && r.made != null ? `${r.made} FUEL made${div.textContent ? ", " : ""}` : ""}${div.textContent}${hardly(r) ? `. ${hardly(r)}` : ""}`; };
      return (m.res && !b.result ? `${m.short} result: red ${m.res.red}, blue ${m.res.blue}.\n` : "") + CS.matchBriefText(b) + (R.length ? `\n\nWhat each robot did (counted from video):\n${seenText(T, d) ? seenText(T, d) + "\n" : ""}${sides(b).map(([a, t]) => `${t}\n${R.filter(r => r.alliance === a).map(line).join("\n")}`).join("\n")}` : ""); };
    root.querySelector(".gm-top").onclick = e => { const x = e.target.closest("button"); if (!x) return;
      if (x.dataset.a === "print") CS.print(CS.matchBriefEl(b, { size: "print" }), title);
      else if (x.dataset.a === "share") CS.share({ title, text: CS.matchBriefText(b), hash }, x);
      else CS.copy(Promise.resolve(link).then(u => words() + (u ? "\n" + u : "")), x).then(ok => { if (ok && CS.toast && matchMedia("(max-width: 760px)").matches) CS.toast("Copied."); }); };

    // ---- new data: the page follows (result in, robots tracked); what is being typed in the notes stays
    // only what this page shows: other matches being tracked, or the files being made again, change nothing here
    const sig = () => JSON.stringify([m.res, m.row && [m.row.state, m.row.wait, m.row.id_low, m.row.fuel_seen_share, m.row.score_source], tracking(D.evj).includes(key), m.res ? null : [b.as_of, b.start, b.odds]]);
    let was = sig();
    const iv = D.asof ? 0 : setInterval(async () => { const [o, ob, om] = [D, b, m]; try { await load(); } catch (e) { [D, b, m] = [o, ob, om]; return; } if (!here()) return; if (!m || b.missing) { [D, b, m] = [o, ob, om]; return; } if (sig() === was) return; const played = !!m.res; was = sig(); gone = null; paintTop(); if (played) rest(); robots(); }, 60000);
    const pr = () => { if (!d) paintRobots(); };
    addEventListener("cs:processing", pr);
    cleanup.push(() => { clearInterval(iv); if (stop) stop(); removeEventListener("cs:processing", pr); });
  });
})();
