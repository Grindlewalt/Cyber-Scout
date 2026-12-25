"use strict";
// Plugin registry: feature files (web/setup.js, admin.js, sources.js, rankings.js, schedule.js, teams2.js,
// defense.js, ...) call CS.route()/CS.globalRoute()/CS.nav() at load time instead of editing this router.
window.CS = window.CS || { routes: {}, globalRoutes: {}, navItems: [] };
CS.route = (name, fn) => { CS.routes[name] = fn; };            // #/<ev>/<name>/...  -> fn(ev, ...rest)
CS.globalRoute = (name, fn) => { CS.globalRoutes[name] = fn; }; // #/<name>/...      -> fn(...rest)
// The navigation in one place: name, order, section, icon and phone tab of every page. A page's own file calls
// CS.nav({key, href(ev, ts), roles | minRole, badge(ev), show(ev), replay, global}); a key listed here takes its name and
// place from here, so a page is called the same everywhere and two files that name one key don't list it twice.
const NAV_ITEMS = {
  dash: { label: "Dashboard", order: 10, group: "day", icon: "dash", tab: true },
  schedule: { label: "Schedule", order: 20, group: "day", icon: "schedule", tab: true },
  teams: { label: "Teams", order: 30, group: "day", icon: "teams", tab: true },
  rankings: { label: "Rankings", order: 40, group: "day", icon: "rankings", tab: false },
  defense: { label: "Defense", order: 50, group: "day", icon: "defense" },
  notes: { label: "Notes", order: 60, group: "day", icon: "notes" },                        // (a scout's tab instead of Picklist: isTab)
  picklist: { label: "Picklist", order: 70, group: "picks", icon: "picklist", tab: true },
  compare: { label: "Compare", order: 80, group: "picks", icon: "compare" },
  odds: { label: "Odds", order: 90, group: "picks", icon: "odds" },
  machines: { label: "Machines", order: 100, group: "manage", icon: "machines", global: true },
  sources: { label: "Video setup", order: 110, group: "manage", icon: "video" },
  fixes: { label: "Check robots", order: 120, group: "manage", icon: "robot" },
  admin: { label: "Admin", order: 130, group: "manage", icon: "admin", global: true },
  activity: { label: "Activity", order: 140, group: "manage", icon: "activity", global: true },
  settings: { label: "This device", order: 150, group: "manage", icon: "device", global: true },
  words: { label: "What the words mean", order: 160, group: "manage", icon: "book", global: true },
};
CS.nav = item => {
  const it = Object.assign({}, item, NAV_ITEMS[item.key]), cur = item.key && CS.navItems.find(i => i.key === item.key);
  if (cur) Object.assign(cur, it); else CS.navItems.push(it);
};
// const here = CS.here() at the start of a page; after each await, before writing to $app or crumbs: if (!here()) return;
// (false once another page was opened: a slow page must not paint over the one you went on to)
let routeCur = null, pageUpDone; const pageUp = new Promise(r => { pageUpDone = r; });      // pageUp: the first page is on screen
CS.here = () => { const me = routeCur; return () => routeCur === me; };
// Pages few people open keep their script out of the first load: index.html lists it as
// <link rel="cs-lazy" data-lazy="admin" href="admin.js"> (so it gets its ?v= and the Client mirrors it). Opening the page
// loads it; for people who can use it, it also loads by itself once the first page is up (warmLazy).
const LAZY = {}, lazyP = {};
document.querySelectorAll("link[data-lazy]").forEach(l => l.dataset.lazy.split(" ").forEach(k => { LAZY[k] = l.getAttribute("href"); }));
CS.need = k => {
  const src = LAZY[k]; if (!src) return Promise.resolve();
  return lazyP[src] || (lazyP[src] = new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = src;
    s.onload = () => res(); s.onerror = () => { delete lazyP[src]; s.remove(); rej(new ReferenceError(src.split("?")[0] + " didn't load")); };
    document.head.appendChild(s);
  }));
};
/** a stand-in route until the page's script is there; that script then registers the real one over it */
const lazyRoute = (reg, k, script) => {
  const stub = async (...a) => { await CS.need(script); if (reg[k] === stub) throw new ReferenceError(LAZY[script] + " has no page for " + k); return reg[k](...a); };
  reg[k] = stub;
};

/* ============================================================================================
 * DATA CONTRACT (JSON under api/<ev>/...; cm for xy in t/*.json and m/*.json tracks, metres for shots/intakes in m/*.json)
 * Everything v2 is optional: missing fields simply hide the corresponding widget.
 *
 * m/<match>.json  (v1 fields unchanged, plus)
 *   shots[]    {t (video s), match_t, period, shooter:{kind,alliance,track_idx}, origin:[x,y,z], v0:[vx,vy,vz],
 *               landing:[x,y], target, outcome:"made"|"missed"|"pass"|"unknown", hub_active:bool|null, conf, team}
 *              period in auto|transition|shift1..shift4|endgame. Field frame in metres, absolute (red end at x=16.541).
 *   intakes[]  {t, match_t, track_idx, xy:[x,y], conf}
 *   analytics[track_idx] = {                      // one per tracks[] entry, same order
 *     scoring:{attempts,made,missed,passes,accuracy,points,uncounted,by_period:{<period>:{a,m}},fire_rate,volley_size,volleys,
 *              cycle_s,dist_mean,on_move_rate,first_shot_auto,first_shot_teleop},
 *     collection:{intakes,per_min,by_loc:{neutral,depot,outpost,opp}},
 *     movement:{distance_m,mean_speed,p95_speed,max_accel,pct_moving,zone:{own,neutral,opp},lanes:{bump,trench,open},near_side_pct,trench_capable},
 *     auto:{routine,start_xy,end_xy,distance_m,neutral_cross,shots,made,climb},
 *     defense:{time_s,contacts,pins,effect}, defended:{time_s,rate_retained,escape_s},
 *     endgame:{level:0-3,attempted,arrive_t,duration_s,stop_scoring_t},
 *     reliability:{stops:[{t0 (match clock),s,shots,intakes}] (stood still for 15 s or more in teleop; null shots / intakes: not tracked),
 *                  dead (a stop of 30 s or more without a shot or an intake; null = can't be told),dead_s,stalls,low_coverage},
 *     congestion, role:"scorer"|"feeder"|"collector"|"defender"|"hybrid", coverage:{feed_ok,observed} }
 *   periods[]  optional {name,t0,t1,active:{red,blue}}  match_t seconds (t0 = auto start); default 0/20/30/55/80/105/130/160,
 *              shifts 1,3 red-active, 2,4 blue-active. Replay-frame time of match_t: <20 -> t+0.5, else t_teleop_start+(t-20).
 *
 * t/<team>.json  (v1 fields unchanged, plus)
 *   analytics  aggregate: same tree as a match analytics but numeric leaves are {v,n,conf} (mean, matches, 0..1 confidence), plus
 *              scoring.made_total/attempts_total/accuracy_pooled, movement.lanes_total{bump,trench,open}, movement.trench_capable,
 *              endgame:{levels:{"0":n,..},climb_rate,attempt_rate,arrive_t,duration_s,stop_scoring_t,n},
 *              reliability:{dead_matches,n,mean_dead_s,low_coverage_matches}, role:{v,scores:{role:share},n,conf}, n
 *   matches[].analytics   that match's analytics (so the team page needs no extra fetches)
 *   shots_map[]  {xy:[x_cm,y_cm] launch point, land:[x,y], o:"made"|"missed"|"pass", p:period, m:"Q12"}  team frame (own end on the
 *                left like autos/heat: blue matches are point-reflected)
 *   intakes_map[] [[x_cm,y_cm],...] same frame
 *   autos[].routine  routine id;  routines[] {id,name,n,of,freq,matches[short],xy (representative, cm),start_xy,end_xy,shots_avg,
 *                made_avg,neutral_cross_rate,climb_rate,consistency}
 *
 * IDENTITY (tracker v2, all optional; absent => falls back to id_conf / v1 behaviour)
 *   tracks[]  team, team_conf (overall 0..1), conf[] (per replay frame @hz, 0 = unknown/"limbo")
 *   identity  {method, n_reads, per_team_reads:{team:n}, corrections:[{kind:"cut"|"relink", frame, t, t_video, teams[], tracks[],
 *              evidence:[[frame,team,lp,weight]], encounter:{dist_m,xy?}, motion_link?:{frames,jump_m}, conf, anchored, unresolved?:[f0,f1]}]}
 *   shots[]   team:null + unattributed:"low_identity_conf" => quarantined (shooter identity conf < 0.5 at launch), credited to no team
 *   t/<team>.json  team_conf (optional mean) and matches[].team_conf (else matches[].conf); event.json teams[].team_conf|id_conf
 * Calibration: conf 0.8-0.95 ~97% right, >=0.95 ~99%, 0.5-0.8 ~85%, <0.5 unreliable.
 *
 * event.json  teams[].q (recommended, avoids fetching every team file for the table; otherwise derived from t/*.json analytics):
 *   {n,acc,made,att,fire,volley,cycle,intakes,climb,defs,pins,automade,dead (share of matches),role,speed,dist,conf}
 * ============================================================================================ */
// Cyber-Scout front end: hash-routed, reads the JSON the worker writes under api/.
const $app = document.getElementById("app");
const $crumbs = document.getElementById("crumbs");
const $updated = document.getElementById("updated");
const LEN = 16.541, WID = 8.069;
// the field picture (118 KB): fetched the first time a page draws a field, not on every page
let fieldImg = null;
Object.defineProperty(window, "FIELD", { get() { if (!fieldImg) { fieldImg = new Image(); fieldImg.src = "field.jpg"; } return fieldImg; } });
const COLORS = { red: ["#ff5a5f", "#ffa94d", "#ff7ad9"], blue: ["#3e8bff", "#2dd4ee", "#a78bfa"] };
const PALETTE = ["#ff5a5f", "#3e8bff", "#ffd43b", "#51cf66", "#cc5de8", "#ff922b", "#22b8cf", "#f06595",
                 "#94d82d", "#845ef7", "#fab005", "#20c997"];
let cleanup = [];

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = k => (k || "").replace("frc", "");
const pct = v => v == null ? "–" : Math.round(v * 100) + "%";
const fx = (v, d = 1) => v == null ? "–" : Number(v).toFixed(d);
// api(): one request per file at a time, and an answer is reused for a few seconds, so a page that asks for the same
// file from several places (router + page + sidebar, or the boot prefetch at the end of this file) fetches it once.
// Every caller gets its own parsed copy (pages add fields to what they get). Polls (60-90 s apart) always refetch;
// each fetch still revalidates with the server (no-cache + ETag -> 304 when unchanged).
// Offline (sync.js): in browser mode the service worker answers from its cache when the server is slow or unreachable
// (headers x-cs-src / x-cs-at), in client mode the local Cyber-Scout Client serves its mirror; CS.sync.seen() turns that
// into the connection pill and the toolbar's "Saved copy · as of …".
const API_MEMO = new Map(), API_TTL = 5000;
CS.apiFresh = () => API_MEMO.clear();          // (newer files are here: the next page asks again)
async function api(p) {
  const now = Date.now();
  let e = API_MEMO.get(p);
  if (!e || (e.t && now - e.t >= API_TTL)) {
    for (const [k, v] of API_MEMO) if (v.t && now - v.t >= API_TTL) API_MEMO.delete(k);
    const me = e = { t: 0 };
    e.text = fetch("api/" + p, { cache: "no-cache" })
      .then(r => { if (CS.sync) CS.sync.seen(p, r); if (r.headers.get("x-cs-src")) me.at = r.headers.get("x-cs-at"); if (!r.ok) throw new Error(p + ": " + r.status); return r.text(); },
        err => { if (CS.sync) CS.sync.lost(err); throw err; })
      .then(x => { me.t = Date.now(); return x; }, err => { if (API_MEMO.get(p) === me) API_MEMO.delete(p); throw err; });
    API_MEMO.set(p, e);
  } else if (e.at && CS.sync) CS.sync.seen(p, { ok: true, status: 200, headers: new Headers({ "x-cs-src": "stale", "x-cs-at": e.at }) });   // a saved copy says so on the next page too
  return JSON.parse(await e.text);
}
// Honesty labels (coverage, n=, "≥" floors, flags, ID %, confidence bars) explain themselves on a tap or click, not only on
// hover (phones and tablets have no hover): data-tip holds the plain-text explanation and opens in the "?" popover
// (wireHelp below); title keeps the mouse hover. The chips that stand alone (coverage, flags, ID %) are also buttons for
// the keyboard (Tab, Enter); numbers in table cells stay out of the Tab order (the page's "?" explains them).
const tipA = (tip, key) => ` data-tip="${esc(tip)}" title="${esc(tip)}"${key ? ' role="button" tabindex="0" aria-expanded="false"' : ""}`;
// ---- identity helpers (tracker v2)
const IDC = { hi: 0.8, mid: 0.5, low: 0.6 };      // label tiers; low = team-level "flag this match" threshold
const tconf = t => t.team_conf != null ? t.team_conf : t.id_conf;
const UNATTR_TIP = "Shots whose shooter identity confidence was below 50% at launch. The robot could not be identified reliably, so these are not credited to any team (they still count toward the alliance).";
const ID_CAL = "Calibration: 80-95% confidence is right about 97% of the time, 95%+ about 99%, 50-80% about 85%; under 50% is unreliable.";
function idPill(c, n) {
  if (c == null) return "";
  const cls = c >= IDC.hi ? "good" : c >= IDC.mid ? "warn" : "bad";
  return `<span class="idp ${cls}"${tipA(`Identity confidence ${Math.round(c * 100)}%${n != null ? `, ${n} bumper-number reads` : ""}. ${ID_CAL}`, true)}>${Math.round(c * 100)}%</span>`;
}
// ---- scouting truth (api/<ev>/scout.json, live/scouting.py build_truth; trust rule live/coverage.py)
// One canonical value per team metric for every page. Video numbers: verified (v2, team_conf >= 0.6) matches only,
// n >= 3 -> fact, 1-2 -> grey "n=2 (Q12, Q17)", 0 -> hidden; "≥" when > 20% of the alliance FUEL was not credited.
/** api/<ev>/scout.json with .by (team key -> row), or null when it can't be read. Never kept: api() shares the request between the
 *  parts of a page, and the next page gets the newest file (a kept copy froze the numbers, and one dropped request hid them). */
