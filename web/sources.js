"use strict";
// sources.js: Video setup (admins). Loaded when the page is opened (index.html data-lazy="sources").
//   #/<ev>/sources                           what gets tracked: the event's streams, uploads and recordings, each with its state in words
//   #/<ev>/sources/calib/<camera>[/<video>]  set a camera up by hand, step by step (camera: overhead | station_red | station_blue;
//                                            video: a source id, or "uploads")
//   #/<ev>/sources/layout[/<video>]          the boxes on a video's picture (field, graphics to ignore, station cameras)
// CS.liveRecorder: the recorder's state in words, for the Dashboard too.
// Talks only to the API (server/routers/sources.py, /app/v1/events/<ev>/...); heavy steps are jobs it polls.
(function () {
  const KCOL = { field: "#2dd4ee", overhead: "#a78bfa", station_red: "#ff5a5f", station_blue: "#3e8bff", clock: "#51cf66",
                 scoreboard: "#ffd43b", mask: "#ff922b", inset: "#cc5de8" };
  const KSHORT = { field: "Field area", overhead: "Overhead picture", station_red: "Red station cam", station_blue: "Blue station cam",
                   clock: "Clock", scoreboard: "Score bar", mask: "Ignore this", inset: "Other inset" };
  const TARGETS = { overhead: "The camera over the field", station_red: "Red station camera", station_blue: "Blue station camera" };
  const h = s => esc(s);
  const when = ts => ts ? CS.fmtWhen(ts, { day: true }) : "–";
  // security audit: only http(s) URLs are links; file paths, javascript:, data: etc. are plain escaped text
  const safe = u => CS.safeHref ? CS.safeHref(u) : (/^https?:\/\//i.test(u || "") ? u : null);
  const urlHtml = u => { const ok = safe(u); return ok ? `<a href="${h(ok)}" target="_blank" rel="noopener noreferrer">${h(u)}</a>` : `<span>${h(u)}</span>`; };
  const A = (...a) => CS.app(...a);
  // (a job's own error, or why this role can't: the server's words; anything without an answer: not connected)
  const errMsg = e => e && !e.job && e.status !== 403 && CS.writeErr ? CS.writeErr(e) : (e && e.message) || String(e);
  const enc = encodeURIComponent;

  // tool output (yt-dlp, ffmpeg) -> one plain sentence; the raw text stays behind a "Details" disclosure (SETUP-25).
  // First match wins: "could not resolve …: The channel is not currently live" is "not live", not "unreachable".
  const PLAIN = [
    [/not (currently )?live|is offline|is_upcoming|will begin in|premieres in|live event will begin|this live event has ended|stream (is )?over/i,
      "The stream isn't live right now: try again during the event, or use a recording of it."],
    [/\b(404|410)\b|not found|HTTP Error 4\d\d|Server returned 4\d\d|does not exist/i,
      "Couldn't open the video: its address answers “not found”. Check the link."],
    [/not a bot/i, "YouTube is refusing the server's downloads for now (its bot check): try again later, or update yt-dlp (Admin → Status)."],
    [/private video|sign in to confirm|members-only|age-restricted|requires (a )?log ?in|HTTP Error 403|Server returned 403/i,
      "The video can't be read without a sign-in (private, members-only or age-restricted): use a public stream or recording."],
    [/unsupported url|no video formats|unable to extract|is not a valid url|invalid data found|could not find codec/i,
      "Cyber-Scout can't read this link as a video: use a YouTube or Twitch link of the stream, or a recording."],
    [/cannot resolve|name or service not known|name resolution|getaddrinfo|timed? ?out|connection (refused|reset)|unreachable|network is/i,
      "Couldn't reach the video from the server: check the link and the server's internet connection."],
    [/frame grabs? failed|could not read enough frames|could not grab|no frames?\b/i, "Couldn't read frames from this video."],
  ];
  const TECH = /ERROR:|\[[\w#:@ .-]+\]|Traceback|Errno|0x[0-9a-f]{6,}|\bffmpeg\b|yt-dlp|HTTP Error/i;
  function plainErr(e) {
    const raw = typeof e === "string" ? e : errMsg(e), hit = PLAIN.find(([re]) => re.test(raw));
    if (hit) return { text: hit[1], raw };
    return TECH.test(raw) ? { text: "Something went wrong reading the video.", raw } : { text: raw, raw: null };
  }
  const errHtml = e => { const p = plainErr(e);
    return `<span>${h(p.text)}</span>${p.raw ? ` <details class="vd-det"><summary>Details</summary><code>${h(p.raw)}</code></details>` : ""}`; };
  // ---- calibration in plain words.  New fits carry their own verdict + reasons (live/calibrate.py report()); these
  // translate the raw texts that still arrive: older wizard states and job errors, the job runner's hints.
  // calib-plain:start (tests/test_calib_robust.py runs this block in node)
  const CAL_PLAIN = [
    [/need more correspondences \((\d+) points?\)/i, m => `Not enough to fit the camera (${m[1]} tag corners and points): it needs at least 2 AprilTags, or field lines or points clicked by hand.`],
    [/pose initiali[sz]ation failed/i, "Couldn't find a camera position that fits these AprilTags and points together: one of them is probably on the wrong spot or has the wrong name. Leave one out, or click field lines."],
    [/unknown source (None|null|undefined)?\s*$/i, "No video is set as the main (wide) view of this event yet: add the event's stream or video on the Video setup page first."],
    [/unknown source (\S+)/i, m => `This video (${m[1]}) isn't one of the event's videos any more: reload this page.`],
    [/expired \(no job runner picked it up\)/i, "This server's tracker isn't taking video jobs. Is it running? Admin → Status says."],
    [/waiting for the worker's video job runner|sources\.job_loop/i, "waiting for this server's tracker to pick it up (Admin → Status says if it runs)"],
    [/^run detect \+ fit first|no fitted camera yet/i, "Fit the camera first, then save it."],
    [/^run detect first/i, "Read the video first."],
    [/large residuals: some point is probably mislabelled/i, "Some AprilTags or points don't line up with the fit (over 4 px): one is probably on the wrong spot, has moved, or has the wrong name."],
    [/few correspondences/i, "Few AprilTags or points to fit: check the grid over the whole field."],
    [/all tags are on one flat face/i, "All the AprilTags found are on one flat face, so the camera's distance and lens can't be worked out: click field lines or points elsewhere on the field."],
    [/camera below 0\.5 m/i, "The camera comes out below 0.5 m: a clicked point is probably on the wrong spot."],
    [/^could not read (enough )?frames/i, "Couldn't read any frames from this video."],
    [/^no video for this source yet/i, "This video has nothing to read yet (no match upload found for it)."],
  ];
  function calPlain(t) {
    const s = String(t == null ? "" : t);
    for (const [re, out] of CAL_PLAIN) { const m = s.match(re); if (m) return typeof out === "function" ? out(m) : out; }
    return s;
  }
  // calib-plain:end
  const calErrHtml = e => { const raw = typeof e === "string" ? e : errMsg(e), t = calPlain(raw);
    return t !== raw ? `<span>${h(t)}</span>` : errHtml(raw); };
  // the first check of a pasted link, before any request (mirrors live/sources.py _checked / link_problem; the
  // server stays the judge): YouTube / Twitch links, a direct .mp4 / .m3u8 address, or a file on the server
  const LINK_EG = "e.g. youtube.com/@FIRSTWashington/live or twitch.tv/firstwa_red1";
  const MEDIA_EXT = /\.(m3u8|mp4|m4v|mov|mkv|webm|ts|flv)$/i;
  function linkProblem(v) {
    const u = (v || "").trim();
    if (!u) return "Paste a link first.";
    if (u.startsWith("/") || /^[A-Za-z0-9_-]{11}$/.test(u)) return "";
    if (/\s/.test(u) && !/^https?:\/\//i.test(u)) return `That isn't a link. Paste the event's stream or video link, ${LINK_EG}.`;
    let x;
    try { x = new URL(/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : "https://" + u); } catch (e) { return "That link isn't valid: copy it again from the browser's address bar."; }
    const host = x.hostname.replace(/^(www|m)\./, "");
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return x.pathname.length > 1 || x.searchParams.get("v") || x.searchParams.get("list") ? ""
      : "That YouTube link doesn't point at a stream, video, playlist or channel. Open the stream on YouTube and copy the address from there, e.g. youtube.com/@FIRSTWashington/live or a youtube.com/watch?v=… link.";
    if (/(^|\.)twitch\.tv$/.test(host)) return x.pathname.length > 1 ? ""
      : "That Twitch link doesn't name a channel or a video: use twitch.tv/<channel> (e.g. twitch.tv/firstwa_red1) or twitch.tv/videos/<number>.";
    if (!/^https?:$/.test(x.protocol) || !/^[a-z]+:\/\//i.test(u)) return `${host && host.includes(".") ? host + " isn't YouTube or Twitch" : "That isn't a YouTube or Twitch link"}. Paste the event's stream or video link, ${LINK_EG}.`;
    return MEDIA_EXT.test(x.pathname) ? "" : `${host} isn't YouTube or Twitch. Paste the event's stream or video link from YouTube or Twitch (a direct video address ending in .mp4 or .m3u8 works too).`;
  }
  /** a form's field error: under the field, in the error colour, the field marked invalid (SETUP-6) */
  function fieldErr(f, t) {
    const inp = f.querySelector("input[name=u]"), m = f.querySelector(".vd-ferr"); if (!m) return;
    m.innerHTML = t ? (typeof t === "string" ? h(t) : t.status && t.status < 500 ? h(errMsg(t)) : errHtml(t)) : ""; m.hidden = !t;
    if (t) { inp.setAttribute("aria-invalid", "true"); inp.focus(); } else inp.removeAttribute("aria-invalid");
  }
  async function job(ev, start, status) {
    let j = await start;
    const t0 = Date.now();
    while (j.state === "queued" || j.state === "running") {
      if (status) status(j.state === "queued" ? (j.hint || "Waiting for its turn…") : `Working: ${Math.round((Date.now() - t0) / 1000)} s`);
      await new Promise(r => setTimeout(r, 800));
      j = await A("GET", `events/${ev}/jobs/${j.id}`);
    }
    if (j.state === "error") throw Object.assign(new Error(j.error || "it didn't finish"), { job: true });
    if (status) status("");
    return j.result;
  }
  const imgUrl = (p) => `app/v1/${p}?ts=${Date.now()}`;
  function loadImg(src) {
    return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error("no frame yet")); im.src = src; });
  }

  // ---------------------------------------------------------------- the livestream recorder in words
  // GET events/<ev>/livestream (signed in; server/routers/sources.py), else event.json "livestream" (small summary written by the
  // worker, may be minutes old). The Dashboard (dash.js) shows line() while something is going on.
  const LS_LABEL = { recording: "Recording", waiting: "Waiting for the stream", starting: "Starting the recorder", stream_over: "Stream over", idle: "Idle",
                     error: "Error", no_source: "No livestream source", disabled: "Off", stopped: "Stopped", not_running: "Not running" };
  const LS_ACTIVE = ["recording", "waiting", "starting", "error", "not_running"];
  const dur = x => x == null ? "–" : x < 90 ? `${Math.round(x)} s` : x < 5400 ? `${Math.round(x / 60)} min` : `${(x / 3600).toFixed(1)} h`;
  const gb = x => x == null ? "–" : x >= 100 ? `${Math.round(x)} GB` : `${Number(x).toFixed(1)} GB`;
  const lsScore = sc => sc && sc.red != null && sc.blue != null ? `<span class="team r">${h(sc.red)}</span>–<span class="team b">${h(sc.blue)}</span>` : "";
  const lsMatch = m => m ? `${h((m.key && shortKey(m.key)) || m.name || m.id || "?")}${lsScore(m.score) ? " " + lsScore(m.score) : ""}` : "";
  const liveRec = {
    async load(ev, evj) {
      let st = null;
      if (CS.platform && CS.user) { try { st = await A("GET", `events/${ev}/livestream`); } catch (e) { st = null; } }
      if (!st || ((st.state === "no_source" || st.state === "not_running") && !st.updated)) {
        let s = evj ? evj.livestream : undefined;
        if (s === undefined) { try { s = (await api(`${ev}/event.json`)).livestream; } catch (e) { s = null; } }
        if (s && s.state) {
          const age = s.updated ? Date.now() / 1000 - s.updated : null;
          st = { ...s, age_s: age == null ? null : Math.round(age), summary: true, stale: age != null && age > 600 && LS_ACTIVE.includes(s.state) };
        }
      }
      return st;
    },
    /** recorder is doing something worth a line on the Dashboard (recording / waiting / error / stopped reporting) */
    active: st => !!st && LS_ACTIVE.includes(st.state),
    warn(st, short) {
      if (!st) return "";
      if (st.stale && LS_ACTIVE.includes(st.state)) return st.message && !st.summary && !short ? st.message : `recorder not reporting for ${dur(st.age_s)}`;
      return "";
    },
    // "start" pulses: starting up, or connected but no video yet (recording with a message)
    dot: st => st.state === "error" || st.state === "not_running" ? "bad" : liveRec.warn(st) ? "warn"
      : st.state === "starting" || (st.state === "recording" && st.message) ? "warn start" : st.state === "recording" ? "on" : "",
    /** one quiet line (Dashboard) */
    line(st, ev) {
      if (!liveRec.active(st)) return "";
      const w = liveRec.warn(st, true), lm = st.last_match;
      return `<div class="lsline" role="status"><span class="ls-dot ${liveRec.dot(st)}" aria-hidden="true"></span><span><b>Livestream</b> ${h((LS_LABEL[st.state] || st.state).toLowerCase())}</span>
        ${(st.state === "recording" || st.state === "starting") && st.message && !w ? `<span>${h(st.message)}</span>` : st.behind_live_s != null && st.state === "recording" && !w ? `<span>${dur(st.behind_live_s)} behind live</span>` : ""}
        ${lm ? `<span>last match ${lsMatch(lm)}</span>` : ""}
        ${w ? `<span class="ls-warn">${CS.icon("warn", "ico")} ${h(w)}</span>` : st.state === "error" && st.message ? `<span class="ls-err">${h(st.message)}</span>` : ""}
        ${CS.can && CS.can("admin") && ev ? `<a href="#/${ev}/sources">Recorder</a>` : ""}</div>`;
    },
  };
  CS.liveRecorder = liveRec;

  /** everything else the recorder reports, folded under its stream */
  function recDetails(st) {
    const lm = st.last_match, src = st.source || {}, dk = st.disk || {}, an = st.analyser || {}, m = st.matches || {}, errs = (st.errors || []).filter(Boolean);
    const clip = lm && CS.mediaUrl && CS.mediaUrl(lm.clip), low = dk.free_gb != null && dk.min_free_gb != null && dk.free_gb < dk.min_free_gb;
    const row = (t, v) => v ? `<div><dt>${t}</dt><dd>${v}</dd></div>` : "";
    return `<dl class="vd-kv">
      ${row("Reported", st.age_s != null ? `${dur(st.age_s)} ago${st.summary ? " (from the site data)" : ""}` : "")}
      ${row("Stream", (src.url ? urlHtml(src.url) : h(src.label || "")) + (st.video_id ? ` <span class="muted">· video ${h(st.video_id)}${st.live_status ? `, ${h(String(st.live_status).replace(/_/g, " "))}` : ""}</span>` : ""))}
      ${row("Reading it", an.behind_chunks > 2 ? `${dur(an.behind_chunks * 5)} behind the recording` : "")}
      ${row("Last match", `${lm ? `${lsMatch(lm)}${clip ? ` · <a href="${h(clip)}" target="_blank" rel="noopener">clip</a>` : ""}` : "none found yet"}${m.n > m.n_matches ? ` <span class="muted">· ${m.n - m.n_matches} skipped</span>` : ""}`)}
      ${row("Disk", dk.free_gb != null || dk.seg_gb != null ? `${dk.free_gb != null ? `${gb(dk.free_gb)} free` : ""}${dk.seg_gb != null ? ` <span class="muted">· this stream ${gb(dk.seg_gb)}, clips ${gb(dk.clips_gb)}${dk.budget_gb != null ? ` of ${gb(dk.budget_gb)}` : ""}</span>` : ""}${low ? ` <b class="vd-warn">Low: the oldest recordings are being deleted</b>` : ""}` : "")}
    </dl>${errs.length ? `<p class="vd-lab">Recent errors</p><ul class="vd-errs">${errs.map(e => `<li><code>${h(e)}</code></li>`).join("")}</ul>` : ""}`;
  }

  // ---------------------------------------------------------------- the page
  let begin = null;                 // the video whose "Adjust" / "Set it up by hand" was just pressed: the tool starts reading at once
  CS.route("sources", async (ev, tab, id, vid) => {
    const here = CS.here(), tool = tab === "calib" ? "Set up a camera" : tab === "layout" ? "Boxes on the picture" : null;
    crumbs([[ev, `#/${ev}`], [tool || "Video setup"]]); $updated.textContent = "";
    if (CS.platform && !CS.can("admin")) {
      $app.innerHTML = `<div class="empty"><b>Video setup is for admins</b>Ask an admin of your team if a match's video is missing.<div class="acts"><a class="cmp-btn" href="#/${ev}">Open the dashboard</a></div></div>`;
      return;
    }
    $app.innerHTML = `<style>${CSS}</style><div class="vd${tool ? " vd-tool" : ""}">${tool ? `<a class="vd-back" href="#/${ev}/sources">${CS.icon("chevR")}Video setup</a><h1>${tool}</h1><div id="vd"><div class="loading">Loading…</div></div>`
      : `<h1 class="vd-h1">Video setup ${CS.help("The videos Cyber-Scout tracks robots from: which ones there are, whether they are recorded, and whether the camera is known. Most of it sets itself up.", "What video setup is for")}</h1><div id="vdready"></div><div id="vd"><div class="loading">Loading the videos…</div></div>`}</div>`;
    const el = document.getElementById("vd");
    try {
      if (tab === "calib") await cameraPage(ev, el, id, vid && decodeURIComponent(vid), here);
      else if (tab === "layout") await boxesPage(ev, el, id && decodeURIComponent(id), here);
      else await listPage(ev, el, here);
    } catch (e) {
      if (!here()) return;
      if (e.status !== 503 && e.status !== 404) throw e;                 // not connected, signed out, a bug: the router says it
      el.innerHTML = `<div class="empty">${e.status === 503 ? h(errMsg(e)) : "This server has no video setup."}</div>`;
    }
  });
  /** something the readiness line looks at changed */
  const changed = ev => { CS.readyChanged(ev); CS.comps(true).catch(() => { }); };

  // ---------------------------------------------------------------- which upload each match uses (live/videoplan.py)
  // Every candidate upload of a match is checked once (a few low-res frames) and classified wide / broadcast / station cams;
  // the server picks per match. More options shows the coverage, explains each choice and takes the rare override.
  const TYPES = [["wide", "Main / wide", "Wide"], ["broadcast", "Broadcast", "Bcast"], ["stations", "Station cams", "Stn"]];
  const TYPE_L = { wide: "Main / wide", broadcast: "Broadcast", stations: "Station cams" };
  const TYPE_TIP = { wide: "fixed overhead camera, no cuts: what the tracker needs",
                     broadcast: "program feed that cuts between cameras: robots are tracked only while the overhead camera is on air",
                     stations: "the overhead view with the two driver-station cameras inset in the bottom corners" };
  const mmss = s => { const n = Math.round(s || 0); return s ? `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}` : "–"; };
  const ico = (k, cls, label) => `<span class="vp-i ${cls || ""}"${label ? ` role="img" aria-label="${h(label)}" title="${h(label)}"` : ' aria-hidden="true"'}>${CS.icon(k)}</span>`;
  const ytId = s => /^[A-Za-z0-9_-]{11}$/.test(s || "") ? s : null;

  function planCounts(P) {
    const M = (P && P.plan && P.plan.matches) || {}, ov = (P && P.overrides) || {};
    const keys = Object.keys(M).filter(k => M[k].played || (M[k].candidates || []).length || M[k].live);
    const has = (e, t) => (e.candidates || []).some(c => c.type === t && !c.excluded);
    return {
      keys, n: keys.length,
      wide: keys.filter(k => has(M[k], "wide")).length, broadcast: keys.filter(k => has(M[k], "broadcast")).length,
      stations: keys.filter(k => M[k].stations).length, live: keys.filter(k => M[k].live).length,
      limited: keys.filter(k => M[k].limited).length, missing: keys.filter(k => !M[k].track && !(M[k].live && M[k].live.trackable)).length,
      nowide: keys.filter(k => !has(M[k], "wide")).length, problems: keys.filter(k => (M[k].problems || []).length).length,
      over: keys.filter(k => ov[k]).length, dups: keys.reduce((a, k) => a + (M[k].dups || 0), 0),
      pending: keys.reduce((a, k) => a + (M[k].pending || 0), 0),
    };
  }
  const FILTERS = [["all", "All"], ["nowide", "Missing wide"], ["limited", "Limited tracking"], ["problems", "Problems"], ["over", "Changed by hand"]];
  const keep = (f, e, ov) => f === "all" || (f === "nowide" ? !(e.candidates || []).some(c => c.type === "wide" && !c.excluded)
    : f === "limited" ? !!e.limited : f === "problems" ? (e.problems || []).length > 0 : f === "over" ? !!ov : true);

  function cellHtml(e, t) {
    const cs = (e.candidates || []).filter(c => c.type === t && !c.excluded);
    const pend = (e.candidates || []).some(c => c.pending);
    const dup = cs.filter(c => c.dup_of).length;
    const chosen = t === "stations" ? !!e.stations && (e.candidates || []).some(c => c.id === e.stations && c.type === "stations")
      : e.track_type === t;
    if (!cs.length && !(t === "stations" && e.stations)) return pend ? `<span class="vp-pend" title="being checked">…</span>` : `<span class="vp-none" aria-label="none">·</span>`;
    let s = chosen ? ico("starOn", "on", t === "stations" ? "station cams from this" : "tracked from this")
      : ico("check", "ok", `${cs.length} available`);
    if (e.track_type === t && e.limited) s += ico("warn", "lim", "tracked from this: limited tracking");
    if (cs.length > 1) s += `<span class="vp-n" title="${cs.length} uploads${dup ? `, ${dup} duplicate${dup > 1 ? "s" : ""}` : ""}">${cs.length}${dup ? `<i>dup ${dup}</i>` : ""}</span>`;
    return s;
  }
  function liveCell(e) {
    const L = e.live; if (!L) return `<span class="vp-none" aria-label="none">·</span>`;
    return L.trackable && !e.track ? ico("starOn", "on", "tracked from the livestream clip") : ico("check", "ok", L.clip ? "livestream clip" : "found in the livestream (no clip)");
  }
  function usesHtml(e) {
    if (e.track) return `<span class="vp-use ${e.limited ? "lim" : ""}">${h(TYPE_L[e.track_type] || e.track_type)}${e.pinned ? ` <span class="pill">pinned</span>` : ""}</span>`;
    if (e.live && e.live.trackable) return `<span class="vp-use">Livestream</span>`;
    return e.pending ? `<span class="muted">checking…</span>` : `<span class="vp-use none">none</span>`;
  }

  // ---------------------------------------------------------------- one video in words
  const WHAT = [["main", "The whole field, one fixed camera"], ["broadcast", "The broadcast (cuts between cameras)"], ["red", "Red station camera"], ["blue", "Blue station camera"]];
  const whatOf = s => s.role === "alliance-side" ? (s.station === "red" || s.station === "blue" ? s.station : "stations") : s.role === "wide" ? "main" : "broadcast";
  const whatBody = w => w === "main" ? { role: "wide", primary: true, station: "" } : w === "red" || w === "blue" ? { role: "alliance-side", station: w, primary: false }
    : { role: "dynamic", primary: false, station: "" };
  const whatOpts = cur => WHAT.concat(cur === "stations" ? [["stations", "Both station cameras"]] : []).map(([k, t]) => `<option value="${k}" ${k === cur ? "selected" : ""}>${t}</option>`).join("");
  const ytVideo = u => /(?:youtu\.be\/|[?&]v=|\/live\/|\/shorts\/)[A-Za-z0-9_-]{11}/.test(u || "") || /^[A-Za-z0-9_-]{11}$/.test((u || "").trim());
  /** "Event webcast · Twitch firstwa_red1, 2026-10-24" -> "Twitch firstwa_red1" (as live/liveingest.py stream_name) */
  const nameOf = s => String(s.label || s.id).replace(/^Event webcast · /, "").replace(/, \d{4}-\d{2}-\d{2}$/, "");
  const dayOf = s => { const m = /^\d{4}-\d{2}-\d{2}/.exec(String((s.webcast || {}).date || "")); return m ? m[0] : null; };
  const dayName = k => new Date(k + "T12:00:00").toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
  const fitQ = c => c ? [c.tag_rms_px != null ? `tags ${c.tag_rms_px} px` : "", c.point_rms_px != null ? `points ${c.point_rms_px} px` : "",
                         c.line_med_px != null ? `centre line ${c.line_med_px} px` : ""].filter(Boolean).join(", ") : "";
  /** recorder status -> {c: on | warn | bad | "", t: plain state, why}; evj (event.json) for "Q1 is scheduled for …" */
  function recPlain(st, evj) {
    if (!st) return { c: "", t: "No recorder status", why: "the recorder hasn't reported for this event yet" };
    if (st.stale && LS_ACTIVE.includes(st.state)) return { c: "bad", t: "Recorder not reporting", why: `no update for ${dur(st.age_s)}: is the recorder service running?` };
    const nx = st.next_check_in_s ? `checks again in ${dur(st.next_check_in_s)}` : "";
    switch (st.state) {
      case "starting": return { c: "warn start", t: "Starting the recorder", why: st.message || "" };
      case "recording": {
        if (st.message) return { c: "warn start", t: "Recording", why: st.message };       // connected, no video yet
        const nq = !st.last_match && evj && evj.queue && evj.queue.next;
        return { c: "on", t: "Recording", why: [st.behind_live_s != null ? `${dur(st.behind_live_s)} behind live` : "",
          nq ? `no match on the stream yet; ${nq.short} is scheduled for ${CS.fmtWhen(nq.time)}` : ""].filter(Boolean).join(" · ") };
      }
      case "waiting": return { c: "warn", t: "Waiting for the stream to go live", why: [/^not live/i.test(st.message || "not live") ? "" : plainErr(st.message).text, nx].filter(Boolean).join(" · ") };
      case "stream_over": return { c: "warn", t: "Not live", why: ["the stream ended", nx].filter(Boolean).join(" · ") };
      case "error": return { c: "bad", t: "Recording has a problem", why: st.message ? plainErr(st.message).text : "the recorder failed" };
      case "not_running": return { c: "bad", t: "Recorder not running", why: st.message || "" };
      case "no_source": return { c: "", t: "Nothing to record", why: "add a live stream link" };
      case "idle": return { c: "", t: "Not recording now", why: (st.message || "").replace(/\(event dates (\S+)\.\.(\S+)\)/, "($1 to $2)") };
      default: return { c: "", t: LS_LABEL[st.state] || st.state, why: st.message || "" };
    }
  }
  /** the matches the recorder found on a stream -> {n, done, wait, skipped, chips} */
  function foundOn(st, site) {
    const M = st.matches || {}, R = (M.recent || []).filter(r => r.key || r.name);
    const of = r => site[r.key] === "done" ? ["done", "tracked"] : r.clip ? ["cut", "waiting to be tracked"] : r.usable === false ? ["bad", "not usable"] : ["", "no clip yet"];
    return { n: M.n_matches != null ? M.n_matches : R.length, done: R.filter(r => site[r.key] === "done").length, wait: R.filter(r => r.clip && site[r.key] !== "done").length, shown: R.length, skipped: M.n > M.n_matches ? M.n - M.n_matches : 0,
      chips: R.map(r => { const [c, t] = of(r); return `<span class="vd-m ${c}" title="${h(t)}">${h(r.key ? shortKey(r.key) : r.name)}${c === "done" ? CS.icon("check") : ""}<span class="vh"> ${h(t)}</span></span>`; }).join("") };
  }
  // the field from the stands: what every camera has to match. Dashed until the camera is known
  const glyph = k => `<svg class="vd-g ${k}" viewBox="0 0 96 54" aria-hidden="true"><path class="e" d="M25 14h46l19 28H6z"/><path class="l" d="M48 14v28M38.5 14L30 42M57.500 14L66 42"/><rect class="r" x="31" y="17" width="9" height="11" rx="1.500"/><rect class="b" x="56" y="17" width="9" height="11" rx="1.500"/></svg>`;

  /** overlay lines of a camera fit (job result "overlay") on a frame canvas */
  function paintOverlay(ctx, overlay, s, show) {
    if (!overlay) return;
    const lw = 1.6 / s;
    for (const L of overlay) {
      const isG = L.kind === "grid", isT = L.kind === "tag";
      if ((isG && !show.grid) || (isT && !show.tags) || (!isG && !isT && !show.lines)) continue;
      ctx.strokeStyle = isG ? "rgba(255,255,255,.35)" : isT ? "#51cf66" : L.kind === "field" ? "#ffd43b" : L.kind === "hub_red" ? "#ff5a5f" : L.kind === "hub_blue" ? "#3e8bff" : "#fff";
      ctx.lineWidth = isG ? lw * 0.7 : lw * 1.3; ctx.beginPath(); let pen = false;
      for (const p of L.pts) { if (!p) { pen = false; continue; } if (!pen) { ctx.moveTo(p[0], p[1]); pen = true; } else ctx.lineTo(p[0], p[1]); }
      ctx.stroke();
    }
  }
  // ---- a fit's verdict, per-tag errors and what Detect read (Auto-calibrate, the auto set-up card, the wizard)
  const VLABEL = { good: "The fit looks right", check: "Check this fit", bad: "This fit can't be trusted" };
  const BAD_SHORT = { tag_error: "the AprilTags don't line up", lens_centre: "the lens centre is far off the picture",
                      height: "the camera height is impossible", lens: "the lens shape is impossible", one_face: "all the tags are on one flat face",
                      point_error: "your clicked points don't line up" };
  // a report without a verdict (saved before the verdict existed): warnings make it "check"
  const verdictOf = r => !r ? null : r.verdict || ((r.warnings || []).length ? "check" : "good");
  const shortBad = r => { const x = (r.verdict_reasons || []).find(y => y.level === "bad"); return x ? BAD_SHORT[x.code] || x.text : "the checks failed"; };
  /** the camera of a video: run | auto (in use, unchecked) | set | box | due | found | bad | none | again | wait */
  function camOf(s) {
    const a = s.auto_setup || {}, c = s.camera, u = s.setup || {};
    if (a.running) return "run";
    if (c) return u.state === "bad" ? "box" : c.auto && !c.checked_at ? "auto" : "set";
    if (a.status === "ok") return u.state === "waiting" ? "due" : verdictOf(a.fixed || {}) === "bad" ? "bad" : "found";
    return a.status ? (u.state === "waiting" ? "again" : "none") : u.state === "bad" ? "none" : "wait";
  }
  /** the verdict in a box: what is wrong or worth a look; `all`: the passed checks too, in one quiet line */
  function verdictHtml(r, all) {
    const v = verdictOf(r);
    if (!v) return "";
    const R = r.verdict_reasons || (r.warnings || []).map(w => ({ level: "check", text: calPlain(w) }));
    const top = R.filter(x => x.level !== "ok"), ok = R.filter(x => x.level === "ok");
    return `<div class="vd-v ${v}"><b class="vd-vt">${CS.icon(v === "good" ? "check" : "warn")} ${VLABEL[v]}</b>
      ${top.length ? `<ul>${top.map(x => `<li class="${h(x.level)}">${h(x.text)}</li>`).join("")}</ul>` : ""}
      ${all && ok.length ? `<p>${ok.map(x => h(x.text)).join(" ")}</p>` : ""}</div>`;
  }
  /** each AprilTag's distance from where the fit puts it; a tag the fit left out says so */
  function tagErrs(items) {
    const T = (items || []).filter(i => i.kind === "tag" || i.kind == null).sort((a, b) => (!!a.dropped - !!b.dropped) || a.id - b.id);
    if (!T.length) return "";
    const c = e => e == null ? "" : e > 3 ? "bad" : e > 1.5 ? "warn" : "good";
    return `<div class="vd-tags" role="list" aria-label="How far each AprilTag is from where the fit puts it">${T.map(i => i.dropped
      ? `<span role="listitem" class="out" title="Left out of the fit: it is ${h(i.err_px)} px from where the other tags put it">${h(i.id)} · left out, ${h(i.err_px)} px off</span>`
      : `<span role="listitem" class="${c(i.err_px)}">${h(i.id)} · ${h(i.err_px)} px</span>`).join("")}</div>`;
  }
  /** a left-out tag on the frame: where it was seen (red ring) and where the other tags put it (dashed) */
  function paintDropped(ctx, items, s) {
    for (const i of (items || []).filter(x => x.dropped && x.uv)) {
      const [u, v] = i.uv;
      ctx.strokeStyle = "#ff5a5f"; ctx.lineWidth = 2.2 / s; ctx.beginPath(); ctx.arc(u, v, 13 / s, 0, 7); ctx.stroke();
      if (i.pred) { ctx.setLineDash([6 / s, 4 / s]); ctx.beginPath(); ctx.moveTo(u, v); ctx.lineTo(i.pred[0], i.pred[1]); ctx.moveTo(i.pred[0] + 13 / s, i.pred[1]); ctx.arc(i.pred[0], i.pred[1], 13 / s, 0, 7); ctx.stroke(); ctx.setLineDash([]); }
      ctx.fillStyle = "#ff5a5f"; ctx.font = `bold ${13 / s}px system-ui, sans-serif`; ctx.fillText(`AprilTag ${i.id}: left out`, u + 16 / s, v - 8 / s);
    }
  }
  /** detected tags (no fit yet) on the frame */
  function paintTags(ctx, tags, s) {
    for (const [id, t] of Object.entries(tags || {})) {
      const c = t.corners; if (!c) continue;
      ctx.strokeStyle = "#51cf66"; ctx.lineWidth = 2 / s; ctx.beginPath(); c.forEach((p, k) => k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); ctx.stroke();
      ctx.fillStyle = "#51cf66"; ctx.font = `bold ${12 / s}px system-ui, sans-serif`; ctx.fillText(id, c[2][0] + 6 / s, c[2][1] - 6 / s);
    }
  }
  const clock = t => { t = Math.max(0, Math.round(t || 0)); const hh = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = String(t % 60).padStart(2, "0");
    return hh ? `${hh}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`; };
  /** what Detect read: "10 frames at 0:12–1:53 of the recorded stream (6 cut-away frames skipped): none had an AprilTag." */
  function readLine(r) {
    const R = r && r.read, F = (r && r.frame_tags) || [];
    if (!R) return "";
    const n = R.n || F.length, span = R.t1 > R.t0 ? `${clock(R.t0)}–${clock(R.t1)}` : clock(R.t0);
    const W = R.when || "", ago = /^ago:(\d+)$/.exec(W);
    const rec = W === "latest" ? "the latest minutes of the recorded stream" : ago ? `the recorded stream ${ago[1]} minutes ago`
      : W.startsWith("match:") ? `${W.slice(6).split("_").pop().toUpperCase()}'s clip` : "the recorded stream";
    const from = R.kind === "live" ? `read live over ${dur(R.t1 - R.t0)}` : `at ${span} of ${R.kind === "recording" ? rec
      : R.finished_stream ? "the stream's recording (the stream has ended)" : "the video"}`;
    const withT = F.filter(x => x.n > 0).length, mx = F.reduce((a, x) => Math.max(a, x.n), 0);
    const got = !F.length ? "" : !withT ? "none had an AprilTag" : withT === F.length ? `each had AprilTags (up to ${mx})`
      : `${withT} had AprilTags (up to ${mx}), ${F.length - withT} had none`;
    return `${n} frame${n === 1 ? "" : "s"} ${from}${R.cutaways ? ` (${R.cutaways} cut-away frame${R.cutaways === 1 ? "" : "s"} skipped)` : ""}${got ? `: ${got}` : ""}.`;
  }
  /** what to do when the frames had too few AprilTags, by where they came from */
  const noTagsNext = R => `If the picture isn't the whole field (a break, a results screen, a close-up), ${R && R.kind === "live" ? "try again while a match is on"
    : R && R.kind === "recording" ? "read another moment, best while a match is on" : "this video may not show the field from a fixed camera"}. If it is the field, show where its lines are: that works without AprilTags.`;
  const ASK = "Are the yellow lines on the edges of the carpet, and the boxes on the hubs?";
  const LEGEND = `<span class="vd-k y">edge of the carpet</span><span class="vd-k hb">hubs</span><span class="vd-k w">lines and grid</span>`;

  // ================================================================ 1. what gets tracked
  let optOpen = false;                                      // More options stays open while you work in it
  async function listPage(ev, el, here) {
    let act = () => { };
    const strip = document.getElementById("vdready"); CS.readyStrip(strip, ev, { full: true, act: k => act(k) });
    strip.addEventListener("click", e => { const a = e.target.closest('a[href*="/sources/calib/"]'); if (a) begin = a.getAttribute("href"); });      // (its "Set up by hand" starts reading too)
    let [d, P, cal, evj, ls] = await Promise.all([A("GET", `events/${ev}/sources`), A("GET", `events/${ev}/video-plan`).catch(e => ({ error: e })),
      A("GET", `events/${ev}/calibration`).catch(() => null), api(`${ev}/event.json`).catch(() => null), liveRec.load(ev).catch(() => null)]);
    if (!here()) return;
    const url = `events/${ev}/sources`, today = new Date().toLocaleDateString("en-CA"), comp = CS.compInfo(ev) || {};
    const live = () => (d.sources || []).filter(s => !s.dismissed), get = id => (d.sources || []).find(s => s.id === id);
    const onNow = (!comp.start_date || comp.start_date <= today) && (!comp.end_date || comp.end_date >= today);
    const site = {}; ((evj && evj.matches) || []).forEach(m => { if (m && m.key) site[m.key] = m.state; });
    const recFor = s => !!(ls && ls.source && (ls.source.id === s.id || (s.url && ls.source.url === s.url)));
    let days = [], show = null;                             // days without a link yet; the row whose picture is open
    const toast = (t, kind) => CS.toast(t, kind ? { kind } : {});

    // ---- one row per video, in the order people look for them
    const ORD = ["now", "spare", "later", "past", "rec", "station"];
    const slot = s => s.role === "alliance-side" ? "station" : s.kind !== "livestream" ? "rec" : s.id === d.stream_source ? "now"
      : dayOf(s) && dayOf(s) < today ? "past" : dayOf(s) > today ? "later" : "spare";
    const title = (s, k) => k === "now" ? (!dayOf(s) || dayOf(s) === today ? (onNow ? "Today's stream" : "Livestream") : dayName(dayOf(s)))
      : k === "later" || k === "past" ? dayName(dayOf(s)) : k === "spare" ? "Another stream" : k === "rec" ? "Recording"
      : s.station === "red" ? "Red station camera" : s.station === "blue" ? "Blue station camera" : "Station cameras";
    const picUrl = s => `app/v1/${url}/${enc(s.id)}/auto-setup/overlay.jpg?v=${Math.round((s.auto_setup || {}).at || 0)}`;
    const btn = (k, t, cls) => `<button type="button" data-do="${k}"${cls ? ` class="${cls}"` : ""}>${t}</button>`;
    const byHand = (s, t, cls) => `<a class="cmp-btn${cls ? " " + cls : ""}" data-hand href="#/${ev}/sources/calib/overhead/${enc(s.id)}">${t}</a>`;
    /** what is known about the camera and what to press: the one part of a row that can ask for something */
    function camHtml(s, k) {
      const c = camOf(s), a = s.auto_setup || {}, fx = a.fixed || {}, u = s.setup || {}, cam = s.camera || {};
      const big = a.has_overlay && ["auto", "found", "due", "bad"].includes(c), open = k === "now" || show === s.id;
      const later = u.needed === false && u.state === "bad" ? ` <span class="muted">This can wait: its matches are tracked from another video.</span>` : "";
      const say = (t, i, tone) => `<p class="vd-say ${tone || ""}">${i ? CS.icon(i) : ""}<span>${t}</span></p>`;
      const why = ["check", "bad"].includes(verdictOf(fx)) ? verdictHtml(fx) : "";
      const pic = big ? `<figure class="vd-pic"><a href="${h(picUrl(s))}" target="_blank" rel="noopener" title="Open it full size"><img src="${h(picUrl(s))}" alt="The recorded picture with the found field drawn on top" width="${h(a.W || 1920)}" height="${h(a.H || 1080)}" decoding="async"></a><figcaption>${LEGEND}</figcaption></figure>` : "";
      const look = (head, tone, q, acts) => { const t = say(head, tone === "ok" ? "check" : "warn", tone);
        return open ? `<div class="vd-look${pic ? "" : " no"}">${t}${pic}${why}<p class="vd-q">${q}</p><div class="actrow">${acts}</div></div>` : `${t}<div class="actrow">${btn("show", "Look at the picture")}</div>`; };
      switch (c) {
        case "run": { const q = a.job && a.job.state === "queued", t = a.job && (q ? a.job.created : a.job.started || a.job.created);
          return `<p class="vd-say"><span class="vd-spin" aria-hidden="true"></span><span>${q ? `Waiting to look at the recording. ${h(CS.workerLine())}` : `Setting the camera up from the recording${t ? `, started ${dur(Date.now() / 1000 - t)} ago` : ""}. This takes a few minutes.`}</span></p>`; }
        case "auto": return look(`<b>Set up automatically, not checked by a person yet.</b>${a.clip_try ? " A later look at a match didn't confirm it." : ""}`, "warn", big ? ASK : "There is no picture to compare.",
          btn("confirm", "Looks right", "primary") + byHand(s, "Adjust") + (cam.can_undo ? btn("undo", "Undo") : ""));
        case "due": return look(`The camera was found by itself.`, "ok", ASK, btn("accept", "Looks right, use it now", "primary") + byHand(s, "Adjust"));
        case "found": return look(a.undone_at ? "<b>Taken back.</b> This stream isn't tracked until you say its picture is right, or set the camera up by hand." : "<b>The camera was found, but a person has to check it</b> before robots are tracked.", "bad", ASK,
          btn("accept", "Looks right, use it", "primary") + byHand(s, "Adjust") + btn("run", "Look again"));
        case "bad": return look("<b>The camera was found, but the result can't be trusted.</b>" + later, "bad", "Robots and shots would land in the wrong places.", byHand(s, "Set it up by hand", "primary") + btn("run", "Look again") + btn("accept", "Use it anyway"));
        case "none": return say(`${h(String(u.detail || (a.message ? `The camera wasn't found: ${a.message}.` : "The camera isn't set up yet.")).replace(a.message || "\n", () => calPlain(plainErr(a.message).text).replace(/\.$/, "")))}${later}`, "warn", "bad") + `<div class="actrow">${byHand(s, "Set it up by hand", later ? "" : "primary")}${a.status || (s.auto_ready || {}).media ? btn("run", a.status ? "Look again" : "Set it up now") : ""}</div>`;
        case "box": return say(h(u.detail) + later, "warn", "bad") + (/^#\//.test(u.href || "") ? `<div class="actrow"><a class="cmp-btn primary" href="${h(u.href)}">${h(u.action || "Open")}</a></div>` : "");
        case "set": return say(`${s.setup ? "Robots are tracked from it. " : ""}${cam.checked_at ? `Camera checked by ${h(cam.checked_by || "an admin")}` : `Camera set by ${h(cam.accepted_by || "an admin")}`}${cam.checked_at || cam.accepted_at ? `, ${h(when(cam.checked_at || cam.accepted_at))}` : ""}.`, "check", "ok");
        default: { const t = u.detail || ((s.auto_ready || {}).why ? `Not set up yet: ${s.auto_ready.why}.` : ""); return (t ? say(h(t), "") : "") + (s.auto_setup_ok && !s.setup && (s.auto_ready || {}).media ? `<div class="actrow">${btn("run", "Set it up now", "primary")}</div>` : ""); }
      }
    }
    const ytile = (n, t) => `<span class="vd-th num"><b>${n}</b><small>${t}</small></span>`;
    function rowHtml(s) {
      const k = slot(s), c = camOf(s), mine = k !== "rec" && k !== "station" && recFor(s), nm = nameOf(s), off = s.enabled === false;
      const small = !off && (s.auto_setup || {}).has_overlay && ["set", "auto"].includes(c) && !(c === "auto" && k === "now");
      const tile = small ? `<a class="vd-th" href="${h(picUrl(s))}" target="_blank" rel="noopener"><img src="${h(picUrl(s))}" alt="The recorded picture with the field drawn on top" width="96" height="54"></a>`
        : `<span class="vd-th">${glyph(k === "station" || k === "rec" ? "st" : ["set", "auto", "due"].includes(c) ? "ok" : ["wait", "run", "again"].includes(c) ? "" : "bad")}</span>`;
      const r = k === "now" || mine ? (mine || !(ls && ls.source) ? recPlain(ls, evj) : { c: "", t: "Not being recorded", why: `${nameOf(get(ls.source.id) || ls.source)} is recorded first` }) : null;
      const f = mine ? foundOn(ls, site) : null;
      const body = off ? `<p class="vd-say">Switched off: it isn't recorded or used.</p>`
        : k === "station" ? stationHtml(s) : k === "rec" && !s.auto_setup_ok ? `<p class="vd-say"><span>For setting the camera up by hand when there is no livestream to look at. Matches come from livestreams and match uploads.</span></p>`
        : camHtml(s, k);
      return `<div class="vd-hd">${tile}<div class="vd-ti"><h2>${title(s, k)}</h2><p>${s.url && safe(s.url) ? `<a href="${h(safe(s.url))}" target="_blank" rel="noopener noreferrer">${h(nm)}</a>` : h(nm)}${s.origin === "tba" ? `<span class="muted"> · from The Blue Alliance</span>` : ""}</p>
          ${r && !off ? `<p class="vd-rec"><i class="vd-dot ${r.c}" aria-hidden="true"></i><span><b>${h(r.t)}</b>${r.why ? ` <span class="muted">${h(r.why)}</span>` : ""}</span></p>` : k === "spare" && !off ? `<p class="muted">Tried when today's stream isn't live.</p>` : ""}
          ${f && f.n ? `<p><b>${f.n} match${f.n === 1 ? "" : "es"} found</b><span class="muted">${f.done ? ` · ${f.done} tracked` : ""}${f.wait ? ` · ${f.wait} waiting to be tracked` : ""}</span></p>` : ""}</div></div>
        <div class="vd-cam">${body}</div>`;
    }
    function stationHtml(s) {
      const t = s.station === "blue" ? "station_blue" : "station_red", saved = (((cal && cal.targets) || []).find(x => x.target === t) || {}).saved;
      return !s.has_layout ? `<p class="vd-say bad">${CS.icon("warn")}<span>Show where the station camera is in the picture, then set the camera up.</span></p><div class="actrow"><a class="cmp-btn primary" href="#/${ev}/sources/layout/${enc(s.id)}">Draw its box</a></div>`
        : saved ? `<p class="vd-say ok">${CS.icon("check")}<span>Its box and camera are set.</span></p>`
        : `<p class="vd-say bad">${CS.icon("warn")}<span>Its box is drawn. The camera isn't set up yet.</span></p><div class="actrow"><a class="cmp-btn primary" href="#/${ev}/sources/calib/${t}/${enc(s.id)}">Set the camera up</a></div>`;
    }
    // ---- the match uploads: all title families together, one row
    const upCam = () => { const o = ((cal && cal.targets) || []).find(t => t.target === "overhead") || {};
      return (o.saved || !!(evj && evj.calibrated)) && !(d.sources || []).some(s => s.kind === "livestream" && s.camera && s.camera.file === "camera.json"); };
    function upHtml() {
      const fams = live().filter(s => s.kind === "per_match"), c = planCounts(P), got = c.n - c.missing, any = fams.some(s => s.n_videos) || c.wide + c.broadcast + c.stations > 0;
      const S = live().filter(s => s.kind === "livestream" && s.enabled !== false).map(camOf), tracked = S.some(c => c === "set" || c === "auto"), soon = S.some(c => ["run", "due", "wait", "again"].includes(c)), wait = tracked || soon;
      const cams = !any ? "" : upCam() ? `<p class="vd-say ok">${CS.icon("check")}<span>Their camera is set.</span></p>`
        : `<p class="vd-say ${wait ? "" : "bad"}">${CS.icon("warn")}<span>${tracked ? "Matches are tracked from the livestream. Set up the uploads' camera to track from them too: they are often sharper."
          : `Their camera isn't set, so no match can be tracked from them.${soon ? " It can wait: the livestream's camera sets itself up." : ""}`}</span></p><div class="actrow"><a class="cmp-btn ${wait ? "" : "primary"}" data-hand href="#/${ev}/sources/calib/overhead/uploads">Set the camera up</a></div>`;
      return `<div class="vd-hd">${ytile(any && P.plan ? got : any ? fams.reduce((n, s) => n + (s.n_videos || 0), 0) : 0, "videos")}<div class="vd-ti"><h2>Match uploads</h2>
          <p>${any ? P.plan ? `<b>${got} of ${c.n} matches</b> have a video to track from.${c.limited ? ` <span class="vd-warn">${c.limited} only partly</span> (it cuts between cameras).` : ""}` : `${h(fams[0].channel || "YouTube")}. Which match uses which video is worked out next.` : `No match videos yet. They are found by themselves once they are on YouTube and linked on The Blue Alliance.`}</p>
          ${any ? `<p><button type="button" class="vd-link" data-do="plan">See or change the video of each match</button></p>` : ""}</div></div><div class="vd-cam">${cams}</div>`;
    }

    el.innerHTML = `<section id="vdlist" aria-label="What gets tracked"></section>
      <form class="card vd-add" id="vdadd" novalidate></form>
      <details class="card fold" id="vdopt"${optOpen ? " open" : ""}><summary><b>More options</b><span class="fold-s">uploads, the video of each match, boxes and cameras by hand</span></summary><div id="vdoptb"></div></details>`;
    const list = el.querySelector("#vdlist"), more = el.querySelector("#vdopt"), form = el.querySelector("#vdadd");

    // ---- draw: a row is only touched when its text changed, so buttons keep focus and open folds stay open
    const put = (box, html) => {
      if (box._h === html) return;
      const f = box.contains(document.activeElement) && document.activeElement.dataset.do; box._h = html; box.innerHTML = html;
      if (f) { const n = box.querySelector(`[data-do="${f}"]`) || box.querySelector(".actrow > *"); if (n) n.focus(); }
    };
    function paint() {
      const S = live().filter(s => s.kind !== "per_match").sort((a, b) => ORD.indexOf(slot(a)) - ORD.indexOf(slot(b)) || String(dayOf(a) || "").localeCompare(dayOf(b) || ""));
      const rows = S.map(s => [s.id, slot(s), rowHtml(s)]);
      const at = rows.findIndex(r => ["past", "rec", "station"].includes(r[1])), wait = days.map(c => ["day:" + c.key, "later quiet", `<div class="vd-hd"><span class="vd-th">${glyph("")}</span><div class="vd-ti"><h2>${h(dayName(c.key.slice(4)))}</h2><p class="muted">${h(c.detail)}</p></div></div>`]);
      rows.splice(at < 0 ? rows.length : at, 0, ...wait);
      if (d.video_mode !== "livestream") rows.push(["__uploads", "up", upHtml()]);
      const ids = rows.map(r => r[0]).join("|");
      if (list._ids !== ids) {
        const old = Object.fromEntries([...list.children].map(x => [x.dataset.id, x])); list._ids = ids;
        list.replaceChildren(...rows.map(([id]) => old[id] || Object.assign(document.createElement("article"), { innerHTML: `<div class="vd-main"></div>${id === "__uploads" || id.startsWith("day:") ? "" : `<details class="vd-more"><summary>Details and changes</summary><div class="vd-moreb"></div></details>`}` })));
      }
      rows.forEach(([id, k, html], i) => { const a = list.children[i]; a.dataset.id = id; a.className = `card vd-row ${k}`; put(a.firstElementChild, html); });
      const n = live().filter(s => s.kind !== "per_match").length;
      if (form._n !== n) { form._n = n; drawAdd(n); }
    }

    // ---- the fold of a row: everything that can be changed, and what was found
    function moreHtml(s) {
      const w = whatOf(s), a = s.auto_setup || {}, fx = a.fixed || {}, vs = a.vs_saved, sb = a.scoreboard || {}, fd = a.feed || {}, mine = recFor(s), f = mine && foundOn(ls, site), k = slot(s);
      const pf = s.program_feed != null ? s.program_feed : a.program_feed, dyn = s.dynamic === true ? "on" : s.dynamic === false ? "off" : "auto";
      const row = (t, v) => v ? `<div><dt>${t}</dt><dd>${v}</dd></div>` : "";
      return `${f && f.shown ? `<p class="vd-lab">Matches found${f.shown < f.n ? ` (the last ${f.shown})` : ""}</p><div class="vd-ms">${f.chips}</div><p class="vd-ml muted"><span class="vd-m done">${CS.icon("check")}</span> tracked <span class="vd-m cut"></span> waiting <span class="vd-m"></span> no clip${f.skipped ? ` · ${f.skipped} skipped` : ""}</p>` : ""}
        <div class="vd-set">
          <label><span>Name</span><input data-f="label" value="${h(s.label || "")}" maxlength="200" autocomplete="off"></label>
          <label><span>What it shows</span><select data-f="what">${whatOpts(w)}</select></label>
          ${s.role === "alliance-side" ? "" : `<label><span>Track robots from ${CS.help(`<span class="hl"><b>Every camera</b>: each frame gets its own camera position from the field's AprilTags, so robots are followed through close-ups too. <b>The fixed camera only</b>: other shots are gaps.</span><span class="hl"><b>Automatic</b> follows what the set-up saw. Fuel and shots are measured only while the fixed camera is on air.</span>`, "About tracking from every camera")}</span>
            <select data-f="dyn"><option value="auto"${dyn === "auto" ? " selected" : ""}>Automatic${pf === true ? ": every camera" : pf === false ? ": the fixed camera" : ""}</option><option value="on"${dyn === "on" ? " selected" : ""}>Every camera</option><option value="off"${dyn === "off" ? " selected" : ""}>The fixed camera only</option></select></label>`}
          <label class="vd-chk"><input type="checkbox" data-f="enabled"${s.enabled === false ? "" : " checked"}><span>Use this video</span></label></div>
        <form class="vd-rep" novalidate><label><span>${s.origin === "tba" ? "Use another link instead" : "New link (keeps the boxes and the camera)"}</span><input name="u" placeholder="Paste a YouTube or Twitch link" autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="url"></label>${recBox()}<button>Replace</button><p class="vd-ferr" role="alert" hidden></p></form>
        <div class="actrow">${k === "station" ? `<a class="cmp-btn" href="#/${ev}/sources/calib/${s.station === "blue" ? "station_blue" : "station_red"}/${enc(s.id)}">Set the camera up by hand</a>` : byHand(s, "Set the camera up by hand")}<a class="cmp-btn" href="#/${ev}/sources/layout/${enc(s.id)}">Boxes on the picture</a>
          ${s.auto_setup_ok && !a.running && (a.status || (s.auto_ready || {}).media) ? btn("run", "Run the automatic set-up again") : ""}${btn("remove", "Remove", "danger")}</div>
        ${a.status ? `<details class="vd-sub"><summary>What the automatic set-up found</summary>${a.status === "ok" ? verdictHtml(fx, true) : `<p class="muted">${calErrHtml(a.message || "")}</p>`}
          <dl class="vd-kv">${a.status === "ok" ? row("Fixed camera", `on air ${fx.on_air == null ? "–" : Math.round(fx.on_air * 100) + "%"} of the time · ${h(fitQ(fx))}`) + row("AprilTags", tagErrs(fx.items) || h(fx.tags)) : ""}
            ${row("Kind of stream", pf == null ? `<span class="muted">not decided${fd.why ? `: ${h(fd.why)}` : ""}</span>` : `${pf ? "Cuts between cameras" : "One fixed camera"} <span class="muted">· ${h(fd.why || s.program_feed_why || "")}</span>`)}
            ${row("Scoreboard", sb.layout ? `2026 FIRST, at the ${sb.layout === "bottom" ? "bottom" : "top"}${a.clock ? ", clock found" : ""}` : a.clock ? "clock found, layout not recognised" : `<span class="muted">not recognised: both 2026 FIRST layouts are tried</span>`)}
            ${row("Compared with the camera saved before", vs && vs.median_px != null ? `${h(vs.median_px)} px in the middle, ${h(vs.max_px)} px at most (${h(vs.file)})${vs.reaimed_median_px != null ? `, ${h(vs.reaimed_median_px)} px once re-aimed` : ""}` : "")}
            ${row("Read from", `${a.media_kind === "clip" ? "a recorded match" : a.media_kind === "sample" ? "the last minutes recorded" : "the file"} · ${h(when(a.at))}`)}</dl>
          ${a.has_overlay ? `<figure class="vd-pic"><img src="${h(picUrl(s))}" alt="The recorded picture with what was found drawn on top" width="${h(a.W || 1920)}" height="${h(a.H || 1080)}" loading="lazy"><figcaption>${a.status === "ok" ? LEGEND : ""}<span class="vd-k o">graphics (ignored)</span>${a.clock ? `<span class="vd-k g">clock</span>` : ""}${a.field ? `<span class="vd-k c">field box</span>` : ""}</figcaption></figure>` : ""}</details>` : ""}
        ${mine ? `<details class="vd-sub"><summary>Recorder details</summary>${recDetails(ls)}</details>` : ""}`;
    }
    const recBox = () => `<label class="vd-chk" data-rec hidden><input type="checkbox" name="rec"><span>It's a finished recording, not a live stream</span></label>`;
    const wireLink = f => f.u.addEventListener("input", () => { const r = f.querySelector("[data-rec]"); if (r) r.hidden = !ytVideo(f.u.value); if (f.u.getAttribute("aria-invalid")) fieldErr(f, ""); });
    const isLive = f => ytVideo(f.u.value) ? !f.rec.checked : null;
    list.addEventListener("toggle", e => {
      const dt = e.target, s = dt.matches(".vd-more") && dt.open && get(dt.closest(".vd-row").dataset.id); if (!s) return;
      const b = dt.querySelector(".vd-moreb"); b.innerHTML = moreHtml(s); wireLink(b.querySelector(".vd-rep"));
    }, true);
    list.addEventListener("change", async e => {
      const f = e.target.dataset.f, a = e.target.closest(".vd-row"), s = f && a && get(a.dataset.id); if (!s) return;
      const v = e.target.value, body = f === "what" ? whatBody(v) : f === "dyn" ? { dynamic: { auto: null, on: true, off: false }[v] } : f === "enabled" ? { enabled: e.target.checked } : { label: v.trim() };
      try { await A("PATCH", `${url}/${enc(s.id)}`, body); toast("Saved."); await refresh(); changed(ev); }
      catch (x) { toast(`Not saved: ${errMsg(x)}`, "bad"); }
    });
    list.addEventListener("submit", async e => {
      e.preventDefault(); const f = e.target, s = get(f.closest(".vd-row").dataset.id), u = f.u.value.trim(), bad = linkProblem(u);
      if (bad) return fieldErr(f, bad);
      const b = f.querySelector("button"); b.disabled = true;
      try {
        if (s.origin === "admin") await A("PATCH", `${url}/${enc(s.id)}`, { url: u, live: isLive(f) });
        else { const w = whatBody(whatOf(s) === "stations" ? "red" : whatOf(s)); await A("POST", url, { url: u, role: w.role, primary: !!w.primary, station: w.station || null, live: isLive(f) }); await A("DELETE", `${url}/${enc(s.id)}`); }
        f.closest("details").open = false; toast("Link replaced."); await refresh(); changed(ev);
      } catch (x) { b.disabled = false; fieldErr(f, x); }
    });
    list.addEventListener("click", async e => {
      const hand = e.target.closest("[data-hand]"); if (hand) { begin = hand.getAttribute("href"); return; }
      const b = e.target.closest("[data-do]"); if (!b) return;
      if (b.dataset.do === "plan") return openOpt("vdplan");
      const s = get(b.closest(".vd-row").dataset.id), go = `${url}/${enc(s.id)}/auto-setup`, bad = verdictOf((s.auto_setup || {}).fixed) === "bad";
      const DO = {
        show: () => { show = s.id; paint(); },
        confirm: async () => { await A("POST", go + "/confirm"); return "Marked as checked."; },
        undo: async () => { const r = await A("POST", go + "/undo"); return r && r.in_use ? "Taken back. The camera from before is used again." : "Taken back. This stream isn't tracked until its camera is set."; },
        accept: async () => { if (bad && !await CS.ask({ title: "Use it anyway?", html: `<p>This result can't be trusted: ${h(shortBad(s.auto_setup.fixed))}. Robots and shots would land in the wrong places on the field.</p>`, ok: "Use it anyway", danger: true })) return null;
          await A("POST", go + "/accept"); return "In use. Robots are tracked from this stream now."; },
        run: async () => { await A("POST", go).catch(x => { if (x.status !== 409 || !/already running/.test(x.message)) throw x; }); return "Looking at the recording. This takes a few minutes."; },
        remove: async () => { if (!await CS.ask({ title: `Remove ${h(nameOf(s))}?`, html: `<p>${s.origin === "admin" ? "Its boxes and camera are kept, in case you add the link again." : "It stays away, also when The Blue Alliance lists it again. You can bring it back under More options."}</p>`, ok: "Remove", danger: true })) return null;
          await A("DELETE", `${url}/${enc(s.id)}`); return `Removed ${nameOf(s)}.`; },
      };
      b.disabled = true;
      try { const t = await DO[b.dataset.do](); if (t) { toast(t); await refresh(); changed(ev); } }
      catch (x) { toast(errMsg(x), "bad"); }
      if (b.isConnected) b.disabled = false;
    });

    // ---- add a video: one field. What it shows is a guess that is right for a stream, and can be changed in its row
    let offers = [];
    const drawOffers = () => { const b = form.querySelector(".vd-off"); if (!b) return; b.hidden = !offers.length;
      b.innerHTML = offers.length ? `<p>The Blue Alliance lists ${offers.length === 1 ? "this stream" : "these streams"} for the event:</p>${offers.map(w => `<button type="button" data-${w.dismissed ? "res" : "add"}="${h(w.dismissed ? w.source : w.url)}">${CS.icon("plus")}${h(w.label.replace(/^Event webcast · /, ""))}${w.dismissed ? " (removed before)" : ""}</button>`).join("")}` : ""; };
    function drawAdd(n) {
      const v = form.u ? form.u.value : "";
      form.innerHTML = `<h2>${n ? "Add another video" : "Add the event's livestream"}</h2><div class="vd-off" hidden></div>
        <div class="vd-addr"><input name="u" aria-label="Video or stream link" aria-describedby="vderr" placeholder="Paste a YouTube or Twitch link" autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="url"><button class="${n ? "" : "primary"}">Add</button></div>
        ${recBox()}<p class="vd-ferr" id="vderr" role="alert" hidden></p><p class="vd-st muted" role="status" hidden></p>
        <p class="muted vd-tip">A channel link (twitch.tv/<i>channel</i> or youtube.com/@<i>channel</i>/live) works for every day of the event.</p>`;
      form.u.value = v; wireLink(form); drawOffers();
    }
    async function addLink(u, lv, st) {
      const w = whatBody(live().some(s => s.kind !== "per_match" && whatOf(s) === "main") ? "broadcast" : "main");
      const s = await A("POST", url, { url: u, role: w.role, primary: !!w.primary, station: null, live: lv });
      if (s.job) { st("Reading the playlist…"); await job(ev, Promise.resolve(s.job), st); }
      if (!here()) return;
      form.reset(); form.querySelector("[data-rec]").hidden = true; st("");
      toast(s.kind === "livestream" ? "Added. It is recorded by itself when it goes live, and the camera sets itself up." : s.kind === "per_match" ? "Added. Its videos are matched to the schedule." : "Added.");
      offers = offers.filter(o => o.url !== u); await refresh(); changed(ev);
    }
    const addSt = t => { const p = form.querySelector(".vd-st"); p.textContent = t; p.hidden = !t; };
    form.addEventListener("submit", async e => {
      e.preventDefault(); const u = form.u.value.trim(), bad = linkProblem(u); if (bad) return fieldErr(form, bad);
      const b = form.querySelector(".vd-addr button"); fieldErr(form, ""); b.disabled = true; addSt("Adding…");
      try { await addLink(u, isLive(form), addSt); } catch (x) { addSt(""); fieldErr(form, x); }
      if (b.isConnected) b.disabled = false;
    });
    form.addEventListener("click", async e => {
      const b = e.target.closest("[data-add], [data-res]"); if (!b) return;
      b.disabled = true;
      try { if (b.dataset.add) await addLink(b.dataset.add, null, addSt);
        else { await A("PATCH", `${url}/${enc(b.dataset.res)}`, { dismissed: false, enabled: true }); offers = offers.filter(o => o.source !== b.dataset.res); drawOffers(); toast("Back in the list."); await refresh(); changed(ev); } }
      catch (x) { b.disabled = false; addSt(""); fieldErr(form, x); }
    });

    // ---- kept fresh while the page is open: every 4 s while a camera is being set up, else every 15 s
    let tm = 0, n = 0;
    async function refresh() {
      clearTimeout(tm); const me = ++n;
      const [a, b] = await Promise.all([A("GET", url).catch(() => null), liveRec.load(ev, evj).catch(() => null)]);
      if (!here() || me !== n) return;
      if (a) d = a; if (b) ls = b;
      paint(); arm();
    }
    const arm = () => { clearTimeout(tm); tm = setTimeout(() => document.hidden ? arm() : refresh(), live().some(s => (s.auto_setup || {}).running) ? 4000 : 15000); };
    cleanup.push(() => clearTimeout(tm));
    paint(); arm();
    CS.readiness(ev).then(r => { if (!r || !here()) return; const have = new Set(live().map(dayOf)); days = r.checks.filter(c => /^day:\d{4}-\d{2}-\d{2}$/.test(c.key) && !have.has(c.key.slice(4))); if (days.length) paint(); }).catch(() => { });
    A("GET", `${url}/webcasts`).then(r => { if (!here()) return; offers = ((r && r.webcasts) || []).filter(w => !w.source || w.dismissed); drawOffers(); }).catch(() => { });

    // the readiness line's button while you are here already: go to the thing it means
    const to = n => { if (!n) return; n.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); n.focus({ preventScroll: true }); };
    act = k => {
      const now = list.querySelector(".vd-row.now");
      if (k === "source" || !now) return to(form.u);
      const p = now.querySelector(".vd-cam .primary"); if (!p) return to(now.querySelector(".vd-more > summary"));
      if (p.matches("[data-hand]")) p.click(); else to(p);
    };

    // ---- More options
    let drawn = false;
    const drawOpt = () => { if (!drawn) { drawn = true; options(ev, el.querySelector("#vdoptb"), { d: () => d, P, here, refresh, list: live }); } };
    more.addEventListener("toggle", e => { if (e.target !== more) return; optOpen = more.open; if (more.open) drawOpt(); });
    const openOpt = id => { more.open = true; drawOpt(); const n = el.querySelector("#" + id); if (n) n.scrollIntoView({ block: "start" }); };
    if (optOpen) drawOpt();
  }

  // ================================================================ 2. More options
  const MODE = { auto: ["Look for a video of every match", "The normal way: every match is tracked from its YouTube upload, and from the livestream when its camera is set up."],
    livestream: ["Only use the livestream", "For off-season events whose matches are never uploaded. Uploads are not looked for."] };
  function options(ev, el, o) {
    const { P, here } = o, M = (P.plan && P.plan.matches) || {}, fams = o.list().filter(s => s.kind === "per_match"), gone = (o.d().sources || []).filter(s => s.dismissed);
    const c0 = planCounts(P);                               // first shown: the matches that need a look
    let filt; try { filt = sessionStorage.getItem("cs:vpfilt"); } catch (e) { }
    if (!FILTERS.some(f => f[0] === filt)) filt = c0.problems ? "problems" : c0.limited ? "limited" : "all";
    const vids = o.list().filter(s => s.kind !== "per_match"), groups = P.groups || [];
    const tool = (nm, lay, cam) => `<li><span>${h(nm)}</span><a href="#/${ev}/sources/layout${lay ? "/" + enc(lay) : ""}">Boxes</a>${cam ? `<a data-hand href="#/${ev}/sources/calib/${cam}">Camera</a>` : ""}</li>`;
    const camFor = s => s.role === "alliance-side" ? `${s.station === "blue" ? "station_blue" : "station_red"}/${enc(s.id)}` : `overhead/${enc(s.id)}`;
    el.innerHTML = `<section><h3>Match uploads</h3><div class="vd-mode" id="vdmode" role="radiogroup" aria-label="Match uploads"></div>
        <div class="actrow"><button type="button" id="vpcheck">Check the videos again</button><button type="button" id="disc">Look on The Blue Alliance now</button>
          ${CS.help(`<span class="hl">Every upload linked to a match is looked at once: a few small pictures, no download. It is sorted into <b>wide</b> (a fixed camera over the field), <b>broadcast</b> (cuts between cameras) or <b>station cams</b> (the field with the two driver-station cameras in the corners).</span>
            <span class="hl">Each match uses its best wide video, else a station-cam or broadcast video (<b>limited tracking</b>). Identical uploads count once; a title that names another match is never used.</span>`, "How the video of a match is chosen")}</div><p class="vd-st muted" id="dst" role="status" hidden></p></section>
      <section><h3>Boxes and cameras by hand</h3><p class="muted">For anything the automatic set-up can't do: a picture inside the picture, graphics to ignore, station cameras.</p>
        <ul class="vd-tools">${vids.map(s => tool(nameOf(s), s.id, camFor(s))).join("")}${fams.length || groups.length ? tool("Match uploads", groups.length ? groups[0].id : fams[0].id, "overhead/uploads") : ""}${tool("Red station camera", null, "station_red")}${tool("Blue station camera", null, "station_blue")}</ul></section>
      ${fams.length ? `<section><h3>Series of uploads</h3><p class="muted">Videos with the same kind of title. Switch one off and none of its videos is used.</p><ul class="vd-fam">${fams.map(s => `<li data-id="${h(s.id)}"><label class="vd-chk"><input type="checkbox"${s.enabled === false ? "" : " checked"}><span><b>${h(s.label || s.id)}</b> <span class="muted">${s.n_videos || 0} video${s.n_videos === 1 ? "" : "s"}${s.channel ? ` · ${h(s.channel)}` : ""}${s.example_title ? ` · like “${h(s.example_title)}”` : ""}</span></span></label><button type="button" class="danger" data-rm>Remove</button></li>`).join("")}</ul>
        <p class="muted">Matches that aren't checked yet use titles that fit <code>${h((o.d().video_config || {}).prefer || "^Wide Match (default)")}</code>${(o.d().video_config || {}).reject ? `, never <code>${h(o.d().video_config.reject)}</code>` : ""}${o.d().station_pattern ? `; station cameras: <code>${h(o.d().station_pattern)}</code>` : ""}.</p></section>` : ""}
      ${gone.length ? `<section><h3>Removed</h3><p class="muted">From The Blue Alliance, kept away.</p><ul class="vd-fam">${gone.map(s => `<li data-id="${h(s.id)}"><span>${h(nameOf(s))}</span><button type="button" data-back>Bring back</button></li>`).join("")}</ul></section>` : ""}
      <section id="vdplan"${o.d().video_mode === "livestream" ? " hidden" : ""}><h3>The video of each match</h3><div id="vpsum"></div><div class="vp-filt" role="group" aria-label="Show matches" id="vpfilt"></div><div id="vpgrid"></div></section>
      ${o.d().jobs_inline ? "" : `<p class="muted">${h(CS.workerLine())} It reads the pictures for the boxes and the cameras.</p>`}`;
    el.onclick = async e => {
      const a = e.target.closest("[data-hand]"); if (a) { begin = a.getAttribute("href"); return; }
      const b = e.target.closest("[data-rm], [data-back]"); if (!b) return;
      const id = b.closest("[data-id]").dataset.id, rm = "rm" in b.dataset;
      if (rm && !await CS.ask({ title: "Remove these uploads?", html: "<p>None of their videos is used any more. You can bring them back here.</p>", ok: "Remove", danger: true })) return;
      try { await A(rm ? "DELETE" : "PATCH", `events/${ev}/sources/${enc(id)}`, rm ? undefined : { dismissed: false, enabled: true }); changed(ev); if (here()) route(false); }
      catch (x) { CS.toast(errMsg(x), { kind: "bad" }); }
    };
    el.querySelectorAll(".vd-fam input").forEach(i => i.onchange = async () => {
      try { await A("PATCH", `events/${ev}/sources/${enc(i.closest("[data-id]").dataset.id)}`, { enabled: i.checked }); CS.toast("Saved."); o.refresh(); changed(ev); }
      catch (x) { i.checked = !i.checked; CS.toast(`Not saved: ${errMsg(x)}`, { kind: "bad" }); }
    });
    // ---- are uploads looked for? (sources.json video_mode; the server suggests one from the kind of event)
    const mode = V => { const b = el.querySelector("#vdmode"), cur = V ? V.video_mode : o.d().video_mode || "auto", sug = V && !V.chosen && V.suggested;
      b.innerHTML = Object.entries(MODE).map(([k, [t, x]]) => `<label class="vd-chk"><input type="radio" name="vm" value="${k}"${k === cur ? " checked" : ""}><span><b>${t}</b>${sug === k ? ` <span class="pill">suggested</span>` : ""}<br><span class="muted">${x}${sug === k && V.suggested_why ? ` ${h(V.suggested_why)}.` : ""}</span></span></label>`).join("");
      b.onchange = async e => { try { await A("PUT", `events/${ev}/video-mode`, { video_mode: e.target.value }); CS.toast("Saved."); changed(ev); if (here()) route(false); } catch (x) { CS.toast(`Not saved: ${errMsg(x)}`, { kind: "bad" }); mode(V); } }; };
    mode(null); A("GET", `events/${ev}/video-mode`).then(V => { if (here()) mode(V); }).catch(() => { });
    // ---- check / discover
    const dst = t => { const s = el.querySelector("#dst"); if (s) { s.innerHTML = t; s.hidden = !t; } };
    const run = (id, first, start, end) => el.querySelector(id).onclick = async e => {
      const b = e.currentTarget; b.disabled = true; dst(first);
      try { const r = await job(ev, start(), t => dst(h(t))); if (!here()) return; CS.toast(end(r)); changed(ev); route(false); } catch (x) { dst(errHtml(x)); b.disabled = false; }
    };
    run("#vpcheck", "Looking at the videos…", () => A("POST", `events/${ev}/video-plan/check`, {}), r => `${r.checked} video${r.checked === 1 ? "" : "s"} checked.`);
    run("#disc", "Asking The Blue Alliance…", () => A("POST", `events/${ev}/sources/discover`), () => "Up to date with The Blue Alliance.");
    // ---- the grid
    const drawSum = () => {
      const c = planCounts(P), of = n => `${n}<span class="muted">/${c.n}</span>`, box = el.querySelector("#vpsum");
      box.innerHTML = P.error ? `<p class="muted">${h(errMsg(P.error))}</p>` : !P.plan ? `<p class="muted">Not worked out yet. It happens by itself with the first uploads. ${h(CS.workerLine())}</p>`
        : `<div class="vp-line"><span title="${h(TYPE_TIP.wide)}"><b>Wide</b> ${of(c.wide)}</span><span class="vp-dot" aria-hidden="true">·</span><span title="${h(TYPE_TIP.broadcast)}"><b>Broadcast</b> ${of(c.broadcast)}</span><span class="vp-dot" aria-hidden="true">·</span><span title="${h(TYPE_TIP.stations)}"><b>Station cams</b> ${of(c.stations)}</span></div>
          <p class="muted">${c.n - c.missing - c.limited} tracked in full${c.limited ? ` · <span class="vd-warn">${c.limited} limited</span>` : ""}${c.missing ? ` · ${c.missing} without a video` : ""}${c.dups ? ` · ${c.dups} copies ignored` : ""}${c.pending ? ` · ${c.pending} not looked at yet` : ""} · worked out ${h(when(P.plan.built_at))}</p>`;
    };
    const drawGrid = () => {
      const c = planCounts(P), g = el.querySelector("#vpgrid"), fb = el.querySelector("#vpfilt"), cnt = { all: c.n, nowide: c.nowide, limited: c.limited, problems: c.problems, over: c.over }, ov = P.overrides || {};
      fb.hidden = !c.n; if (!c.n) { g.innerHTML = ""; return; }
      fb.innerHTML = FILTERS.map(([k, t]) => `<button type="button" class="chip ${k === filt ? "on" : ""}" data-f="${k}" aria-pressed="${k === filt}">${t} <span class="muted">${cnt[k]}</span></button>`).join("");
      const ks = c.keys.filter(k => keep(filt, M[k], ov[k]));
      const row = k => { const e = M[k];
        return `<tr data-k="${h(k)}" class="${(e.problems || []).length ? "prob" : ""}"><th scope="row"><button type="button" class="vp-mk" aria-haspopup="dialog">${h(e.label || k)}</button>${ov[k] ? ico("admin", "ov", "changed by an admin") : ""}</th>
          ${TYPES.map(([t, l]) => `<td data-l="${l}">${cellHtml(e, t)}</td>`).join("")}<td data-l="Live clip">${liveCell(e)}</td><td class="vp-uc">${usesHtml(e)}</td></tr>`; };
      const qs = ks.filter(k => /_qm\d+$/.test(k)), po = ks.filter(k => !/_qm\d+$/.test(k));
      const sec = (t, L) => L.length ? `<tbody><tr class="vp-sec"><th colspan="6" scope="rowgroup">${t} <span class="muted">${L.length}</span></th></tr>${L.map(row).join("")}</tbody>` : "";
      g.innerHTML = ks.length ? `<div class="vp-gw"><table class="vp-grid"><thead><tr><th scope="col">Match</th>${TYPES.map(([t, l, s]) => `<th scope="col" title="${h(TYPE_TIP[t])}"><span class="vp-hl">${l}</span><span class="vp-hs" aria-hidden="true">${s}</span></th>`).join("")}
          <th scope="col"><span class="vp-hl">Live clip</span><span class="vp-hs" aria-hidden="true">Live</span></th><th scope="col" class="vp-uc">Tracked from</th></tr></thead>${sec("Qualifications", qs)}${sec("Playoffs", po)}</table></div>
          <p class="vp-legend muted small">${ico("starOn", "on")} used · ${ico("check", "ok")} there · ${ico("warn", "lim")} limited tracking · <span class="vp-n">2</span> several videos · <span class="vp-n"><i>dup 1</i></span> copies · <span class="vp-pend">…</span> being checked</p>`
        : `<div class="empty small">No match here.</div>`;
    };
    drawSum(); drawGrid();
    el.querySelector("#vpfilt").onclick = e => { const b = e.target.closest("[data-f]"); if (!b) return; filt = b.dataset.f; try { sessionStorage.setItem("cs:vpfilt", filt); } catch (x) { } drawGrid(); };
    el.querySelector("#vpgrid").onclick = e => { const tr = e.target.closest("tr[data-k]"); if (tr) matchSheet(tr.dataset.k); };
    // ---- one match: its videos, why this one, and the choice
    function matchSheet(k) {
      const sh = CS.sheet({ title: `${h((M[k] || {}).label || k)}: videos`, wide: true });
      const RANK = ["wide", "stations", "broadcast", undefined, null];
      function draw() {
        const e = M[k] || { candidates: [] }, ov = (P.overrides || {})[k] || null, L = e.live, tr = (e.candidates || []).find(c => c.id === e.track);
        const cs = (e.candidates || []).slice().sort((a, b) => (b.id === e.track) - (a.id === e.track) || (b.id === e.stations) - (a.id === e.stations) || RANK.indexOf(a.type) - RANK.indexOf(b.type));
        const card = c => {
          const fl = [c.id === e.track && `<span class="vp-f on">${ico("starOn", "on")} used for tracking${e.pinned ? " (chosen by hand)" : ""}</span>`, c.id === e.stations && `<span class="vp-f on">${ico("starOn", "on")} used for the station cameras${e.pinned_stations ? " (chosen by hand)" : ""}</span>`,
            c.dup_of && `<span class="vp-f">copy of ${h(c.dup_of)}</span>`, c.excluded && `<span class="vp-f bad">${ico("ban")} ${h(c.excluded)}</span>`, c.title_ok === false && !c.excluded && `<span class="vp-f bad">title names another match</span>`, c.pending && `<span class="vp-f">not looked at yet</span>`].filter(Boolean);
          const excl = ov && (ov.exclude || []).includes(c.id), yt = `https://youtu.be/${enc(c.id)}`;
          return `<article class="vp-cand ${c.id === e.track ? "chosen" : ""} ${c.excluded ? "excl" : ""}">
            <a class="vp-th" href="${h(yt)}" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true"><img src="https://i.ytimg.com/vi/${h(c.id)}/mqdefault.jpg" alt="" loading="lazy" width="160" height="90"></a>
            <div class="vp-ci"><div class="vp-ct"><a href="${h(yt)}" target="_blank" rel="noopener noreferrer">${h(c.title || c.id)}<span class="vh"> (opens YouTube)</span></a></div>
              <div class="muted small">${h(c.channel || "?")} · ${mmss(c.duration)}${c.height ? ` · ${h(c.height)}p` : ""} · ${(c.via || []).includes("tba") ? "linked on The Blue Alliance" : (c.via || []).includes("admin") ? "added by an admin" : "from a channel or playlist"}</div>
              ${c.type ? `<div class="vp-ty"><span class="pill vp-p ${h(c.type)}" title="${h(TYPE_TIP[c.type] || "")}">${h(TYPE_L[c.type] || c.type)}</span> <span class="muted small">${c.conf != null ? Math.round(c.conf * 100) + "% sure · " : ""}${h(c.why || "")}</span></div>` : ""}
              ${fl.length ? `<div class="vp-fl">${fl.join("")}</div>` : ""}
              <div class="vp-ab">${c.id !== e.track ? `<button type="button" data-act="pin" data-v="${h(c.id)}">Use this one</button>` : ""}
                ${c.type === "stations" && c.id !== e.stations ? `<button type="button" data-act="pst" data-v="${h(c.id)}">Use for the station cameras</button>` : ""}
                <button type="button" data-act="${excl ? "inc" : "exc"}" data-v="${h(c.id)}">${excl ? "Allow again" : "Never use"}</button></div></div></article>`;
        };
        sh.body.innerHTML = `<div class="vd vd-ms1"><div class="vp-head">${tr ? `Tracked from <b>${h(tr.title || tr.id)}</b> <span class="muted">(${h(TYPE_L[tr.type] || "?")}, ${e.pinned ? "chosen by hand" : "chosen automatically"})</span>${e.limited ? `<div class="vp-limn">${ico("warn", "lim")} Limited tracking: ${h(e.limited)}.</div>` : ""}`
            : L && L.trackable ? "Tracked from the livestream clip." : e.pending ? "Its videos are still being looked at." : "No video to track from yet."}</div>
          ${(e.problems || []).length ? `<div class="vp-prob">${e.problems.map(p => `<div>${ico("warn", "lim")} ${h(p)}</div>`).join("")}</div>` : ""}
          ${L ? `<div class="vp-live small"><b>Livestream</b> ${L.clip && CS.mediaUrl && CS.mediaUrl(L.clip) ? `<a href="${h(CS.mediaUrl(L.clip))}" target="_blank" rel="noopener">clip</a>` : "match found, no clip"} · ${L.trackable ? "can be tracked" : h(L.note || "can't be tracked")}</div>` : ""}
          ${cs.map(card).join("")}
          <form class="vd-addr"><input name="u" placeholder="Add a YouTube link for this match" aria-label="YouTube link for this match" required autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="url"><button>Add</button></form>
          <div class="actrow">${ov ? `<button type="button" data-act="auto">Choose automatically again</button>` : ""}${(e.candidates || []).some(c => ytId(c.id)) ? `<button type="button" data-act="chk">Look at these videos again</button>` : ""}<span class="muted" id="vpst" role="status"></span></div>
          ${ov ? `<p class="muted small">Changed by ${h(ov.by || "an admin")}, ${h(when(ov.at))}.</p>` : ""}</div>`;
        const say = t => { const s = sh.body.querySelector("#vpst"); if (s) s.textContent = t; };
        const put = async n => {
          say("Saving…");
          try {
            const r = await A("PUT", `events/${ev}/video-plan/matches/${enc(k)}`, n);
            P.overrides = P.overrides || {}; if (r.override) P.overrides[k] = r.override; else delete P.overrides[k];
            if (r.entry) M[k] = Object.assign(r.entry, { label: (M[k] || {}).label || r.entry.label, played: (M[k] || {}).played });
            draw(); drawGrid(); drawSum();
          } catch (x) { say(errMsg(x)); }
        };
        const cur = () => ({ pin: (ov && ov.pin) || null, pin_stations: (ov && ov.pin_stations) || null, exclude: ((ov && ov.exclude) || []).slice(), add: ((ov && ov.add) || []).slice() });
        sh.body.querySelectorAll("[data-act]").forEach(b => b.onclick = async () => {
          const n = cur(), v = b.dataset.v, a = b.dataset.act;
          if (a === "auto") return put({ pin: null, pin_stations: null, exclude: [], add: [] });
          if (a === "chk") {
            try { say("Looking…"); await job(ev, A("POST", `events/${ev}/video-plan/check`, { only: (e.candidates || []).map(c => c.id).filter(ytId) }), say); sh.close(); if (here()) route(false); } catch (x) { say(plainErr(x).text); }
            return;
          }
          if (a === "pin") { n.pin = v; n.exclude = n.exclude.filter(x => x !== v); }
          if (a === "pst") n.pin_stations = v;
          if (a === "exc") { n.exclude.push(v); if (n.pin === v) n.pin = null; if (n.pin_stations === v) n.pin_stations = null; }
          if (a === "inc") n.exclude = n.exclude.filter(x => x !== v);
          put(n);
        });
        sh.body.querySelector("form").onsubmit = x => { x.preventDefault(); const n = cur(); n.add.push(x.target.u.value.trim()); put(n); };
      }
      draw();
    }
  }

  // ---------------------------------------------------------------- the picture both tools draw on
  function FrameView(wrap, opts = {}) {
    const c = document.createElement("canvas"); c.className = "vd-canvas"; wrap.appendChild(c);
    const lens = document.createElement("canvas"); lens.className = "vd-lens"; lens.width = lens.height = 180; wrap.appendChild(lens);
    const ctx = c.getContext("2d"), lctx = lens.getContext("2d");
    const V = { img: null, W: 1920, H: 1080, s: 1, c, ctx, draw: () => { }, mouse: null, zoom: opts.zoom || 4 };
    V.size = () => {
      const w = wrap.clientWidth || 900, dpr = window.devicePixelRatio || 1;
      V.s = w / V.W; c.width = Math.round(w * dpr); c.height = Math.round(V.H * V.s * dpr);
      c.style.width = w + "px"; c.style.height = V.H * V.s + "px"; ctx.setTransform(dpr * V.s, 0, 0, dpr * V.s, 0, 0); V.render();
    };
    V.setImage = (img, W, H) => { V.img = img; V.W = W || img.naturalWidth; V.H = H || img.naturalHeight; V.size(); };
    V.toImg = ev => { const r = c.getBoundingClientRect(); return [(ev.clientX - r.left) / V.s, (ev.clientY - r.top) / V.s]; };
    V.render = () => {
      ctx.clearRect(0, 0, V.W, V.H);
      if (V.img) ctx.drawImage(V.img, 0, 0, V.W, V.H);
      else { ctx.fillStyle = "#1b2330"; ctx.fillRect(0, 0, V.W, V.H);
        if (V.empty) { ctx.fillStyle = "#c2d0d4"; ctx.font = `${15 / V.s}px system-ui, sans-serif`; ctx.textAlign = "center"; ctx.fillText(V.empty, V.W / 2, V.H / 2); ctx.textAlign = "start"; } }
      V.draw(ctx);
      if (V.mouse && V.img) {               // magnifier lens for precise clicks
        const [x, y] = V.mouse, z = V.zoom, L = lens.width / z;
        lctx.imageSmoothingEnabled = false; lctx.clearRect(0, 0, lens.width, lens.height);
        lctx.drawImage(c, (x - L / 2) * V.s * (c.width / (V.W * V.s)), (y - L / 2) * V.s * (c.height / (V.H * V.s)),
                       L * V.s * (c.width / (V.W * V.s)), L * V.s * (c.height / (V.H * V.s)), 0, 0, lens.width, lens.height);
        lctx.strokeStyle = "#fff"; lctx.lineWidth = 1; lctx.beginPath();
        lctx.moveTo(lens.width / 2, 0); lctx.lineTo(lens.width / 2, lens.height); lctx.moveTo(0, lens.height / 2); lctx.lineTo(lens.width, lens.height / 2); lctx.stroke();
        lens.style.display = "block";
        lens.style.left = (V.mouse[0] * V.s > (wrap.clientWidth / 2) ? 8 : wrap.clientWidth - lens.width - 8) + "px";
      } else lens.style.display = "none";
    };
    if (opts.edit) { c.classList.add("vd-draw"); c.tabIndex = 0; c.setAttribute("role", "application"); c.setAttribute("aria-label", opts.edit); }
    // the magnifier: follows a mouse; a finger or pen shows it only while pressed (touch has no hover)
    c.addEventListener("pointermove", e => { if (opts.lens && (e.pointerType === "mouse" || e.buttons)) { V.mouse = V.toImg(e); V.render(); } });
    c.addEventListener("pointerleave", () => { V.mouse = null; V.render(); });
    c.addEventListener("pointerup", e => { if (e.pointerType !== "mouse" && V.mouse) { V.mouse = null; V.render(); } });
    c.addEventListener("blur", () => { if (V.mouse) { V.mouse = null; V.render(); } });
    const onR = () => V.size(); window.addEventListener("resize", onR); cleanup.push(() => window.removeEventListener("resize", onR));
    return V;
  }

  // ================================================================ 3. set a camera up by hand
  // Read the video -> check the picture -> save. Only when the picture is wrong (or no AprilTag could be read) a person
  // shows where the field's lines are: pick one on the map, tap along it in the picture; the fit runs again after every tap.
  const LN = { edge_ro: ["Red outpost side", "#ffd43b", [0, WID, LEN, WID]], edge_bo: ["Blue outpost side", "#ff922b", [0, 0, LEN, 0]],
    edge_red: ["Red wall", "#ff5a5f", [LEN, 0, LEN, WID]], edge_blue: ["Blue wall", "#4f98ff", [0, 0, 0, WID]], centerline: ["White centre line", "#ffffff", [LEN / 2, 0, LEN / 2, WID]],
    zone_red: ["Red zone line", "#ff9ea1", [12.513, 0, 12.513, WID]], zone_blue: ["Blue zone line", "#8fc0ff", [4.028, 0, 4.028, WID]] };
  const mapSvg = `<svg viewBox="-60 -60 1774 927" aria-hidden="true"><image href="field.jpg" width="1654" height="807" preserveAspectRatio="none"/>${Object.entries(LN).map(([k, [, c, p]]) => {
    const xy = `x1="${Math.round((LEN - p[0]) * 100)}" y1="${Math.round(p[1] * 100)}" x2="${Math.round((LEN - p[2]) * 100)}" y2="${Math.round(p[3] * 100)}"`;
    return `<g data-p="line:${k}"><line class="hit" ${xy}/><line class="ln" ${xy} stroke="${c}"/></g>`; }).join("")}</svg>`;

  async function cameraPage(ev, el, target, vid, here) {
    target = TARGETS[target] ? target : "overhead";
    const station = target !== "overhead", auto = begin === location.hash; begin = null;
    const [cal, d, P, L, ls] = await Promise.all([A("GET", `events/${ev}/calibration`), A("GET", `events/${ev}/sources`), station ? {} : A("GET", `events/${ev}/video-plan`).catch(() => ({})),
      station ? A("GET", `events/${ev}/layout`) : null, liveRec.load(ev).catch(() => null)]);
    if (!here()) return;
    const S = (d.sources || []).filter(s => !s.dismissed), stat = (cal.targets || []).find(t => t.target === target) || {}, base = `events/${ev}/calibration/${target}`;
    // which video: the one in the address, else today's stream, else the main recording, else the match uploads (their widest kind)
    const grp = ((P && P.groups) || []).filter(g => g.type === "wide").sort((a, b) => b.n - a.n)[0] || S.find(s => s.kind === "per_match" && s.n_videos);
    const own = station && Object.entries(((L && L.layout) || {}).sources || {}).find(([, v]) => (v.regions || []).some(r => r.kind === target));
    const src = station ? S.find(s => s.id === (own ? own[0] : vid)) : vid === "uploads" ? null : S.find(s => s.id === vid)
      || S.find(s => s.id === d.stream_source) || S.find(s => s.kind !== "per_match" && whatOf(s) === "main") || null;
    const srcId = station ? null : src ? src.id : grp ? grp.id : null, isLive = !!src && src.kind === "livestream";
    const name = station ? TARGETS[target] : src ? nameOf(src) : "Match uploads";
    if (station && !own) {
      const to = (src || S.find(s => s.id === vid) || S.find(s => s.id === d.stream_source) || S[0] || {}).id;
      el.innerHTML = `<p class="vd-for">${h(name)}</p><div class="empty"><b>First show where this camera is in the picture</b>Draw a “${KSHORT[target]}” box around it, save, and come back here.<div class="acts"><a class="cmp-btn primary" href="#/${ev}/sources/layout${to ? "/" + enc(to) : ""}">Draw the box</a></div></div>`;
      return;
    }
    if (!station && !srcId) {
      el.innerHTML = `<div class="empty"><b>There is no video to look at yet</b>Add the event's stream or a recording first.<div class="acts"><a class="cmp-btn primary" href="#/${ev}/sources">Open Video setup</a></div></div>`;
      return;
    }
    const mine = isLive && ls && ls.source && ls.source.id === src.id, clips = mine ? ((ls.matches || {}).recent || []).filter(r => r.clip && r.key).slice(-4).reverse() : [];
    const WHEN = [["latest", "the last 3 minutes"], ...clips.map(r => ["match:" + r.key, `match ${shortKey(r.key)}`]), ["ago:10", "10 minutes ago"], ["ago:20", "20 minutes ago"], ["ago:30", "30 minutes ago"], ["ago:60", "an hour ago"]];
    let whenV = mine && ls.state !== "recording" && clips.length ? "match:" + clips[0].key : "latest";
    const savedCam = src ? src.camera : stat.saved && !station && S.some(s => s.kind === "livestream" && s.camera && s.camera.file === "camera.json") ? null : stat.saved ? stat : null;
    const last = stat.candidate && (station || stat.candidate.source === srcId) ? stat.candidate : null;

    let stage = "read", W = 1920, H = 1080, tags = {}, points = {}, lines = {}, drop = new Set(), NP = {}, NL = {}, overlay = null, report = null, read = null, pick = null, err = null, busy = false, fitErr = null, hist = [], turned = false;
    const showing = { grid: true, lines: true, tags: true };
    el.innerHTML = `<p class="vd-for">${h(name)}</p><ol class="vd-steps" id="cs"></ol>
      <div class="vd-work"><div class="vd-see" id="csee" hidden><div class="vd-wrap" id="ccv"></div><p class="vd-live" id="clive" role="status" hidden></p></div>
        <section class="card vd-do" id="cdo" aria-live="polite"></section></div>
      <details class="card fold" id="cdet" hidden><summary><b>AprilTags and numbers</b><span class="fold-s" id="cdets"></span></summary><div id="cdetb"></div></details>`;
    const $ = s => el.querySelector(s), box = $("#cdo");
    const V = FrameView($("#ccv"), { lens: true, zoom: 4, edit: "The picture. Pick a line first, then click or tap along it. With the keyboard: Enter places a spot, the arrow keys move it, Delete removes it." });
    const loadFrame = async () => { try { V.setImage(await loadImg(imgUrl(base + "/frame.jpg")), W, H); } catch (e) { V.W = W; V.H = H; V.size(); } };

    // ---- drawing on the picture
    V.draw = ctx => {
      const s = V.s, dot = (p, c, r) => { ctx.beginPath(); ctx.arc(p[0], p[1], r / s, 0, 7); ctx.fillStyle = c; ctx.fill(); ctx.lineWidth = 2 / s; ctx.strokeStyle = "#111"; ctx.stroke(); };
      paintOverlay(ctx, overlay, s, showing);
      const out = new Set(((report && report.dropped_tags) || []).map(x => +x.id));
      if (showing.tags) { paintDropped(ctx, report && report.items, s); if (!overlay || (stage === "fix" && s > .4)) paintTags(ctx, Object.fromEntries(Object.entries(tags).filter(([id]) => !drop.has(+id) && !out.has(+id))), s); }
      if (stage !== "fix") return;
      for (const [k, ps] of Object.entries(lines)) {
        const c = LN[k] ? LN[k][1] : "#f06595", on = pick === "line:" + k;
        if (ps.length > 1) { ctx.strokeStyle = c; ctx.lineWidth = (on ? 3 : 2) / s; ctx.setLineDash([9 / s, 6 / s]); ctx.beginPath(); ps.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]).forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); ctx.setLineDash([]); }
        ps.forEach(p => dot(p, c, on ? 6 : 4.5));
      }
      for (const [k, p] of Object.entries(points)) {
        const it = ((report && report.items) || []).find(i => i.kind === "point" && i.id === k);
        if (it && it.pred) { ctx.strokeStyle = "#ffd43b"; ctx.lineWidth = 2 / s; ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(it.pred[0], it.pred[1]); ctx.stroke(); }
        dot(p, "#ff922b", k === pick ? 7 : 5); ctx.font = `bold ${12 / s}px system-ui`; ctx.fillStyle = "#ff922b"; ctx.fillText((NP[k] || {}).short || (k.startsWith("tag_") ? k.slice(4) : k), p[0] + 9 / s, p[1] + 14 / s);
      }
    };

    // ---- the steps
    const verdict = () => report ? verdictOf(report) : null, bad = () => verdict() === "bad", canSave = () => !!report && !fitErr && !busy && fitted;
    let fitted = false;                                    // the server holds a camera for what is on the picture
    const whenSel = () => isLive ? `<label class="vd-when">from <select id="cwhen">${WHEN.map(([v, t]) => `<option value="${h(v)}"${v === whenV ? " selected" : ""}>${h(t)}</option>`).join("")}</select></label>` : "";
    function draw() {
      const at = stage === "read" || stage === "busy" ? 0 : 1, N = ["Read the video", "Check the picture", "Save"];
      $("#cs").innerHTML = N.map((t, i) => `<li class="${i < at ? "done" : i === at ? "on" : ""}"${i === at ? ' aria-current="step"' : ""}><i>${i < at ? CS.icon("check") : i + 1}</i>${t}</li>`).join("");
      if (stage !== "fix") box._h = null;
      $("#csee").hidden = !V.img; if (V.img) V.size();
      V.c.classList.toggle("vd-draw", stage === "fix"); $("#csee").classList.toggle("stick", stage === "fix"); drawLive(); drawDet();        // (a finger scrolls the page over the picture until spots are marked)
      if (stage === "busy") return;
      if (stage === "read") {
        box.innerHTML = `${err ? `<div class="vd-v bad"><b class="vd-vt">${CS.icon("warn")} That didn't work</b><p>${calErrHtml(err)}</p></div>` : `<p class="vd-big">Cyber-Scout looks at a few pictures of ${station ? "this camera" : isLive ? "the recording" : src ? "this video" : "a match video"} and finds the AprilTags around the field. It takes about a minute.</p>`}
          <div class="actrow"><button type="button" class="primary" id="cgo">${err ? "Try again" : V.img ? "Read it again" : "Read the video"}</button>${whenSel()}${last && !read ? `<button type="button" id="clast">Carry on with the last try</button>` : ""}</div>
          ${savedCam ? `<p class="muted">The camera set now stays in use until you save a new one.${last && stat.saved && stat.has_frame && (!src || src.camera.file === "camera.json") ? ` <button type="button" class="vd-link" id="ccur">Show it on the last picture</button>` : ""}</p>` : ""}
          <details class="vd-sub"><summary>Another camera</summary><ul class="vd-tools">${S.filter(s => s.kind !== "per_match" && s.role !== "alliance-side" && s.id !== srcId).map(s => `<li><a href="#/${ev}/sources/calib/overhead/${enc(s.id)}">${h(nameOf(s))}</a></li>`).join("")}${grp && (src || station) ? `<li><a href="#/${ev}/sources/calib/overhead/uploads">Match uploads</a></li>` : ""}${["station_red", "station_blue"].filter(t => t !== target).map(t => `<li><a href="#/${ev}/sources/calib/${t}">${TARGETS[t]}</a></li>`).join("")}</ul></details>`;
        const w = $("#cwhen"); if (w) w.onchange = () => { whenV = w.value; };
        $("#cgo").onclick = readVideo; const c = $("#clast"), u = $("#ccur"); if (c) c.onclick = carryOn; if (u) u.onclick = showSaved;
      } else if (stage === "check") {
        const b = bad();
        box.innerHTML = `${verdict() === "good" ? "" : verdictHtml(report)}<p class="vd-q">${b ? "Look at the drawing: robots and shots would land in the wrong places." : station ? "Does the drawn field sit on the real one?" : ASK}</p>
          <div class="actrow">${b ? `<button type="button" class="primary" id="cfix">Fix it by hand</button><button type="button" id="csave">Save anyway</button>` : `<button type="button" class="primary" id="csave">Yes, save it</button><button type="button" id="cfix">No, fix it by hand</button>`}<button type="button" id="cre">Read another moment</button></div><p class="vd-ml vd-kk">${LEGEND}</p>`;
        $("#cfix").onclick = () => { stage = "fix"; draw(); }; $("#cre").onclick = () => { stage = "read"; err = null; draw(); };
        $("#csave").onclick = e => save(e.currentTarget);
      } else drawFix();
    }
    /** under the picture: how the drawing fits now, and what to press next.  Always the same height, so nothing moves under a finger */
    function drawLive() {
      const p = $("#clive"), v = verdict(); p.hidden = stage !== "fix"; if (p.hidden) return;
      const few = fitErr && /not enough|need more|few correspond|could ?n.t find a camera position/i.test(calPlain(fitErr)), c = busy || few ? "" : fitErr ? "bad" : v || "";
      const k = pick && pick.startsWith("line:") ? pick.slice(5) : null, n = k ? (lines[k] || []).length : 0, L = pick ? `<b>${h(nm(pick))}</b>` : "";
      const thin = Object.keys(tags).length - drop.size < 4 && Object.keys(lines).length < 4;      // little to go on: a good fit of it proves less
      const say = busy ? "Checking…" : few ? "Not enough to go on yet." : fitErr ? calPlain(fitErr) : v === "good" ? `${thin ? "What you marked fits" : "It fits"}. Look over the whole drawing, then save.`
        : v === "check" ? (report.verdict_reasons || []).filter(x => x.level === "check").map(x => x.text)[0] || "Look closely: does the drawing sit on the field?" : v ? `Not there yet: ${shortBad(report)}.` : "";
      const tip = v === "check" && /click/.test(say) ? "Undo it, or drag it to the right place." : !pick ? (v === "good" && !thin ? "" : "Pick a line you can see well, on the map or in the list.") : !k ? `Tap ${L} in the picture.` : n === 0 ? `Now tap along ${L} in the picture.` : n === 1 ? `Tap a second spot on ${L}, far from the first.` : v !== "good" ? "Next: a line in another direction." : thin ? "One more line makes it surer." : "";
      p.className = `vd-live ${c}`;
      p.innerHTML = `${busy ? `<span class="vd-spin" aria-hidden="true"></span>` : CS.icon(c === "good" ? "check" : c ? "warn" : "video")}<span>${[h(say), tip].filter(Boolean).join("<br>")}</span>`;
    }
    const nm = k => k.startsWith("line:") ? (LN[k.slice(5)] || [((NL[k.slice(5)] || {}).label) || k])[0] : (NP[k] || {}).label || k;
    function drawFix() {
      const keep = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.p, open = [...box.querySelectorAll("details")].map(x => x.open);
      const saveBtn = () => { const b = $("#csave"); b.disabled = !canSave(); b.className = canSave() && verdict() === "good" ? "primary" : ""; b.textContent = bad() && fitted ? "Save anyway" : "Save"; };
      const html = `<h2>Show where the lines are</h2>${Object.keys(tags).length < 2 && read && !Object.keys(lines).length ? `<p>${Object.keys(tags).length ? `Only AprilTag ${h(Object.keys(tags)[0])} could be read, and it takes 2.` : "No AprilTag could be read."} ${h(noTagsNext(read))}</p>` : ""}
        <div class="vd-pick"><div class="vd-map${turned ? " turned" : ""}">${mapSvg}<button type="button" id="cturn" title="Turn the map so it lies like the picture" aria-label="Turn the map"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.500 9a8 8 0 1 1-.9 5M4.500 4v5h5"/></svg></button></div>
          <div class="vd-lines" role="group" aria-label="Field lines">${Object.keys(LN).map(k => { const m = (lines[k] || []).length, on = pick === "line:" + k; return `<button type="button" class="chip${on ? " on" : ""}" data-p="line:${k}" aria-pressed="${on}"><i style="background:${LN[k][1]}"></i>${LN[k][0]}${m ? ` <b>${m}</b>` : ""}</button>`; }).join("")}</div></div>
        <div class="actrow"><button type="button" id="csave">Save</button><button type="button" id="cundo"${hist.length ? "" : " disabled"}>Undo the last spot</button>${hist.length ? `<button type="button" id="cclear">Remove all spots</button>` : ""}<button type="button" id="cre">Read another moment</button></div>
        <details class="vd-sub"><summary>Corners and single points</summary><p class="muted">A corner or a line's end counts too, when you see it exactly.</p>${pointList()}</details>`;
      if (box._h === html && $("#csave")) return saveBtn();               // unchanged: a finger may be on it
      box._h = html; box.innerHTML = html; saveBtn();
      box.querySelectorAll("details").forEach((x, i) => { x.open = !!open[i]; });
      box.querySelectorAll("svg g[data-p]").forEach(g => { g.classList.toggle("on", g.dataset.p === pick); g.classList.toggle("set", (lines[g.dataset.p.slice(5)] || []).length > 1); });
      if (keep) { const f = box.querySelector(`button[data-p="${keep}"]`); if (f) f.focus(); }
      $("#csave").onclick = e => save(e.currentTarget); $("#cre").onclick = () => { stage = "read"; err = null; draw(); };
      $("#cundo").onclick = () => { const x = JSON.parse(hist.pop()); points = x.points; lines = x.lines; draw(); refit(); };
      const cl = $("#cclear"); if (cl) cl.onclick = () => { mark(); points = {}; lines = {}; pick = null; draw(); refit(); };
      $("#cturn").onclick = () => { turned = !turned; box.querySelector(".vd-map").classList.toggle("turned", turned); };
    }
    box.addEventListener("click", e => {
      const x = e.target.closest("[data-rmp]"); if (x) { mark(); delete points[x.dataset.rmp]; draw(); return refit(); }
      const p = e.target.closest("[data-p]"); if (!p) return;
      pick = pick === p.dataset.p ? null : p.dataset.p; draw(); V.render();
      if (pick && $("#csee").getBoundingClientRect().top < 0) $("#csee").scrollIntoView({ block: "start" });
    });
    const pointList = () => { const G = {}; Object.entries(NP).forEach(([k, v]) => { if (v.group !== "tags" || !tags[k.slice(4)]) (G[v.group] = G[v.group] || []).push([k, v]); });
      const T = { field: "Corners", lines: "Ends of lines", tags: "Middle of an AprilTag (one that wasn't read)" };
      return Object.entries(G).map(([g, l]) => `<p class="vd-lab">${h(T[g] || g)}</p><div class="vd-lines">${l.map(([k, v]) => `<span><button type="button" class="chip${k === pick ? " on" : ""}" data-p="${h(k)}" aria-pressed="${k === pick}">${h(g === "tags" ? k.slice(4) : v.label)}${points[k] ? CS.icon("check") : ""}</button>${points[k] ? `<button type="button" class="vd-x" data-rmp="${h(k)}" aria-label="Remove ${h(v.label)}">${CS.icon("close")}</button>` : ""}</span>`).join("")}</div>`).join(""); };
    /** what was read, tags to leave out, what is drawn, and the numbers of the fit */
    function drawDet() {
      const D = $("#cdet"), r = report, out = new Map(((r && r.dropped_tags) || []).map(x => [+x.id, x]));
      D.hidden = stage === "read" || stage === "busy" || !read; if (D.hidden) return;
      $("#cdets").textContent = [`${Object.keys(tags).length} AprilTags`, r ? fitQ(r) : ""].filter(Boolean).join(" · ");
      $("#cdetb").innerHTML = `<p class="muted">${h(readLine({ read, frame_tags: read.frame_tags }))}</p>
        <p class="vd-lab">AprilTags used. Untick one that sits wrong.</p><div class="vd-lines">${Object.entries(tags).map(([id, t]) => `<label class="chip${drop.has(+id) ? "" : " on"}${out.has(+id) ? " out" : ""}"><input type="checkbox" data-t="${h(id)}"${drop.has(+id) ? "" : " checked"}>${h(id)}${out.has(+id) ? " (left out)" : t.predicted ? " (found later)" : ""}</label>`).join("") || `<span class="muted">none</span>`}</div>
        ${r ? `<p class="vd-lab">How far off, in pixels</p>${tagErrs(r.items)}<dl class="vd-kv">${Object.entries(r.lines || {}).map(([k, v]) => { const q = k.replace(" (auto)", ""); return `<div><dt>${h((LN[q] || [(NL[q] || {}).label || q])[0])}${/auto/.test(k) ? " (found by itself)" : ""}</dt><dd>${h(v)} px</dd></div>`; }).join("")}${(r.items || []).filter(i => i.kind === "point").map(i => `<div><dt>${h(nm(i.id))}</dt><dd>${h(i.err_px)} px</dd></div>`).join("")}
          <div><dt>Camera</dt><dd>at ${(r.C || []).map(v => (+v).toFixed(1)).join(", ")} m · focal length ${h(r.f)} px · lens ${h(r.k1)}</dd></div></dl>` : ""}
        <p class="vd-lab">Drawn on the picture</p><div class="vd-lines">${[["lines", "Field and hubs"], ["grid", "Grid"], ["tags", "AprilTags"]].map(([k, t]) => `<label class="chip${showing[k] ? " on" : ""}"><input type="checkbox" data-s="${k}"${showing[k] ? " checked" : ""}>${t}</label>`).join("")}</div>`;
      $("#cdetb").onchange = e => { const t = e.target.dataset;
        if (t.s) { showing[t.s] = e.target.checked; V.render(); return drawDet(); }
        if (!t.t) return; if (e.target.checked) drop.delete(+t.t); else drop.add(+t.t); drawDet(); V.render(); refit(); };
    }

    // ---- the work: read, fit (again after every change), save
    const orient = () => { if (report && report.C) turned = +report.C[1] < WID / 2; };      // the map lies like the picture: the camera's side at the bottom
    async function readVideo() {
      stage = "busy"; err = null; draw(); $("#cdet").hidden = true;
      box.innerHTML = `<p class="vd-big"><span class="vd-spin" aria-hidden="true"></span><span id="cbst">Reading the video and looking for AprilTags. About a minute.</span></p>`;
      const t0 = Date.now(), say = t => { const b = $("#cbst"); if (b) b.textContent = t && !/^Working/.test(t) ? cap(calPlain(t)) : `Reading the video and looking for AprilTags: ${Math.round((Date.now() - t0) / 1000)} s, usually about a minute.`; };
      try {
        const r = await job(ev, A("POST", base + "/detect", Object.assign(srcId ? { source: srcId } : {}, isLive ? { when: whenV } : {})), say);
        if (!here()) return;
        W = r.W; H = r.H; tags = r.tags || {}; NP = r.points || {}; NL = r.lines || {}; report = r.report || null; overlay = r.overlay || null; read = Object.assign({ frame_tags: r.frame_tags }, r.read);
        points = {}; lines = {}; drop = new Set(); hist = []; pick = null; fitErr = null; fitted = false;
        await loadFrame(); if (!here()) return;
        if (Object.keys(tags).length < 2) { stage = "fix"; draw(); return; }
        const b = $("#cbst"); if (b) b.textContent = `${Object.keys(tags).length} AprilTags found. Working out where the camera is…`;
        await fit(); if (!here()) return;
        stage = fitErr ? "fix" : "check"; draw();
      } catch (e) { if (here()) { stage = "read"; err = e; draw(); } }
      if (here() && innerWidth < 1000) el.scrollIntoView({ block: "start" });
    }
    const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
    const body = () => ({ points, line_clicks: Object.fromEntries(Object.entries(lines).filter(([, p]) => p.length > 1)), drop_tags: [...drop], auto_lines: true, more_tags: true });
    async function fit() {
      fitted = false;
      try {
        const r = await job(ev, A("POST", base + "/fit", body())); if (!here()) return;
        if (r.error) { fitErr = r.error; report = null; overlay = null; return; }
        fitErr = null; report = r.report; overlay = r.overlay; tags = Object.assign({}, tags, r.tags); fitted = true; orient();
      } catch (e) { fitErr = errMsg(e); }
    }
    let t = 0, again = false;
    /** the live check: half a second after the last change, one at a time */
    function refit() { V.render(); fitted = false; clearTimeout(t); t = setTimeout(async () => {
      if (!here()) return; if (busy) { again = true; return; }
      if (Object.keys(tags).length - drop.size < 2 && !Object.keys(points).length && !Object.values(lines).some(p => p.length > 1)) { report = overlay = fitErr = null; draw(); V.render(); return; }
      busy = true; draw(); await fit(); busy = false; if (!here()) return;
      if (again) { again = false; refit(); } else { draw(); V.render(); }
    }, 500); }
    cleanup.push(() => clearTimeout(t));
    async function carryOn() {
      try {
        const w = await A("GET", base + "/wizard"); if (!here()) return;
        W = w.W; H = w.H; tags = w.tags || {}; NP = w.points_catalog || {}; NL = w.lines_catalog || {}; points = w.points || {}; lines = w.line_clicks || {}; read = Object.assign({ frame_tags: w.frame_tags }, w.read);
        await loadFrame(); await fit(); if (!here()) return;
        stage = fitErr || Object.keys(lines).length || Object.keys(points).length ? "fix" : "check"; draw();
      } catch (e) { err = e; draw(); }
    }
    async function showSaved(e) {
      e.currentTarget.disabled = true;
      try { const r = await job(ev, A("POST", base + "/overlay")); if (!here()) return; overlay = r.overlay; W = r.W || W; H = r.H || H; await loadFrame(); if (here()) draw(); }
      catch (x) { err = x; if (here()) draw(); }
    }
    async function save(b) {
      if (bad() && !await CS.ask({ title: "Save it anyway?", html: `<p>This can't be trusted: ${h(shortBad(report))}. Robots and shots would be put in the wrong places on the field.</p>`, ok: "Save anyway", danger: true })) return;
      b.disabled = true;
      try {
        const r = await A("POST", base + "/accept", bad() ? { force: true } : undefined);
        CS.toast(`Camera saved.${r && r.field_box_added ? " The field box was set from it." : ""} Robots are tracked with it from the next match on.`); changed(ev);
        if (here()) location.hash = `#/${ev}/sources`;
      } catch (x) { if (b.isConnected) b.disabled = false; CS.toast(calPlain(errMsg(x)), { kind: "bad" }); }
    }

    // ---- marking spots: a mouse, a finger or a pen; press, slide to the exact place (the magnifier shows it), let go
    const mark = () => { hist.push(JSON.stringify({ points, lines })); if (hist.length > 60) hist.shift(); };
    let drag = null;                                       // [the array that holds the spot, its index] or a point's key
    /** the spot under a finger: easy to catch on the line being marked, exactly on it for the others (else marking next to one would move it) */
    const hit = (x, y, touch) => { const own = (touch ? 20 : 9) / V.s, tol = k => !pick || k === pick ? own : Math.min(own, 8 / V.s), all = [];
      for (const [k, ps] of Object.entries(lines)) ps.forEach((p, i) => all.push([Math.hypot(p[0] - x, p[1] - y), { pick: "line:" + k, line: k, i }]));
      for (const [k, p] of Object.entries(points)) all.push([Math.hypot(p[0] - x, p[1] - y), { pick: k }]);
      const n = all.filter(([dist, o]) => dist < tol(o.pick)).sort((a, b) => a[0] - b[0])[0]; return n ? n[1] : null; };
    V.c.addEventListener("pointerdown", e => {
      if (stage !== "fix" || (e.pointerType === "mouse" && e.button !== 0)) return;
      e.preventDefault(); try { V.c.setPointerCapture(e.pointerId); } catch (x) { } V.c.focus({ preventScroll: true });
      const at = V.toImg(e), n = hit(at[0], at[1], e.pointerType !== "mouse");
      if (!n && !pick) return;
      mark();
      if (n) { pick = n.pick; drag = n; }
      else if (pick.startsWith("line:")) { const k = pick.slice(5); (lines[k] = lines[k] || []).push(at); drag = { line: k, i: lines[k].length - 1 }; }
      else { points[pick] = at; drag = { pick }; }
      V.render();
    });
    V.c.addEventListener("pointermove", e => { if (!drag) return; const at = V.toImg(e); if (drag.line) lines[drag.line][drag.i] = at; else points[drag.pick] = at; V.render(); });
    const up = () => { if (!drag) return; drag = null; draw(); refit(); };
    V.c.addEventListener("pointerup", up); V.c.addEventListener("pointercancel", up);
    V.c.addEventListener("contextmenu", e => { if (stage !== "fix") return; e.preventDefault(); const at = V.toImg(e), n = hit(at[0], at[1]); if (!n) return;
      mark(); if (n.line) { lines[n.line].splice(n.i, 1); if (!lines[n.line].length) delete lines[n.line]; } else delete points[n.pick]; draw(); refit(); });
    // keyboard: Enter places a spot in the middle of the picture, the arrow keys move it (Shift: 10 px), Delete removes it
    V.c.addEventListener("keydown", e => {
      if (stage !== "fix" || !pick) return;
      const k = pick.startsWith("line:") ? pick.slice(5) : null, p = k ? (lines[k] || []).slice(-1)[0] : points[pick];
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); mark(); const at = [W / 2, H / 2]; if (k) (lines[k] = lines[k] || []).push(at); else points[pick] = at; V.mouse = at.slice(); draw(); refit(); }
      else if ((e.key === "Delete" || e.key === "Backspace") && p) { e.preventDefault(); mark(); if (k) { lines[k].pop(); if (!lines[k].length) delete lines[k]; } else delete points[pick]; V.mouse = null; draw(); refit(); }
      else { const m = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!m || !p) return;
        e.preventDefault(); const st = e.shiftKey ? 10 : 1; p[0] = Math.max(0, Math.min(W, p[0] + m[0] * st)); p[1] = Math.max(0, Math.min(H, p[1] + m[1] * st)); V.mouse = p.slice(); refit(); }
    });
    draw(); if (auto) readVideo();
  }

  // ================================================================ 4. the boxes on a video's picture
  async function boxesPage(ev, el, sid, here) {
    const [d, L, P] = await Promise.all([A("GET", `events/${ev}/sources`), A("GET", `events/${ev}/layout`), A("GET", `events/${ev}/video-plan`).catch(() => ({}))]);
    if (!here()) return;
    // match uploads: boxes are drawn once per kind of video + channel (the plan's groups), not per title family
    const G = (P.groups || []).map(g => ({ ...g, label: `${g.label} (${g.n} match${g.n === 1 ? "" : "es"})` }))
      .sort((a, b) => ["wide", "stations", "broadcast"].indexOf(a.type) - ["wide", "stations", "broadcast"].indexOf(b.type) || b.n - a.n);
    const S0 = (d.sources || []).filter(s => !s.dismissed && !G.some(g => g.id === s.id)).map(s => ({ ...s, label: nameOf(s) })), S = [...S0.filter(s => s.kind !== "per_match"), ...G, ...S0.filter(s => s.kind === "per_match")];
    if (!S.length) { el.innerHTML = `<div class="empty"><b>There is no video to draw on yet</b>Add the event's stream or a recording first.<div class="acts"><a class="cmp-btn primary" href="#/${ev}/sources">Open Video setup</a></div></div>`; return; }
    const src = S.find(s => s.id === sid) || S.find(s => s.id === d.stream_source) || G.find(g => !g.has_layout) || S[0], base = `events/${ev}/sources/${enc(src.id)}`;
    const saved = ((L.layout || {}).sources || {})[src.id];
    let regions = saved ? saved.regions.map(r => ({ ...r })) : [], sugg = [], sel = -1, kind = "field", W = saved ? saved.W : 1920, H = saved ? saved.H : 1080, dirty = false, drag = null;
    el.innerHTML = `<p class="vd-tip">Robots are only looked for inside the <b>field area</b>; what lies in an <b>ignore</b> box is skipped. ${CS.help("Pick a kind, then drag over the picture with the mouse, a finger or a pen. Tap a box to select it, then drag it to move it, or its corners to resize it. <b>Keyboard</b>: <b>Add a box</b>, then the arrow keys move it (Shift: faster), Alt / Option + arrows resize it, Delete removes it." + (src.origin === "auto" ? ` These boxes count for every match whose video is <b>${h(TYPE_L[src.type] || src.type)}</b> from ${h(src.channel || "this channel")}.` : ""), "How to draw boxes")}</p>
      <div class="actrow"><label class="vd-when">Video <select id="srcsel">${S.map(s => `<option value="${h(s.id)}"${s.id === src.id ? " selected" : ""}>${h(s.label || s.id)}</option>`).join("")}</select></label>
        <button type="button" id="sug">Find boxes for me</button><button type="button" id="grab">New picture</button></div>
      <p class="vd-st muted" id="lst" role="status" hidden></p>
      <div class="vd-work"><div class="vd-see"><div class="vd-wrap" id="cv"></div></div>
        <section class="card vd-do"><div class="vd-lines" id="kinds" role="group" aria-label="Kind of box">${Object.keys(L.kinds).map(k => `<button type="button" class="chip${k === kind ? " on" : ""}" data-kind="${h(k)}" aria-pressed="${k === kind}" title="${h(L.kinds[k])}"><i style="background:${KCOL[k]}"></i>${KSHORT[k] || h(k)}</button>`).join("")}</div>
          <div id="sugbox"></div><div id="rlist"></div>
          <div class="actrow"><button type="button" id="save" class="primary">Save the boxes</button><button type="button" id="addbox">Add a box</button></div><p class="muted" id="savest" role="status">${saved ? `Saved ${h(when(saved.updated_at))} by ${h(saved.updated_by || "?")}.` : "Not saved yet: the usual 2026 FIRST boxes are used."}</p>
          <details class="vd-sub"><summary>More</summary><div class="actrow"><button type="button" id="dflt">Start from the 2026 FIRST boxes</button><label class="vd-when">Take the picture at second <input id="ft" type="number" step="1" min="0" placeholder="any" inputmode="numeric"></label><label class="vd-when">Find insets by comparing with <select id="other"><option value="">nothing</option>${S.filter(s => s.id !== src.id).map(s => `<option value="${h(s.id)}">${h(s.label || s.id)}</option>`).join("")}</select></label></div></details></section></div>`;
    const $ = s => el.querySelector(s), st = t => { const p = $("#lst"); p.textContent = t; p.hidden = !t; }, stE = e => { st(" "); $("#lst").innerHTML = errHtml(e); };
    const V = FrameView($("#cv"), { lens: true, zoom: 3, edit: "The picture with the boxes. Drag to draw a box; arrow keys move the selected box (Shift: faster), Alt + arrows resize it, Delete removes it." });
    V.empty = "No picture yet: press New picture"; V.W = W; V.H = H; V.size();
    const frame = async () => { V.setImage(await loadImg(imgUrl(base + "/frame.jpg"))); W = V.W; H = V.H; };
    const grab = async () => { const t = $("#ft").value; await job(ev, A("POST", base + "/frame", t !== "" ? { t: +t } : {}), t => st(t && (/^Working/.test(t) ? "Taking a picture from the video…" : calPlain(t)))); if (here()) await frame(); };
    $("#srcsel").onchange = e => { location.hash = `#/${ev}/sources/layout/${enc(e.target.value)}`; };
    $("#kinds").onclick = e => { const k = e.target.closest("[data-kind]"); if (!k) return; kind = k.dataset.kind; sel = -1; paint(); $("#kinds").querySelectorAll("[data-kind]").forEach(c => { c.classList.toggle("on", c === k); c.setAttribute("aria-pressed", String(c === k)); }); };
    const SINGLE = ["station_red", "station_blue", "clock", "field", "overhead"];      // one box of these per video
    const add = b => { if (SINGLE.includes(kind)) regions = regions.filter(r => r.kind !== kind); regions.push({ id: "r" + Date.now().toString(36), kind, label: KSHORT[kind], box: b }); sel = regions.length - 1; dirty = true; };
    $("#addbox").onclick = () => { add([W * .35, H * .35, W * .65, H * .65]); paint(); V.c.focus(); st(`${KSHORT[kind] || kind}: added in the middle. Drag it, or move it with the arrow keys.`); };
    $("#grab").onclick = async e => { const b = e.currentTarget; b.disabled = true; try { await grab(); st(""); } catch (x) { stE(x); } b.disabled = false; };
    $("#sug").onclick = async e => {
      const other = $("#other").value, b = e.currentTarget; b.disabled = true;
      try {
        const r = await job(ev, A("POST", `events/${ev}/layout/${enc(src.id)}/suggest`, other ? { other } : {}), t => st(t && (/^Working/.test(t) ? "Looking for graphics, the clock and the field…" : calPlain(t)))); if (!here()) return;
        const sx = W / r.W, sy = H / r.H;
        sugg = r.suggestions.map(s => ({ ...s, box: [s.box[0] * sx, s.box[1] * sy, s.box[2] * sx, s.box[3] * sy] }));
        st(sugg.length ? `${sugg.length} found: take the ones that fit.` : "Nothing found. Draw the boxes yourself."); paint();
      } catch (x) { stE(x); }
      b.disabled = false;
    };
    $("#dflt").onclick = () => {
      const D = L.defaults, prog = regions.some(r => r.kind.startsWith("station_")) || src.role !== "wide", fx = W / D.W, fy = H / D.H;
      regions = (prog ? D.program : D.wide).map(r => ({ ...r, box: [r.box[0] * fx, r.box[1] * fy, r.box[2] * fx, r.box[3] * fy] })); dirty = true; paint();
    };
    $("#save").onclick = async e => {
      const b = e.currentTarget; b.disabled = true;
      try {
        await A("PUT", `events/${ev}/layout/${enc(src.id)}`, { W, H, regions: regions.map(r => ({ id: r.id, kind: r.kind, label: r.label, box: r.box.map(Math.round), light_on_dark: r.light_on_dark })) });
        dirty = false; CS.toast("Boxes saved."); changed(ev); if (here()) $("#savest").textContent = "Saved just now.";
      } catch (x) { if (here()) $("#savest").innerHTML = `<span class="vd-ferr">${errHtml(x)}</span>`; }
      b.disabled = false;
    };
    const leave = e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
    addEventListener("beforeunload", leave); addEventListener("keydown", onKey); cleanup.push(() => { removeEventListener("beforeunload", leave); removeEventListener("keydown", onKey); });

    function paint() { V.render(); list(); }
    V.draw = ctx => {
      const lw = 2 / V.s;
      ctx.font = `${13 / V.s}px system-ui, sans-serif`;
      sugg.forEach(r => { ctx.setLineDash([8 / V.s, 6 / V.s]); ctx.strokeStyle = KCOL[r.kind] || "#fff"; ctx.lineWidth = lw; ctx.strokeRect(r.box[0], r.box[1], r.box[2] - r.box[0], r.box[3] - r.box[1]); ctx.setLineDash([]); });
      regions.forEach((r, i) => {
        const [x0, y0, x1, y1] = r.box, col = KCOL[r.kind] || "#fff", label = r.label || KSHORT[r.kind], tw = ctx.measureText(label).width + 8 / V.s;
        ctx.fillStyle = col + (r.kind === "mask" || r.kind === "inset" ? "40" : "1c"); ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        ctx.strokeStyle = col; ctx.lineWidth = i === sel ? 3 * lw : lw; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
        ctx.fillStyle = col; ctx.fillRect(x0, y0, tw, 17 / V.s); ctx.fillStyle = "#000"; ctx.fillText(label, x0 + 4 / V.s, y0 + 13 / V.s);
        if (i === sel) { ctx.fillStyle = "#fff"; [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].forEach(([x, y]) => ctx.fillRect(x - 6 / V.s, y - 6 / V.s, 12 / V.s, 12 / V.s)); }
      });
      if (drag && drag.mode === "new") { const [x0, y0, x1, y1] = drag.box; ctx.strokeStyle = KCOL[kind]; ctx.lineWidth = lw; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0); }
    };
    function list() {
      $("#sugbox").innerHTML = sugg.length ? `<div class="vd-sug"><div class="actrow"><b>Found</b><button type="button" data-acc="all">Take all</button><button type="button" data-acc="none">Dismiss</button></div>
        ${sugg.map((s, i) => `<div class="vd-ri"><i style="background:${KCOL[s.kind]}"></i><span>${KSHORT[s.kind] || h(s.kind)} <span class="muted">${h(s.label || "")}${s.score != null ? ` ${Math.round(s.score * 100)}%` : ""}</span></span><button type="button" data-acc="${i}">Take</button></div>`).join("")}</div>` : "";
      $("#rlist").innerHTML = regions.map((r, i) => `<div class="vd-ri${i === sel ? " on" : ""}" data-i="${i}">
        <button type="button" class="vd-x" data-sel="${i}" aria-pressed="${i === sel}" aria-label="Select box ${i + 1} (${h(r.label || KSHORT[r.kind] || r.kind)}): then the arrow keys move it" title="Select (arrow keys move it)"><i style="background:${KCOL[r.kind]}"></i></button>
        <select data-k="${i}" aria-label="Kind of box ${i + 1}">${Object.keys(L.kinds).map(k => `<option value="${h(k)}"${k === r.kind ? " selected" : ""}>${KSHORT[k] || h(k)}</option>`).join("")}</select>
        <input data-l="${i}" value="${h(r.label || "")}" placeholder="Name" aria-label="Name of box ${i + 1}">
        <button type="button" class="vd-x" data-x="${i}" aria-label="Remove box ${i + 1}">${CS.icon("close")}</button>
        ${r.kind === "clock" ? `<label class="vd-chk"><input type="checkbox" data-ld="${i}"${r.light_on_dark ? " checked" : ""}><span>light digits on a dark box</span></label>` : ""}</div>`).join("") || `<p class="muted">No boxes yet. Pick a kind and drag over the picture.</p>`;
    }
    const take = s => { regions.push({ id: "r" + Date.now().toString(36) + regions.length, kind: s.kind, label: s.label, box: s.box.slice() }); dirty = true; };
    el.addEventListener("click", e => {
      const b = e.target.closest("[data-acc], [data-x], [data-sel]"), o = b && b.dataset;
      if (!b) { const r = e.target.closest(".vd-ri[data-i]"); if (r && !e.target.closest("select, input, label")) { sel = +r.dataset.i; paint(); } return; }
      if (o.acc) { if (o.acc === "all") sugg.forEach(take); else if (o.acc !== "none") take(sugg[+o.acc]); sugg = /all|none/.test(o.acc) ? [] : sugg.filter((_, i) => i !== +o.acc); }
      else if (o.x) { regions.splice(+o.x, 1); sel = -1; dirty = true; }
      else { sel = sel === +o.sel ? -1 : +o.sel; paint(); const n = $(`[data-sel="${o.sel}"]`); if (n) n.focus(); return; }
      paint();
    });
    el.addEventListener("input", e => { const o = e.target.dataset; if (o.l) { regions[+o.l].label = e.target.value; dirty = true; V.render(); } });
    el.addEventListener("change", e => { const o = e.target.dataset; if (o.k) { regions[+o.k].kind = e.target.value; dirty = true; paint(); } else if (o.ld) { regions[+o.ld].light_on_dark = e.target.checked; dirty = true; } });
    // pointer (mouse, finger, pen): draw / move / resize; a finger gets bigger corner targets
    const hit = (x, y, touch) => {
      for (const i of [sel, ...regions.keys()].filter(i => regions[i]).sort((a, b) => (b === sel) - (a === sel) || b - a)) {
        const [x0, y0, x1, y1] = regions[i].box, tol = Math.min((touch ? 22 : 9) / V.s, Math.min(x1 - x0, y1 - y0) / 4);      // (a small box keeps a middle to move it by)
        const cs = [[0, 0], [1, 0], [0, 1], [1, 1]].find(([a, b]) => Math.abs(x - (a ? x1 : x0)) < tol && Math.abs(y - (b ? y1 : y0)) < tol);
        if (cs) return { i, mode: "resize", corner: cs };
        if (x > x0 && x < x1 && y > y0 && y < y1) return { i, mode: "move" };
      }
      return null;
    };
    V.c.addEventListener("pointerdown", e => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.preventDefault(); try { V.c.setPointerCapture(e.pointerId); } catch (x) { } V.c.focus({ preventScroll: true });
      const [x, y] = V.toImg(e), t = hit(x, y, e.pointerType !== "mouse");
      // only the selected box moves: a drag inside the big field area starts a new box, a tap selects the one under it
      if (t && t.i === sel) drag = { ...t, x, y, box0: regions[t.i].box.slice() }; else { sel = -1; drag = { mode: "new", x, y, box: [x, y, x, y] }; }
      paint();
    });
    V.c.addEventListener("pointermove", e => {
      if (!drag) { if (e.pointerType === "mouse") { const t = hit(...V.toImg(e)); V.c.style.cursor = t && t.i === sel ? (t.mode === "move" ? "move" : "nwse-resize") : "crosshair"; } return; }
      let [x, y] = V.toImg(e); x = Math.max(0, Math.min(W, x)); y = Math.max(0, Math.min(H, y));
      if (drag.mode === "new") drag.box = [Math.min(drag.x, x), Math.min(drag.y, y), Math.max(drag.x, x), Math.max(drag.y, y)];
      else if (drag.mode === "move") {
        const b = drag.box0, cx = Math.max(-b[0], Math.min(W - b[2], x - drag.x)), cy = Math.max(-b[1], Math.min(H - b[3], y - drag.y));
        regions[drag.i].box = [b[0] + cx, b[1] + cy, b[2] + cx, b[3] + cy]; if (cx || cy) dirty = true;
      } else { const b = regions[drag.i].box, [a, c] = drag.corner; if (a) b[2] = x; else b[0] = x; if (c) b[3] = y; else b[1] = y; dirty = true; }
      V.render();
    });
    const up = () => {
      if (!drag) return; const g = drag; drag = null;
      if (g.mode === "new") { const [x0, y0, x1, y1] = g.box; if (x1 - x0 > 6 && y1 - y0 > 6) add(g.box); else { const t = hit(g.x, g.y); if (t) sel = t.i; } }
      else if (g.mode === "resize") { const b = regions[g.i].box; regions[g.i].box = [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])]; }
      paint();
    };
    V.c.addEventListener("pointerup", up); V.c.addEventListener("pointercancel", up);
    function onKey(e) { if ((e.key === "Delete" || e.key === "Backspace") && sel >= 0 && !e.target.closest("input, select, textarea, dialog")) { regions.splice(sel, 1); sel = -1; dirty = true; paint(); } }
    // arrow keys move the selected box (Shift: 10x), Alt / Option + arrows resize it, on the picture or on the box's swatch in the list
    el.addEventListener("keydown", e => {
      if (sel < 0 || !regions[sel] || !(e.target === V.c || (e.target.closest && e.target.closest("[data-sel]")))) return;
      if (e.key === "Escape" && e.target === V.c) { sel = -1; paint(); return; }
      const m = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!m) return;
      e.preventDefault();
      const step = (e.shiftKey ? 10 : 1) * Math.max(1, Math.round(W / 480)), b = regions[sel].box;
      if (e.altKey) { b[2] = Math.max(b[0] + 8, Math.min(W, b[2] + m[0] * step)); b[3] = Math.max(b[1] + 8, Math.min(H, b[3] + m[1] * step)); }
      else { const dx = Math.max(-b[0], Math.min(W - b[2], m[0] * step)), dy = Math.max(-b[1], Math.min(H - b[3], m[1] * step)); b[0] += dx; b[2] += dx; b[1] += dy; b[3] += dy; }
      dirty = true; V.render();
    });
    paint();
    // the picture: the one from last time, else take one now
    try { if (src.has_frame === false) throw 0; await frame(); }
    catch (e) { if (!here()) return; try { await grab(); if (here()) st(""); } catch (x) { if (here()) stE(x); } }
    if (here()) paint();
  }

  const CSS = `
    .vd { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--sp-3); } .vd h1 { margin:0; } .vd p { margin:0; } .vd ul, .vd ol { margin:0; }
    #vd { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--sp-3); min-width:0; } #vdlist { display:grid; gap:var(--sp-3); min-width:0; }
    .vd :is(.cmp-btn, button) { font-size:var(--fs-body); } .vd-warn { color:var(--caution); font-weight:600; }
    .vd code { font-size:var(--fs-cap); overflow-wrap:anywhere; color:var(--ink-2); }
    /* a row: the picture (or the field it still has to find) left, what it is and how it is doing right, the camera below */
    .vd-row { display:grid; gap:var(--sp-2); padding:var(--sp-3) var(--sp-4) 0; min-width:0; } .vd-row.quiet, .vd-row.up { padding-bottom:var(--sp-3); }
    .vd-row.later, .vd-row.past { background:none; } .vd-main { display:grid; gap:var(--sp-3); min-width:0; }
    .vd-hd { display:grid; grid-template-columns:auto minmax(0, 1fr); gap:var(--sp-3) var(--sp-4); align-items:start; }
    .vd-th { display:grid; place-items:center; width:104px; aspect-ratio:16 / 9; border-radius:var(--r-p); overflow:hidden; background:#1b2330; color:#fff; text-decoration:none; } .vd-th img { width:100%; height:100%; object-fit:cover; display:block; }
    .vd-th.num { align-content:center; background:var(--accent-fill); color:var(--on-accent); } .vd-th.num b { font:700 26px/1 var(--font-num); font-stretch:var(--num-stretch); font-variant-numeric:tabular-nums; } .vd-th.num small { font-size:11px; }
    .vd-g { width:86%; fill:none; stroke-width:1.6; stroke-linejoin:round; stroke:#7d8a9c; } .vd-g .e { stroke-dasharray:3 3; } .vd-g .l { stroke-width:1; opacity:.6; } .vd-g .r { stroke:none; fill:#ff5a5f; opacity:.45; } .vd-g .b { stroke:none; fill:#3e8bff; opacity:.45; }
    .vd-g.ok .e { stroke:#ffd43b; stroke-dasharray:none; stroke-width:2.2; } .vd-g.ok :is(.r, .b) { opacity:1; } .vd-g.bad .e { stroke:#ffa94d; stroke-width:2; } .vd-g.st .e { stroke-dasharray:none; }
    .vd-ti { display:grid; gap:2px; min-width:0; line-height:1.4; overflow-wrap:anywhere; } .vd-ti h2 { margin:0; font-size:var(--fs-t3); line-height:1.2; }
    .vd-rec { display:flex; gap:var(--sp-2); align-items:baseline; } .vd-dot { flex:none; width:9px; height:9px; border-radius:50%; background:var(--ink-3); }
    .vd-dot.on { background:var(--good); box-shadow:0 0 0 3px color-mix(in srgb, var(--good) 22%, transparent); } .vd-dot.warn { background:var(--caution); } .vd-dot.bad { background:var(--bad); }
    .vd-cam { display:grid; gap:var(--sp-2); min-width:0; } .vd-cam:empty { display:none; }
    .vd-say { display:flex; gap:var(--sp-2); align-items:flex-start; line-height:1.45; max-width:78ch; overflow-wrap:anywhere; } .vd-say > svg { flex:none; width:18px; height:18px; margin-top:1px; color:var(--ink-3); }
    .vd-say.ok > svg { color:var(--good); } .vd-say:is(.warn, .bad) > svg { color:var(--caution); }
    .vd-pic { margin:0; display:grid; gap:var(--sp-1); max-width:860px; min-width:0; } .vd-pic img { display:block; width:100%; height:auto; border-radius:var(--r-p); background:#1b2330; } .vd-pic figcaption, .vd-kk { font-size:var(--fs-cap); color:var(--ink-2); }
    .vd-k { display:inline-flex; align-items:center; gap:5px; margin-right:12px; white-space:nowrap; } .vd-k::before { content:""; width:14px; height:4px; border-radius:2px; background:#aeb6c2; }
    .vd-k.y::before { background:#ffd43b; } .vd-k.hb::before { background:linear-gradient(90deg, #ff5a5f 50%, #3e8bff 50%); } .vd-k.o::before { background:#ff922b; } .vd-k.g::before { background:#51cf66; } .vd-k.c::before { background:#2dd4ee; }
    .vd-look { display:grid; gap:var(--sp-2); min-width:0; }
    @media (min-width: 1100px) { .vd-look:not(.no) { grid-template-columns:minmax(0, 1.7fr) minmax(250px, 1fr); grid-template-rows:auto auto 1fr; gap:var(--sp-3) var(--sp-5); align-items:start; } .vd-look:not(.no) > * { grid-column:2; } .vd-look:not(.no) > .vd-pic { grid-column:1; grid-row:1 / -1; } .vd-look > .vd-v { font-size:var(--fs-foot); } }
    .vd .vd-q { font-weight:600; font-size:var(--fs-callout); line-height:1.35; text-wrap:balance; }
    .vd-link { padding:0; border:0; background:none; min-height:0; color:inherit; text-decoration:underline; text-underline-offset:3px; text-decoration-color:var(--line-strong); text-align:left; } .vd-link:hover { background:none; text-decoration-color:currentColor; }
    .vd-spin { flex:none; display:inline-block; width:14px; height:14px; margin:3px 2px 0 0; border-radius:50%; border:2px solid var(--accent-line); border-top-color:var(--accent); animation:vd-spin .9s linear infinite; } @keyframes vd-spin { to { transform:rotate(360deg); } }
    /* folds inside a row */
    .vd-more { margin:0 calc(-1 * var(--sp-4)); border-top:1px solid var(--line); } .vd-more > summary, .vd-sub > summary { display:flex; align-items:center; gap:var(--sp-2); min-height:38px; cursor:pointer; list-style:none; font-size:var(--fs-foot); font-weight:600; color:var(--ink-2); } .vd-more > summary { padding:0 var(--sp-4); }
    .vd-more > summary:hover, .vd-sub > summary:hover { color:var(--ink); } :is(.vd-more, .vd-sub) > summary::-webkit-details-marker { display:none; } :is(.vd-more, .vd-sub) > summary::before { content:""; width:6px; height:6px; border-right:2px solid; border-bottom:2px solid; transform:rotate(-45deg); margin:0 3px 0 2px; } :is(.vd-more, .vd-sub)[open] > summary::before { transform:rotate(45deg) translate(-1px, -1px); }
    .vd-moreb { display:grid; gap:var(--sp-3); padding:var(--sp-1) var(--sp-4) var(--sp-4); min-width:0; } .vd-sub[open] { display:grid; gap:var(--sp-2); min-width:0; }
    .vd-lab { font-size:var(--fs-foot); font-weight:600; color:var(--ink-2); } .vd-ms { display:flex; flex-wrap:wrap; gap:4px; } .vd-ml { font-size:var(--fs-cap); }
    .vd-m { display:inline-flex; align-items:center; gap:2px; min-width:18px; min-height:18px; padding:0 6px; border:1px solid var(--line-strong); border-radius:var(--r-tag); font-size:var(--fs-foot); font-variant-numeric:tabular-nums; vertical-align:-4px; } .vd-m svg { width:12px; height:12px; }
    .vd-m.done { background:color-mix(in srgb, var(--good) 14%, transparent); border-color:color-mix(in srgb, var(--good) 45%, transparent); } .vd-m.done svg { color:var(--good); } .vd-m.cut { background:var(--accent-tint); border-color:var(--accent-line); } .vd-m.bad { border-style:dashed; color:var(--ink-3); }
    .vd input:not([type=checkbox], [type=radio]) { background:var(--surface); color:var(--ink); border:1px solid var(--line-strong); border-radius:var(--r-s); padding:6px 10px; font:inherit; min-height:38px; min-width:0; } .vd select { min-height:38px; font-size:var(--fs-body); }
    .vd input[aria-invalid=true] { border-color:var(--bad); box-shadow:0 0 0 1px var(--bad); }
    .vd-set { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap:var(--sp-3); align-items:end; } .vd-set > label:not(.vd-chk), .vd-rep > label:not(.vd-chk) { display:grid; gap:4px; font-size:var(--fs-foot); color:var(--ink-2); min-width:0; } .vd-set :is(select, input:not([type=checkbox])) { width:100%; }
    .vd-chk { display:flex; gap:var(--sp-2); align-items:flex-start; min-height:38px; padding:8px 0; line-height:1.4; cursor:pointer; min-width:0; overflow-wrap:anywhere; } .vd-chk input { flex:none; width:18px; height:18px; margin:1px 0 0; }
    .vd-rep { display:flex; flex-wrap:wrap; align-items:end; gap:var(--sp-2); } .vd-rep > label:not(.vd-chk) { flex:1 1 260px; } .vd-rep > button { min-height:38px; } .vd-rep .vd-chk { flex-basis:100%; order:1; } .vd-rep .vd-ferr { flex-basis:100%; }
    .vd-ferr { color:var(--bad); font-weight:500; line-height:1.45; }
    .vd-kv { display:grid; grid-template-columns:minmax(110px, max-content) minmax(0, 1fr); gap:5px var(--sp-4); margin:0; font-size:var(--fs-foot); } .vd-kv > div { display:contents; } .vd-kv dt { color:var(--ink-2); max-width:22ch; } .vd-kv dd { margin:0; min-width:0; overflow-wrap:anywhere; }
    .vd-errs { padding-left:18px; } .vd-det { display:inline; } .vd-det summary { display:inline; cursor:pointer; color:var(--ink-2); text-decoration:underline; } .vd-det code { display:block; margin-top:4px; white-space:pre-wrap; max-height:10em; overflow:auto; }
    /* add a video */
    .vd-add { display:grid; gap:var(--sp-2); padding:var(--sp-3) var(--sp-4); } .vd-add h2 { margin:0; font-size:var(--fs-callout); } .vd-addr { display:flex; gap:var(--sp-2); } .vd-addr input { flex:1 1 auto; } .vd-addr button { flex:none; min-width:72px; }
    .vd-off { display:flex; flex-wrap:wrap; gap:var(--sp-2); align-items:center; } .vd-off p { flex-basis:100%; } .vd-tip { line-height:1.5; max-width:78ch; } .vd-add .vd-tip, .vd-st { font-size:var(--fs-foot); }
    /* more options */
    #vdoptb { display:grid; gap:var(--sp-5); padding-bottom:var(--sp-2); min-width:0; } #vdoptb > section { display:grid; gap:var(--sp-2); min-width:0; scroll-margin-top:calc(var(--tb-h) + 12px); } #vdoptb h3 { margin:0; font-size:var(--fs-callout); }
    .vd-mode { display:grid; gap:0 var(--sp-5); grid-template-columns:repeat(auto-fit, minmax(min(100%, 320px), 1fr)); } .vd-tools, .vd-fam { list-style:none; padding:0; display:grid; } .vd-tools li, .vd-fam li { display:flex; align-items:center; gap:var(--sp-2) var(--sp-4); min-height:44px; border-bottom:1px solid var(--line); min-width:0; } .vd-tools li:last-child, .vd-fam li:last-child { border-bottom:0; }
    .vd-tools li > span, .vd-fam li > :first-child { flex:1 1 auto; min-width:0; overflow-wrap:anywhere; } .vd-tools a { display:inline-flex; align-items:center; min-height:40px; font-weight:600; } .vp-filt .chip { gap:6px; } .vd-ms1 { display:grid; gap:var(--sp-3); }
    /* the tools: the picture, and what to do next to it (below it on a tablet or phone) */
    .vd-back { display:inline-flex; align-items:center; gap:4px; min-height:36px; justify-self:start; color:var(--ink-2); font-weight:600; font-size:var(--fs-foot); text-decoration:none; } .vd-back svg { width:16px; height:16px; transform:rotate(180deg); }
    .vd-tool { gap:var(--sp-2); } .vd-for { color:var(--ink-2); font-size:var(--fs-callout); overflow-wrap:anywhere; }
    .vd .vd-steps { list-style:none; padding:0; display:flex; flex-wrap:wrap; gap:4px var(--sp-4); font-size:var(--fs-foot); color:var(--ink-2); } .vd-steps li { display:flex; align-items:center; gap:7px; } .vd-steps i { display:grid; place-items:center; width:24px; height:24px; border-radius:50%; border:2px solid var(--line-strong); font:700 12px/1 var(--font); }
    .vd-steps .on { color:var(--ink); font-weight:600; } .vd-steps .on i { background:var(--accent-fill); border-color:var(--accent-fill); color:var(--on-accent); } .vd-steps .done i { background:var(--good); border-color:var(--good); color:var(--surface); } .vd-steps svg { width:14px; height:14px; }
    .vd-work { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--sp-3); align-items:start; } .vd-do { display:grid; gap:var(--sp-3); min-width:0; padding:var(--sp-3) var(--sp-4); } .vd-do h2 { margin:0; font-size:var(--fs-callout); } .vd-big { font-size:var(--fs-callout); line-height:1.45; max-width:62ch; }
    @media (min-width: 1100px) { .vd-work:has(> .vd-see:not([hidden])) { grid-template-columns:minmax(0, 1fr) 340px; } .vd-see { position:sticky; top:calc(var(--tb-h) + 12px); } }
    @media (max-width: 1099px) and (min-height: 600px) { .vd-see.stick { position:sticky; top:var(--tb-h); z-index:3; margin:0 calc(-1 * var(--sp-2)); padding:var(--sp-2) var(--sp-2) var(--sp-1); background:var(--bg); } }
    .vd-wrap { position:relative; min-width:0; } .vd-canvas { display:block; width:100%; border-radius:var(--r-p); background:#1b2330; user-select:none; -webkit-user-select:none; } .vd-canvas:focus-visible { outline:2px solid var(--accent); outline-offset:2px; } .vd-draw { touch-action:none; cursor:crosshair; }
    .vd-lens { position:absolute; top:8px; display:none; border:2px solid #fff; border-radius:var(--r-p); pointer-events:none; box-shadow:0 2px 12px rgba(0, 0, 0, .6); }
    .vd .vd-live { display:flex; gap:var(--sp-2); align-items:flex-start; margin-top:var(--sp-2); padding:var(--sp-2) var(--sp-3); border-radius:var(--r-p); background:var(--surface-2); line-height:1.45; min-height:calc(2.9em + var(--sp-2) * 2); } .vd-live svg { flex:none; width:18px; height:18px; margin-top:1px; }
    .vd-live.good { background:color-mix(in srgb, var(--good) 13%, var(--surface)); } .vd-live.good svg { color:var(--good); } .vd-live:is(.check, .bad) { background:var(--caution-tint); } .vd-live:is(.check, .bad) svg { color:var(--caution); }
    .vd-v { display:grid; gap:4px; padding:var(--sp-2) var(--sp-3); border-radius:var(--r-p); border:1px solid var(--line); line-height:1.45; max-width:860px; } .vd-vt { display:flex; gap:6px; align-items:center; } .vd-vt svg { width:16px; height:16px; flex:none; } .vd-v ul { padding-left:18px; }
    .vd-v.good { border-color:color-mix(in srgb, var(--good) 45%, transparent); background:color-mix(in srgb, var(--good) 8%, transparent); } .vd-v.good .vd-vt svg { color:var(--good); } .vd-v:is(.check, .bad) { border-color:var(--caution-line); background:var(--caution-tint); } .vd-v:is(.check, .bad) .vd-vt svg { color:var(--caution); }
    .vd-tags { display:flex; flex-wrap:wrap; gap:4px; } .vd-tags span { padding:1px 8px; border-radius:99px; border:1px solid var(--line-strong); font-size:var(--fs-cap); font-variant-numeric:tabular-nums; white-space:nowrap; } .vd-tags .good { border-color:color-mix(in srgb, var(--good) 45%, transparent); } .vd-tags .warn { border-color:var(--caution-line); color:var(--caution); } .vd-tags :is(.bad, .out) { border-color:color-mix(in srgb, var(--bad) 55%, transparent); color:var(--bad); } .vd-tags .out { border-style:dashed; }
    .vd-when { display:inline-flex; align-items:center; gap:6px; color:var(--ink-2); min-width:0; max-width:100%; } .vd-when select { min-width:0; } .vd-when input { width:76px; }
    /* the map of the field: pick the line you see in the picture */
    .vd-pick { display:grid; gap:var(--sp-3); } .vd-map { position:relative; max-width:460px; } .vd-map svg:not(button svg) { display:block; width:100%; background:#1b2330; border-radius:var(--r-p); transition:transform .25s var(--ease); } .vd-map.turned > svg { transform:rotate(180deg); }
    .vd-map g { cursor:pointer; } .vd-map .hit { stroke:transparent; stroke-width:170; } .vd-map .ln { stroke-width:20; stroke-linecap:round; opacity:.9; } .vd-map g:hover .ln { stroke-width:32; } .vd-map g.on .ln { stroke-width:44; opacity:1; } .vd-map g.set .ln { stroke-dasharray:70 40; }
    .vd-map button { position:absolute; right:6px; bottom:6px; width:36px; height:36px; padding:0; } @media (min-width: 640px) and (max-width: 1099px) { .vd-pick { grid-template-columns:minmax(0, 1.2fr) minmax(0, 1fr); align-items:start; } }
    .vd-lines { display:flex; flex-wrap:wrap; gap:6px; } .vd-lines .chip { display:inline-flex; text-align:left; align-items:center; gap:6px; min-height:34px; font-size:var(--fs-foot); } .vd-lines .chip input { margin:0; } .vd-lines i, .vd-ri i { flex:none; width:12px; height:12px; border-radius:3px; box-shadow:0 0 0 1px var(--line-strong); } .vd-lines > span { display:inline-flex; align-items:center; } .vd-lines .chip.out { border-style:dashed; color:var(--bad); } .vd-lines .chip svg { width:13px; height:13px; }
    .vd-x { flex:none; display:inline-grid; place-items:center; width:34px; min-height:34px; padding:0; background:none; border-color:transparent; } .vd-x svg { width:15px; height:15px; } .vd-x[aria-pressed=true] { border-color:var(--accent); background:var(--accent-tint); }
    #rlist { display:grid; gap:4px; } .vd-ri { display:flex; flex-wrap:wrap; align-items:center; gap:6px; padding:2px; border-radius:var(--r-s); } .vd-ri.on { background:var(--accent-tint); } .vd-ri > span { flex:1 1 0; min-width:0; } .vd-ri select { flex:1 1 104px; min-width:0; } .vd-ri input:not([type=checkbox]) { flex:1 1 84px; width:84px; } .vd-ri .vd-chk { flex-basis:100%; }
    .vd-sug { display:grid; gap:4px; padding:var(--sp-2); border:1px dashed var(--line-strong); border-radius:var(--r-p); }
    @media (pointer: coarse) { .vd-lines .chip, .vd-x, .vd-link, .vd-more > summary, .vd-sub > summary, .vd-back, .vd select, .vd input:not([type=checkbox], [type=radio]), .vd-chk, .vd-addr button { min-height:44px; } .vd-x, .vd-map button { width:44px; } .vd-map button { height:44px; } .vd-ti a { display:inline-block; padding:3px 0; } .vd-chk input { width:22px; height:22px; } }
    @media (max-width: 760px) { .vd > .vd-h1, .vd-tool > h1 { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); }
      .vd-row { padding:var(--sp-3) var(--sp-3) 0; } .vd-more { margin:0 calc(-1 * var(--sp-3)); } .vd-more > summary { padding:0 var(--sp-3); } .vd-moreb { padding:var(--sp-1) var(--sp-3) var(--sp-3); } .vd-add, .vd-do { padding:var(--sp-3); } .vd-th { width:84px; } .vd-hd { gap:var(--sp-3); }
      .vd-kv { grid-template-columns:minmax(0, 1fr); gap:0; } .vd-kv > div { display:block; padding:4px 0; } .vd-row .actrow > .primary { flex:1 1 auto; }
      .vd-row.now .vd-hd:has(+ .vd-cam .vd-pic) { grid-template-columns:minmax(0, 1fr); } .vd-row.now .vd-hd:has(+ .vd-cam .vd-pic) > .vd-th { display:none; } .vd-row.now .vd-main { gap:var(--sp-2); } .vd-look > .vd-say { font-size:var(--fs-foot); } .vd .vd-q { text-wrap:wrap; } }
    @media (prefers-reduced-motion: reduce) { .vd-spin { animation-duration:2.5s; } .vd-map > svg { transition:none; } }`;
})();
