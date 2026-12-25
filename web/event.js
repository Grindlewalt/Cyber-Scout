"use strict";
// Event page panes: Compare and Picklist (Selection tabs, rankings.js), scout row helpers. Uses globals from app.js / quant.js.

/** derive the compact per-team summary (event.json teams[].q) from a team file's aggregate analytics */
function summarize(t) {
  const a = t.analytics; if (!a) return null;
  const S = a.scoring || {}, n = a.n;
  return { n, acc: S.accuracy_pooled ?? val(S.accuracy), made: val(S.made), att: val(S.attempts), fire: val(S.fire_rate), volley: val(S.volley_size), cycle: val(S.cycle_s),
    intakes: val(a.collection && a.collection.intakes), climb: a.endgame && a.endgame.climb_rate, defs: val(a.defense && a.defense.time_s), pins: val(a.defense && a.defense.pins),
    automade: val(a.auto && a.auto.made), dead: a.reliability ? a.reliability.dead_matches / (a.reliability.n || n || 1) : null, role: a.role && val(a.role),
    speed: val(a.movement && a.movement.mean_speed), dist: val(a.movement && a.movement.distance_m), conf: mc(S.accuracy) };
}
const eventRows = {};
function loadRows(d, ev, onProgress) {
  if (eventRows[ev] && eventRows[ev].n === d.updated) return eventRows[ev].p;
  const p = Promise.all(d.teams.map(async t => {
    let q = t.q || null;
    if (!q) { try { q = summarize(await getTeam(ev, t.key)); } catch (e) { } }
    onProgress && onProgress();
    return { t, q };
  }));
  eventRows[ev] = { n: d.updated, p }; return p;
}

// Canonical team metrics come from scout.json (one value per metric, same on every page): {v, raw, n, tier, lower_bound}.
// (The Teams table that used to be here is the Teams page in teams2.js; the Picklist below still uses these helpers.)
const VID = (r, k) => r.s && r.s.video ? r.s.video[k] : null;
const qv = x => x && typeof x === "object" ? (x.n ? x.v : null) : x;
async function scoutRows(d, ev, ts) {
  let sd;
  if (ts) { try { sd = await api(`${ev}/scout/${ts}.json`); sd.by = Object.fromEntries(sd.teams.map(t => [t.team, t])); } catch (e) { sd = null; } }
  else sd = await scoutData(ev);
  // replay: rank / OPR as of then (scout snapshot), never the end-of-event values from event.json
  return { sd, rows: d.teams.map(t => { const s = sd && sd.by[t.key] || null; return { t: ts ? { ...t, rank: s?.rank ?? null, opr: s?.rating?.opr ?? null } : t, s }; }) };
}