function scoutData(ev) {
  return api(`${ev}/scout.json`).then(d => { d.by = Object.fromEntries((d.teams || []).map(t => [t.team, t])); return d; }).catch(() => null);
}
const shortKey = k => { const m = String(k || "").split("_").pop().match(/^([a-z]+)(\d+)(?:m(\d+))?$/); return m ? ({ qm: "Q", sf: "SF", f: "F", qf: "QF" }[m[1]] || m[1].toUpperCase()) + m[2] + (m[3] && m[1] !== "qm" ? "-" + m[3] : "") : k; };
function covPill(c, opts = {}) {
  if (!c || !c.n) return `<span class="sc-cov none"${tipA("No verified robot video for this team: video stats hidden, ratings come from TBA results only.", true)}>no video</span>`;
  const ks = (c.keys || []).map(shortKey).join(", ");
  return `<span class="sc-cov ${c.tier}"${tipA(`Verified video matches (v2 tracker, identity ≥ 60%): ${ks}${c.of ? ` of ${c.of} played` : ""}.${c.tier === "grey" ? " Fewer than 3: treat video numbers as anecdotes." : ""}`, true)}>${opts.short ? `${c.n}${c.of ? "/" + c.of : ""}` : `video ${c.n}${c.of ? "/" + c.of : ""} · last ${shortKey(c.last)}`}</span>`;
}
/** "End-of-event data" once the competition is over, else "Latest data": everything posted so far (never the replay time) */
function latestLabel(ev) {
  ev = ev || location.hash.replace(/^#\/?/, "").split("/")[0];
  const c = EVK.test(ev || "") ? CS.compInfo(ev) : null;
  return c && compStatus(c) === "done" ? "End-of-event data" : "Latest data";
}
/** Pages that show the latest data have nothing to say about it normally: the toolbar's data chip does (CS.dataChip). Only when
 *  the Dashboard is set to a past moment, a line says that this page isn't. */
function dataBanner() {
  const ev = location.hash.replace(/^#\/?/, "").split("/")[0], ts = EVK.test(ev) ? CS.asofGet(ev) : null;
  return ts ? `<div class="sc-banner"><b>Not the replay time.</b> The Dashboard is set to ${esc(fmtDay(ts))}; this page uses everything posted so far.</div>` : "";
}
/** toolbar title: the last crumb is the page title, earlier ones are a back path. The event itself lives in the sidebar. */
function crumbs(parts) {
  const ev = (location.hash.replace(/^#\/?/, "").split("/")[0]) || "";
  const ps = parts.filter(([, h], i) => !(i === 0 && h && (h === `#/${ev}` || h === "#/")) || parts.length === 1);
  const last = ps[ps.length - 1];
  $crumbs.innerHTML = ps.map(([t, h], i) => i < ps.length - 1 && h ? `<a href="${h}">${esc(t)}</a><span class="sep" aria-hidden="true">/</span>` : `<span>${esc(t)}</span>`).join("");
  pageTitle = last ? last[0] : ""; applyTitle();
}
/** one date format for every page: "11:03 PM" today, "Oct 12, 11:03 PM" this year, "Oct 12, 2025, 11:03 PM" before.
 *  opts.sec adds seconds (logs), opts.day forces the date even for today. */
CS.fmtWhen = (ts, opts = {}) => {
  if (!ts) return "";
  const d = new Date(ts * 1000), now = new Date(), today = d.toDateString() === now.toDateString();
  const t = { hour: "numeric", minute: "2-digit" }; if (opts.sec) t.second = "2-digit";
  if (today && !opts.day) return d.toLocaleTimeString([], t);
  return d.toLocaleString([], Object.assign({ month: "short", day: "numeric" }, d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}, t));
};
function ago(ts) {
  if (!ts) return "";
  const s = Math.round(Date.now() / 1000 - ts);
  if (s < 90) return "updated just now";
  if (s < 5400) return `updated ${Math.round(s / 60)} min ago`;
  return `updated ${new Date(ts * 1000).toDateString() === new Date().toDateString() ? "today " : ""}${CS.fmtWhen(ts)}`;
}
/** a server message as a sentence: capital first letter, full stop ("invalid username or password" -> "Invalid ...") */
CS.sentence = m => { const t = String(m || "").trim(); return !t ? "" : t[0].toUpperCase() + t.slice(1) + (/[.!?…)]$/.test(t) ? "" : "."); };

// ------------------------------------------------------------------ livestream fast results (live/liveingest.py LiveView.decorate_row)
// Match rows (event.json matches[], m/<match>.json) may carry live {clip, tracking, score, ...} and score_source: "livestream" while
// the score comes from the stream's results screen (TBA has not posted yet), "tba" after.
CS.isStream = m => !!m && m.score_source === "livestream";
CS.liveTag = (m, cls = "") => CS.isStream(m) ? `<span class="livetag ${cls}" title="Score read off the livestream's results screen. TBA hasn't posted this match yet.">LIVE · stream</span>` : "";
/** a media file the site serves (relative "media/...", as the worker writes it), else null: never another scheme or host */
CS.mediaUrl = u => typeof u === "string" && /^\/?media\/[\w\-./]+$/.test(u) && !/\.\./.test(u) ? u.replace(/^\//, "") : null;
/** only http(s) URLs become links (security audit); everything else is shown as text */
CS.safeHref = u => typeof u === "string" && /^https?:\/\/[^\s]+$/i.test(u.trim()) ? u.trim() : null;
/** quiet status of a stream-result match: tracked = it already has tracking data */
CS.liveTracking = (live, tracked) => !live || !live.tracking ? "" : tracked ? (live.tracking === "from_stream" ? "Tracked from stream" : "")
  : live.tracking === "from_stream" ? "Tracking from stream" : "Waiting for uploads";

// ------------------------------------------------------------------ "?" help: explanations stay out of the way until asked for
// CS.help(html, label) -> a real <button aria-expanded> followed by its popover (inline content only: span/b/br/a, no <p>/<div>,
// so it is valid inside paragraphs, table headers and summaries). One open at a time; click outside or Escape closes it.
// Any other button inside .hlp with data-pop and aria-controls opens its popover the same way (the data chip); the popover gets
// a "cs:pop" event when it opens, to fill in what is only fetched on demand.
let hlpN = 0;
CS.help = (html, label = "What this means") => {
  const id = "hlp" + (++hlpN);
  return `<span class="hlp"><button type="button" class="hlp-b" aria-expanded="false" aria-controls="${id}" aria-label="${esc(label)}" title="${esc(label)}">?</button><span class="hlp-p" id="${id}" role="note" hidden>${html}</span></span>`;
};
(function wireHelp() {
  let open = null, tipP = null;
  const close = focus => { if (!open) return; open.p.hidden = true; if (open.b.hasAttribute("aria-expanded")) open.b.setAttribute("aria-expanded", "false"); if (focus) open.b.focus(); open = null; };
  // a [data-tip] label (tipA above): its text in one shared popover
  const openTip = b => {
    if (open && open.b === b) return close();
    close();
    if (!tipP) { tipP = document.createElement("span"); tipP.className = "hlp-p"; tipP.id = "cstip"; tipP.setAttribute("role", "note"); tipP.hidden = true; document.body.appendChild(tipP); }
    tipP.textContent = b.dataset.tip; tipP.hidden = false;
    if (b.hasAttribute("aria-expanded")) { b.setAttribute("aria-expanded", "true"); b.setAttribute("aria-controls", "cstip"); }
    open = { b, p: tipP }; place();
  };
  const place = () => {
    if (!open) return;
    const r = open.b.getBoundingClientRect(), p = open.p; if (!r.width || !open.b.isConnected) return close();
    const vw = document.documentElement.clientWidth, vh = innerHeight, pw = p.offsetWidth, ph = p.offsetHeight;
    let y = r.bottom + 6; if (y + ph > vh - 8 && r.top - ph - 6 > 8) y = r.top - ph - 6;
    const x = Math.max(8, Math.min(r.left - 10, vw - pw - 8)); y = Math.max(8, y); p.style.left = x + "px"; p.style.top = y + "px";
    // inside a size container (the toolbar) "fixed" counts from that box, not from the window: move it by the difference
    const q = p.getBoundingClientRect(), dx = Math.round(x - q.left), dy = Math.round(y - q.top); if (dx || dy) { p.style.left = x + dx + "px"; p.style.top = y + dy + "px"; }
  };
  CS.closeHelp = close;
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest(".hlp-b, [data-pop]");
    if (b) {
      e.preventDefault(); e.stopPropagation();
      if (open && open.b === b) return close();
      close(); const p = document.getElementById(b.getAttribute("aria-controls")); if (!p) return;
      p.hidden = false; b.setAttribute("aria-expanded", "true"); open = { b, p }; place(); p.dispatchEvent(new CustomEvent("cs:pop", { detail: { place } })); return;
    }
    const t = e.target.closest && !e.target.closest(".hlp-p") && e.target.closest("[data-tip]");
    if (t) { e.preventDefault(); e.stopPropagation(); openTip(t); return; }
    if (open && !open.p.contains(e.target)) close();
  }, true);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && open) { e.stopPropagation(); close(true); return; }
    const t = (e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches("[data-tip][role=button]") ? e.target : null;
    if (t) { e.preventDefault(); e.stopPropagation(); openTip(t); }
  }, true);
  addEventListener("scroll", place, true); addEventListener("resize", place);
})();

// ------------------------------------------------------------------ the words, in one place
// CS.terms: every number's name on screen (short: for a column head) and what it means in one or two plain sentences.
// CS.term(key, {short}) -> <span class="term">name + "?"</span>; it also prints itself inside a template string. #/words lists all.
CS.terms = {
  rating: { name: "Our rating", short: "Rating", how: "How many points we expect this team to add to its alliance in a match. It mixes official results here, results from earlier events, and robot video we checked. The ± is how unsure we are: about two times in three the true value is inside it." },
  epa: { name: "EPA", short: "EPA", how: "Expected points added: how many points a team adds per match, worked out from official scores only and updated after every match. Split into auto, teleop and endgame." },
  opr: { name: "OPR", short: "OPR", how: "Offensive power rating: splits every alliance score at this event between its three robots. Noisy after only a few matches, and it can't tell apart robots that always play together." },
  made: { name: "FUEL made per match", short: "Made", how: "FUEL (balls) this robot scored per match, counted from video we checked. A ≥ means some of the alliance's FUEL couldn't be tied to a robot, so the real number is at least this." },
  accuracy: { name: "Accuracy", short: "Accuracy", how: "Of the shots it took at the hub, how many went in. From video we checked; with few shots it is pulled toward the event's average." },
  cycle: { name: "Cycle time", short: "Cycle", how: "The usual time from one round of shooting to the next in teleop, in seconds. Lower is faster." },
  coverage: { name: "Video matches", short: "Video", how: "How many of a team's matches we tracked on video and could tell which robot was which: 6/11 means 6 of the 11 it played. Under 3, treat its video numbers as a hint, not a fact." },
  stops: { name: "Stops", short: "Stops", how: "Times the robot stood still for 15 seconds or more in the middle of a match while not climbing. It says which matches and how long, not why." },
  n: { name: "n", short: "n", how: "How many matches a number comes from. Under 3 it is shown in grey: too few to rely on." },
  sd: { name: "± (how unsure)", short: "±", how: "The likely error. 60 ± 8 means the true value is probably between 52 and 68." },
  identity: { name: "Robot ID", short: "Robot ID", how: "How sure the video tracker is about which robot is which team, read from the bumper numbers. Above 80% it is right about 97 times in 100; under 50% we don't count the shots for any team." },
  climb: { name: "Climb rate", short: "Climb", how: "How often the robot climbed the tower at the end, from official results (every match it played, not only the ones on video)." },
  hopper: { name: "FUEL per volley", short: "Volley", how: "How much FUEL it usually shoots in one go: roughly how much it carries." },
  defense_played: { name: "Defense played", short: "Def.", how: "Times it stayed close to an opponent in that opponent's scoring area for 2 seconds or more." },
  defense_kept: { name: "Scoring kept when defended", short: "Kept", how: "How much of its usual scoring a team still managed while defended: 60% means it lost 40%. Marked “measured” only when there are enough episodes to be sure; otherwise it is an assumption." },
  rp: { name: "Ranking points (RP)", short: "RP", how: "What the official ranking is sorted by: the average ranking points per match. A win gives the most, and there are bonus points on top." },
  odds: { name: "Odds", short: "Odds", how: "How often something happened when we played the rest of the event thousands of times in a simulation. 70% means 7 times out of 10, not a promise." },
  teleop: { name: "Teleop", short: "Teleop", how: "The 2 minutes 20 seconds of a match in which people drive the robots. Before it come 20 seconds of auto, when robots drive themselves." },
  shift: { name: "Shift", short: "Shift", how: "The middle of teleop has four shifts of 25 seconds. In each one only one alliance's hub is on, in turns; the alliance that won auto starts with its hub off." },
  hub_active: { name: "Hub active", short: "Active", how: "In teleop each alliance's hub takes turns being switched on. FUEL scored while the hub is off gives no points." },
  bump: { name: "Bump", short: "Bump", how: "The low ramps on both sides of each hub. Robots drive over them to get from their own end to the middle of the field." },
  trench: { name: "Trench", short: "Trench", how: "The low passages along the edge of the field, beside the bumps. Only a robot lower than about 22 inches fits through." },
  station: { name: "Driver station", short: "Station", how: "Where a team's drivers stand behind their alliance's wall: 1, 2 or 3. The match list says which team has which." },
  tracked: { name: "Tracked match", short: "Tracked", how: "The computer went through the match's video and followed every robot and ball. Only tracked matches have a replay and add to the video numbers." },
  tba: { name: "The Blue Alliance (TBA)", short: "TBA", how: "The public website with every FRC event's match list, results and rankings. Ours come from there." },
  assumption: { name: "Assumption or measured", short: "Assumption", how: "“Measured” means the data from this event is strong enough to say it. “Assumption” is our best guess until it is." },
};
CS.term = (key, o = {}) => {
  const t = CS.terms[key], el = document.createElement("span"); el.className = "term";
  el.innerHTML = !t ? esc(key) : `${esc(o.short ? t.short : t.name)}${CS.help(`<b>${esc(t.name)}</b><span class="hl">${esc(t.how)}</span><span class="hl"><a href="#/words">What all the words mean</a></span>`, `What “${t.name}” means`)}`;
  el.toString = () => el.outerHTML;
  return el;
};
CS.globalRoute("words", () => {
  crumbs([["What the words mean"]]); $updated.textContent = "";
  $app.innerHTML = `<div class="words"><h1>What the words mean</h1><dl>${Object.values(CS.terms).map(t => `<div><dt>${esc(t.name)}</dt><dd>${esc(t.how)}</dd></div>`).join("")}</dl></div>`;
});

