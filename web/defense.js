"use strict";
// defense.js: the Defense page, #/<ev>/selection/defense[/<team>] (old #/<ev>/defense links lead there). Two questions: who defends
// well (default), and how do we defend a team (its address, linked from the team's page and the match plan). Answers in words with
// the evidence next to them; every one opens onto its episodes as short top-down clips, and those lead to the video.
// CS.defensePane(ev, team, host) draws it (rankings.js). Data: api/<ev>/defense.json from live/scouting.py, clips from
// defense_clips.json. Uses globals from app.js: api, esc, FIELD, LEN, WID, cleanup, and from quant.js: teamNoOrder, matchClock, adviceText.
(function () {
  const H = s => esc(s), tn = k => String(k || "").replace("frc", "");
  const f1 = (v, d = 1) => v == null ? "–" : Number(v).toFixed(d), n0 = v => f1(v, 0);
  const pc = v => v == null ? "–" : Math.round(v * 100) + "%";
  const many = (n, one, more = one + "s") => `${n} ${n === 1 ? one : more}`;
  const PERIOD = { auto: "auto", transition: "transition", shift1: "shift 1", shift2: "shift 2", shift3: "shift 3", shift4: "shift 4", endgame: "endgame" };
  const VERD = { success: ["clearly less", "good"], weak: ["less, may be chance", ""], "no effect": ["no effect", ""], untestable: ["nothing at stake", ""], tracking: ["tracking unsure", "warn"] };
  const HOW = { pin: "pinning", contact: "contact", shadow: "shadowing", "zone-denial": "blocking its spot" };          // in a sentence
  const TRY = { pin: "Pinning it", contact: "Pushing and contact", shadow: "Following it closely", "zone-denial": "Blocking its shooting spot" };
  const C_D = "#22d3ee", C_T = "#facc15";
  const CSS = `
  .dx{container-type:inline-size;display:grid;gap:var(--sp-3);min-width:0;--def:color-mix(in srgb,var(--caution) 55%,var(--bad))}.dx>*{min-width:0;margin:0}.dx h2{margin:0;font-size:var(--fs-callout)}.dx a{overflow-wrap:anywhere}
  .dx-q{display:flex;flex-wrap:wrap;gap:var(--sp-2) var(--sp-3);align-items:center}.dx-seg{width:auto;grid-template-columns:auto auto;background:var(--surface-3);border-radius:var(--r-p)}.dx-seg button{padding:4px 14px;min-height:36px}.dx-q select{flex:1 1 220px;max-width:340px;min-width:0;min-height:40px;font-size:16px}
  .dx-say{font-size:var(--fs-foot);color:var(--ink-2);line-height:1.5}.dx-next{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:var(--fs-foot);color:var(--ink-2)}.dx-next a{display:inline-flex;align-items:center;min-height:36px;padding:0 12px;border:1px solid var(--line-strong);border-radius:var(--r-p);background:var(--surface);font-weight:700;font-variant-numeric:tabular-nums;color:var(--ink);text-decoration:none}.dx-next a[aria-current]{background:var(--accent-fill);color:var(--on-accent);border-color:var(--accent-fill)}
  .dx-tag{font-size:11px;font-weight:600;padding:0 6px;border-radius:var(--r-tag);border:1px dashed var(--ink-3);white-space:nowrap;color:var(--ink-2)}.dx-tag.measured{border-style:solid;color:var(--good);border-color:currentColor}
  .dx-list{list-style:none;margin:0;padding:0}.dxd{border-top:1px solid var(--line)}.dxd:first-child{border-top:0}
  .dxd-row{display:grid;grid-template-columns:26px minmax(170px,1fr) 250px 86px 102px 28px;grid-template-areas:"n who val rate pick ch" ". ev ev ev ev .";gap:0 14px;align-items:center;padding:10px 0;cursor:pointer}.dxd-row:hover{background:var(--hover)}
  .dxd-n{grid-area:n;font-family:var(--font-num);font-stretch:var(--num-stretch);font-size:var(--fs-t3);font-weight:700;color:var(--ink-2);text-align:center}.dxd-who{grid-area:who;display:flex;gap:7px;align-items:baseline;min-width:0}.dxd-who a{flex:none;font-family:var(--font-num);font-stretch:var(--num-stretch);font-size:21px;font-weight:700}.dxd-who span:not(.dx-tag){color:var(--ink-2);font-size:var(--fs-foot);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dxd-val{grid-area:val;display:grid;grid-template-columns:auto minmax(0,1fr);gap:0 8px;align-items:center}.dxd-val b{font-family:var(--font-num);font-stretch:var(--num-stretch);font-size:24px;line-height:1.1}.dxd-val small{color:var(--ink-2);font-size:var(--fs-cap)}.dxd-val i{grid-column:1/3;display:block;height:6px;border-radius:3px;background:linear-gradient(var(--def),var(--def)) 0/var(--w) 100% no-repeat var(--surface-3)}
  .dxd-rate{grid-area:rate;font-size:var(--fs-foot);color:var(--ink-2);line-height:1.35}.dxd-rate b{color:var(--ink)}.dxd-pick{grid-area:pick}.dxd-ev{grid-area:ev;font-size:var(--fs-foot);color:var(--ink-2);line-height:1.45;padding-top:3px}.dxd-ch{grid-area:ch;width:32px;height:40px;min-height:0;padding:0;border:0;background:none;color:var(--ink-3);display:grid;place-items:center}.dxd-ch svg{width:18px;height:18px}.dxd-ch[aria-expanded=true] svg{transform:rotate(90deg)}
  .dxd-p{display:grid;gap:var(--sp-2);padding:0 0 var(--sp-4)}.dxd-p>p{margin:0;font-size:var(--fs-foot);color:var(--ink-2)}.dxd-p .dxd-pick{display:none}
  .dx-thin{list-style:none;margin:0;padding:0}.dx-thin li{padding:7px 0;border-top:1px solid var(--line);font-size:var(--fs-foot)}.dx-thin b{font-size:var(--fs-body)}
  .dx-ah{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px}.dx-ah h2{font-size:var(--fs-t2)}.dx-ah h2 span{font-weight:400;color:var(--ink-2);font-size:var(--fs-body)}.dx-ah p{margin:0;color:var(--ink-2);font-size:var(--fs-foot)}
  .dx-do{margin:var(--sp-3) 0;padding:0;list-style:none;display:grid;gap:8px;font-size:var(--fs-body);line-height:1.45}.dx-do li{padding-left:12px;border-left:4px solid var(--def)}.dx-do small{color:var(--ink-2)}
  .dx-c3{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:var(--sp-3) var(--sp-5)}.dx-c3 h3{margin:0 0 4px;font-size:var(--fs-foot);color:var(--ink-2)}.dx-c3 ul{list-style:none;margin:0;padding:0;font-size:var(--fs-foot);line-height:1.5}.dx-c3 li{display:flex;gap:10px;justify-content:space-between;border-top:1px solid var(--line);padding:4px 0}.dx-c3 li span:last-child{text-align:right;color:var(--ink-2)}.dx-c3 li.few span:last-child{font-style:italic}
  .dx-rb{position:relative;display:block;height:10px;max-width:420px;margin:6px 0 16px;background:var(--surface-3);border-radius:5px}.dx-rb i{position:absolute;top:0;bottom:0;background:color-mix(in srgb,var(--def) 40%,var(--surface-3));border-radius:5px}.dx-rb b{position:absolute;top:-3px;bottom:-3px;width:4px;margin-left:-2px;border-radius:2px;background:var(--ink)}.dx-rb u{position:absolute;top:-4px;bottom:-4px;left:66.7%;width:1px;background:var(--ink-3)}.dx-rb u::after{content:"no effect";position:absolute;top:100%;left:50%;transform:translateX(-50%);white-space:nowrap;font-size:11px;color:var(--ink-2)}
  .dx-ch{display:flex;align-items:center;gap:var(--sp-2) var(--sp-3);flex-wrap:wrap}.dx-ch .actrow{margin-left:auto}.dx-fil{display:flex;flex-wrap:wrap;gap:var(--sp-2)}.dx-fil select{flex:1 1 130px;max-width:220px;min-width:0;min-height:40px;font-size:16px}
  .dx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(290px,100%),1fr));gap:var(--sp-3)}
  .dx-clip{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-m);overflow:hidden;min-width:0;margin:0}.dx-clip canvas{display:block;width:100%;aspect-ratio:16/10;background:#2b3038;cursor:pointer}.dx-clip .none{display:grid;place-items:center;aspect-ratio:16/10;padding:16px;text-align:center;background:var(--surface-3);color:var(--ink-2);font-size:var(--fs-foot)}
  .dx-clip figcaption{padding:8px 12px 10px;font-size:var(--fs-foot);display:grid;gap:3px;line-height:1.45}.dx-clip figcaption>span:first-child{display:flex;justify-content:space-between;gap:8px;font-size:var(--fs-body)}.dx-clip small{color:var(--ink-2)}.dx-clip a{display:inline-flex;align-items:center;min-height:32px;font-weight:600}
  .dx-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:4px;box-shadow:0 0 0 1px color-mix(in srgb,var(--ink) 25%,transparent)}
  .dx-v{font-weight:600}.dx-v.good{color:var(--good)}.dx-v.warn{color:var(--caution)}
  @container (max-width:820px){.dxd-row{grid-template-columns:22px minmax(0,1fr) 28px;grid-template-areas:"n who ch" ". val val" ". ev ev";gap:2px 10px}.dxd-row>.dxd-pick,.dxd-row>.dxd-rate{display:none}.dxd-p .dxd-pick{display:block}.dxd-n{text-align:left}.dx-seg{flex:1 1 100%}.dx-q select{max-width:none}}
  @media (pointer:coarse){.dx-next a,.dx-seg button,.dx-q select{min-height:44px}.dx :is(.dxd-who,.dx-thin,.dx-ah,.dx-c3) a{position:relative}.dx :is(.dxd-who,.dx-thin,.dx-ah,.dx-c3) a::after{content:"";position:absolute;inset:-14px -8px}.dx-c3 li{padding:10px 0}.dx-clip a{min-height:44px}.dxd-ch{width:40px;height:44px;margin-right:-8px}}
  @media print{.dx canvas,.dx-clip,.dx-q,.dx-next,.dx-ch{display:none!important}}`;
  function css() { if (!document.getElementById("dx-css")) { const s = document.createElement("style"); s.id = "dx-css"; s.textContent = CSS; document.head.appendChild(s); } }

  // ------------------------------------------------------------------ clips
  // The tracks of the clips are a file of their own (defense_clips.json, {episode id: clip}), fetched when the first clip is drawn.
  // Older data has them inside defense.json; without either they are cut out of the match's own file.
  const mCache = {}, cCache = {};
  function clipFromMatch(m, e) {            // same slice live/scouting.py embeds
    const hz = m.hz || 10, v0 = m.t_start - 0.5, step = 2, N = m.tracks[0].xy.length;
    const f0 = Math.max(0, Math.round((e.clip.v0 - v0) * hz)), f1_ = Math.min(N - 1, Math.round((e.clip.v1 - v0) * hz));
    const fr = []; for (let i = f0; i <= f1_; i += step) fr.push(i);
    const tracks = m.tracks.map(t => ({ team: t.team, al: t.alliance,
      xy: fr.map(i => t.obs[i] || (t.conf && t.conf[i] >= .5) ? t.xy[i] : null), q: fr.map(i => (t.conf ? t.conf[i] : 0) >= .5 ? 1 : 0) }));
    const shots = (m.shots || []).filter(s => s.origin && s.t >= e.clip.v0 && s.t <= e.clip.v1).map(s => {
      const l = s.landing || s.origin, sh = s.shooter || {};
      return [+(s.t - e.clip.v0).toFixed(2), Math.round(s.origin[0] * 100), Math.round(s.origin[1] * 100), Math.round(l[0] * 100), Math.round(l[1] * 100),
        { made: "m", missed: "x", pass: "p" }[s.outcome] || "u", sh.kind === "robot" ? sh.track_idx : -1, s.team ? 1 : 0];
    });
    return { hz: hz / step, t0: v0 + f0 / hz, tracks, shots, a: (e.a - f0) / step, b: (e.b - f0) / step };
  }
  async function getClip(ev, e) {
    if (e.clip.data) return e.clip.data;
    const all = await (cCache[ev] || (cCache[ev] = api(`${ev}/defense_clips.json`).catch(err => { if (!/\b404\b/.test(err.message)) delete cCache[ev]; return null; })));
    if (all && all[e.id]) return (e.clip.data = all[e.id]);
    const m = await (mCache[e.key] || (mCache[e.key] = api(`${ev}/m/${e.key}.json`).catch(err => { delete mCache[e.key]; throw err; })));
    return (e.clip.data = clipFromMatch(m, e));
  }

  function clipPlayer(cv, clip, e) {
    const ctx = cv.getContext("2d");
    const n = clip.tracks[0].xy.length, hz = clip.hz;
    const D = clip.tracks[e.d_k], T = clip.tracks[e.t_k];
    // viewport (broadcast orientation: u = LEN - x to the right, y down) around defender + target, 16:10
    let pts = [];
    for (const tr of [D, T]) for (let i = 0; i < n; i++) if (tr.xy[i]) pts.push([LEN - tr.xy[i][0] / 100, tr.xy[i][1] / 100]);
    if (!pts.length) pts = [[LEN / 2, WID / 2]];
    let u0 = Math.min(...pts.map(p => p[0])) - 2.2, u1 = Math.max(...pts.map(p => p[0])) + 2.2;
    let v0 = Math.min(...pts.map(p => p[1])) - 2.2, v1 = Math.max(...pts.map(p => p[1])) + 2.2;
    const AR = 1.6;
    let w = Math.max(u1 - u0, (v1 - v0) * AR, 7.5); let h = w / AR;
    if (h > WID) { h = WID; w = h * AR; }
    const cu = (u0 + u1) / 2, cvv = (v0 + v1) / 2;
    u0 = Math.min(Math.max(cu - w / 2, -0.3), LEN + 0.3 - w); v0 = Math.min(Math.max(cvv - h / 2, 0), WID - h);
    let W = 0, Hh = 0, sc = 1;
    const P = (x, y) => [((LEN - x) - u0) * sc, (y - v0) * sc];
    function size() {
      const dpr = window.devicePixelRatio || 1, cw = cv.clientWidth || 320;
      cv.width = Math.round(cw * dpr); cv.height = Math.round(cw / AR * dpr); W = cv.width; Hh = cv.height; sc = W / w;
    }
    size();
    let start = performance.now(), raf = 0, on = false, paused = false, pauseAt = 0;
    const loopN = n + Math.round(hz * 1.2);
    function draw(now) {
      if (cv.clientWidth && Math.abs(cv.clientWidth * (window.devicePixelRatio || 1) - W) > 2) size();
      const k = paused ? pauseAt : ((now - start) / 1000 * hz) % loopN, i = Math.min(n - 1, Math.floor(k)), fr = Math.min(1, k - i);
      ctx.fillStyle = "#2b3038"; ctx.fillRect(0, 0, W, Hh);
      if (FIELD.complete && FIELD.naturalWidth) {
        const iw = FIELD.naturalWidth, ih = FIELD.naturalHeight;
        ctx.globalAlpha = .55; ctx.drawImage(FIELD, u0 / LEN * iw, v0 / WID * ih, w / LEN * iw, h / WID * ih, 0, 0, W, Hh); ctx.globalAlpha = 1;
      }
      const pos = (tr, j) => { let a = tr.xy[j], h = j;           // hold the last known spot through short gaps (≤ 2 s)
        while (!a && h > 0 && j - h < 2 * hz) a = tr.xy[--h];
        if (!a) return null; if (h !== j) return [a[0] / 100, a[1] / 100]; const b = tr.xy[Math.min(n - 1, j + 1)] || a; return [(a[0] + (b[0] - a[0]) * fr) / 100, (a[1] + (b[1] - a[1]) * fr) / 100]; };
      const lw = Math.max(1, W / 320);
      // trails (3 s)
      clip.tracks.forEach((tr, ti) => {
        const hi = ti === e.d_k || ti === e.t_k;
        ctx.strokeStyle = ti === e.d_k ? C_D : ti === e.t_k ? C_T : (tr.al === "red" ? "#ff8589" : "#86b6ff");
        ctx.globalAlpha = hi ? .9 : .35; ctx.lineWidth = (hi ? 2 : 1.2) * lw; ctx.beginPath(); let pen = false;
        for (let j = Math.max(0, i - Math.round(3 * hz)); j <= i; j++) { const p = tr.xy[j]; if (!p) { pen = false; continue; } const [x, y] = P(p[0] / 100, p[1] / 100); pen ? ctx.lineTo(x, y) : ctx.moveTo(x, y); pen = true; }
        ctx.stroke(); ctx.globalAlpha = 1;
      });
      // shots in flight (1 s)
      const tnow = k / hz;
      for (const s of clip.shots) {
        const age = tnow - s[0]; if (age < 0 || age > 1.1) continue;
        const f = Math.min(1, age / 0.9), [ox, oy] = P(s[1] / 100, s[2] / 100), [lx, ly] = P(s[3] / 100, s[4] / 100);
        const isT = s[6] === e.t_k && s[7];
        ctx.strokeStyle = s[5] === "m" ? "#4ade80" : s[5] === "x" ? "#fb7185" : s[5] === "p" ? "#facc15" : "#94a3b8";
        ctx.globalAlpha = isT ? .95 : .35; ctx.lineWidth = (isT ? 1.8 : 1) * lw;
        ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox + (lx - ox) * f, oy + (ly - oy) * f); ctx.stroke(); ctx.globalAlpha = 1;
      }
      // robots
      const rs = 0.91 * sc / 2;
      clip.tracks.forEach((tr, ti) => {
        const p = pos(tr, i); if (!p) return;
        const [x, y] = P(p[0], p[1]), q = tr.q[i];
        ctx.fillStyle = q ? (tr.al === "red" ? "rgba(229,72,77,.85)" : "rgba(62,139,255,.85)") : "rgba(140,150,165,.6)";
        ctx.fillRect(x - rs, y - rs, 2 * rs, 2 * rs);
        if (ti === e.d_k || ti === e.t_k) { ctx.strokeStyle = ti === e.d_k ? C_D : C_T; ctx.lineWidth = 2.4 * lw; ctx.beginPath(); ctx.arc(x, y, rs * 1.75, 0, 7); ctx.stroke(); }
        ctx.fillStyle = "#fff"; ctx.font = `600 ${Math.max(9, rs * .95)}px system-ui`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(q && tr.team ? tn(tr.team) : "?", x, y);
      });
      // time bar: episode window shaded
      const by = Hh - 7 * lw, bh = 4 * lw;
      ctx.fillStyle = "rgba(0,0,0,.5)"; ctx.fillRect(0, by - 2 * lw, W, bh + 4 * lw);
      ctx.fillStyle = "rgba(250,204,21,.55)"; ctx.fillRect(clip.a / n * W, by, (clip.b - clip.a) / n * W, bh);
      ctx.fillStyle = "#fff"; ctx.fillRect(Math.min(i, n - 1) / n * W - lw, by - 2 * lw, 2 * lw, bh + 4 * lw);
      const rel = (k - clip.a) / hz;
      ctx.fillStyle = "rgba(0,0,0,.55)"; ctx.fillRect(4 * lw, 4 * lw, 74 * lw, 15 * lw);
      ctx.fillStyle = k >= clip.a && k <= clip.b ? C_T : "#e6edf3"; ctx.font = `600 ${10 * lw}px system-ui`; ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillText(`${rel >= 0 ? "+" : "−"}${Math.abs(rel).toFixed(1)} s${paused ? " ❚❚" : ""}`, 8 * lw, 11.5 * lw);
      if (on) raf = requestAnimationFrame(draw);
    }
    cv.onclick = () => { if (paused) { start = performance.now() - pauseAt / hz * 1000; paused = false; } else { pauseAt = ((performance.now() - start) / 1000 * hz) % loopN; paused = true; } if (!on) draw(performance.now()); };
    return {
      play() { if (!on) { on = true; raf = requestAnimationFrame(draw); } },
      stop() { on = false; cancelAnimationFrame(raf); },
      once() { draw(performance.now()); },
    };
  }

  // ------------------------------------------------------------------ page
  async function page(ev, target, root) {
    css();
    const here = CS.here(), base = `#/${ev}/selection/defense`;
    const [d, e, scd, sched] = await Promise.all([api(`${ev}/defense.json`), api(`${ev}/event.json`).catch(() => null), scoutData(ev), api(`${ev}/schedule.json`).catch(() => null)]);
    if (!here()) return;
    const team = /^frc\d{1,5}[A-Z]?$/.test(target) ? target : "", us = (sched && sched.team) || "", T = Object.fromEntries(((e && e.teams) || []).map(t => [t.key, t])), nick = k => (T[k] || {}).nickname || "";
    const eps = d.episodes || [], G = d.global || {}, TM = d.teams_meta || {}, EVR = TM.event || null, P = d.params || {}, RET = Object.fromEntries((d.teams || []).filter(t => t.retention).map(t => [t.team, t.retention]));
    const sc = k => (scd && scd.by[k]) || {}, tracked = k => (sc(k).coverage || {}).n || 0, rate = k => { const r = sc(k).rating || {}; return r.blend == null ? "" : `<b>${n0(r.blend)}</b> ±${n0(r.sd)}`; };
    const cap = t => t.charAt(0).toUpperCase() + t.slice(1), and = l => l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`;

    // ---- what defense does here at all. Below 3 episodes with points at stake there is no number (MATCH-17, SETUP-11), and an
    // interval that includes "no effect" says so
    const nT = G.tested ?? 0, ci = EVR ? [EVR.lo, EVR.hi] : G.ratio_ci || null, est = EVR ? EVR.est : G.ratio, none = nT < 3 || est == null, clearEv = !none && ci && ci[1] < 1;
    const evHelp = `<span class="hl"><b>An episode</b> is a robot staying within ${P.radius_m ?? 1.5} m of an opponent in that opponent's scoring area for ${P.min_s ?? 2} s or more. We compare what the opponent scored then with what it usually scores in a window as long when nobody is near it.</span>
      <span class="hl"><b>Points denied</b> = expected minus scored, added up and divided by the matches we tracked. With about ${n0(nT / Math.max(1, Object.keys(d.defenders || {}).length))} episodes a robot this is a hint, not a measurement: ${TM.discoveries ? `${TM.discoveries} of ${TM.tests} team results are` : "no team's result is"} clear of chance.</span>
      <span class="hl"><b>This event:</b> ${G.n ?? 0} episodes in ${(d.matches || []).length} tracked matches, ${nT} with at least 2 points at stake, ${G.succ ?? 0} where the robot scored clearly less.${G.placebo ? ` The same test on moments without a defender calls ${pc(G.placebo.rate)} of them "clearly less" by chance.` : ""}</span>`;
    const evLine = `${none ? `Too few defended moments (${nT}) to say how much defense slows robots here. The clips are examples, not proof.` : `Overall, a defended robot still scores <b>${pc(est)}</b> of its usual${ci ? ` (somewhere from ${pc(ci[0])} to ${pc(ci[1])})` : ""}${clearEv ? "." : ", so defense has no clear effect yet at this event. Use this page to find clips, not as proof."}`} ${CS.help(evHelp, "How we measure defense")}`;

    // our next match's opponents first: that is who the drive team asks about
    const nxt = us && ((sched && sched.matches) || []).filter(m => !m.played && (m.red.includes(us) || m.blue.includes(us)))[0], opp = nxt ? (nxt.red.includes(us) ? nxt.blue : nxt.red) : [];
    const targets = Object.keys(d.targets || {}).filter(k => k !== us).sort((a, b) => teamNoOrder(tn(a), tn(b))), one = team || target === "team";
    root.innerHTML = `<div class="dx">${dataBanner(scd)}
      <div class="dx-q"><div class="mv-seg dx-seg" role="radiogroup" aria-label="Question"><button type="button" role="radio" aria-checked="${!one}" data-do="mode" data-v="">Best defenders</button><button type="button" role="radio" aria-checked="${!!one}" data-do="mode" data-v="team">How to defend a team</button></div>
        ${one ? `<label class="vh" for="dxTeam">Team to defend</label><select id="dxTeam"><option value="">Choose a team</option>${targets.map(k => `<option value="${H(k)}"${team === k ? " selected" : ""}>${tn(k)} ${H(nick(k))}</option>`).join("")}</select>` : ""}</div>
      ${one && opp.length ? `<div class="dx-next">Against us in ${H(nxt.short || shortKey(nxt.key))}: ${opp.map(k => `<a href="${base}/${H(k)}"${k === team ? ' aria-current="page"' : ""}>${tn(k)}</a>`).join("")}</div>` : ""}
      <div id="dxAnswer"></div><p class="dx-say">${evLine}</p><section id="dxClips"></section></div>`;
    const box = root.querySelector("#dxAnswer"), clips = root.querySelector("#dxClips");

    // ---- clips play while they are on screen
    const obs = new IntersectionObserver(l => l.forEach(x => { const p = x.target.__player; if (p) x.isIntersecting ? p.play() : p.stop(); }), { rootMargin: "100px" });
    const stop = el => el && el.querySelectorAll("canvas").forEach(c => { if (c.__player) c.__player.stop(); obs.unobserve(c); });
    cleanup.push(() => { obs.disconnect(); stop(root); });
    /** a side of the field as the defended robot's own drivers see it, said with whose drivers those are */
    const seat = (s, k, it) => /left|right/.test(s) ? `${k === us ? "our" : `${it || tn(k) + "'s"} drivers'`} ${s}` : "in the middle";
    const place = x => `${x.zone}${x.side ? `, ${seat(x.side, x.target)}` : ""}`;
    const result = x => { const ef = x.effect, m = ef.metric === "attempts" ? "att" : ef.metric === "points" ? "pts" : ""; return !m ? "Too little at stake to judge." : `${m === "pts" ? `Scored ${n0(ef.pts_obs)}` : `Took ${n0(ef.att_obs)} shots (its hub was off)`}, we expected ${n0(ef[m + "_exp"])}${ef[m + "_ci"] ? ` (${n0(ef[m + "_ci"][0])} to ${n0(ef[m + "_ci"][1])})` : ""}.`; };
    const verd = x => { const [t, c] = VERD[x.verdict] || [x.verdict, ""]; return `<span class="dx-v ${c}">${H(cap(t))}${x.sig ? ", clear of chance" : ""}</span>`; };
    const card = x => `<figure class="dx-clip"><canvas data-id="${H(x.id)}" title="Tap to pause" role="img" aria-label="Replay from above: ${tn(x.defender)} defends ${tn(x.target)}"></canvas><figcaption><span><span><i class="dx-dot" style="background:${C_D}"></i><b>${tn(x.defender)}</b> on <i class="dx-dot" style="background:${C_T}"></i><b>${tn(x.target)}</b></span><small>${H(x.m)}, ${matchClock(x.t_match)}</small></span>
      <span>${result(x)} ${verd(x)}</span><small>${H(cap(HOW[x.method] || x.method))} for ${n0(x.dur)} s, ${H(place(x))}, ${H(PERIOD[x.shift] || x.shift)}${x.double ? ", two defenders" : ""}${x.maybe_collecting ? ". Maybe only collecting FUEL there" : ""}</small><a href="#/${ev}/m/${H(x.key)}?t=${f1(x.clip.v0)}&r=${+x.d_k}">Watch it on the video</a></figcaption></figure>`;
    const mount = el => el && el.querySelectorAll("canvas[data-id]").forEach(async cv => {
      const x = !cv.__player && eps.find(y => y.id === cv.dataset.id); if (!x) return; cv.__player = { play() { }, stop() { }, once() { } };
      try { const c = await getClip(ev, x); if (!cv.isConnected) return; cv.__player = clipPlayer(cv, c, x); cv.__player.once(); obs.observe(cv); }
      catch (err) { if (cv.isConnected) cv.outerHTML = `<div class="none">${navigator.onLine === false || (CS.sync && CS.sync.online === false) ? "This clip isn't saved on this device. It loads when the connection is back." : "This clip couldn't be loaded."}</div>`; }
    });
    const byDenied = l => [...l].sort((a, b) => (b.effect.denied ?? -1e9) - (a.effect.denied ?? -1e9));

    // ================================================================ best defenders
    const TAG = `<span class="dx-tag"${tipA("An assumption, not a measurement: no robot's defense is clear of chance yet. Read it as a pointer to its clips.")}>assumption</span>`;
    const DEF = Object.entries(d.defenders || {}).map(([k, p]) => { const n = tracked(k) || (p.matches || []).length; return { k, p, n, v: n && p.denied != null ? p.denied / n : null, mine: byDenied(eps.filter(x => x.defender === k)) }; })
      .filter(r => r.p.n).sort((a, b) => (b.v ?? -99) - (a.v ?? -99));
    const able = DEF.filter(r => (r.p.tested || 0) >= 3 && r.v > 0), rest = DEF.filter(r => !able.includes(r)), most = Math.max(1, ...able.map(r => r.v)), shown = {}, open = new Set();
    let good = able, gone = new Set();          // good: the ones still free. Once alliance selection runs, captains and picked robots leave the list
    const ways = p => and(Object.entries(p.methods || {}).filter(([, c]) => c).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([m]) => HOW[m] || m));
    const evidence = r => { const p = r.p, m = (p.matches || []).length; return `Defended in ${m} of ${many(r.n, "tracked match", "tracked matches")}${ways(p) ? `, mostly ${H(ways(p))}` : ""}. ${(p.tested || 0) >= 3 ? `Robots it guarded scored ${pc(p.ratio)} of what we expected${p.ci ? ` (${pc(p.ci[0])} to ${pc(p.ci[1])})` : ""}.` : p.tested ? `Only ${many(p.tested, "episode")} with points at stake: too few to judge.` : "No episode with points at stake, so nothing to judge."}`; };
    const picks = k => k === us ? `<span class="dx-tag">us</span>` : `<span class="dxd-pick" data-pb="${H(k)}"></span>`;
    const row = (r, i) => { const { k } = r, on = open.has(k); return `<li class="dxd" data-k="${H(k)}"><div class="dxd-row" data-do="open"><span class="dxd-n">${i + 1}</span><span class="dxd-who"><a href="#/${ev}/t/${H(k)}">${tn(k)}</a><span>${H(nick(k))}</span>${k === us ? '<span class="dx-tag">us</span>' : ""}</span>
      <span class="dxd-val"><b>${f1(r.v)}</b><small>points denied a match ${TAG}</small><i style="--w:${Math.max(3, r.v / most * 100).toFixed(0)}%" aria-hidden="true"></i></span><span class="dxd-rate">${rate(k)}<br>event rank ${(T[k] || {}).rank ?? "–"}</span>${k === us ? "" : picks(k)}
      <button type="button" class="dxd-ch" data-do="open" aria-expanded="${on}" aria-label="Clips of ${tn(k)}">${CS.icon("chevR")}</button><span class="dxd-ev">${evidence(r)}</span></div>${on ? panel(r) : ""}</li>`; };
    const panel = r => { const n = shown[r.k] || 3, tg = Object.entries(r.p.targets || {}).sort((a, b) => b[1] - a[1]); return `<div class="dxd-p"><p>Our rating ${rate(r.k) || "–"}, event rank ${(T[r.k] || {}).rank ?? "–"}. ${many(r.p.tested || 0, "episode")} with points at stake, ${n0(r.p.secs)} s in all${r.p.succ ? `; its target scored clearly less in ${r.p.succ}` : ""}. Guarded ${tg.map(([t, c]) => `<a href="${base}/${H(t)}">${tn(t)}</a>${c > 1 ? ` (${c} times)` : ""}`).join(", ") || "nobody"}.</p>${k2(r.k)}<div class="dx-grid">${r.mine.slice(0, n).map(card).join("")}</div>${r.mine.length > n ? `<div class="actrow"><button type="button" data-do="more" data-k="${H(r.k)}">Show ${Math.min(6, r.mine.length - n)} more of ${r.mine.length}</button></div>` : ""}</div>`; };
    const k2 = k => k === us ? "" : `<div>${picks(k)}</div>`;
    function defenders() {
      stop(box); gone = goneNow(); good = able.filter(r => !gone.has(r.k)); const off = able.filter(r => gone.has(r.k));
      box.innerHTML = DEF.length ? `<section class="card"><h2>Best defenders${gone.size ? " still free" : ""}</h2>${off.length ? `<p class="dx-say" style="margin:4px 0 0">Already in an alliance: ${off.map(r => `<a href="#/${ev}/t/${H(r.k)}">${tn(r.k)}</a>`).join(", ")}.</p>` : ""}${good.length ? `<ol class="dx-list">${good.map(row).join("")}</ol>` : `<p class="muted">${off.length ? "None of the robots still free has shown it can defend." : "Nobody has 3 defended episodes with points at stake yet."}</p>`}</section>
        ${rest.length ? `<details class="fold card" style="margin-top:12px"><summary><b>Also seen defending (${rest.length})</b><span class="fold-s">too few episodes, or no sign that it helped</span></summary><ul class="dx-thin">${rest.map(r => `<li><a href="#/${ev}/t/${H(r.k)}"><b>${tn(r.k)}</b></a> ${H(nick(r.k))}${r.k === us ? " (us)" : gone.has(r.k) ? " (already in an alliance)" : ""}: ${evidence(r)}</li>`).join("")}</ul></details>` : ""}` : `<div class="empty"><b>No defense seen yet</b>Defense is found in tracked matches, so it shows up as more of them are tracked.</div>`;
      wire();
    }
    const goneNow = () => { const p = CS.picksNow && CS.picksNow(ev); return p && p.taken.size ? CS.gone(ev) : new Set(); };
    const wire = () => { root.querySelectorAll("[data-pb]").forEach(s => { const b = CS.pickButtons(ev, s.dataset.pb, { compact: true }); b.classList.add("dxd-pick"); s.replaceWith(b); }); mount(box); };
    function redraw(k) { const li = box.querySelector(`.dxd[data-k="${k}"]`), i = good.findIndex(r => r.k === k), had = li.contains(document.activeElement); stop(li); li.outerHTML = row(good[i], i); wire(); if (had) box.querySelector(`.dxd[data-k="${k}"] .dxd-ch`).focus({ preventScroll: true }); }

    // ================================================================ how to defend one team
    // the sentences on where it drives and how it shoots come from the worker (live/scouting.py); what was tried is told below
    const tips = l => (l || []).filter(t => !/^(Undefended|Pin |Contact |Shadow |Zone-denial |Most effective|Never defended)/.test(t)).map(t => adviceText(t, team === us ? "us" : ""));
    const tried = (o, name) => Object.entries(o || {}).filter(([, p]) => p.n).sort((a, b) => (b[1].tested >= 3) - (a[1].tested >= 3) || (a[1].ratio ?? 9) - (b[1].ratio ?? 9)).map(([m, p]) => `<li class="${(p.tested || 0) < 3 ? "few" : ""}"><span>${H(name(m))}</span><span>${p.tested ? `scored ${pc(p.ratio)}, ${many(p.tested, "try", "tries")}` : `${many(p.n, "try", "tries")}, nothing at stake`}</span></li>`).join("");
    /** the answer: {head, basis: "measured" | "assumption" | "", do: [...]}; also what Copy sends to the drive team */
    function plan(k) {
      const t = (d.targets || {})[k] || {}, R = t.received || {}, B = t.baseline || {}, rr = RET[k], ppm = B.pts_per_active_s != null ? B.pts_per_active_s * 60 : null, sure = !!(rr && rr.significant), use = EVR || (G.ratio != null && nT >= 3 ? { est: G.ratio } : null);
      const head = sure && rr.est < 1 ? `Defense works on ${tn(k)}: it keeps only ${pc(rr.est)} of its scoring (${pc(rr.lo)} to ${pc(rr.hi)}).` : rr ? `No clear answer yet: when defended, ${tn(k)} scored ${pc(rr.est)} of its usual, but that could be anything from ${pc(rr.lo)} to ${pc(rr.hi)}.` : R.n ? `${tn(k)} was defended only ${many(R.n, "time")} in the matches we tracked: too few to say if it works.` : `Nobody has defended ${tn(k)} in the matches we tracked.`;
      const worth = ppm == null ? "" : `Left alone it scores about ${n0(ppm)} points a minute while its hub is on${ppm < 10 ? ": probably not worth a defender" : ""}.`;
      return { t, R, rr, sure, head, basis: sure ? "measured" : "assumption", lines: [worth, ...tips(t.advice), !sure && use ? `Plan with the whole event's number: a defended robot keeps about ${pc(use.est)} of its scoring (assumption).` : ""].filter(Boolean) };
    }
    const planText = k => { const p = plan(k); return [`How to defend ${tn(k)} ${nick(k)}`, p.head, ...p.lines.map(l => `- ${l}`)].join("\n"); };
    function answer() {
      const p = plan(team), defs = (p.t.defenders || []).filter(x => x.n).sort((a, b) => (b.tested >= 3) - (a.tested >= 3) || (b.denied || 0) - (a.denied || 0)), X = v => Math.max(0, Math.min(100, v / 1.5 * 100)).toFixed(1);
      if (!(d.targets || {})[team]) { box.innerHTML = `<div class="empty"><b>Nothing tracked on ${tn(team)} yet</b>Its page may still help: <a href="#/${ev}/t/${H(team)}">${tn(team)} ${H(nick(team))}</a>.</div>`; return; }
      box.innerHTML = `<section class="card"><div class="dx-ah"><h2>How to defend ${tn(team)} <span>${H(nick(team))}</span></h2><p>Our rating ${rate(team) || "–"}, event rank ${(T[team] || {}).rank ?? "–"} · <a href="#/${ev}/t/${H(team)}">Full team page</a></p></div>
        <ul class="dx-do">${p.lines.map(l => `<li>${H(l)}</li>`).join("")}</ul>
        <p style="margin:0"><b>${H(p.head)}</b> <span class="dx-tag${p.sure ? " measured" : ""}">${p.sure ? "measured" : p.rr ? "not clear of chance" : "too few episodes"}</span></p>${p.rr ? `<span class="dx-rb" aria-hidden="true"><i style="left:${X(p.rr.lo)}%;width:${Math.max(1, X(p.rr.hi) - X(p.rr.lo)).toFixed(1)}%"></i><u></u><b style="left:${X(p.rr.est)}%"></b></span>` : ""}
        ${p.R.n ? `<div class="dx-c3" style="margin-top:14px"><div><h3>What was tried</h3><ul>${tried(p.t.by_method, m => TRY[m] || cap(m))}</ul></div><div><h3>Where</h3><ul>${tried(p.t.by_zone, z => cap(z.replace(/ (left|right|center|middle)$/, (_, s) => `, ${seat(s, team, "its")}`)))}</ul></div>
          <div><h3>Who defended it</h3><ul>${defs.slice(0, 6).map(x => `<li class="${(x.tested || 0) < 3 ? "few" : ""}"><span><a href="#/${ev}/t/${H(x.team)}">${tn(x.team)}</a> ${H(nick(x.team))}</span><span>${x.tested ? `scored ${pc(x.ratio)}, ${many(x.tested, "try", "tries")}` : many(x.n, "try", "tries")}</span></li>`).join("")}</ul></div></div><p class="dx-say" style="margin:8px 0 0">Scored = share of what we expected it to score in those moments. <i>Slanted: fewer than 3 tries, so a single lucky moment can decide it.</i></p>` : ""}
        <div class="actrow" style="margin-top:12px"><button type="button" data-do="copy">${CS.icon("copy")}Copy</button><button type="button" data-do="share">${CS.icon("share")}Share</button><button type="button" data-do="print">${CS.icon("print")}Print</button></div></section>`;
    }
    /** nobody chosen: whom defense slowed most, with the honest range next to it */
    function overview() {
      const l = Object.entries(RET).filter(([k]) => k !== us && (d.targets || {})[k]).sort((a, b) => a[1].est - b[1].est);
      box.innerHTML = `<section class="card"><h2>Who was slowed down most</h2>${l.length ? `<p class="dx-say" style="margin:4px 0 6px">${l.some(([, r]) => r.significant) ? "" : "None of these is clear of chance yet. "}Pick a team for the full answer.</p><ul class="dx-thin">${l.slice(0, 10).map(([k, r]) => `<li><a href="${base}/${H(k)}"><b>${tn(k)}</b></a> ${H(nick(k))}: scored ${pc(r.est)} of its usual when defended (${pc(r.lo)} to ${pc(r.hi)}), ${r.n_testable} episodes${r.significant ? ' <span class="dx-tag measured">measured</span>' : ""}</li>`).join("")}</ul>` : `<p class="muted" style="margin-bottom:0">No team has 3 defended episodes with points at stake yet. Choose a team to see what we know about it.</p>`}</section>`;
    }

    // ---- the clips under the answer: the best three, then all of them with filters
    const F = { zone: "", shift: "", method: "", verdict: "" }; let all = false, upto = 3;
    const pool = byDenied(team ? eps.filter(x => x.target === team) : eps), uniq = f => [...new Set(pool.map(f))].filter(Boolean).sort();
    const FL = [["method", "Any way", x => x.method, v => cap(HOW[v] || v)], ["zone", "Any place", place, cap], ["shift", "Any period", x => x.shift, v => cap(PERIOD[v] || v)], ["verdict", "Any result", x => x.verdict, v => cap((VERD[v] || [v])[0])]];
    function drawClips() {
      const l = pool.filter(x => FL.every(([k, , g]) => !F[k] || g(x) === F[k])); stop(clips);
      clips.innerHTML = !pool.length ? "" : `<div class="dx-ch"><h2>${team ? `Watch ${tn(team)} being defended` : "The strongest episodes"} ${CS.help(`Seen from above. <i class="dx-dot" style="background:${C_D}"></i><b>Blue ring</b>: the defender. <i class="dx-dot" style="background:${C_T}"></i><b>Yellow ring</b>: the robot it guards. The yellow strip under the clip is the episode. Tap a clip to pause it.`, "How to read a clip")}</h2>
        <div class="actrow">${all ? `<button type="button" data-do="csv">Spreadsheet</button><button type="button" data-do="less">Show fewer</button>` : pool.length > 3 ? `<button type="button" data-do="all">All ${pool.length} episodes</button>` : ""}</div></div>
        ${all ? `<div class="dx-fil" style="margin-top:10px">${FL.map(([k, any, g, name]) => `<select data-f="${k}" aria-label="${any}"><option value="">${any}</option>${uniq(g).map(v => `<option value="${H(v)}"${F[k] === v ? " selected" : ""}>${H(name(v))}</option>`).join("")}</select>`).join("")}</div>` : ""}
        <div class="dx-grid" style="margin-top:10px">${l.slice(0, upto).map(card).join("") || `<p class="muted">No episode like that.</p>`}</div>${all && l.length > upto ? `<div class="actrow" style="margin-top:10px"><button type="button" data-do="page">Show ${Math.min(12, l.length - upto)} more of ${l.length}</button></div>` : ""}`;
      mount(clips);
    }
    const csv = () => [["Match", "Seconds into the match", "Clock", "Period", "Defender", "Target", "How", "Place", "Duration s", "Points", "Points expected", "Low", "High", "Shots", "Shots expected", "Points denied", "Result", "p", "q", "Contact s", "Pushed m"],
      ...pool.map(x => { const q = x.effect; return [x.m, f1(x.t_match), matchClock(x.t_match), x.shift, tn(x.defender), tn(x.target), x.method, place(x), f1(x.dur), q.pts_obs ?? "", q.pts_exp ?? "", (q.pts_ci || [])[0] ?? "", (q.pts_ci || [])[1] ?? "", q.att_obs ?? "", q.att_exp ?? "", q.denied ?? "", (VERD[x.verdict] || [x.verdict])[0], (q.metric === "attempts" ? q.att_p : q.pts_p) ?? "", q.q ?? "", (x.feat || {}).contact_s ?? "", (x.disp || {}).pushed_m ?? ""]; })];
    const DO = {
      mode(b) { location.hash = b.dataset.v ? `${base}/team` : base; }, open(b) { const k = b.closest(".dxd").dataset.k; if (open.has(k)) open.delete(k); else open.add(k); redraw(k); }, more(b) { const k = b.dataset.k; shown[k] = (shown[k] || 3) + 6; redraw(k); },
      copy(b) { CS.copy(planText(team), b); }, share(b) { CS.share({ title: `How to defend ${tn(team)}`, text: planText(team), hash: `${base}/${team}` }, b); }, print() { CS.print(box.querySelector(".card"), `How to defend ${tn(team)}, ${(e && e.name) || ev}`); },
      all() { all = true; upto = 12; drawClips(); }, less() { all = false; upto = 3; FL.forEach(f => { F[f[0]] = ""; }); drawClips(); }, page() { upto += 12; drawClips(); }, csv() { CS.csv(`${ev}-defense${team ? "-" + tn(team) : ""}`, csv()); },
    };
    root.onclick = x => { const b = x.target.closest("[data-do]"), a = x.target.closest("a, button, [data-tip]"); if (b && root.contains(b) && (!a || a === b || !b.contains(a))) DO[b.dataset.do](b); };
    root.onchange = x => { const s = x.target; if (s.id === "dxTeam") location.hash = `${base}/${s.value || "team"}`; else if (s.dataset.f) { F[s.dataset.f] = s.value; upto = 12; drawClips(); const f = clips.querySelector(`[data-f="${s.dataset.f}"]`); if (f) f.focus(); } };
    const again = () => root.querySelectorAll("canvas").forEach(c => c.__player && c.__player.once());
    addEventListener("resize", again); cleanup.push(() => removeEventListener("resize", again)); FIELD.complete || FIELD.addEventListener("load", again, { once: true });
    if (team) answer(); else if (one) overview(); else {
      defenders(); const onPicks = x => { if (x.detail && x.detail.ev !== ev) return; const g = goneNow(); if (g.size !== gone.size || [...g].some(k => !gone.has(k))) defenders(); };
      document.addEventListener("cs:picklist", onPicks); cleanup.push(() => document.removeEventListener("cs:picklist", onPicks)); CS.picks(ev).then(() => here() && onPicks({}), () => { });
    }
    drawClips();
  }

  CS.defensePane = page;
})();