// ------------------------------------------------------------------ compare
const CMP_EPA_HELP = `<span class="hl"><b>EPA</b> = Expected Points Added (Statbotics-style): a running estimate of how many points a team adds to its alliance per match, updated after every match from official scores.</span><span class="hl"><b>Local as-of</b> = computed here from this event's results up to now.</span>`;
const CMP_OPR_HELP = `<span class="hl"><b>OPR</b> = Offensive Power Rating: a least-squares solve over all qual alliance scores at this event, giving each team's average point contribution.</span><span class="hl">Noisy with few matches, and it can't separate teammates who always play together.</span>`;
async function comparePane(el, d, ev, arg) {
  let sel = (arg ? arg.split(",") : lsGet("cyberscout:cmp:" + ev, [])).filter(k => d.teams.some(t => t.key === k || t.key === "frc" + k)).map(k => k.startsWith("frc") ? k : "frc" + k).slice(0, 3);
  let show = lsGet("cyberscout:cmpshow", "all");
  const opts = d.teams.map(t => `<option value="${esc(t.key)}">${esc(t.number)} ${esc(t.nickname || "")}</option>`).join("");
  el.innerHTML = `<h2 class="vh">Compare teams</h2><div class="controls">${[0, 1, 2].map(i => `<select data-i="${i}" aria-label="Team ${i + 1}${i < 2 ? "" : " (optional)"}"><option value="">${i < 2 ? "choose team" : "(optional) third team"}</option>${opts}</select>`).join("")}</div>
    <div id="cmpshow"></div><div id="cmpbody" class="cmp"></div>`;
  const body = el.querySelector("#cmpbody"), showEl = el.querySelector("#cmpshow");
  const selects = [...el.querySelectorAll("select")];
  // the picked teams are also in the address (#/<ev>/selection/compare/4911,2046,948), so a comparison can be shared; replaceState
  // keeps the page as it is (no re-route)
  const toUrl = () => { try { history.replaceState(history.state, "", `#/${ev}/selection/compare${sel.length ? "/" + sel.map(num).join(",") : ""}`); } catch (e) { } };
  selects.forEach((s, i) => { s.value = sel[i] || ""; s.onchange = () => { sel = selects.map(x => x.value).filter(Boolean); lsSet("cyberscout:cmp:" + ev, sel); toUrl(); build(); }; });
  if (sel.length && !arg) toUrl();
  // one {v,n,conf} leaf -> value + n (grey italic under 3 matches), "–" when missing
  const leaf = (x, f = "1", unit = "", tip = "") => { const v = val(x), n = mn(x);
    return has(v) ? `<span class="sc-v ${n != null && n < 3 ? "grey" : ""}" title="${esc(tip)}">${fmtV(v, f)}${unit}</span>${n != null ? `<span class="sc-sd">n=${n}</span>` : ""}` : "–"; };
  // hub active / inactive: a full-width row (label + verdict on one line, the supporting numbers wrap below)
  const hubCell = (t, k, l) => { const h = hubPhaseSummary(t.analytics?.hub), x = h && h[k];
    return `<div style="display:flex;justify-content:space-between;gap:8px"><span style="white-space:nowrap">${l}</span>${x ? `<b class="${x.thin ? "muted" : ""}" style="text-align:right">${esc(x.label)}</b>` : "–"}</div>${x ? `<div class="small muted hp-d" style="width:0;min-width:100%">${x.html}</div>` : ""}`; };     // width 0 / min 100%: the long details wrap instead of widening the table
  async function build() {
    if (!sel.length) { showEl.innerHTML = ""; body.innerHTML = `<div class="empty">Pick 2–3 teams to compare shot charts, autos and key metrics side by side.</div>`; return; }
    const [ts, sd] = await Promise.all([Promise.all(sel.map(k => getTeam(ev, k))), scoutData(ev)]);
    body.style.setProperty("--n", ts.length);
    const S = t => (sd && sd.by[t.key]) || {}, V = (t, k) => (S(t).video || {})[k];
    const DF = t => t.analytics?.defense || {}, DD = t => t.analytics?.defended || {};
    // [label (string, or a function so each column gets its own "?" ids), cell(t, label), kind: 1 = full-width row, 2 = value may wrap,
    //  shown(t): whether that team has data for the row (rows nobody has data for are left out; default: the cell isn't "–")]
    const rows = [[() => `Blend ± sd ${CS.help("Model rating: expected points per match (TBA results + earlier events + verified video), the order Picklist and Teams sort by by default.", "What Blend means")}`,
        t => has(S(t).rating?.blend) ? `<b>${fx(S(t).rating.blend)}</b><span class="sc-sd">±${fx(S(t).rating.sd, 0)}</span>` : "–"],
      [() => `EPA (local <span style="white-space:nowrap">as-of)&nbsp;${CS.help(CMP_EPA_HELP, "What EPA means")}</span>`, t => fx(S(t).rating?.epa)],
      [() => `OPR ${CS.help(CMP_OPR_HELP, "What OPR means")}`, t => fx(t.opr)], ["Video", t => covPill(S(t).coverage)],
      ["Made / match", t => svHtml(V(t, "made_pm"))], ["Accuracy", t => svHtml(V(t, "acc"), "p")], ["Auto FUEL", t => V(t, "auto_made") ? svHtml(V(t, "auto_made")) : flagChips(S(t), ["auto_not_tracked"]) || "–"],
      [() => `Hub active ${CS.help(hubHelp(), "About hub active / inactive")}`, (t, l) => hubCell(t, "on", l), 1, t => !!(hubPhaseSummary(t.analytics?.hub) || {}).on],
      ["Hub inactive", (t, l) => hubCell(t, "off", l), 1, t => !!(hubPhaseSummary(t.analytics?.hub) || {}).off],
      ["Climb (TBA)", t => S(t).climb ? `${pct(S(t).climb.rate)}<span class="sc-sd">${S(t).climb.n} m</span>` : "–"],
      ["Defense played", t => { const n = S(t).coverage?.n; if (!n) return "–";
        return `<span title="${esc(`${fx(V(t, "def_secs") || 0, 0)} s defending in total; verified video matches only`)}"><span style="white-space:nowrap">${V(t, "def_matches") || 0} of ${n} matches</span> <span style="white-space:nowrap">· ${V(t, "def_played") || 0} episode${V(t, "def_played") === 1 ? "" : "s"}</span></span>`; }, 2],
      ["Defending /match", t => leaf(DF(t).time_s, "1", " s", "time spent defending per match")], ["Contacts /match", t => leaf(DF(t).contacts)], ["Pins /match", t => leaf(DF(t).pins, "2", "", "sustained contact, opponent nearly stopped")],
      ["Defense effect", t => leaf(DF(t).effect, "p", "", "drop in the defended opponent's fire rate")],
      ["Defended against", t => leaf(DD(t).time_s, "1", " s", has(val(DD(t).rate_retained)) ? `keeps ${fmtV(val(DD(t).rate_retained), "p")} of its scoring rate when defended (n=${mn(DD(t).rate_retained)})` : "")]];
    const blank = x => String(x).replace(/<[^>]*>/g, "").trim();
    const shownRows = rows.filter(([, f, kind, shown]) => ts.some(t => shown ? shown(t) : !["", "–"].includes(blank(kind === 1 ? f(t, "") : f(t)))));
    const vids = new Set(sd ? sd.verified_matches.map(shortKey) : []);
    const chips = SHOW_CHIPS;
    if (chips && !chips.some(c => c[0] === show)) show = "all";
    showEl.innerHTML = chips ? `<div class="chipbar" style="align-items:center;margin-top:var(--sp-2)"><span class="small muted">Shot charts</span><div class="chips" id="cmpsc"></div>${shotLegend()}</div>` : "";
    body.innerHTML = ts.map((t, i) => `<div class="cmpcol card"><h2><a href="#/${ev}/t/${t.key}">${t.number}</a> <span class="muted" style="font-weight:500">${esc(t.nickname || "")}</span></h2>
      <table class="mini">${shownRows.map(([l, f, kind]) => { l = typeof l === "function" ? l() : l;
        return kind === 1 ? `<tr><td colspan="2" style="white-space:normal">${f(t, l)}</td></tr>`
          : `<tr><td style="white-space:normal;min-width:6.5em">${l}</td><td class="num"${kind ? ' style="white-space:normal"' : ""}>${f(t)}</td></tr>`; }).join("")}</table>
      <h3>Shot chart</h3><div id="cs${i}"></div><h3>Autos</h3><div id="ca${i}"></div>
      <div class="small muted">verified matches only: ${esc((S(t).coverage?.keys || []).map(shortKey).join(", ") || "none")}</div></div>`).join("");
    const charts = ts.map((t, i) => liveCanvas(body.querySelector("#cs" + i), F => drawShotChart(F, (t.shots_map || []).filter(p => vids.has(p.m)), "both", "all", show)));
    if (chips) chipRow(showEl.querySelector("#cmpsc"), chips, show, k => { show = k; lsSet("cyberscout:cmpshow", k); charts.forEach(F => F.redraw()); });
    ts.forEach((t, i) => {
      liveCanvas(body.querySelector("#ca" + i), F => { F.bg(.6); (t.autos || []).filter(a => vids.has(a.short) && (S(t).coverage?.keys || []).map(shortKey).includes(a.short)).forEach((a, j) => drawPath(F, a.xy, PALETTE[j % PALETTE.length], { alpha: .8, obs: a.obs })); });
    });
  }
  build();
}