// CS.dataChip(ev, el): the one label that says how fresh the numbers are and how much of the event is on video:
// "Live | Latest | Final" (as of when, and why it stopped) + "video 40/69" (matches tracked / played). Tapping it says it in full.
// Appended to el when given; returned either way. The toolbar has one on every page with data (renderTimebar).
CS.dataChip = (ev, el, o = {}) => {
  const id = "hlp" + (++hlpN), w = document.createElement("span"); w.className = "hlp";
  w.innerHTML = `<button type="button" class="fresh" data-pop aria-expanded="false" aria-controls="${id}" hidden></button><span class="hlp-p" id="${id}" role="note" hidden></span>`;
  const b = w.firstChild, p = w.lastChild;
  const fill = e => {
    const c = CS.compInfo(ev), pr = CS.processing, ms = e.matches || [], down = workerDown(pr), stopped = !!(pr && pr.paused) || !!down;
    const played = ms.filter(m => m.winner || (m.red && m.red.score >= 0 && m.red.score != null)).length, tracked = ms.filter(m => m.state === "done").length;
    const over = latestLabel(ev) !== "Latest data", live = isLive(ev, e), off = !!(CS.sync && CS.sync.isOffline && CS.sync.isOffline()), word = over ? "Final" : off ? "Saved" : live ? "Live" : "Latest";
    const vid = played || tracked ? `video ${tracked}/${Math.max(played, tracked)}` : "no matches yet";
    b.className = `fresh ${live ? "live" : stopped && !over ? "stopped" : ""}`; b.hidden = false;
    b.innerHTML = `<i aria-hidden="true"></i><b>${word}</b><span>${vid}</span>`;
    b.setAttribute("aria-label", `${word} data, ${vid}. About this data`); b.title = "About this data";
    p.innerHTML = `<b>${over ? "End-of-event data" : off ? "Saved copy" : live ? "Live data" : "Latest data"}</b><span class="hl">${over ? "The competition is over: these are its final numbers." : off ? "This device is offline: these are the numbers it kept." : live ? "New results show up here by themselves." : "Everything posted so far, not a replay time."}${e.updated ? ` Updated ${esc(CS.fmtWhen(e.updated, { day: true }))}.` : ""}</span>
      ${stopped && !over ? `<span class="hl"><b>Not updating:</b> ${down ? "this server's tracker isn't running" : "processing is paused on the server"}, so nothing new is added until that's fixed.</span>` : ""}
      <span class="hl">${played || tracked ? `Robot video: ${tracked} of ${Math.max(played, tracked)} played matches are tracked. Scores and ranks come from The Blue Alliance for every match.` : "No match has been played yet."}</span><span class="hl" data-ver hidden></span>${o.extra || ""}<span class="hl"><a href="#/words">What the words mean</a></span>`;
    if (o.onFill) o.onFill(p);
  };
  // which matches the video numbers use: only fetched when someone asks
  p.addEventListener("cs:pop", async x => {
    const v = p.querySelector("[data-ver]"), sd = v && v.hidden ? await scoutData(ev) : null, vm = sd && sd.verified_matches; if (!vm || !v.isConnected) return;
    v.hidden = false; v.textContent = vm.length ? `Team video numbers use the ${vm.length} match${vm.length === 1 ? "" : "es"} where we could tell the robots apart: ${vm.map(shortKey).join(", ")}.` : "No match is clear enough on video yet to give team video numbers.";
    x.detail.place();
  });
  // the list of competitions (over or not) and the server's state may arrive later, or change while the page is open
  const start = e => { fill(e); w.refill = () => { if (p.hidden) fill(e); }; if (!CS.compInfo(ev)) CS.comps().then(w.refill, () => { }); };
  if (o.event) start(o.event); else api(`${ev}/event.json`).then(start, () => { });
  if (el) el.append(w);
  return w;
};
/** the competition is on, the server is working and the last build is under half an hour old */
const isLive = (ev, e) => { const c = CS.compInfo(ev), pr = CS.processing;
  return !!c && compStatus(c) === "live" && !(CS.sync && CS.sync.isOffline && CS.sync.isOffline()) && !(pr && pr.paused) && !workerDown(pr) && !!e.updated && Date.now() / 1000 - e.updated < 1800; };

// ------------------------------------------------------------------ tables never scroll sideways
// Every <table> with a <thead> inside .tablewrap is fitted to its width: columns that do not fit (lowest priority first) fold into a
// per-row "more" disclosure. Priority: <th data-pri="N"> (0 = details only, always folded); default keeps the first two columns
// and folds from the right. Re-fits on render (MutationObserver), resize and <details> toggle.
const CHEV = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>';
function fitTable(t) {
  const wrap = t.parentElement; if (!wrap || !t.tHead || !t.tHead.rows.length) return;
  // reset (an open detail row gives its cells' contents back first)
  t.querySelectorAll(".fx-h").forEach(c => c.classList.remove("fx-h"));
  t.querySelectorAll("tr.fx-d").forEach(fitRestore);
  t.querySelectorAll(".fx-t").forEach(c => c.remove()); t.classList.remove("fx");
  const avail = wrap.clientWidth; if (!avail) return;
  const head = t.tHead.rows[t.tHead.rows.length - 1], hs = [...head.cells];
  if (hs.some(c => c.colSpan > 1)) return;
  const n = hs.length, rows = [...t.tBodies].flatMap(b => [...b.rows]).filter(r => r.cells.length === n && ![...r.cells].some(c => c.colSpan > 1));
  const pri = hs.map((h, j) => h.dataset.pri != null ? +h.dataset.pri : j === 0 ? 1000 : j === 1 ? 900 : 50 + (n - j));
  const order = hs.map((_, j) => j).filter(j => pri[j] < 900).sort((a, b) => pri[a] - pri[b] || b - a);
  const hidden = [];
  const hide = j => { hidden.push(j); hs[j].classList.add("fx-h"); rows.forEach(r => r.cells[j].classList.add("fx-h")); };
  const over = () => t.offsetWidth > avail + 1;
  order.filter(j => pri[j] === 0).forEach(hide);
  if (!hidden.length && !over()) { t.__fitW = avail; return; }
  // the toggle column
  t.classList.add("fx");
  const th = document.createElement("th"); th.className = "fx-t"; th.innerHTML = '<span class="vh">More</span>'; head.appendChild(th);
  [...t.tHead.rows].slice(0, -1).forEach(r => r.classList.add("fx-h"));
  rows.forEach(r => { const td = document.createElement("td"); td.className = "fx-t";
    const c0 = r.cells[0], lab = (c0.dataset.label || (c0.querySelector("b, a, strong") || c0).textContent || "").trim().slice(0, 40);
    td.innerHTML = `<button type="button" class="fx-x" aria-expanded="false" aria-label="More for ${esc(lab)}">${CHEV}</button>`; r.appendChild(td); });
  for (const j of order) { if (!over()) break; if (!hidden.includes(j)) hide(j); }
  // give back what fits again (a wide early column may have been the only problem), most important first
  const unhide = j => { hidden.splice(hidden.indexOf(j), 1); hs[j].classList.remove("fx-h"); rows.forEach(r => r.cells[j].classList.remove("fx-h")); };
  for (const j of hidden.slice().filter(j => pri[j] > 0).sort((a, b) => pri[b] - pri[a] || a - b)) { unhide(j); if (over()) hide(j); }
  if (!hidden.length) { t.querySelectorAll(".fx-t").forEach(c => c.remove()); t.classList.remove("fx"); [...t.tHead.rows].forEach(r => r.classList.remove("fx-h")); }
  t.__fit = { hidden: hidden.slice().sort((a, b) => a - b), hs };
  t.__fitW = avail;
}
// The detail row shows the folded cells' real nodes (moved in, moved back on close / re-fit), not copies: buttons, selects
// and links keep their handlers and state (copying innerHTML left Admin's Reset password / Disable / Delete dead).
// It carries the row's data-* attributes, so delegated handlers that read tr.dataset still find the row.
function fitRestore(d) {
  (d.__src || []).forEach(([cell, dd]) => { if (dd) cell.append(...dd.childNodes); });
  d.remove();
}
function fitDetail(btn) {
  const tr = btn.closest("tr"), t = tr.closest("table"), f = t.__fit; if (!f) return;
  const nx = tr.nextElementSibling;
  if (nx && nx.classList.contains("fx-d")) { fitRestore(nx); btn.setAttribute("aria-expanded", "false"); return; }
  const vis = [...tr.cells].filter(c => !c.classList.contains("fx-h")).length;
  const lab = h => { const c = h.cloneNode(true); c.querySelectorAll(".hlp").forEach(x => x.remove()); return esc((c.textContent || "").replace(/[▲▼▾▴]/g, "").trim()); };
  const d = document.createElement("tr"); d.className = "fx-d";
  for (const a of tr.attributes) if (a.name.startsWith("data-")) d.setAttribute(a.name, a.value);
  d.innerHTML = `<td colspan="${vis}"><dl class="fx-dl">${f.hidden.map(j => `<div><dt${f.hs[j].title ? ` title="${esc(f.hs[j].title)}"` : ""}>${lab(f.hs[j])}</dt><dd></dd></div>`).join("")}</dl></td>`;
  const dds = d.querySelectorAll("dd");
  d.__src = f.hidden.map((j, i) => {
    const cell = tr.cells[j], dd = dds[i];
    if (!cell.childNodes.length) { dd.textContent = "–"; return [cell, null]; }
    dd.append(...cell.childNodes); return [cell, dd];
  });
  tr.after(d); btn.setAttribute("aria-expanded", "true");
}
function fitAll(force) {
  for (const t of $app.querySelectorAll(".tablewrap > table")) {
    const w = t.parentElement.clientWidth;
    const stale = t.classList.contains("fx") && [...t.tBodies].some(b => [...b.rows].some(r => !r.classList.contains("fx-d") && !r.querySelector(":scope > .fx-t") && r.cells.length > 1 && ![...r.cells].some(c => c.colSpan > 1)));
    if (force || stale || t.__fitW !== w) fitTable(t);
  }
}
CS.fit = fitAll;
// sortable headers (Teams, Specs, Rankings: a <th data-k> with a click handler) work from the keyboard and say how the
// column is sorted (aria-sort from the page's ▲ / ▼ mark); Enter / Space sorts and keeps focus on that header
function a11ySort() {
  for (const th of $app.querySelectorAll("th[data-k]")) {
    if (!th.onclick || th.dataset.sorta) continue;
    th.dataset.sorta = "1";
    if (!th.hasAttribute("tabindex")) th.tabIndex = 0;
    if (!th.hasAttribute("aria-sort")) { const tx = th.textContent; th.setAttribute("aria-sort", /[▲▴]/.test(tx) ? "ascending" : /[▼▾]/.test(tx) ? "descending" : "none"); }
    th.addEventListener("keydown", e => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      const k = th.dataset.k, ti = [...$app.querySelectorAll("table")].indexOf(th.closest("table"));
      th.click();
      requestAnimationFrame(() => { const t = $app.querySelectorAll("table")[ti], n = t && [...t.querySelectorAll("th[data-k]")].find(x => x.dataset.k === k); if (n) n.focus(); });
    });
  }
}
(function wireFit() {
  let q = 0;
  const later = force => { cancelAnimationFrame(q); q = requestAnimationFrame(() => fitAll(force)); };
  new MutationObserver(() => { fitAll(); a11ySort(); }).observe($app, { childList: true, subtree: true });
  addEventListener("resize", () => later(true));
  document.addEventListener("toggle", () => later(), true);
  document.addEventListener("click", e => { const b = e.target.closest && e.target.closest(".fx-x"); if (b) { e.stopPropagation(); fitDetail(b); } }, true);
})();

// ------------------------------------------------------------------ field canvas
function fieldCanvas(el, opts = {}) {
  const c = document.createElement("canvas"); c.className = "field";
  el.appendChild(c);
  const ctx = c.getContext("2d");
  function size() {
    const w = c.clientWidth || el.clientWidth || 800, dpr = window.devicePixelRatio || 1;
    c.width = Math.round(w * dpr); c.height = Math.round(w * WID / LEN * dpr);
    c.style.height = (w * WID / LEN) + "px";
  }
  size();
  const P = (x, y) => [(LEN - x) / LEN * c.width, y / WID * c.height];   // broadcast view: red left
  const S = m => m / LEN * c.width;
  function bg(alpha = 1) {
    ctx.globalAlpha = alpha;
    if (FIELD.complete && FIELD.naturalWidth) ctx.drawImage(FIELD, 0, 0, c.width, c.height);
    else { ctx.fillStyle = "#3a3f46"; ctx.fillRect(0, 0, c.width, c.height); }
    ctx.globalAlpha = 1;
  }
  return { c, ctx, P, S, bg, size };
}

// ------------------------------------------------------------------ pages
async function home() {
  crumbs([["Competitions"]]); $updated.textContent = "";
  const l = await loadComps(true);
  const sv = lsGet2(localStorage, "cs:lastev"), pick = l.find(c => c.key === sv) || defaultComp(l);
  if (pick) { location.replace("#/" + pick.key); return; }
  const admin = CS.platform && CS.user && CS.can("admin");
  $app.innerHTML = `<div class="empty"><b>No competitions yet</b>${admin ? "Add the competition you want to scout: Cyber-Scout tracks its matches as they're played."
    : "A competition appears here once an admin adds it."}${admin ? `<div class="acts"><button type="button" class="primary" id="addcomp">Add competition…</button></div>` : ""}</div>`;
  const b = document.getElementById("addcomp"); if (b) b.onclick = () => openComps(null, true);
}

function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { } }

// ------------------------------------------------------------------ match page
// One match page: the viewer in player.js (video / field / overlay, one View menu) with the Teams panel and Robots summary.
// #/<ev>/a/<key> is the same page (kept for old links and the defense library's ?t=<video s>).
const matchPage = (ev, key) => analyzePage(ev, key);

// ------------------------------------------------------------------ shell: one navigation that never moves
// Sidebar (desktop) / bottom tab bar + "More" sheet (phone) built from CS.nav items (NAV_ITEMS at the top of this file). Every
// section is always listed in the same place; the current one is marked (aria-current).
const NAV_GROUPS = [["day", "Match day"], ["picks", "Picks"], ["manage", "Manage"]];
const ICON = {
  dash: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 3.5h6v3H9zM8.5 11.5h7M8.5 15.5h5"/>',
  schedule: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  rankings: '<path d="M5 20v-8M12 20V5M19 20v-5"/>',
  selection: '<circle cx="12" cy="7.5" r="2.6"/><circle cx="5.5" cy="10" r="2.1"/><circle cx="18.5" cy="10" r="2.1"/><path d="M7.5 19.5c.6-3.3 2.3-5 4.5-5s3.9 1.7 4.5 5M2.5 18.5c.4-2.2 1.5-3.4 3-3.6M21.5 18.5c-.4-2.2-1.5-3.4-3-3.6"/>',
  picklist: '<path d="M11 6.5h9M11 12h9M11 17.5h9"/><path d="M5.5 4l1.1 2.2 2.4.35-1.75 1.7.4 2.4-2.15-1.13-2.15 1.13.4-2.4L2 6.55l2.4-.35z"/>',
  teams: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19.5c.7-3.5 2.8-5.5 5.5-5.5s4.8 2 5.5 5.5M15.5 5.8a3 3 0 0 1 0 5.4M17.5 14c1.6.6 2.6 2.4 3 5.2"/>',
  compare: '<rect x="3.5" y="4.5" width="7" height="15" rx="1.5"/><rect x="13.5" y="4.5" width="7" height="15" rx="1.5"/>',
  matches: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.2v5.6l4.6-2.8z"/>',
  play: '<path d="M7.5 4.8v14.4a.8.8 0 0 0 1.2.7l11.3-7.2a.8.8 0 0 0 0-1.4L8.7 4.1a.8.8 0 0 0-1.2.7z"/>',
  specs: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4M9.5 12h6M9.5 15.5h6"/>',
  defense: '<path d="M12 3.5l7 2.5v5.5c0 4.3-2.9 7.7-7 9-4.1-1.3-7-4.7-7-9V6z"/>',
  video: '<rect x="3" y="6.5" width="13" height="11" rx="2"/><path d="M16 10.5l5-3v9l-5-3z"/>',
  admin: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  activity: '<path d="M4.2 13.5A8 8 0 1 0 6.3 6.3"/><path d="M3.8 4.5v4.2H8"/><path d="M12 8v4.4l3 1.8"/>',
  account: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-4 3.5-6 7-6s6.2 2 7 6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/><circle cx="12" cy="12" r="6.6"/>',
  more: '<circle cx="6" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18" cy="12" r="1.3" fill="currentColor"/>',
  // inline UI glyphs (same 24-grid, 1.8 stroke): used instead of unicode stars/arrows/crosses
  star: '<path d="M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z"/>',
  grip: '<circle cx="9" cy="6.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="6.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="17.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="17.5" r="1.4" fill="currentColor" stroke="none"/>',
  starOn: '<path d="M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z" fill="currentColor"/>',
  external: '<path d="M14 4.5h5.5V10M19.5 4.5l-8 8M17 14v4.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1H10"/>',
  chevL: '<path d="M14.5 6l-6 6 6 6"/>',
  chevR: '<path d="M9.5 6l6 6-6 6"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  up: '<path d="M12 19V5.5M6.5 11L12 5.5l5.5 5.5"/>',
  warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.2v.1"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  ban: '<circle cx="12" cy="12" r="8"/><path d="M6.5 6.5l11 11"/>',
  updown: '<path d="M8 9.5l4-4 4 4M8 14.5l4 4 4-4"/>',
  down: '<path d="M6.5 9.5l5.5 5.5 5.5-5.5"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M10.9 12.1L19 4M15.5 7.5l2.5 2.5M17.5 5.5l2 2"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
  power: '<path d="M12 3.5v8"/><path d="M7.2 6.6a7 7 0 1 0 9.6 0"/>',
  notes: '<path d="M5 4.5h14v10.2l-4.3 4.8H5z"/><path d="M19 14.7h-4.3v4.8M8.5 9h7M8.5 12.5h4.5"/>',
  machines: '<rect x="3.5" y="4.5" width="17" height="6.5" rx="1.5"/><rect x="3.5" y="13" width="17" height="6.5" rx="1.5"/><path d="M7 7.75v.1M7 16.25v.1M11 7.75h6M11 16.25h6"/>',
  odds: '<path d="M18 6L6 18"/><circle cx="7.5" cy="7.5" r="2.6"/><circle cx="16.5" cy="16.5" r="2.6"/>',
  robot: '<rect x="4.5" y="8" width="15" height="10.5" rx="2.5"/><path d="M12 8V4.5M9.2 12v.8M14.8 12v.8M9.5 15.7h5M2.3 11.5v3.5M21.7 11.5v3.5"/>',
  device: '<rect x="4" y="5" width="16" height="11" rx="1.8"/><path d="M2.5 19.5h19"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>',
  share: '<path d="M12 14.5V4M8 7.5L12 3.5l4 4"/><path d="M7 11H5v9h14v-9h-2"/>',
  print: '<path d="M7 8.5V4h10v4.5M7 16.5H4.5V10A1.5 1.5 0 0 1 6 8.5h12a1.5 1.5 0 0 1 1.5 1.5v6.5H17"/><path d="M7 14h10v6H7z"/>',
  book: '<path d="M5 4.5h10.5a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3z"/><path d="M5 16.5a3 3 0 0 1 3-3h10.5"/>',
};
CS.icon = (k, cls) => `<svg${cls ? ` class="${cls}"` : ""} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k] || ICON.more}</svg>`;
const withTs = (base, ts) => base + (ts ? "/" + ts : "");
CS.nav({ key: "dash", href: (ev, ts) => withTs(`#/${ev}/dash`, ts), replay: true });
CS.nav({ key: "teams", href: ev => `#/${ev}/teams` });
CS.nav({ key: "notes", href: ev => `#/${ev}/notes`, show: () => !!CS.routes.notes });                 // notes.js
CS.nav({ key: "words", href: () => "#/words" });
CS.nav({ key: "machines", href: () => "#/machines", show: () => !!CS.globalRoutes.machines });         // machines.js
// their scripts load when opened (CS.need); the scripts register the same keys again, with the badge
CS.nav({ key: "admin", href: () => "#/admin", roles: ["admin"] });
CS.nav({ key: "activity", href: () => "#/activity", roles: ["admin"] });
CS.nav({ key: "fixes", href: ev => `#/${ev}/fixes`, minRole: "scout" });
CS.nav({ key: "sources", href: ev => `#/${ev}/sources`, roles: ["admin"] });
if (LAZY.admin) lazyRoute(CS.globalRoutes, "admin", "admin");
if (LAZY.activity) { lazyRoute(CS.globalRoutes, "activity", "activity"); lazyRoute(CS.globalRoutes, "fixes", "fixes"); lazyRoute(CS.routes, "fixes", "fixes"); }
if (LAZY.sources) {
  lazyRoute(CS.routes, "sources", "sources");
  // the Dashboard's livestream line comes from sources.js: fetched for it only while the competition is on (or for an admin),
  // and after the page itself is up
  const stub = CS.liveRecorder = { line: () => "", load: async ev => {
    const c = CS.compInfo(ev); if (!(CS.platform && CS.user && CS.can("admin")) && !(c && compStatus(c) === "live")) return null;
    await pageUp; await CS.need("sources"); return CS.liveRecorder === stub ? null : CS.liveRecorder.load(ev);
  } };
}

const lsGet2 = (s, k) => { try { return s.getItem(k); } catch (e) { return null; } };
const lsSet2 = (s, k, v) => { try { v == null ? s.removeItem(k) : s.setItem(k, v); } catch (e) { } };
CS.asofGet = ev => lsGet2(sessionStorage, "cs:asof:" + ev) || null;
CS.asofSet = (ev, ts) => lsSet2(sessionStorage, "cs:asof:" + ev, ts || null);
// ------------------------------------------------------------------ competitions: the switcher
// Every followed event is a separate competition: its own teams, matches, scoring, picklists, notes, robot corrections and
// video setup (all under #/<ev>/... and app/v1/events/<ev>/...). Accounts, roles, team number and theme are shared.
// List: app/v1/events when signed in (dates, place, progress, needs_setup), else the site's api/events.json.
// The last one picked is remembered per device (localStorage cs:lastev); with none: live now > next upcoming > most recent.
const EVK = /^\d{4}[a-z][a-z0-9]{1,15}$/;      // (an event's code starts with a letter and has at least two characters: 9990b is a team)
let comps = null, compsAt = 0, compsFor = null, compsP = null;
const pad2 = n => String(n).padStart(2, "0");
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
function compStatus(c) {
  const s = c && c.start_date, e = (c && c.end_date) || s, t = todayIso();
  return !s ? "unknown" : t < s ? "upcoming" : t > e ? "done" : "live";
}
const ST_ORDER = { live: 0, upcoming: 1, done: 2, unknown: 3 };
/** live (earliest start first), upcoming (soonest first), done (most recent first), dates unknown */
function sortComps(l) {
  return l.slice().sort((a, b) => {
    const sa = compStatus(a), sb = compStatus(b);
    if (sa !== sb) return ST_ORDER[sa] - ST_ORDER[sb];
    if (sa === "done") return (b.end_date || b.start_date || "").localeCompare(a.end_date || a.start_date || "");
    return (a.start_date || "").localeCompare(b.start_date || "") || a.key.localeCompare(b.key);
  });
}
const defaultComp = l => sortComps(l)[0] || null;
function loadComps(force) {
  const who = CS.platform ? (CS.user ? CS.user.id : 0) : -1;
  if (!force && comps && compsFor === who && Date.now() - compsAt < 60000) return Promise.resolve(comps);
  if (compsP) return compsP;
  const norm = e => ({ key: e.key, name: e.name || e.key, short_name: e.short_name || null, start_date: e.start_date || e.start || null,
    end_date: e.end_date || e.end || null, city: e.city || null, state_prov: e.state_prov || null, n_done: e.n_done ?? null, n_total: e.n_total ?? null,
    needs_setup: e.needs_setup != null ? !!e.needs_setup : e.calibrated === false, updated: e.updated || null, ready: e.ready ?? null, ready_line: e.ready_line || null });
  const src = CS.platform && CS.user ? CS.app("GET", "events") : api("events.json");
  compsP = src.then(l => { comps = (Array.isArray(l) ? l : []).filter(e => e && EVK.test(e.key || "")).map(norm); compsAt = Date.now(); compsFor = who; return comps; },
    () => (comps = comps || []))
    .finally(() => { compsP = null; });
  return compsP;
}
CS.comps = loadComps;
CS.compInfo = ev => (comps || []).find(c => c.key === ev) || null;
const compName = ev => (CS.compInfo(ev) || {}).name || ev;
const compShort = ev => { const c = CS.compInfo(ev); return c ? c.short_name || c.name : ev; };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function compDates(c) {
  if (!c || !c.start_date) return "";
  const [y0, m0, d0] = c.start_date.split("-").map(Number), [y1, m1, d1] = (c.end_date || c.start_date).split("-").map(Number);
  const yr = y1 !== new Date().getFullYear() ? `, ${y1}` : "";
  if (c.end_date === c.start_date || !c.end_date) return `${MON[m0 - 1]} ${d0}${yr}`;
  return m0 === m1 && y0 === y1 ? `${MON[m0 - 1]} ${d0}–${d1}${yr}` : `${MON[m0 - 1]} ${d0} – ${MON[m1 - 1]} ${d1}${yr}`;
}
/** "Elk Grove, CA" (TBA's city sometimes ends with a comma: "Elk Grove,") */
const placeOf = c => [c && c.city, c && c.state_prov].map(x => String(x || "").replace(/[\s,]+$/, "")).filter(Boolean).join(", ");
function compStatusText(c) {
  const st = compStatus(c);
  if (st === "live") return "Live now";
  if (st === "done") return "Done";
  if (st === "upcoming") { const days = Math.round((new Date(c.start_date + "T00:00:00") - new Date(todayIso() + "T00:00:00")) / 864e5);
    return days <= 1 ? "Starts tomorrow" : days <= 14 ? `In ${days} days` : "Upcoming"; }
  return "Dates unknown";
}
/** what this competition still needs before its matches are tracked ("" when nothing, when it is over, or not known) */
const compLeft = c => !c || c.other || !["live", "upcoming"].includes(compStatus(c)) ? "" : c.ready == null ? (c.needs_setup ? "Needs video setup" : "") : c.ready ? "" : c.ready_line || "Not ready yet";
const compProgress = c => c && c.n_total ? `${c.n_done ?? 0} of ${c.n_total} tracked` : c && compStatus(c) === "upcoming" ? "no schedule yet" : "not built yet";
/** where switching to ev2 lands: the same page type (Teams -> Teams, Picklist -> Picklist); a team page falls back to the
 * competition's team list, a match page to its dashboard; pages outside a competition -> its dashboard */
function compHref(ev2) {
  const p = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean), s = p[1];
  if (!p.length || CS.globalRoutes[p[0]] || !EVK.test(p[0]) || !s || ["dash", "m", "a", "match", "brief"].includes(s)) return `#/${ev2}`;
  const k = activeKey(p), it = CS.navItems.find(i => !i.global && i.key === (k === "odds" && CS.hasOdds && !CS.hasOdds(ev2) ? "picklist" : k));
  return it ? it.href(ev2, null) : `#/${ev2}`;
}
/** which nav key a hash belongs to: a team page -> Teams, a match, its replay or its brief -> Schedule, Selection's pages by name */
function activeKey(p) {
  if (!p.length) return null;
  if (CS.globalRoutes[p[0]]) return p[0];
  const s = p[1];
  if (!s || s === "dash" || (s === "brief" && (!p[2] || TS_OK.test(p[2])))) return "dash";
  if (s === "t" || s === "specs") return "teams";
  if (["m", "a", "matches", "match", "brief"].includes(s)) return "schedule";
  if (s === "selection") return SEL_TABS.has(p[2]) ? p[2] : /^\d{9,}$/.test(p[2] || "") ? "odds" : "picklist";
  return s;
}
// #/<ev>/selection/<page>: picklist[/<ts>], compare[/<teams>], odds[/<ts>], defense[/<team|defenders>]
const SEL_TABS = new Set(["odds", "picklist", "compare", "defense"]);
/** the replay time in a Picklist or Odds url, else null */
const selTs = p => /^\d{9,}$/.test(p[2] || "") ? p[2] : (p[2] === "odds" || p[2] === "picklist") && /^\d{9,}$/.test(p[3] || "") ? p[3] : null;
// ---- short and old addresses. People type and send "2910", "q43", "t/2910", "match/q43": each becomes the page's full address
// (with the competition they were last in, when the address names none).
/** "2910" or "frc2910" -> "frc2910", "9990b" (a team's second robot) -> "frc9990B", else null */
const teamKeyOf = x => { const m = /^(?:frc)?(\d{1,5})([a-z]?)$/i.exec(x || ""); return m && +m[1] ? "frc" + +m[1] + m[2].toUpperCase() : null; };
/** "q43", "Qual 43", "43", "sf3", "f2", a full key -> <ev>_qm43, <ev>_sf3m1, <ev>_f1m2, else null */
function matchKeyOf(ev, x) {
  x = String(x || "").toLowerCase().replace(/[\s.]+/g, "").replace(/(\d)-(\d)/g, "$1m$2").replace(/-/g, ""); if (x.startsWith(ev + "_")) x = x.slice(ev.length + 1);
  let m = /^(?:q|qm|qual|quals|qualification|match)?(\d{1,3})$/.exec(x); if (m && +m[1]) return `${ev}_qm${+m[1]}`;
  m = /^(sf|semi|semifinal|qf)(\d{1,2})(?:m(\d))?$/.exec(x); if (m) return `${ev}_${m[1] === "qf" ? "qf" : "sf"}${+m[2]}m${m[3] || 1}`;
  m = /^(?:f|final|finals)(?:1m)?(\d)$/.exec(x); return m ? `${ev}_f1m${m[1]}` : null;
}
CS.teamKeyOf = teamKeyOf; CS.matchKeyOf = matchKeyOf;
/** the competition a page without one means: the last one opened, else the one that is on (null: none known yet) */
const curEv = () => { const l = lsGet2(localStorage, "cs:lastev"), known = comps && comps.length ? comps : null;
  return EVK.test(l || "") && (!known || known.some(c => c.key === l)) ? l : known ? defaultComp(known).key : null; };