// ------------------------------------------------------------------ picklist page. The list itself (loading, saving, other
// people's changes, conflicts) is picks.js; this draws it.
const PL_KEYS = [["blend", "Our rating", r => r.s?.rating?.blend, 1], ["made", "Video made/m", r => qv(VID(r, "made_pm")), 1], ["acc", "Video acc", r => qv(VID(r, "acc")), 1],
  ["automade", "Video auto", r => qv(VID(r, "auto_made")), 1], ["cycle", "Cycle s ↓", r => qv(VID(r, "cycle_s")), -1], ["climb", "Climb (TBA)", r => r.s?.climb?.rate, 1],
  ["defs", "Defense", r => VID(r, "def_matches"), 1]];
async function picklistPane(el, d, ev) {
  el.innerHTML = `<div class="loading">Loading team stats…</div>`;
  const hm = location.hash.match(/\/picklist\/(\d{9,})/);          // deep link #/<ev>/selection/picklist/<ts>
  const ts = hm ? hm[1] : "";                                      // as-of time lives in the toolbar (URL)
  const { sd, rows } = await scoutRows(d, ev, ts);
  const fmtTs = t => { const x = new Date(t * 1000); return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][x.getDay()] + " " + x.toTimeString().slice(0, 5); };
  let st = await plLoad(ev);                       // the list as drawn; changes go through plEdit and come back with "cs:picklist"
  if (!el.isConnected) return;
  const climbOn = !!(sd && sd.event_stats && sd.event_stats.climb_matters);
  const edit = plCanEdit(), us = d.team || "frc4911";
  let fresh = 0;                                  // when another strategist's change that was picked up here was saved
  // z-scores across the event (missing = event mean); video metrics are already shrunk toward the event
  const zs = {};
  PL_KEYS.forEach(([k, , g, sg]) => { const v = rows.map(g).filter(has), m = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
    const s_ = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1)) || 1; zs[k] = r => { const x = g(r); return has(x) ? sg * (x - m) / s_ : 0; }; });
  // The team's own order opens first, for everyone. Another order is a look on this device: it's kept only while there is no
  // team order, and the page says so while it isn't ours.
  const MK = "cyberscout:plmode:" + ev, WK = "cyberscout:plweights:" + ev, NAMES = { manual: "Our order", blend: "Our rating", epa: "EPA", opr: "OPR", custom: "Custom" };
  let only = "all", mode = st.order.length ? "manual" : lsGet(MK, "blend"), chosen = false, dragging = false;
  if (!NAMES[mode]) mode = "blend";
  let mine = lsGet(WK, null);                      // the weights tried here; the team's list has its own
  const wts = () => plWeights(mine || st.weights), W = k => (k === "climb" && !climbOn) ? 0 : wts()[k];
  const custom = r => { let s_ = 0, w = 0; for (const [k] of PL_KEYS) { const wt = W(k); if (!wt) continue; s_ += wt * zs[k](r); w += wt; } return w ? s_ / w : 0; };
  const key = { blend: r => r.s?.rating?.blend, epa: r => r.s?.rating?.epa, opr: r => r.t.opr, custom };
  // "Our order": the strategists' dragged ranking (st.order, best first, shared like stars); teams not placed yet follow by our rating
  const sorted = m => { if (m === "manual") { const ix = new Map(st.order.map((k, i) => [k, i])), b = key.blend;
      return [...rows].sort((x, y) => (ix.get(x.t.key) ?? 1e6) - (ix.get(y.t.key) ?? 1e6) || (b(y) ?? -1e9) - (b(x) ?? -1e9)).map(r => ({ r, s: ix.has(r.t.key) ? ix.get(r.t.key) + 1 : null })); }
    const kf = key[m] || key.blend; return rows.map(r => ({ r, s: kf(r) })).sort((a, b) => (b.s ?? -1e9) - (a.s ?? -1e9)); };
  // move team k to just before (after = false) or after team t. The first drag starts "Our order" from what's on screen
  const move = (k, t, after) => {
    if (mode === "manual" && st.order.includes(k) && st.order.includes(t)) return plEdit(ev, [{ k: "move", t: k, to: t, after }]);
    const full = sorted(mode).map(x => x.r.t.key).filter(x => x !== k);
    full.splice(full.indexOf(t) + (after ? 1 : 0), 0, k);
    mode = "manual"; plEdit(ev, [{ k: "order", v: full, was: st.order }]);
  };
  const maxB = Math.max(1, ...rows.map(r => (r.s?.rating?.blend || 0) + (r.s?.rating?.sd || 0)));
  const bbar = r => { const b = r.s?.rating; if (!b || b.blend == null) return "–"; const X = v => Math.max(0, Math.min(100, v / maxB * 100)).toFixed(1);
    return `<span class="sc-prb" title="our rating ${fx(b.blend)} ± ${fx(b.sd)} (1 sd)"><i class="rg" style="left:${X(b.blend - b.sd)}%;width:${(X(b.blend + b.sd) - X(b.blend - b.sd)).toFixed(1)}%"></i><i class="mn" style="left:${X(b.blend)}%"></i></span><b>${fx(b.blend)}</b><span class="sc-sd">±${fx(b.sd, 0)}</span>`; };

  // ---- save state: one status line beside the filters, and a banner above the table when something needs a decision
  const stHtml = () => {
    const s = plSt[ev] || { k: "saved" }, m = plMeta[ev] || {};
    if (!plShared()) return `<span class="pl-st">Kept in this browser only</span>`;
    if (s.k === "saving") return `<span class="pl-st">Saving…</span>`;
    if (s.k === "queued") return `<span class="pl-st warn" title="Kept on this device. It's sent when the connection to the server is back.">Waiting to send</span>`;
    if (s.k === "error" || s.k === "conflict") return `<span class="pl-st bad">Not saved</span>`;
    if (s.k === "loaderr") return `<span class="pl-st bad">Not loaded</span>`;
    if (m.version == null) return `<span class="pl-st">${edit ? "Not started: your first change creates the team's list" : "No team list yet"}</span>`;
    const f = fresh && fresh === m.at;
    return `<span class="pl-st${f ? " good" : ""}">${f ? "Updated" : "Saved"} · ${esc(plWho(m.by))} · ${esc(plAgo(m.at))}</span>`;
  };
  const alertHtml = () => {
    const s = plSt[ev] || {};
    if (s.k === "loaderr") return `<div class="pl-alert" role="alert"><p><b>Couldn't load the team's picklist:</b> ${esc(plStop(s.why))} This is this device's last copy; nothing can be changed until it loads.</p>
      <div class="acts"><button type="button" class="primary" data-pa="reload">Try again</button></div></div>`;
    if (s.k === "error") return `<div class="pl-alert" role="alert"><p><b>Your change isn't saved.</b> ${esc(plStop(s.why))} It's kept on this device only, so the team doesn't see it yet.</p>
      <div class="acts"><button type="button" class="primary" data-pa="retry">Try again</button><button type="button" data-pa="discard">Discard my change</button></div></div>`;
    if (s.k === "conflict") {
      const c = s.cur || {}, x = plDiff(st, c.data), what = x.weights ? (x.order ? "order and weights" : "weights") : "order";
      return `<div class="pl-alert" role="alert"><p><b>${esc(plWho(c.by))} changed the ${what} ${esc(plAgo(c.at))}${plMe(c.by) ? " on another device or tab" : ""}, and so did you.</b> Pick which one the team keeps. Stars, do-not-picks and taken marks from both stay.</p>
        <div class="acts"><button type="button" data-pa="theirs">Keep ${plMe(c.by) ? "that one" : "theirs"}</button><button type="button" class="primary" data-pa="mine">Use mine (theirs stays in History)</button></div></div>`;
    }
    if (!plShared() || edit) return "";
    return `<p class="pl-ro">${PL_RO()}${plLocked() ? "" : " You see their stars, do-not-picks and order."}</p>`;
  };
  const paintSt = () => {
    const a = el.querySelector("#plst"), b = el.querySelector("#plalert"); if (!a || !b) return;
    a.innerHTML = stHtml();
    const h = alertHtml(); if (b.__h !== h) { b.innerHTML = h; b.__h = h; }
    b.querySelectorAll("[data-pa]").forEach(x => x.onclick = () => act(x.dataset.pa, x));
  };
  function act(a, btn) {
    btn.disabled = true;
    if (a === "reload") return route(false);
    if (a === "retry") return plRetry(ev);
    if (a === "discard") return plDiscard(ev);
    plChoose(ev, a === "mine");
  }
  // every change comes back here: made on this page, by another strategist, or waiting in the offline outbox (picks.js looks
  // every 20 s). Nothing moves under a row that's being dragged or a reason being typed.
  const busy = () => dragging || (el.contains(document.activeElement) && document.activeElement.matches("input:not([type=range]), textarea"));
  plHold[ev] = busy;
  function onPl(e) {
    if (!el.isConnected || e.detail && e.detail.ev !== ev) return;
    const s = plSt[ev] || {}, now = plNorm(plData[ev]), changed = !plSame(st, now) || !plEq(st.weights, now.weights);
    if (s.fresh) fresh = (plMeta[ev] || {}).at;
    if (s.k === "saved" && hist.items) { hist.items = null; if (hist.open && !changed) loadHist(); }
    if (!changed && e.type !== "cs:notes") return paintSt();
    st = now;
    if (st.order.length && !chosen && mode !== "manual") mode = "manual";                  // the team's order arrived while this page was open
    if (!busy()) render();
  }
  document.addEventListener("cs:picklist", onPl); document.addEventListener("cs:notes", onPl);       // notes: the do-not-pick reasons
  cleanup.push(() => { delete plHold[ev]; document.removeEventListener("cs:picklist", onPl); document.removeEventListener("cs:notes", onPl); });

  // ---- History (MATCH-5): who changed what, newest first; strategists can restore any version (saved as a new one)
  const hist = { open: false, items: null, more: false, busy: false, err: "", n: 8 };
  async function loadHist() {
    hist.busy = true; hist.err = ""; paintHist();
    try {
      const vs = await CS.app("GET", `${plPath(ev)}/versions?limit=${hist.n + 1}`) || [];
      const full = await Promise.all(vs.map(v => CS.app("GET", `${plPath(ev)}/versions/${v.version}`).then(x => x.data, () => null)));
      hist.items = vs.map((v, i) => ({ ...v, data: full[i] }));
      hist.more = vs.length > hist.n;
    } catch (e) { hist.err = e.status === 404 ? "No saved versions yet." : (CS.writeErr ? CS.writeErr(e) : e.message); hist.items = []; }
    hist.busy = false; paintHist();
  }
  function histHtml() {
    if (hist.busy && !hist.items) return `<p class="small muted">Loading…</p>`;
    if (hist.err) return `<p class="small muted">${esc(hist.err)}</p>`;
    if (!hist.items || !hist.items.length) return `<p class="small muted">No saved versions yet.</p>`;
    const its = hist.items.slice(0, hist.n);
    return `<ol class="pl-hl">${its.map((v, i) => { const prev = hist.items[i + 1];
      const what = v.note ? [v.note.replace(/^restored v/, "restored version ")] : !v.data || (prev && !prev.data) ? [] : plChanges(prev ? prev.data : null, v.data);
      return `<li><div class="pl-hv"><b>v${v.version}</b> ${esc(plWho(v.updated_by))} · <span title="${esc(new Date(v.updated_at * 1000).toLocaleString())}">${esc(plAgo(v.updated_at))}</span>${v.current ? ' <span class="pill done">current</span>' : ""}</div>
        <div class="small muted">${esc(what.join(" · "))}</div>
        ${edit && plShared() && !v.current ? `<button type="button" class="small" data-rv="${v.version}">Restore</button>` : ""}</li>`; }).join("")}</ol>
      ${hist.more ? `<button type="button" class="small" data-hm="1">Show older</button>` : ""}`;
  }
  function paintHist() {
    const b = el.querySelector("#plhistb"); if (!b) return;
    b.innerHTML = histHtml();
    b.querySelectorAll("[data-rv]").forEach(x => x.onclick = () => restore(+x.dataset.rv, x));
    const more = b.querySelector("[data-hm]"); if (more) more.onclick = () => { hist.n += 8; loadHist(); };
  }
  async function restore(v, btn) {
    const it = (hist.items || []).find(x => x.version === v) || {};
    if (!confirm(`Restore version ${v} (${plWho(it.updated_by)}, ${plAgo(it.updated_at)})? It's saved as a new version, so the current list stays in History.${plDraft(ev) ? " Your unsaved change is dropped." : ""}`)) return;
    btn.disabled = true;
    try {
      const r = await CS.app("POST", `${plPath(ev)}/versions/${v}/restore`);
      fresh = 0; plAdopt(ev, r);
    } catch (e) { btn.disabled = false; hist.err = `Not restored: ${CS.writeErr ? CS.writeErr(e) : e.message}`; paintHist(); hist.err = ""; }
  }

  const shownNow = () => sorted(mode).filter(x => only === "all" || (only === "star" && st.stars.includes(x.r.t.key)) || (only === "avail" && !st.dnp.includes(x.r.t.key)));
  // the rows, also on their own: moving a weight slider reorders them without redrawing the slider under the finger
  const rowsHtml = shown => {
    const dis = x => x && x.r.s ? flagChips(x.r.s, ["video_higher", "video_lower", "auto_not_tracked"]) : "";
    const why = (CS.picksNow(ev) || { reasons: {} }).reasons, grips = edit && (mode === "manual" || !st.order.length);      // in another order a drag would throw ours away
    // read-only (viewers, scouts, lockdown): the marks show as plain icons, no grips or buttons
    const marks = (r, k, star, no) => edit
      ? `<button class="star ${star ? "on" : ""}" data-s="${k}" title="star" aria-label="Star ${r.t.number}" aria-pressed="${star}">${CS.icon(star ? "starOn" : "star")}</button><button class="star ${no ? "on" : ""}" data-n="${k}" title="do not pick" aria-label="Do not pick ${r.t.number}" aria-pressed="${no}">${CS.icon("ban")}</button>`
      : `${star ? `<span class="pl-mk on" title="starred">${CS.icon("starOn")}<span class="vh">starred</span></span>` : '<span class="pl-mk"></span>'}${no ? `<span class="pl-mk no" title="do not pick">${CS.icon("ban")}<span class="vh">do not pick</span></span>` : '<span class="pl-mk"></span>'}`;
    return shown.map((x, i) => { const r = x.r, k = r.t.key, star = st.stars.includes(k), no = st.dnp.includes(k), dd = VID(r, "dead"); return `<tr data-k="${k}" class="${no ? "dnp" : ""} ${k === us ? "usrow" : ""}"><td class="num"><span class="pl-rk">${grips ? `<button class="grip" data-g="${k}" title="Drag to rank" aria-label="Move ${r.t.number}: drag, or arrow keys">${CS.icon("grip")}</button>` : ""}${i + 1}</span></td>
        <td style="white-space:nowrap">${marks(r, k, star, no)}</td><td class="pl-tm"><a class="team" href="#/${ev}/t/${k}">${r.t.number}</a> <span class="muted small pl-nick" title="${esc(r.t.nickname || "")}">${esc(r.t.nickname || "")}</span>${no ? '<span class="vh"> (do not pick)</span>' : ""}</td>
        <td class="num">${r.t.rank ?? "–"}</td><td>${bbar(r)}</td><td class="num">${fx(r.s?.rating?.epa)}</td><td class="num">${fx(r.t.opr)}</td><td>${covPill(r.s?.coverage, { short: true })}</td>
        <td class="num">${svHtml(VID(r, "made_pm"))}</td><td class="num">${svHtml(VID(r, "acc"), "p")}</td><td class="num">${VID(r, "auto_made") ? svHtml(VID(r, "auto_made")) : r.s?.coverage?.n ? '<span class="muted" title="video auto contradicts TBA: not tracked">n/t</span>' : "–"}</td>
        ${climbOn ? `<td class="num">${pct(r.s?.climb?.rate)}</td>` : ""}<td class="num" title="${VID(r, "def_played") || 0} defense episodes in ${VID(r, "def_matches") || 0} matches">${VID(r, "def_matches") || "–"}</td><td class="num">${dd && dd.n >= 3 ? pct(dd.v) : "–"}</td>${mode === "custom" ? `<td class="num"><b>${fx(x.s, 2)}</b></td>` : ""}
        <td>${no && why[k] ? `<span class="small">${esc(why[k])}</span> ` : ""}${dis(x)}</td></tr>`; }).join("");
  };
  function wireRows(shown) {
    if (!edit) return;
    const tb = el.querySelector(".plt tbody"), set = (k, t, on) => plEdit(ev, [{ k, t, on }]);
    tb.querySelectorAll("[data-s]").forEach(b => b.onclick = () => set("star", b.dataset.s, !st.stars.includes(b.dataset.s)));
    tb.querySelectorAll("[data-n]").forEach(b => b.onclick = () => { const t = b.dataset.n, on = !st.dnp.includes(t); set("dnp", t, on); if (on) CS.askPickReason(ev, t); });
    plDrag(tb, shown.map(x => x.r.t.key), move, on => { dragging = on; });
  }
  const paintRows = () => { const shown = shownNow(), tb = el.querySelector(".plt tbody"); if (tb) { tb.innerHTML = rowsHtml(shown); wireRows(shown); } };

  const render = () => {
    const shown = shownNow(), a = document.activeElement, m = plMeta[ev] || {};
    if (a && a.type === "range" && el.contains(a)) { paintSt(); return paintRows(); }
    const foc = a && el.contains(a) && a.matches("[data-s],[data-n]") ? (a.dataset.s ? `[data-s="${a.dataset.s}"]` : `[data-n="${a.dataset.n}"]`) : "";
    el.innerHTML = `${ts ? `<div class="sc-banner"><b>Replay as of ${fmtTs(+ts)}</b>: ratings, ranks, OPR and video only from data posted before then.</div>` : dataBanner(sd, "ratings: end-of-event dashboard")}<div class="plwrap"><div class="plw card"><h2>Order by ${CS.help(`<span class="hl"><b>Our order</b> = the team's own ranking, the same for everyone${edit ? ": drag a row by its handle (or focus the handle and press ↑ ↓)" : ". Strategists set it"}.</span><span class="hl"><b>Our rating</b> ± sd = expected points a match (best predictor here: rank-order agreement with the day-2 result .92 vs .65 for video-only stats).</span><span class="hl"><b>Custom</b> = weighted z-scores; video metrics are shrunk and missing values count as event average.</span><span class="hl">Looking at another order changes nothing for anyone else; stars, do-not-picks and Our order are the team's.</span>`, "How the order works")}</h2><div class="chips" id="plm"></div>
      ${mode === "custom" ? PL_KEYS.map(([k, l]) => `<label class="wrow ${k === "climb" && !climbOn ? "sc-dis" : ""}" title="${k === "climb" && !climbOn ? `off: the best robot here averages ${fx(sd?.event_stats?.tower_pts_max)} tower pts/match (≤ 10)` : ""}"><span>${l}</span><input type="range" min="0" max="5" step="0.5" value="${wts()[k]}" data-k="${k}" ${k === "climb" && !climbOn ? "disabled" : ""}><b>${W(k)}</b></label>`).join("")
        + `<p class="small muted" id="plwn"></p>` : ""}
      <div class="controls">${mode === "custom" ? `${edit && plShared() ? '<button type="button" id="plwteam">Use for the team</button>' : ""}<button type="button" id="plwback">Back to the team's weights</button>` : ""}${mode === "manual" && edit && st.order.length ? '<button type="button" id="plro">Clear our order</button>' : ""}<button type="button" id="plcopy">${CS.icon("copy")}<span>Copy list</span></button></div>
      ${plShared() ? `<details class="pl-hist" id="plhist"${hist.open ? " open" : ""}><summary>History</summary><div id="plhistb"></div></details>` : ""}</div>
      <div class="plt card"><h2 class="vh">Team picklist</h2><div class="pl-bar"><div class="chips" id="plf"></div>${CS.help(`<span class="hl">Video columns: verified matches only, shrunk (hover for raw and n); <i>grey italic</i> = n &lt; 3.</span><span class="hl">"video higher" = reconciled video FUEL ≥ 1.15× EPA FUEL + 8. Video FUEL numbers use only alliance results that reconcile with TBA within 20% (hover for n).</span><span class="hl">"video lower?" appears only with ≥ 3 reconciled matches: under-attribution made every "video says worse" call wrong.</span>${climbOn ? "" : `<span class="hl">Climb column hidden: no robot here averages more than 10 tower pts/match (max ${fx(sd?.event_stats?.tower_pts_max)}).</span>`}`, "How to read the picklist")}<span id="plst" role="status" aria-live="polite"></span></div>
      ${mode !== "manual" && st.order.length ? `<p class="pl-ro pl-view"><span>Sorted by <b>${NAMES[mode]}</b>, not our order.</span> <button type="button" id="plours">Show our order</button></p>`
        : mode === "manual" && !st.order.length && (plSt[ev] || {}).k !== "conflict" ? `<p class="pl-ro">The team has no order yet, so this is by our rating.${edit ? " Drag a row to start one." : ""}</p>` : ""}
      <div id="plalert"></div><div class="tablewrap"><table><thead><tr><th class="num" data-pri="1000">#</th><th data-pri="960"><span class="vh">Star / do not pick</span></th><th data-pri="990">Team</th><th class="num" data-pri="300">Rank</th><th data-pri="800">Our rating</th><th class="num" data-pri="200">EPA</th><th class="num" data-pri="150">OPR</th>
        <th title="verified robot-video matches / played" data-pri="450">Video</th><th class="num" title="FUEL made per match on verified video (≥ = floor)" data-pri="600">Made/m</th><th class="num" data-pri="550">Acc</th><th class="num" data-pri="250">Auto</th>${climbOn ? '<th class="num" data-pri="240">Climb</th>' : ""}<th class="num" title="matches with defense played (episodes) on verified video: third-robot / defender value" data-pri="230">Def.</th><th class="num" title="stopped ≥ 30 s AND the alliance scored under 85% of expectation (TBA); ≥ 3 verified matches" data-pri="220">Dead</th>${mode === "custom" ? '<th class="num" data-pri="850">Score</th>' : ""}<th data-pri="400">Notes</th></tr></thead>
      <tbody>${rowsHtml(shown)}</tbody></table></div></div></div>`;
    const view = k => { chosen = true; mode = k; if (!st.order.length) lsSet(MK, k); render(); };
    chipRow(el.querySelector("#plm"), Object.entries(NAMES), mode, view);
    chipRow(el.querySelector("#plf"), [["all", "All"], ["star", "Starred"], ["avail", "Hide do-not-pick"]], only, k => { only = k; render(); });
    paintSt(); wireRows(shown);
    const ours = el.querySelector("#plours"); if (ours) ours.onclick = () => view("manual");
    const hd = el.querySelector("#plhist");
    if (hd) { hd.ontoggle = () => { hist.open = hd.open; if (hd.open && !hist.items && !hist.busy) loadHist(); }; if (hist.open) { if (!hist.items && !hist.busy) loadHist(); else paintHist(); } }
    el.querySelector("#plcopy").onclick = e => {
      const text = url => CS.picksText({ title: `${num(us)} picklist`, event: d.short_name || d.name || ev, us, picks: CS.picksNow(ev), url,
        order: `${NAMES[mode]}${only === "star" ? ", starred only" : ""}`, by: mode === "manual" && st.order.length && m.by ? m.by.display_name : "", at: mode === "manual" && st.order.length ? m.at : Date.now() / 1000,
        data: ts ? `Replay: only what was known ${CS.fmtWhen(+ts, { day: true })}` : sd ? `Data: ${sd.quals_played} quals played, ${sd.verified_matches.length} matches tracked on video` : "",
        list: shownNow().map(({ r }) => ({ key: r.t.key, rest: mode === "manual" && st.order.length > 0 && !st.order.includes(r.t.key), name: r.t.nickname, rating: r.s?.rating?.blend, sd: r.s?.rating?.sd, n: r.s?.coverage?.n, of: r.s?.coverage?.of })) });
      CS.copy(CS.shareUrl(location.hash).then(text, () => text("")), e.currentTarget);
    };
    if (foc) { const f = el.querySelector(foc); if (f) f.focus(); }
    // Custom: the sliders are yours to play with (this device); the team's weights change only with the button
    const wn = el.querySelector("#plwn");
    if (wn) {
      const same = () => !mine || plEq(plWeights(mine), plWeights(st.weights));
      const say = () => { const s = same(); wn.textContent = s ? "These are the team's weights. Move a slider to try your own." : "Your own weights, on this device only."; el.querySelector("#plwback").hidden = s; const t = el.querySelector("#plwteam"); if (t) t.hidden = s; };
      say();
      el.querySelectorAll(".wrow input").forEach(i => i.oninput = () => { mine = { ...wts(), [i.dataset.k]: plWeight(i.value) }; lsSet(WK, mine); i.nextElementSibling.textContent = String(plWeight(i.value)); say(); clearTimeout(render.t); render.t = setTimeout(paintRows, 60); });
      const drop = () => { mine = null; try { localStorage.removeItem(WK); } catch (e) { } };
      el.querySelector("#plwback").onclick = () => { drop(); render(); };
      const t = el.querySelector("#plwteam"); if (t) t.onclick = () => { const v = wts(); drop(); plEdit(ev, [{ k: "weights", v, was: st.weights || null }]); render(); };
    }
    const ro = el.querySelector("#plro");
    if (ro) ro.onclick = async () => { if (await CS.ask({ title: "Clear our order?", html: `<p style="margin-top:0">For the whole team. History can bring it back.</p>`, ok: "Clear it", danger: true })) plEdit(ev, [{ k: "order", v: [], was: st.order }]); };
  };
  render();
  if (st.dnp.length && CS.notesAll) CS.notesAll(ev).then(() => onPl({ type: "cs:notes" }), () => { });         // the reasons
}
// Drag-to-rank on the picklist rows: pointer events (mouse, touch, pen) on the grip; arrow keys on a focused grip.
// keys = the rows on screen, in order; move(k, target, after) re-renders; onDrag(true / false) while a row is held.
function plDrag(tb, keys, move, onDrag) {
  if (!tb) return;
  tb.querySelectorAll("[data-g]").forEach(g => {
    g.onkeydown = e => {
      const k = g.dataset.g, i = keys.indexOf(k), j = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : -1;
      if (j < 0 || j >= keys.length) return;
      e.preventDefault(); move(k, keys[j], j > i);
      const f = document.querySelector(`.plt [data-g="${k}"]`); f && f.focus();
    };
    g.onpointerdown = e => {
      if (e.button) return;
      e.preventDefault(); try { g.setPointerCapture(e.pointerId); } catch (_) { /* synthetic events */ }
      const k = g.dataset.g, src = g.closest("tr"); let tgt = null, after = false;
      src.classList.add("pl-drag"); onDrag && onDrag(true);
      const mark = () => tb.querySelectorAll(".pl-before,.pl-after").forEach(r => r.classList.remove("pl-before", "pl-after"));
      g.onpointermove = ev => {
        if (ev.clientY < 70) scrollBy(0, -14); else if (ev.clientY > innerHeight - 70) scrollBy(0, 14);
        tgt = null; mark();
        for (const tr of tb.rows) {
          const b = tr.getBoundingClientRect();
          if (ev.clientY < b.top || ev.clientY > b.bottom) continue;
          if (tr !== src) { tgt = tr.dataset.k; after = ev.clientY > b.top + b.height / 2; tr.classList.add(after ? "pl-after" : "pl-before"); }
          break;
        }
      };
      g.onpointerup = g.onpointercancel = ev => {
        g.onpointermove = g.onpointerup = g.onpointercancel = null; mark(); src.classList.remove("pl-drag"); onDrag && onDrag(false);
        if (ev.type === "pointerup" && tgt) move(k, tgt, after);
      };
    };
  });
}