CS.curEv = () => { const h = location.hash.replace(/^#\/?/, "").split("/")[0]; return EVK.test(h) && !CS.globalRoutes[h] ? h : curEv(); };
const EV_PAGES = new Set(["dash", "m", "a", "t", "team", "matches", "specs", "picklist", "compare", "defense", "odds"]);
/** an address without a competition that one can be put in front of */
const needsEv = p => p.length > 0 && !CS.globalRoutes[p[0]] && !(NAV_ITEMS[p[0]] || {}).global
  && (!!teamKeyOf(p[0]) || !!matchKeyOf("x", p[0]) || EV_PAGES.has(p[0]) || !!CS.routes[p[0]] || !!NAV_ITEMS[p[0]]);
/** the address a short or old one stands for, else null (null for every full address, so a redirect never repeats) */
function oldLink(p) {
  if (!p.length || CS.globalRoutes[p[0]]) return null;
  if (needsEv(p)) { const ev = curEv(); return ev ? `#/${ev}/${p.join("/")}` : null; }
  if (EVK.test(p[0].toLowerCase()) && p[0] !== p[0].toLowerCase()) return "#/" + [p[0].toLowerCase(), ...p.slice(1)].join("/");
  if (p.length < 2 || !EVK.test(p[0])) return null;
  const [ev, s, a, b] = p, rest = p.slice(3).map(x => "/" + x).join("");
  const [key, query] = (a || "").split(/\?(.*)/s), q = query ? "?" + query : "", team = teamKeyOf(key), match = matchKeyOf(ev, key);
  if (p.length === 2 && !CS.routes[s]) { if (teamKeyOf(s)) return `#/${ev}/t/${teamKeyOf(s)}`; if (matchKeyOf(ev, s)) return `#/${ev}/match/${matchKeyOf(ev, s)}`; }
  if (s === "team") return a ? `#/${ev}/t/${team || a}${rest}` : `#/${ev}/teams`;
  if (s === "t" && !a) return `#/${ev}/teams`;
  if ((s === "match" || s === "m" || s === "a") && !a) return `#/${ev}/schedule`;
  if (s === "matches") return `#/${ev}/schedule`;
  if (s === "specs") return `#/${ev}/teams${a ? "/" + (team || a) : ""}`;
  if (s === "odds") return `#/${ev}/selection/odds${a ? "/" + a : ""}`;
  if (s === "defense" || s === "compare" || s === "picklist") return `#/${ev}/selection/${s}${a ? "/" + (s === "defense" && team || a) : ""}`;
  if ((s === "t" || s === "teams") && team && team !== a) return `#/${ev}/${s}/${team}${rest}`;
  if (["match", "m", "a", "schedule", "brief"].includes(s) && match && match !== key) return `#/${ev}/${s}/${match}${q}${rest}`;
  if (s === "selection") {
    if (!a) return `#/${ev}/selection/picklist`;
    if (TS_OK.test(a)) return `#/${ev}/selection/odds/${a}`;
    if (a === "defense" && b && teamKeyOf(b) && teamKeyOf(b) !== b) return `#/${ev}/selection/defense/${teamKeyOf(b)}`;
    if (a === "compare" && b) { const l = b.split(",").map(x => num(teamKeyOf(x)) || x).join(","); if (l !== b) return `#/${ev}/selection/compare/${l}`; }
  }
  return null;
}
/** the as-of time in the current URL for pages that can replay, else undefined (page can't replay) */
function urlTs(p) {
  const k = activeKey(p);
  if (k === "dash" && p[1] !== "brief") return p[2] && p[2] !== "live" ? p[2] : null;
  return k === "picklist" || k === "odds" ? selTs(p) : undefined;
}
let shellEv = null, shellKey = null, shellPath = "";
CS.markActive = k => {
  if (k === "matches") k = "schedule"; else if (k === "selection") k = activeKey(location.hash.replace(/^#\/?/, "").split("/").filter(Boolean));
  shellKey = k; markNav();
};
/** the open page in every list of pages; the More tab and the top bar's Manage button stand for the pages behind them */
function markNav() {
  document.querySelectorAll("[data-navkey]").forEach(a => { if (a.dataset.navkey === shellKey) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  const on = (b, x) => { if (!b) return; if (x) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); };
  const tb = document.getElementById("tabbar"), mg = document.getElementById("sbmanage");
  on(document.getElementById("moretab"), !!shellKey && !!tb && !tb.querySelector('a[aria-current="page"]'));
  on(document.querySelector(".sb-mbtn"), !!mg && !!mg.querySelector('[aria-current="page"]'));
}

// ---- shell styles that belong to app.js (the global notice, honesty-label tips, nav badges)
(function shellCss() {
  const st = document.createElement("style");
  st.textContent = `
  #gnotice { max-width: calc(1320px - 2 * var(--gut)); margin: var(--sp-3) var(--gut) 0; }
  #gnotice[hidden] { display: none; }
  #gnotice .gn { display: flex; align-items: center; gap: var(--sp-2) var(--sp-3); flex-wrap: wrap; padding: var(--sp-2) var(--sp-2) var(--sp-2) var(--sp-4);
    border: 1px solid var(--caution-line); background: var(--caution-tint); border-radius: var(--r-m); font-size: var(--fs-foot); color: var(--ink-2); line-height: 1.45; }
  #gnotice .gn > svg { width: 18px; height: 18px; flex: none; color: var(--caution); }
  #gnotice .gn > div { flex: 1; min-width: 220px; } #gnotice b { color: var(--ink); font-weight: 600; }
  #gnotice .gn + .gn { margin-top: var(--sp-2); }
  #gnotice .gn-why { margin-top: 4px; } #gnotice .gn-raw { margin-top: 4px; } #gnotice .gn-raw summary { cursor: pointer; width: fit-content; }
  #gnotice .code { white-space: normal; overflow-wrap: anywhere; }
  #gnotice .gn-x svg { display: none; }
  /* phones: two lines with a small close button, so a notice doesn't push the page away; tap it for all of it */
  @media (max-width: 760px) { #gnotice .gn { align-items: flex-start; flex-wrap: nowrap; padding: 10px 2px 10px 12px; } #gnotice .gn > div { flex: 1; min-width: 0; }
    #gnotice .gn:not(.open):not(.lk) > div { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
    #gnotice .gn-x { border: 0; margin: -10px 0; min-width: 44px; padding: 0; display: grid; place-items: center; } #gnotice .gn-x span { display: none; } #gnotice .gn-x svg { display: block; width: 18px; height: 18px; } }
  @media (min-width: 761px) { #gnotice .gn.lk { display: none; } #gnotice:not(:has(.gn:not(.lk))) { display: none; } }
  #app:focus { outline: none; }
  #gnotice .gn-x { min-height: 32px; padding: 4px 10px; font-size: var(--fs-foot); background: transparent; border-color: var(--caution-line); }
  .cs-cmd { display: inline-flex; align-items: center; gap: 2px; max-width: 100%; vertical-align: middle; } .cs-cmd .code { white-space: normal; overflow-wrap: anywhere; user-select: all; }
  .cs-cmd button { position: relative; flex: none; min-height: 28px; min-width: 28px; padding: 0 5px; border: 0; background: none; color: var(--ink-2); font-size: var(--fs-cap); font-weight: 600; } .cs-cmd button:hover { color: var(--ink); } .cs-cmd svg { display: block; width: 16px; height: 16px; }
  .cs-cmd button::after { content: ""; position: absolute; inset: -8px -6px; }
  [data-tip] { cursor: help; }
  [data-tip][role=button]:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  a.team.us { font-weight: 700; text-decoration: underline; text-underline-offset: 3px; }
  .nav-badge { margin-left: auto; min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px; background: var(--accent-fill); color: var(--on-accent);
    font-size: 11.5px; font-weight: 700; line-height: 20px; text-align: center; font-variant-numeric: tabular-nums; flex: none; }
  @media (pointer: coarse) { #gnotice .gn-x { min-height: 44px; } }`;
  document.head.appendChild(st);
})();

// ---- processing state (server: GET app/v1/session -> processing, from the worker's live/worker.py status_beat)
// CS.processing = {paused: bool|null, paused_by: "app"|"env"|null, worker_seen: unix|null, reason, why, worker_down} |
// undefined before the first session answer. worker_down (server/workerstatus.py): null while the worker checks in, else
// {never, since, quiet_s, docker?}; docker (admins, host updater installed) = its container {state, error, problem: {why, fix}}.
// worker: {state: starting|running|paused|stopped|never, line}: the same as a sentence (CS.workerLine() in ready.js).
// setup.js sets it from every session check (and a 60 s poll); pages read it (guard for undefined) and listen to the
// window event "cs:processing" (fired when paused / the reason / the worker's state changes). The notice above #app says it once.
// An older api (no worker_down): quiet for an hour, as before.
const workerDown = p => !p ? null : p.worker_down !== undefined ? p.worker_down
  : p.worker_seen && p.paused !== true && Date.now() / 1000 - p.worker_seen > 3600 ? { never: false, since: p.worker_seen } : null;
CS.workerDown = workerDown;
const sinceTxt = ts => { const s = Date.now() / 1000 - ts; return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : CS.fmtWhen(ts); };
const downSig = x => { const d = workerDown(x); return d ? (d.never ? "never" : "down") + (d.docker ? ":" + d.docker.state : "") : ""; };
/** "last reported 12 min ago" / "hasn't reported since the server started 15 min ago" */
const downWhen = d => d.never ? `hasn't reported since the server started ${esc(sinceTxt(Date.now() / 1000 - (d.quiet_s || 0)))}`
  : `last reported ${esc(sinceTxt(d.since))}`;
/** a command to type on the server, with a button that copies it. The short name `cyber-scout` only exists where the installer
 *  could make it: a server that was only ever updated from the web says in GET admin/update what to type instead (`command`) */
let cmdIs = "", cmdAsked = false;
const cmdText = x => cmdIs ? x.replace(/^cyber-scout(?= |$)/, () => cmdIs) : x;
const cmdIn = x => `<span class="code">${esc(cmdText(x))}</span><button type="button" data-cmd="${esc(x)}" aria-label="Copy ${esc(cmdText(x))}" title="Copy">${CS.icon("copy")}</button>`;
const CMD = CS.cmd = x => { askCmd(); return `<span class="cs-cmd">${cmdIn(x)}</span>`; };
document.addEventListener("click", e => { const b = e.target.closest && e.target.closest("[data-cmd]"); if (b) CS.copy(cmdText(b.dataset.cmd), b); });
/** the first command an admin sees: ask how it is called here, and put it right where it already stands */
function askCmd() {
  if (cmdAsked || !(CS.platform && CS.user && CS.can("admin"))) return;
  cmdAsked = true;
  setTimeout(() => { if (!cmdIs) CS.app("GET", "admin/update").then(st => CS.setCommand(st && st.command), () => { cmdAsked = false; }); }, 1500);
}
CS.setCommand = c => {
  if (typeof c !== "string" || !c || c === cmdIs) return;
  cmdIs = c;
  document.querySelectorAll(".cs-cmd").forEach(el => { const b = el.querySelector("[data-cmd]"); if (b) el.innerHTML = cmdIn(b.dataset.cmd); });
  document.querySelectorAll("[data-nocmd]").forEach(el => el.remove());
};
/** the way out while nobody knows whether the short name is there, in a paragraph (or span) of the page's own class */
CS.noCmd = (tag, cls) => cmdIs ? "" : `<${tag} class="${cls}" data-nocmd><b>No such command?</b> In the Cyber-Scout folder on the server, type <span class="code">bash app/deploy/cyber-scout</span> instead of <span class="code">cyber-scout</span>. Running the installer once more adds the short name.</${tag}>`;
/** what to check when the worker isn't running and the updater can't tell us why (no updater, or it runs normally) */
const downFix = () => `On the server, in a terminal: ${CMD("cyber-scout doctor")} checks everything and says how to fix it.`;
const downHow = () => `<span class="hl"><b>On the server, in a terminal:</b></span>
  <span class="hl">${CMD("cyber-scout doctor")} checks everything and says how to fix what is wrong.</span>
  <span class="hl">${CMD("cyber-scout logs worker")} shows why it stopped.</span>
  <span class="hl">${CMD("cyber-scout restart worker")} starts it again.</span>
  <span class="hl"><b>Common cause:</b> Docker can't use the graphics card any more, often after an update and a reboot. Running the installer again tests every card and picks the ones that work.</span>
  ${CS.noCmd("span", "hl")}`;
CS.setProcessing = p => {
  const v = p && typeof p === "object" ? { paused: p.paused ?? null, paused_by: p.paused_by ?? null, worker_seen: p.worker_seen ?? null, reason: p.reason ?? null, why: p.why ?? null, worker_down: p.worker_down, worker: p.worker ?? null } : null;
  const sig = x => x ? [x.paused, x.reason, downSig(x), x.worker && x.worker.state].join("|") : "";
  const ch = sig(v) !== sig(CS.processing);
  CS.processing = v;
  renderNotice();
  if (ch) dispatchEvent(new CustomEvent("cs:processing", { detail: v }));
};
const PAUSE_HOW = "To turn it back on: open <a href=\"#/machines\">Machines</a> and press <b>Resume processing</b>. It starts within half a minute, nothing has to be restarted. Video setup works while it's paused.";
let stallSaid = false;                                                  // the page itself says why nothing is built (compNotBuilt)
function renderNotice() {
  let el = document.getElementById("gnotice");
  if (!el) { el = document.createElement("div"); el.id = "gnotice"; el.setAttribute("role", "status"); el.hidden = true; $app.before(el); }
  const pr = CS.processing, p0 = location.hash.replace(/^#\/?/, "").split("/")[0], admin = CS.platform && CS.user && CS.can("admin");
  let html = "", sig = "";
  // (a competition that is over gets nothing new: only the people who can fix it hear that the server stands still)
  const over = !admin && compStatus(CS.compInfo(shellEv)) === "done";
  if (CS.platform && CS.user && pr && !over && !stallSaid && !["login", "setup", "connect"].includes(p0)) {
    const seen = pr.worker_seen ? `<span class="hl">The server's tracker last reported ${esc(sinceTxt(pr.worker_seen))}.</span>` : "";
    const down = workerDown(pr);
    if (down) { sig = downSig(pr); html = downNotice(down, admin); }
    else if (pr.paused) { sig = "paused";
      html = `<b>Processing is paused on the server.</b> Nothing new is built or tracked until an admin turns it back on. ${CS.help(`<span class="hl">Schedules, results, rankings, predictions and tracked matches stay as of the last build until processing is turned back on.</span>${seen}${admin ? `<span class="hl">${PAUSE_HOW}</span>` : ""}`, "About paused processing")}`; }
    else if (pr.reason === "no_key" && admin) { sig = "no_key";
      html = `<b>Nothing is processed yet: the server has no TBA key.</b> <a href="#/admin/settings">Set it in Admin → Settings</a>.`; }
  }
  const hide = sig && sessionStorageGet("cs:gnotice") === sig;
  // lockdown: the toolbar chip says it on wider screens (setup.js renderUserBox); phones hide the user box, so it's here
  const lock = CS.platform && CS.user && CS.session && CS.session.lockdown && !["login", "setup", "connect"].includes(p0)
    ? `<div class="gn lk">${CS.icon("ban")}<div><b>Read-only (lockdown).</b> Only admins can change anything.${admin ? ' <a href="#/activity">End it</a>' : ""}</div></div>` : "";
  const proc = html && !hide ? `<div class="gn">${CS.icon("warn")}<div>${html}</div><button type="button" class="gn-x" aria-label="Hide this notice until the next visit"><span>Hide</span>${CS.icon("close")}</button></div>` : "";
  el.hidden = !proc && !lock;
  el.innerHTML = lock + proc;
  const x = el.querySelector(".gn-x"); if (x) x.onclick = () => { sessionStorageSet("cs:gnotice", sig); renderNotice(); };
  if (x) x.parentNode.onclick = e => { if (!e.target.closest("a, button")) x.parentNode.classList.toggle("open"); };
  document.querySelectorAll(".hlp").forEach(w => w.refill && w.refill());                   // the data chip says it too
}
/** the "worker isn't running" notice: what it means, and for admins Docker's reason + the fix (or what to check) */
function downNotice(d, admin) {
  if (!admin) return `<b>The server isn't taking in new data right now:</b> its tracker ${d.never ? "hasn't started" : `stopped ${esc(sinceTxt(d.since))}`}, so schedules, results and video stay as they are. Ask an admin to check the server.`;
  const dk = d.docker, pb = dk && dk.problem;
  const lead = `<b>This server's tracker isn't running</b> (it ${downWhen(d)}). No new results, video or tracking until it does. <a href="#/machines/log/worker">See its log</a>.`;
  if (pb) return `${lead}<div class="gn-why"><b>Why:</b> ${esc(pb.why)}</div><div class="gn-why"><b>Fix:</b> ${esc(pb.fix)}</div>${dk.error || dk.log ? `<details class="gn-raw"><summary>What Docker said</summary><span class="code">${esc(dk.error || dk.log)}</span></details>` : ""}`;
  return `${lead}${dk && dk.state === "running" ? " Docker says its container is running, so it's stuck or can't write to the data folder." : ""} ${downFix()} ${CS.help(downHow(), "What to check")}`;
}

/** draw a part of the shell only when it changed: a redraw takes the keyboard's place away from whoever is on a button in it */
const paint = (el, html) => { if (el.csHtml !== html) { el.innerHTML = html; el.csHtml = html; } };

function renderTopNav(p) {
  const el = document.getElementById("topnav"); if (!el) return;
  const bare = CS.platform && !CS.user;
  document.body.classList.toggle("bare", !!bare);
  // only well-formed event keys from the URL or storage reach the nav hrefs (security audit: fragment XSS)
  const hev = p.length && !CS.globalRoutes[p[0]] && EVK.test(p[0]) ? p[0] : null, ev = hev || curEv();
  if (!bare) loadComps().then(l => {
    if (location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).join("/") !== p.join("/")) return;
    if (!ev && l.length) renderTopNav(p); else renderComp(shellEv);
  });
  if (hev) lsSet2(localStorage, "cs:lastev", hev);
  const key0 = shellPath; shellPath = p.join("/"); shellEv = ev; shellKey = activeKey(p);
  const ts = ev ? CS.asofGet(ev) : null;
  const items = CS.navItems.filter(i => i.key && (ev || i.global) && (!i.show || i.show(ev))).sort((a, b) => (a.order || 50) - (b.order || 50));
  const key = i => i.key;
  const badge = i => { const n = i.badge && ev && CS.platform && CS.user ? i.badge(ev) : 0; return n ? `<span class="nav-badge" aria-label="${n} waiting">${n}</span>` : ""; };
  const link = (i, cls) => { const k = key(i), b = badge(i); return `<a class="${cls}" data-navkey="${esc(k)}" href="${esc(i.href(ev, i.replay ? ts : null))}" title="${esc(i.label)}${b ? ` (${i.badge(ev)} waiting)` : ""}">${CS.icon(i.icon)}<span>${esc(i.label)}</span>${b}</a>`; };
  // Manage is folded behind one button in the Top bar layout (style.css .sb-mbtn), where every section can't fit side by side
  const group = (its, g, t, cls) => { const l = its.filter(i => (i.group || "manage") === g); if (!l.length) return "";
    const links = l.map(i => link(i, "sb-item")).join("");
    return `<div class="sb-group${cls || ""}" role="group" aria-label="${t}"><div class="sb-h">${t}</div>${g === "manage" && !cls
      ? `<button type="button" class="sb-item sb-mbtn" aria-expanded="false" aria-controls="sbmanage">${CS.icon("settings")}<span>${t}</span></button><div class="sb-mitems" id="sbmanage">${links}</div>` : links}</div>`; };
  const groups = NAV_GROUPS.map(([g, t]) => group(items, g, t)).join("");
  const acct = CS.platform && CS.user ? `<div class="sb-group" role="group" aria-label="Account"><div class="sb-h">Account</div><a class="sb-item" data-navkey="account" href="#/account">${CS.icon("account")}<span>${esc(CS.user.display_name || CS.user.username)}</span></a>
    <button type="button" class="sb-item ms-signout">${CS.icon("close")}<span>Sign out</span></button></div>` : "";
  paint(el, groups);
  renderComp(ev);
  wireManage(el);
  // phone: four tabs + More (the sheet lists what the tabs don't)
  const tb = document.getElementById("tabbar");
  if (tb) {
    const scout = !!CS.user && CS.user.role === "scout", isTab = i => i.key === "notes" ? scout : i.tab && !(scout && i.key === "picklist");
    const tabs = items.filter(isTab), rest = items.filter(i => !isTab(i));
    paint(tb, tabs.map(i => link(i, "")).join("") + `<button id="moretab" type="button" aria-haspopup="dialog">${CS.icon("more")}<span>More</span></button>`);
    const ms = document.getElementById("moresheet"), body = document.getElementById("msbody");
    body.innerHTML = (ev && !bare ? `<div class="sb-group" role="group" aria-label="Competition"><div class="sb-h">Competition</div><button type="button" class="sb-item ms-comp ms-wide" aria-haspopup="dialog">${CS.icon("updown")}<span>${esc(compName(ev))}</span></button></div>` : "")
      + NAV_GROUPS.map(([g, t]) => group(rest, g, t, " ms-g")).join("") + acct;
    const mc = body.querySelector(".ms-comp"); if (mc) mc.onclick = () => { ms.close(); openComps(document.getElementById("tbcomp")); };
    const so = body.querySelector(".ms-signout"); if (so) so.onclick = () => { ms.close(); if (CS.signOut) CS.signOut(); };
    document.getElementById("moretab").onclick = () => { try { ms.showModal(); } catch (e) { ms.setAttribute("open", ""); } };
    document.getElementById("msclose").onclick = () => ms.close();
    ms.onclick = e => { if (e.target === ms || e.target.closest("a")) ms.close(); };
    if (ms.open && key0 !== p.join("/")) ms.close();                      // Back with the sheet open: the page behind it changed
  }
  markNav();
  renderTimebar(p, ev);
  renderNotice();
}

/** draw the navigation again (a page's script arrived, or this competition turned out to have Odds) */
CS.redrawNav = () => renderTopNav(location.hash.replace(/^#\/?/, "").split("/").filter(Boolean));
/** the top bar's Manage button: a small list under it */
function wireManage(el) {
  const b = el.querySelector(".sb-mbtn"), l = el.querySelector(".sb-mitems"); if (!b) return;
  const set = on => { b.setAttribute("aria-expanded", String(on)); l.classList.toggle("open", on);
    if (on) { const r = b.getBoundingClientRect(); l.style.top = r.bottom + 4 + "px"; l.style.right = Math.max(8, document.documentElement.clientWidth - r.right) + "px"; } };
  b.onclick = e => { e.stopPropagation(); const on = b.getAttribute("aria-expanded") !== "true"; set(on); if (on) { const a = l.querySelector("a"); if (a) a.focus(); } };
  l.onclick = e => { if (e.target.closest("a")) set(false); };
  el.onkeydown = e => { if (e.key === "Escape" && b.getAttribute("aria-expanded") === "true") { set(false); b.focus(); } };
  CS.closeManage = () => { if (b.isConnected && b.getAttribute("aria-expanded") === "true") set(false); };
}
document.addEventListener("click", e => { if (CS.closeManage && !(e.target.closest && e.target.closest(".sb-mitems"))) CS.closeManage(); });
addEventListener("resize", () => { if (CS.closeManage) CS.closeManage(); });

// ---- the competition switcher: sidebar header (desktop), toolbar subtitle (phone / Command / top bar / hidden sidebar), More sheet
const compDot = c => `<i class="cmp-dot ${compStatus(c)}" aria-hidden="true"></i>`;
function compMeta(c) {
  if (!c) return "Switch competition";
  return `${compDot(c)}<span>${esc(compStatusText(c))}${c.n_total && c.n_done ? " · " + esc(compProgress(c)) : compLeft(c) ? " · not ready" : ""}</span>`;
}
function tbChip() {
  let b = document.getElementById("tbcomp"); if (b) return b;
  const sub = document.getElementById("tbsub"); if (!sub) return null;
  b = document.createElement("button"); b.type = "button"; b.id = "tbcomp"; b.hidden = true; b.setAttribute("aria-haspopup", "dialog"); b.setAttribute("aria-expanded", "false");
  b.onclick = () => openComps(b);
  sub.insertBefore(b, sub.firstChild);
  return b;
}
function renderComp(ev) {
  const bare = CS.platform && !CS.user, sbe = document.getElementById("sbevent"), chip = tbChip();
  const admin = CS.platform && CS.user && CS.can("admin"), c = ev ? CS.compInfo(ev) : null;
  if (sbe) {
    paint(sbe, bare ? "" : ev ? `<button type="button" class="cmp-trig" aria-haspopup="dialog" aria-expanded="false" title="Switch competition">
        <span class="cmp-tx"><span class="vh">Competition: </span><b>${esc(compName(ev))}</b><span class="cmp-meta">${compMeta(c)}</span></span>${CS.icon("updown")}</button>`
      : comps && !comps.length && admin ? `<button type="button" class="cmp-trig cmp-new" aria-haspopup="dialog">${CS.icon("plus")}<span class="cmp-tx"><b>Add competition</b></span></button>` : "");
    const t = sbe.querySelector(".cmp-trig"); if (t) t.onclick = () => openComps(t, !ev);
  }
  if (chip) {
    chip.innerHTML = ev ? `<span class="vh">Competition: </span><span class="cmp-n">${esc(compShort(ev))}</span>${CS.icon("down")}` : "";
    chip.title = ev ? `${compName(ev)}: switch competition` : "";
  }
  placeComp(); applyTitle();
}
/** the toolbar chip shows only where the sidebar's switcher can't be seen */
function placeComp() {
  const chip = document.getElementById("tbcomp"); if (!chip) return;
  const trig = document.querySelector("#sbevent .cmp-trig"), sb = document.getElementById("sidebar");
  const sbShows = !!trig && trig.getClientRects().length > 0 && !document.body.classList.contains("sb-off") && (!sb || getComputedStyle(sb).visibility !== "hidden");
  chip.hidden = !shellEv || sbShows || !!(CS.platform && !CS.user);
}
(function wireComp() {
  addEventListener("resize", placeComp);
  new MutationObserver(placeComp).observe(document.documentElement, { attributes: true, attributeFilter: ["data-layout", "data-style"] });
  const b = document.getElementById("sbtoggle"); if (b) b.addEventListener("click", () => setTimeout(placeComp));
})();

let compDlg = null, compTrig = null;
function compDialog() {
  if (compDlg) return compDlg;
  const d = compDlg = document.createElement("dialog"); d.className = "compsheet"; d.setAttribute("aria-labelledby", "cmph");
  document.body.appendChild(d);
  d.addEventListener("click", e => {
    if (e.target === d) return d.close();                                   // backdrop
    const x = e.target.closest("[data-x]"), back = e.target.closest("[data-back]"), add = e.target.closest("[data-add]"), a = e.target.closest("a[href]");
    if (x) d.close(); else if (back) drawCompList(); else if (add) drawCompAdd();
    else if (a) { if (a.dataset.ev && EVK.test(a.dataset.ev)) lsSet2(localStorage, "cs:lastev", a.dataset.ev); d.dataset.nav = "1"; d.close(); }
  });
  d.addEventListener("keydown", e => {                                       // arrow keys move through the list
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const its = [...d.querySelectorAll(".cmp-row, .cmp-act")]; if (!its.length) return;
    const i = its.indexOf(document.activeElement); e.preventDefault();
    its[(i < 0 ? 0 : i + (e.key === "ArrowDown" ? 1 : its.length - 1)) % its.length].focus();
  });
  d.addEventListener("close", () => {
    if (compTrig) compTrig.setAttribute("aria-expanded", "false"); d.classList.remove("wide");
    // back to what opened it (the sidebar trigger may have been redrawn meanwhile); a link that navigated hands focus to the page
    const nav = d.dataset.nav === "1"; delete d.dataset.nav;
    if (nav) return;
    const vis = b => b && b.isConnected && b.getClientRects().length ? b : null;
    const t = vis(compTrig) || vis(document.querySelector("#sbevent .cmp-trig")) || vis(document.getElementById("tbcomp"));
    if (t) t.focus();
  });
  addEventListener("resize", () => { if (d.open) placeDlg(); });
  return d;
}
function placeDlg() {
  const d = compDlg; if (!d || !d.open) return;
  const anchor = compTrig && compTrig.isConnected && compTrig.getClientRects().length ? compTrig : null;
  if (matchMedia("(max-width: 760px)").matches || d.classList.contains("wide") || !anchor) { d.classList.remove("anchored"); d.style.left = d.style.top = d.style.maxHeight = ""; return; }
  const r = anchor.getBoundingClientRect(), vw = document.documentElement.clientWidth, w = Math.min(420, vw - 32);
  const left = Math.max(16, Math.min(r.left, vw - w - 16)), top = Math.round(r.bottom + 6);
  d.classList.add("anchored"); d.style.left = left + "px"; d.style.top = top + "px"; d.style.maxHeight = `calc(100vh - ${top + 16}px)`;
}
function openComps(trigger, addMode) {
  const d = compDialog();
  compTrig = trigger && trigger.isConnected && trigger.getClientRects().length ? trigger : null;
  if (addMode) drawCompAdd(true); else drawCompList(true);
  if (!d.open) { try { d.showModal(); } catch (e) { d.setAttribute("open", ""); } }
  if (compTrig) compTrig.setAttribute("aria-expanded", "true");
  placeDlg();
  const cur = d.querySelector(".cmp-row.on") || d.querySelector(".cmp-row"); if (cur) cur.focus();
  if (!addMode) loadComps(true).then(() => { if (d.open && d.dataset.mode === "list") { const f = document.activeElement && document.activeElement.dataset.ev; drawCompList(); const n = f && d.querySelector(`.cmp-row[data-ev="${f}"]`); if (n) n.focus(); } renderComp(shellEv); });
}
const DLG_HEAD = (title, back) => `<div class="cmp-h">${back ? `<button type="button" class="tb-btn" data-back aria-label="Back to competitions" title="Back">${CS.icon("chevL")}</button>` : ""}<h2 id="cmph">${title}</h2>
  <button type="button" class="tb-btn" data-x aria-label="Close" title="Close">${CS.icon("close")}</button></div>`;
function drawCompList() {
  const d = compDialog(), cur = shellEv, admin = CS.platform && CS.user && CS.can("admin");
  d.dataset.mode = "list"; d.classList.remove("wide");
  const l = sortComps(comps || []);
  if (cur && !l.some(c => c.key === cur)) l.unshift({ key: cur, name: cur, other: true });
  const row = c => { const on = c.key === cur, place = placeOf(c), left = compLeft(c);
    return `<a class="cmp-row${on ? " on" : ""}" href="${esc(compHref(c.key))}" data-ev="${esc(c.key)}"${on ? ' aria-current="true"' : ""}>
      <span class="cmp-ck">${on ? CS.icon("check") : ""}</span>
      <span class="cmp-main"><b>${esc(c.name)}</b><span class="cmp-sub">${c.other ? "not followed (data kept)" : esc([compDates(c), place].filter(Boolean).join(" · ") || c.key)}</span>${left ? `<span class="cmp-sub warn">${esc(left)}</span>` : ""}</span>
      ${c.other ? "" : `<span class="cmp-side"><span class="cmp-st ${compStatus(c)}">${compDot(c)}${esc(compStatusText(c))}</span>
        ${left && !c.n_done ? "" : `<span class="cmp-prog">${esc(compProgress(c))}</span>`}</span>`}</a>`; };
  d.innerHTML = `<div class="cmp-in">${DLG_HEAD("Competitions")}
    <div class="cmp-list" role="list">${l.map(row).join("") || `<div class="cmp-none">No competitions followed yet.${admin ? "" : " An admin adds them."}</div>`}</div>
    ${admin ? `<div class="cmp-foot"><button type="button" class="cmp-act" data-add>${CS.icon("plus")}<span>Add competition…</span></button>
      <a class="cmp-act" href="#/admin/events">${CS.icon("admin")}<span>Manage competitions</span></a></div>` : ""}</div>`;
  placeDlg();
}
// Add: type a name, city or key -> TBA events of the season (GET app/v1/events/search, ranked on the server, which keeps the TBA
// key); with nothing typed, events on now / soon / just ended and your team's first. One click follows.
const WHEN_T = { now: "On now", soon: "Soon", recent: "Just ended" };
function drawCompAdd() {
  const d = compDialog(), y0 = new Date().getFullYear();
  d.dataset.mode = "add"; d.classList.add("wide"); placeDlg();
  d.innerHTML = `<div class="cmp-in">${DLG_HEAD("Add a competition", true)}<div class="cmp-body">
    <form class="cmp-find" role="search" id="cmpfind"><label class="vh" for="cmpq">Find an event on The Blue Alliance</label>
      <input id="cmpq" class="csin" type="search" placeholder="Event name, city or key (2026wasam)…" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="search">
      <select id="cmpyr" aria-label="Season">${[y0 + 1, y0, y0 - 1, y0 - 2].map(y => `<option ${y === y0 ? "selected" : ""}>${y}</option>`).join("")}</select></form>
    <div class="cmp-res" id="cmpres" aria-live="polite"><div class="cmp-none">Loading events from The Blue Alliance…</div></div>
    <p class="cmp-note">Each competition gets its own teams, matches, scoring, picklists, notes and video setup. Accounts, roles, your team number and settings are shared.</p></div></div>`;
  const q = d.querySelector("#cmpq"), yr = d.querySelector("#cmpyr"), res = d.querySelector("#cmpres");
  let seq = 0, t = 0;
  const hit = e => { const place = placeOf(e);
    const tags = [WHEN_T[e.when] ? `<span class="pill cmp-when ${e.when}">${WHEN_T[e.when]}</span>` : "", e.offseason ? `<span class="pill">Offseason</span>` : "",
      e.your_team ? `<span class="pill cmp-mine">Your team</span>` : ""].join("");
    return `<div class="cmp-hit"><span class="cmp-main"><b>${esc(e.name || e.key)}</b><span class="cmp-sub">${esc([e.key, compDates(e), place].filter(Boolean).join(" · "))}</span>${tags ? `<span class="cmp-tags">${tags}</span>` : ""}</span>
      ${e.followed ? `<a class="cmp-btn" href="#/${esc(e.key)}" data-ev="${esc(e.key)}">Open</a>` : `<button type="button" class="cmp-btn" data-follow="${esc(e.key)}" aria-label="Follow ${esc(e.name || e.key)}">Follow</button>`}</div>`; };
  async function find() {
    const my = ++seq, v = q.value.trim();
    try {
      const r = await CS.app("GET", `events/search?q=${encodeURIComponent(v)}&year=${/^\d{4}/.test(v) ? v.slice(0, 4) : yr.value}&limit=12`);
      if (my !== seq || !d.open) return;
      res.innerHTML = r.results.length ? `${v ? "" : `<div class="cmp-rh">${r.team_number ? `On now, soon and team ${esc(r.team_number)}'s events first` : "On now and soon first"}</div>`}${r.results.map(hit).join("")}
        ${r.n_matched > r.results.length ? `<div class="cmp-none">${r.n_matched - r.results.length} more: type more of the name.</div>` : ""}`
        : `<div class="cmp-none">No ${esc(r.year)} event matches “${esc(v)}”. Try the city, or the event key from its TBA link (thebluealliance.com/event/<b>2026wasam</b>).</div>`;
    } catch (e) {
      if (my !== seq) return;
      res.innerHTML = `<div class="cmp-none cserr" role="alert">${esc(e.status === 409 ? "Set your TBA Read API key first (Admin → Settings): event lists come from The Blue Alliance." : e.message)}</div>`;
    }
  }
  q.oninput = () => { clearTimeout(t); t = setTimeout(find, 220); };
  yr.onchange = find;
  d.querySelector("#cmpfind").onsubmit = e => { e.preventDefault(); clearTimeout(t); find(); };
  res.onclick = async e => {
    const b = e.target.closest("[data-follow]"); if (!b) return;
    b.disabled = true; b.textContent = "Following…";
    try { const ev = await CS.app("POST", "events", { key: b.dataset.follow }); if (ev && EVK.test(ev.key || "")) drawCompAdded(ev); }
    catch (x) { b.disabled = false; b.textContent = "Follow"; res.insertAdjacentHTML("afterbegin", `<div class="cmp-none cserr" role="alert">${esc(x.message)}</div>`); }
  };
  find(); setTimeout(() => q.focus(), 0);
}
function drawCompAdded(ev) {
  const d = compDialog(), k = esc(ev.key), n = esc(ev.name || ev.key);
  d.dataset.mode = "added";
  loadComps(true).then(() => renderComp(shellEv));
  d.innerHTML = `<div class="cmp-in">${DLG_HEAD("Competition added", true)}<div class="cmp-body">
    <p><b>Now following ${n}.</b> ${CS.processing && CS.processing.paused ? `Processing is paused on the server, so its schedule, rankings and predictions appear once an admin turns processing back on. ${CS.help(PAUSE_HOW, "How to turn processing back on")}`
      : "Its schedule, rankings and predictions appear within a few minutes, once The Blue Alliance lists its teams."}</p>
    <p class="cmp-note"><b>Next: its video.</b> Paste the event's stream or video link (YouTube or Twitch). Robots are tracked once its cameras are set up; each competition has its own.</p>
    <div class="cmp-go"><a class="cmp-btn primary" href="#/${k}/sources" data-ev="${k}">${CS.icon("video")}Set up video</a>
      <a class="cmp-btn" href="#/${k}" data-ev="${k}">Open its dashboard</a><button type="button" class="cmp-btn" data-add>Add another</button></div></div></div>`;
  const f = d.querySelector(".cmp-btn.primary"); if (f) f.focus();
}

/** the line about what a competition still needs (ready.js), above its dashboard; empty when it needs nothing */
function readyTop(ev) {
  const old = document.getElementById("readytop"); if (old) old.remove();
  if (!ev || !CS.readyStrip) return;
  const el = document.createElement("div"); el.id = "readytop"; $app.before(el);
  CS.readyStrip(el, ev);
}
/** a scout's first look at the dashboard: one line with the three things people come for. Gone once one was used, it was closed, or it
 *  was there three times */
async function firstLook(p, ev) {
  const old = document.getElementById("csnew"); if (old) old.remove();
  const role = CS.platform && CS.user && CS.user.role, n = +(lsGet2(localStorage, "cs:new") || 0);
  if (!ev || !["viewer", "scout"].includes(role) || n > 2 || urlTs(p) !== null) return;
  const e = await api(`${ev}/event.json`).catch(() => null), here = location.hash; if (!e || document.getElementById("csnew") || activeKey(here.replace(/^#\/?/, "").split("/").filter(Boolean)) !== "dash") return;
  const m = (e.matches || []).filter(x => x.state === "done").pop(), el = document.createElement("section");
  el.id = "csnew"; el.setAttribute("aria-label", "New here?");
  el.innerHTML = `<b>New here?</b><p>Your team's scouting app: it watches the match videos and turns them into match plans, team reports and picklists.</p><div class="qchips"><button type="button" class="chip" data-jump>Find a team</button>${role === "scout" ? `<a class="chip" href="#/${esc(ev)}/notes">Write a note</a>` : ""}${m ? `<a class="chip" href="#/${esc(ev)}/m/${esc(m.key)}">Watch a match</a>` : ""}${
    role === "scout" ? "" : `<a class="chip" href="#/words">What the words mean</a>`}</div><button type="button" class="tb-btn" data-x aria-label="Close" title="Close">${CS.icon("close")}</button>`;
  el.onclick = x => { const b = x.target.closest("button, a"); if (!b) return; lsSet2(localStorage, "cs:new", "9"); if (b.matches("[data-jump]")) CS.jump.open(); if (b.tagName === "BUTTON") { el.remove(); if (b.matches("[data-x]")) $app.focus({ preventScroll: true }); } };
  lsSet2(localStorage, "cs:new", String(n + 1)); $app.before(el);
}
/** why nothing new is being built right now, as a sentence for empty states ("" when the worker is running normally) */
function buildStall(admin) {
  const pr = CS.processing;
  if (pr && pr.paused) return `Processing is paused on the server, so no pages are built right now. ${admin ? `Turn it back on to build them. ${CS.help(PAUSE_HOW, "How to turn processing back on")}` : "Ask an admin to turn processing back on."}`;
  if (pr && pr.reason === "no_key") return admin ? `The server has no TBA key yet: <a href="#/admin/settings">set it in Admin → Settings</a>.` : "The server isn't set up yet (no TBA key): ask an admin.";
  const down = workerDown(pr);
  if (down) return `This server's tracker isn't running (it ${downWhen(down)}), so nothing new is built. ${admin ? `<a href="#/machines/log/worker">See its log</a>. ${down.docker && down.docker.problem ? esc(down.docker.problem.why) + " " + esc(down.docker.problem.fix) : `${downFix()} ${CS.help(downHow(), "What to check")}`}` : "Ask an admin to check the server."}`;
  return "";
}
CS.buildStall = buildStall;
/** the page a hash points at, for titles when its data can't be shown: "Selection", "Match Q12", "Team 4911", ... */
function pageLabel(p) {
  if (!p.length) return "Competitions";
  if (CS.globalRoutes[p[0]]) return (NAV_ITEMS[p[0]] || {}).label || "";
  const s = p[1], a = (p[2] || "").split("?")[0];
  if (s === "m" || s === "a" || s === "match") return a ? `Match ${shortKey(a)}` : "Match";
  if (s === "brief") return a && !TS_OK.test(a) ? `Brief for ${shortKey(a)}` : "Brief";
  if (s === "t") return a ? `Team ${num(a)}` : "Team";
  return (NAV_ITEMS[activeKey(p)] || {}).label || "";
}
/** a followed competition the worker hasn't built yet (no api/<ev>/event.json): say so instead of an error */
async function compNotBuilt(ev, p) {
  try { await api(`${ev}/event.json`); return false; } catch (e) { if (!/\b404\b/.test(e.message)) return false; }
  await loadComps();
  const c = CS.compInfo(ev), admin = CS.platform && CS.user && CS.can("admin"), lab = p ? pageLabel(p) : "";
  crumbs(lab && lab !== "Dashboard" ? [[c ? c.name : ev, `#/${ev}`], [lab]] : [[c ? c.name : ev]]); $updated.textContent = "";
  const stall = c ? buildStall(admin) : "";
  // what is left to do comes first (ready.js), with its button; the box under it says what this page is waiting for
  $app.innerHTML = `${c && CS.readyStrip ? '<div class="cs-nbready"></div>' : ""}<div class="empty cs-notbuilt"><b>${c ? `${esc(c.name)} isn't ready yet` : `No competition “${esc(ev)}” here`}</b>${c ? `${stall || "The server builds its pages by itself, usually within a few minutes, once The Blue Alliance lists its teams."}`
    : "Cyber-Scout doesn't follow it, or the link has a typo. Pick a competition from the menu."}
    <div class="acts">${c ? "" : `<button type="button" class="primary" id="nbcomps">Choose a competition</button>`}<button type="button" id="routeretry">Try again</button></div></div>`;
  const rs = $app.querySelector(".cs-nbready"); if (rs) CS.readyStrip(rs, ev, { full: true });
  document.getElementById("routeretry").onclick = () => route(false); if (!c) document.getElementById("nbcomps").onclick = e => openComps(e.currentTarget);
  stallSaid = !!stall; renderNotice(); cleanup.push(() => { stallSaid = false; });
  const re = () => { if ($app.querySelector(".cs-notbuilt")) route(false); };
  addEventListener("cs:processing", re); cleanup.push(() => removeEventListener("cs:processing", re));
  return true;
}
/** page title: "<page> · <competition> · Cyber-Scout" */
let pageTitle = "";
function applyTitle() {
  const ev = location.hash.replace(/^#\/?/, "").split("/")[0] || "";
  const c = EVK.test(ev) && !CS.globalRoutes[ev] ? compShort(ev) : "";
  document.title = [pageTitle, c !== pageTitle ? c : "", "Cyber-Scout"].filter(Boolean).join(" · ");
}

// ---- the data chip and the time control: one place, in the toolbar, on every event page with data. Pages that can go back in time
// (Dashboard, Picklist: dash/index.json snapshots; Odds: selection/index.json) also get the earlier / later steps with that page's
// own times; on a narrow toolbar those move into the chip's popover until a past time is on, which gets a loud row of its own.
const TIMES = {};
function eventTimes(ev, kind = "dash") {
  const k = ev + ":" + kind;
  const sel = () => api(`${ev}/selection/index.json`).then(x => (x.times || []).map(t => ({ ts: String(t), label: fmtDay(t) })));
  return TIMES[k] || (TIMES[k] = (kind === "selection" ? sel().catch(() => [])
    : api(`${ev}/dash/index.json`).then(x => (x || []).map(t => ({ ts: String(t.ts), label: t.label, q: t.quals_played }))).catch(() => sel().catch(() => [])))
    .then(l => { setTimeout(() => { delete TIMES[k]; }, 120000); return l; }));
}
const fmtDay = ts => { const d = new Date(ts * 1000); return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()] + " " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); };
const DATA_PAGES = new Set(["teams", "schedule", "rankings", "defense", "compare", "picklist", "odds"]);
let tbSeq = 0;
async function renderTimebar(p, ev) {
  const el = document.getElementById("timebar"); if (!el) return;
  const seq = ++tbSeq;
  if (!ev || !p.length || CS.globalRoutes[p[0]]) { el.innerHTML = ""; return; }
  const ts = urlTs(p), k = activeKey(p);
  if (ts === undefined && !DATA_PAGES.has(k)) { el.innerHTML = ""; return; }      // video setup, robot check, notes
  if (["brief", "match", "schedule"].includes(p[1]) && (TS_OK.test(p[3] || p[2] || "") || CS.asofGet(ev))) { el.innerHTML = ""; return; }      // these say themselves which moment they show
  let evj = null; try { evj = await api(`${ev}/event.json`); } catch (e) { }
  if (seq !== tbSeq) return;
  if (!evj) { el.innerHTML = ""; return; }                                        // not built yet: its page says so
  if (ts !== undefined) CS.asofSet(ev, ts);
  const times = ts === undefined ? [] : await eventTimes(ev, k === "odds" ? "selection" : "dash"); if (seq !== tbSeq) return;
  const item = CS.navItems.find(i => i.key === k) || CS.navItems.find(i => i.key === "dash");
  // stepping through time replaces the address and keeps the place on the page: Back leaves the page, not one step
  const go = t => { CS.asofSet(ev, t); if (CS.closeHelp) CS.closeHelp(); stayAt = scrollY; location.replace(item.href(ev, t || null)); };
  const i = ts ? times.findIndex(t => t.ts === ts) : times.length, live = isLive(ev, evj);
  const opt = t => `<option value="${t.ts}"${t.ts === ts ? " selected" : ""}>${esc(t.label)}${t.q != null ? ` · ${t.q} qual${t.q === 1 ? "" : "s"}` : ""}</option>`;
  const sel = `<select aria-label="Show data as of"><option value="">${ts ? "Latest data" : "Now"}</option>${times.map(opt).join("")}</select>`;
  const steps = `<button class="tc-step" data-step="-1" type="button" aria-label="Earlier" title="Earlier"${i <= 0 ? " disabled" : ""}>${CS.icon("chevL")}</button>${sel}
    <button class="tc-step" data-step="1" type="button" aria-label="Later" title="Later"${!ts ? " disabled" : ""}>${CS.icon("chevR")}</button>`;
  const wire = box => {
    box.querySelectorAll("select").forEach(s => { s.onchange = () => go(s.value || null); });
    box.querySelectorAll("[data-step]").forEach(b => { b.onclick = () => { const j = (i < 0 ? times.length : i) + +b.dataset.step; if (j >= 0) go(j >= times.length ? null : times[j].ts); }; });
  };
  const box = document.createElement("div"); box.setAttribute("role", "group"); box.setAttribute("aria-label", "How fresh this data is");
  if (ts) {
    box.className = "timectl replay";
    box.innerHTML = `<span class="tc-tag"><i aria-hidden="true"></i>Replay</span>${steps}<button class="tc-live" type="button">${live ? "Go live" : "Latest"}</button>`;
    box.querySelector(".tc-live").onclick = () => go(null);
  } else {
    box.className = `timectl${times.length ? " has-steps" : ""}`;
    CS.dataChip(ev, box, { event: evj, extra: times.length ? `<span class="hl tc-pop">See this page as it was at ${sel}</span>` : "", onFill: wire });
    if (times.length) box.insertAdjacentHTML("beforeend", `<span class="tc-steps">${steps}</span>`);
  }
  wire(box);
  el.replaceChildren(box);
}
// paused, resumed, the worker went quiet: the chip follows without a reload
addEventListener("cs:processing", () => { const p = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean); if (document.querySelector("#timebar .fresh")) renderTimebar(p, shellEv); });
(function wireShell() {
  const b = document.getElementById("sbtoggle"); if (!b) return;
  const set = off => { document.body.classList.toggle("sb-off", off); b.setAttribute("aria-label", off ? "Show sidebar" : "Hide sidebar"); b.title = b.getAttribute("aria-label"); };
  set(lsGet2(localStorage, "cs:sboff") === "1");
  b.onclick = () => { const off = !document.body.classList.contains("sb-off"); lsSet2(localStorage, "cs:sboff", off ? "1" : null); set(off); };
})();

// Ctrl+P: paper is white, so the page is printed in the light look whatever theme is on (style.css @media print drops the shell;
// CS.print in pull.js does the same for one element and says so with body.printing)
(function wirePrint() {
  let was = null; const h = document.documentElement;
  addEventListener("beforeprint", () => { if (was || document.body.classList.contains("printing")) return;
    was = { "data-style": h.getAttribute("data-style"), "data-mode": h.getAttribute("data-mode") }; h.setAttribute("data-style", "jet"); h.setAttribute("data-mode", "light"); });
  addEventListener("afterprint", () => { if (!was) return; for (const k in was) if (was[k] == null) h.removeAttribute(k); else h.setAttribute(k, was[k]); was = null; });
})();

// app-wide full screen (pit TVs / projectors): a toolbar button, Fullscreen API on the whole page. Hidden where the browser can't
// (iPhone Safari has no element full screen; the match viewer has its own fallback).
(function wireFullscreen() {
  const de = document.documentElement, tb = document.getElementById("toolbar"), ub = document.getElementById("userbox");
  if (!tb || !(de.requestFullscreen || de.webkitRequestFullscreen) || !(document.fullscreenEnabled || document.webkitFullscreenEnabled)) return;
  const ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>';
  const OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>';
  const b = document.createElement("button");
  b.type = "button"; b.className = "tb-btn tb-fs"; b.id = "tbfs";
  const cur = () => document.fullscreenElement || document.webkitFullscreenElement;
  const sync = () => { const on = cur() === de; b.innerHTML = on ? OFF : ON; b.setAttribute("aria-pressed", on ? "true" : "false");
    b.setAttribute("aria-label", on ? "Leave full screen" : "Full screen"); b.title = on ? "Leave full screen (Esc)" : "Full screen (pit TV / projector)"; };
  b.onclick = () => {
    if (cur()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else { try { const r = de.requestFullscreen ? de.requestFullscreen({ navigationUI: "hide" }) : de.webkitRequestFullscreen(); if (r && r.catch) r.catch(() => { }); } catch (e) { } }
  };
  sync(); tb.insertBefore(b, ub || null);
  document.addEventListener("fullscreenchange", sync); document.addEventListener("webkitfullscreenchange", sync);
})();

// ------------------------------------------------------------------ sheets
// CS.sheet({title, html, wide, cls, onClose}): a modal in the competition list's look (.compsheet): centred on a desktop, a
// bottom sheet on phones. Closes on Esc, [data-x] and a click on the backdrop (not a text selection that ends there);
// removed when closed, focus goes back to what opened it, and opening another page closes it (a page that only draws itself again
// with newer numbers doesn't: somebody may be typing in it). -> {dlg, body, close}
// CS.ask({title, html, ok, cancel, danger, mount(body), value(body)}): the same with Cancel / OK; resolves to false
// (cancelled) or value(body) (default true). The app's quick yes/no questions still use confirm(); this is for the ones
// that need choices or a list in them.
const sheets = new Set();
CS.closeSheets = () => [...sheets].forEach(f => f());
CS.sheet = (o = {}) => {
  const opener = document.activeElement, d = document.createElement("dialog"), id = "sh" + Math.random().toString(36).slice(2, 8);
  d.className = `compsheet cs-sheet${o.wide ? " wide" : ""}${o.cls ? " " + o.cls : ""}`; d.setAttribute("aria-labelledby", id);
  d.innerHTML = `<div class="cmp-in"><div class="cmp-h"><h2 id="${id}">${o.title || ""}</h2><button type="button" class="tb-btn" data-x aria-label="Close" title="Close">${CS.icon("close")}</button></div>
    <div class="cmp-body sh-body">${o.html || ""}</div></div>`;
  document.body.appendChild(d);
  const close = () => { sheets.delete(close); if (d.open) d.close(); else if (d.isConnected) { d.remove(); if (o.onClose) o.onClose(); } };
  let downOnBackdrop = false;
  d.addEventListener("pointerdown", e => { downOnBackdrop = e.target === d; });
  d.addEventListener("click", e => { if ((e.target === d && downOnBackdrop) || e.target.closest("[data-x]")) close(); });
  d.addEventListener("close", () => {
    sheets.delete(close); d.remove(); if (o.onClose) o.onClose();
    if (opener && opener.isConnected && opener.focus && !document.querySelector("dialog[open]")) opener.focus();
  });
  sheets.add(close);
  try { d.showModal(); } catch (e) { d.setAttribute("open", ""); }
  const f = d.querySelector("[autofocus]"); if (f) f.focus();
  return { dlg: d, body: d.querySelector(".sh-body"), close };
};
CS.ask = o => new Promise(res => {
  let done = false;
  const s = CS.sheet({ title: o.title, cls: "cs-ask", onClose: () => { if (!done) res(false); },
    html: `${o.html || ""}<div class="sh-acts"><button type="button" data-x${o.danger ? " autofocus" : ""}>${o.cancel || "Cancel"}</button>
      <button type="button" class="${o.danger ? "danger sh-danger" : "primary"}" data-ok${o.danger ? "" : " autofocus"}>${o.ok || "OK"}</button></div>` });
  if (o.mount) o.mount(s.body);
  s.body.querySelector("[data-ok]").onclick = () => { done = true; res(o.value ? o.value(s.body) : true); s.close(); };
});

// ------------------------------------------------------------------ router
// Every hash segment is checked once here before any page sees it (security audit: fragment XSS into hrefs / innerHTML):
// a plain character set everywhere, a well-formed event key, and the exact shape of match / team keys and snapshot
// times. Pages may still check their own arguments; anything that fails shows "Page not found".
const SEG_OK = /^[A-Za-z0-9_.,=?&%:-]{1,160}$/, MKEY_OK = /^[A-Za-z0-9_]{1,40}$/, TEAM_OK = /^frc\d{1,5}[A-Z]?$/, TS_OK = /^\d{9,12}$/;
function routeOk(p) {
  if (!p.every(x => SEG_OK.test(x))) return false;
  if (!p.length || CS.globalRoutes[p[0]]) return true;
  if (!EVK.test(p[0])) return false;
  const [, s, a, b] = p;
  switch (s) {
    case undefined: return true;
    case "brief": return !a || (TS_OK.test(a) ? !b : MKEY_OK.test(a) && (!b || TS_OK.test(b)));
    case "m": case "a": return MKEY_OK.test((a || "").split("?")[0]);
    case "match": return MKEY_OK.test(a || "") && !b;
    case "t": return TEAM_OK.test(a || "") && (!b || /^[a-z0-9_]{1,24}$/.test(b));
    case "teams": return !a || (TEAM_OK.test(a) && (!b || /^[a-z0-9_]{1,24}$/.test(b)));
    case "dash": return !a || ((a === "live" || TS_OK.test(a)) && (!b || MKEY_OK.test(b)));
    case "selection": return !a || TS_OK.test(a) || (SEL_TABS.has(a) && (!b || (a === "compare" ? /^\d{1,5}[A-Z]?(,\d{1,5}[A-Z]?){0,3}$/.test(b)
      : a === "defense" ? b === "defenders" || b === "team" || TEAM_OK.test(b) : TS_OK.test(b))));
    case "schedule": return !a || MKEY_OK.test(a);
    default: return !!CS.routes[s] || !!NAV_ITEMS[s];                 // (listed but not loaded: "didn't finish loading" below, not "no such page")
  }
}
CS.routeOk = routeOk;
/** a team that isn't at this competition, a match that isn't on its schedule: {title, text, href, label}, else null.
 *  Asked before the page opens; when event.json can't be read the page itself says what is wrong. */
async function notHere(p) {
  const [ev, s, a, b] = p, team = s === "t" || s === "teams" ? a : s === "selection" && a === "defense" ? b : null;
  const match = ["match", "m", "a", "schedule", "brief"].includes(s) && a && !TS_OK.test(a) ? a.split("?")[0] : null;
  if (!(team && TEAM_OK.test(team)) && !match) return null;
  const e = await api(`${ev}/event.json`).catch(() => null); if (!e) return null;
  const at = e.short_name || e.name || ev;
  if (team) return !(e.teams || []).length || e.teams.some(t => t.key === team) ? null
    : { title: `Team ${num(team)} isn't at ${at}`, text: "Check the number, or pick another competition.", href: `#/${ev}/teams`, label: "See the teams here" };
  if ((e.matches || []).some(m => m.key === match)) return null;
  const sc = await api(`${ev}/schedule.json`).catch(() => null);
  if (!(e.matches || []).length && !sc) return null;
  return sc && (sc.matches || []).some(m => m.key === match) ? null
    : { title: `No ${shortKey(match)} at ${at}`, text: "It isn't on this competition's schedule.", href: `#/${ev}/schedule`, label: "Open the schedule" };
}
function sayNotHere(x) {
  crumbs([["Not found"]]); $updated.textContent = "";
  $app.innerHTML = `<div class="empty" role="alert"><b>${esc(x.title)}</b>${esc(x.text)}<div class="acts"><a class="cmp-btn primary" href="${esc(x.href)}">${esc(x.label)}</a>${CS.jump ? `<button type="button" data-jump>Find a team or match</button>` : ""}</div></div>`;
  const j = $app.querySelector("[data-jump]"); if (j) j.onclick = () => CS.jump.open();
}
// Back / Forward keep your place: every history entry gets an id (history.state.csn); the scroll position of the page on
// screen is saved under it when you leave, and put back when you return to that entry (sessionStorage cs:scroll).
// A new entry (a link, a typed URL) starts at the top.
try { history.scrollRestoration = "manual"; } catch (e) { }
let navId = null, stayAt = null;      // stayAt: the next address is the same page at another time, so keep the scroll position
const scrollMem = () => { try { return JSON.parse(sessionStorageGet("cs:scroll") || "{}") || {}; } catch (e) { return {}; } };
function saveScroll() {
  if (navId == null) return;
  const m = scrollMem(); m[navId] = Math.round(scrollY);
  const ks = Object.keys(m); if (ks.length > 60) ks.slice(0, ks.length - 60).forEach(k => delete m[k]);
  sessionStorageSet("cs:scroll", JSON.stringify(m));
}
addEventListener("pagehide", saveScroll);
/** -> the saved scrollY when this route returns to an entry seen before (back / forward / reload), else null */
function enterEntry() {
  const st = history.state;
  if (st && st.csn) { const back = st.csn !== navId || !document.querySelector("#app > :not(.loading)") ? scrollMem()[st.csn] : null; navId = st.csn; return back ?? null; }
  navId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  try { history.replaceState(Object.assign({}, st || {}, { csn: navId }), ""); } catch (e) { }
  const y = stayAt; stayAt = null; return y;
}
function restoreScroll(y) {
  let n = 0;
  const go = () => { window.scrollTo(0, y); if (Math.abs(scrollY - y) > 2 && ++n < 20) setTimeout(go, 50); };   // late content: try for ~1 s
  requestAnimationFrame(go);
}
// "Skip to content" moves focus to the page (its href="#app" isn't a route)
document.addEventListener("click", e => { const a = e.target.closest && e.target.closest("a.skip"); if (a) { e.preventDefault(); $app.focus(); } });

async function route(scroll = true) {
  cleanup.forEach(f => f()); cleanup = [];
  if (scroll) { saveScroll(); CS.closeSheets(); }
  const stay = stayAt, back = scroll ? enterEntry() : null;
  const p = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  // me: this visit. from: what was on screen before it; root: what it painted; late: what an older, slower page painted meanwhile
  const me = routeCur = { from: $app.firstElementChild, root: null, late: null }, here = () => routeCur === me;
  let done = () => {
    done = () => { };
    if (back != null) restoreScroll(back); else if (scroll) window.scrollTo(0, 0);
    // keyboard / screen reader: a new page takes focus (unless the page put it somewhere, e.g. a form field)
    if (scroll && (!document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected)) $app.focus({ preventScroll: true });
    pageUpDone();
  };
  /** after the page's last await: false when another page was opened meanwhile (and that one is drawn again if this one painted over it) */
  const settled = () => {
    const now = $app.firstElementChild;
    if (!here()) {
      const c = routeCur; if (now !== (c.root || c.from) && !now?.matches(".loading")) { if (c.root) route(false); else c.late = now; }
      return false;
    }
    if (me.late && me.late === now) { route(false); return false; }
    me.root = now; return true;
  };
  if (needsEv(p) && !curEv()) await loadComps();
  const moved = oldLink(p);
  if (moved) { location.replace(moved); return; }                 // replace, not push: Back doesn't land on the old link again
  if (!routeOk(p)) {
    readyTop(null); renderTopNav([]);
    sayNotHere({ title: "Page not found", text: "This link isn't a page of Cyber-Scout.", href: "#/", label: "Go to the competition" });
    crumbs([["Page not found"]]); settled(); done();
    return;
  }
  const event = p.length && EVK.test(p[0]) && !CS.globalRoutes[p[0]] ? p[0] : null;
  document.body.dataset.page = activeKey(p) || ""; document.body.classList.toggle("listpage", !!event && isList(p));
  if (!event || activeKey(p) !== "dash" || scroll) { readyTop(null); const f = document.getElementById("csnew"); if (f) f.remove(); }
  if (scroll) try { prefetch(p); } catch (e) { }
  // the page you left doesn't stay up under the new title while a slow link loads (stepping through time keeps it: same page)
  if (scroll && stay == null) setTimeout(() => { if (here() && !me.root && $app.firstElementChild === me.from) $app.innerHTML = '<div class="loading">Loading…</div>'; }, 250);
  try {
    renderTopNav(p);
    const no = event ? await notHere(p) : null; if (!here()) return;
    if (no) { sayNotHere(no); settled(); done(); return; }
    if (p.length && CS.globalRoutes[p[0]]) await CS.globalRoutes[p[0]](...p.slice(1));
    else if (!p.length) await home();
    else if (p[1] && CS.routes[p[1]]) await CS.routes[p[1]](p[0], ...p.slice(2));
    else if (p[1] === "dash") await dashPage(p[0], p[2]);
    else if (p.length === 1) { try { await api(`${p[0]}/dashboard.json`); if (here()) await dashPage(p[0]); } catch (e) { if (!/404/.test(e.message)) throw e; location.replace(`#/${p[0]}/teams`); return; } }
    else if (p[1] === "m") await matchPage(p[0], p[2]);
    else if (p[1] === "a") await analyzePage(p[0], p[2]);
    else if (p[1] === "t" && p[3] && CS.fieldPage) await CS.fieldPage(p[0], p[2], p[3]);
    else if (p[1] === "t") await teamPage(p[0], p[2]);
    else throw new ReferenceError(`the ${pageLabel(p) || p[1]} page's file is missing`);
    if (!settled()) return;
    if (event && activeKey(p) === "dash" && p[1] !== "brief") { if (!document.getElementById("readytop")) readyTop(event); if (scroll) firstLook(p, event); }
    dispatchEvent(new CustomEvent("cs:route", { detail: { p } }));      // jump.js: what was opened lately
  } catch (e) {
    if (!settled()) return;
    const ev = event;
    // a match without robot tracking has no replay: its own page has the teams, the score and why
    if (ev && (p[1] === "m" || p[1] === "a") && /\b404\b/.test(e.message) && CS.routes.match) { location.replace(`#/${ev}/match/${p[2].split("?")[0]}`); return; }
    // (a 404 while offline: the whole competition is saved here and has no such file, so "not built yet" is the truth; sw.js)
    const off = CS.sync && CS.sync.isOffline() && !(CS.sync.mode === "browser" && /\b404\b/.test(e.message));
    if (!off && !(ev && /\b404\b/.test(e.message) && e.message.startsWith(ev + "/"))) console.error(e);     // offline or not built yet: not a bug
    if (ev && !off && /\b404\b/.test(e.message) && await compNotBuilt(ev, p)) { done(); return; }
    // the title is the page you asked for, whatever failed (not the previous page's)
    const lab = pageLabel(p);
    if (off) {
      const late = ev && (urlTs(p) || CS.asofGet(ev));           // a past moment comes only with "Save this event"; the latest numbers are kept by themselves
      const down = CS.sync.clientDown && CS.sync.clientDown();
      crumbs([[down ? "Client not running" : "Not saved on this device"]]); $updated.textContent = "";
      const ao = document.getElementById("asof"); if (ao) { ao.textContent = ""; ao.title = ""; }      // nothing "as of" is shown
      const hint = CS.sync.offlineHint && CS.sync.offlineHint();
      $app.innerHTML = `<div class="empty err" role="alert">${hint || `<b>This page isn't saved on this device</b>You're not connected to the Cyber-Scout server, and this page wasn't opened or saved while you were.${CS.sync.mode === "browser" ? " Next time you're online, use “Save this event for offline” in the connection menu." : ""}`}
        <div class="acts">${late ? '<button type="button" class="primary" id="routenow">Show the latest numbers</button>' : ""}<button type="button" id="routeretry">Try again</button></div></div>`;
      const rn = document.getElementById("routenow"); if (rn) rn.onclick = () => { CS.asofSet(ev, null); const h = `#/${p.filter((x, i) => i < 2 || !TS_OK.test(x)).join("/")}`; if (h !== location.hash) location.hash = h; else route(false); };
    } else {
      if (ev) crumbs(lab && lab !== "Dashboard" ? [[compName(ev), `#/${ev}`], [lab]] : [[compName(ev)]]); else if (lab) crumbs([[lab]]);
      $updated.textContent = "";
      const missing = ev && /\b404\b/.test(e.message) && e.message.startsWith(ev + "/");
      const admin = CS.platform && CS.user && CS.can("admin"), stall = missing ? buildStall(admin) : "";
      // a page file the worker hasn't written (yet): an empty state for that page, not a network error
      // a script that didn't load (a connection hiccup mid-load, e.g. the tunnel while the site restarted): its names are
      // missing, so trying the page again can't help; reloading fetches the scripts again
      const partial = e instanceof ReferenceError || /is not defined|is not a function/.test(e.message || "");
      $app.innerHTML = partial ? `<div class="empty err" role="alert"><b>Part of the app didn't finish loading</b>A connection hiccup cut off one of its files, so this page can't open (${esc(e.message)}). Reload to fetch it again.
          <div class="acts"><button type="button" class="primary" id="routereload">Reload</button></div></div>`
        : !missing ? `<div class="empty err" role="alert"><b>Couldn't load this page</b>The server didn't answer as expected (${esc(e.message)}). Check the connection, then try again.
          <div class="acts"><button type="button" id="routeretry">Try again</button></div></div>`
        : `<div class="empty"><b>${esc(lab || "This page")} isn't built for ${esc(compName(ev))} yet</b>${stall || (activeKey(p) === "odds" ? "Alliance-selection odds appear once there is enough of the schedule and results to project the rankings." : "The server makes this page by itself once there's data for it.")}
          <div class="acts"><button type="button" id="routeretry">Try again</button></div></div>`;
    }
    const rb = document.getElementById("routeretry"); if (rb) rb.onclick = () => route(false);
    const rl = document.getElementById("routereload"); if (rl) rl.onclick = () => location.reload();
  }
  me.root = $app.firstElementChild;
  done();
}
/** the pages the navigation lists (not one team or match; how to defend a team is one too): on phones their heading is only the toolbar's title */
const isList = p => { const k = activeKey(p); return ["teams", "schedule"].includes(k) ? p.length === 2 : ["rankings", "picklist", "compare", "odds", "defense", "notes"].includes(k); };
window.addEventListener("hashchange", () => route());
// boot as soon as the DOM and all page scripts are in (not window "load", which also waits for fonts / images), and
// start the URL's main JSON right away so it downloads while setup.js checks the session (saves a round trip).
function prefetch(p) {
  const ok = s => /^[A-Za-z0-9_]{1,40}$/.test(s || "");
  if (!p.length || CS.globalRoutes[p[0]] || !EVK.test(p[0])) return;
  const ev = p[0], k = (p[2] || "").split("?")[0], want = [`${ev}/event.json`];
  if (p[1] === "brief") { const t = [p[2], p[3]].find(x => TS_OK.test(x || "")) || CS.asofGet(ev); want.push(t ? `${ev}/dash/${t}.json` : `${ev}/dashboard.json`, `${ev}/schedule.json`); }
  else if (!p[1] || p[1] === "dash") want.push(ok(k) && k !== "live" ? `${ev}/dash/${k}.json` : `${ev}/dashboard.json`);
  else if ((p[1] === "m" || p[1] === "a") && ok(k)) want.push(`${ev}/m/${k}.json`);
  else if (p[1] === "match" && ok(k)) {
    want.push(`${ev}/schedule.json`, `${ev}/dashboard.json`);
    api(want[0]).then(e => { const m = (e.matches || []).find(x => x.key === k); if (m && m.state === "done") return api(`${ev}/m/${k}.json`); }).catch(() => { });      // (only a tracked match has the file)
  }
  else if (p[1] === "t" && ok(k)) want.push(`${ev}/t/${k}.json`, `${ev}/scout.json`);
  else if (p[1] === "teams") want.push(`${ev}/scout.json`, `${ev}/dashboard.json`);
  else if (p[1] === "selection") {
    const st = selTs(p), t = activeKey(p);
    want.push(...t === "odds" ? [st ? `${ev}/selection/${st}.json` : `${ev}/selection.json`] : t === "defense" ? [`${ev}/defense.json`, `${ev}/scout.json`] : [st && t === "picklist" ? `${ev}/scout/${st}.json` : `${ev}/scout.json`]);
  } else if (p[1] === "rankings" || p[1] === "schedule") want.push(`${ev}/${p[1]}.json`);
  want.forEach(x => api(x).catch(() => { }));
}
/** once the first page is up: fetch the scripts of the admin-side pages this person can open, so they open at once (and offline) */
async function warmLazy() {
  await pageUp; await new Promise(r => setTimeout(r, 2500));
  if (!CS.platform || !CS.user || (CS.sync && CS.sync.isOffline()) || (navigator.connection || {}).saveData) return;
  const ks = Object.keys(LAZY).filter(k => { const i = CS.navItems.find(n => n.key === k); return i && (!CS.navAllowed || CS.navAllowed(i)); });
  await Promise.all(ks.map(k => CS.need(k).catch(() => { })));
  if (ks.length) CS.redrawNav();                                    // the robot check's "n waiting" badge comes with its script
}
function boot() { try { prefetch(location.hash.replace(/^#\/?/, "").split("/").filter(Boolean)); } catch (e) { } route(); warmLazy(); }
if (document.readyState === "complete") boot(); else document.addEventListener("DOMContentLoaded", boot, { once: true });
