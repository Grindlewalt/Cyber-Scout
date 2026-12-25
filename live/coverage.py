"""Video coverage / trust rule shared by every page (dashboard ratings, spec sheets, picklist, defense library).

A team's robot-level video number may only come from **verified** matches:
  * the match was tracked by the v2 tracker (identity.method starts with "ocr"; v1 tracks are chance-level and
    feed nothing except the match replay, labelled "unidentified"), and
  * that team's track has team_conf >= VERIFIED_CONF.
Shots / frames below the quarantine threshold are already uncredited by enrich.quarantine(); this rule is the
match-level gate on top (it also closes the hole where a match without per-frame confidence -- e.g. a v1 match
that went through enrich -- would credit everything).

Display policy (the strategist reviews, docs/STRATEGIST_REVIEW.md):
  n >= SHOW_N verified matches  -> show as fact
  1 <= n < SHOW_N               -> grey, labelled "n=2 (Q12, Q17)"
  n == 0                        -> hidden ("no verified video")
Every video number also carries "as of" the last verified match.

Four more rules live here so every page tells the same story:
  * stops      -- a robot standing still in the field for >= STOP_MIN_S in teleop (robot_stops / team_stops);
  * dead       -- one stop of >= DEAD_MIN_S with no shot and no intake during it.  "The alliance score dropped too"
                  is a label on the stop (`corroborated`), never a condition;
  * shots seen -- the share of the official FUEL the shot tracking saw (fuel_seen_share / shots_tracked): a match
                  where it saw nothing says nothing about anyone's cycles;
  * starts     -- where a robot starts in auto (start_xy / start_spot): left, centre or right third as its own drivers
                  see it, counted only when it was seen before START_S and inside its own end.

Works on either the pipeline's match JSON (DATA/events/<ev>/matches/<key>.json) or the site's m/<key>.json
(both have identity.method and tracks[].team / team_conf).
"""
import glob, json, os, re

VERIFIED_CONF = 0.6
ID_SURE = 0.8            # below this the pages call a robot's number uncertain (web/app.js IDC.hi)
SHOW_N = 3
STOP_MIN_S = 15.0        # standing still this long is worth telling a scout about
DEAD_MIN_S = 30.0        # and this long without a shot or an intake means the robot was not working
DEAD_TBA_FRAC = 0.85     # "the alliance score dropped too": under 85% of what its three robots normally score
SHOTS_SEEN_MIN = 0.10    # under a tenth of the official FUEL seen = the shot tracking did not work in that match
LEN, WID = 16.541, 8.069                     # field, m
START_S = 3.0                                # a robot first seen later than this into auto: where it started is unknown
START_X, START_Y = 11.9, (2.7, 5.4)          # own end / the thirds, in metres seen from its own end (blue turned round)
POST_LAG = 300           # looking back: a result without a post_result_time counts 5 min after its match
VIDEO_LAG = 600          # and its video 10 min after the result


def team_number(key):
    """"frc4911" -> 4911; a second robot keeps its letter: "frc9990B" -> "9990B" """
    n = str(key).removeprefix("frc")
    return int(n) if n.isdigit() else n


def team_order(key):
    """sort key: by number, a second robot right after the first"""
    m = re.match(r"(?:frc)?(\d+)(.*)", str(key))
    return (int(m[1]), m[2]) if m else (10 ** 9, str(key))


def is_v2(match):
    return str(((match or {}).get("identity") or {}).get("method") or "").startswith("ocr")


def verified_teams(match):
    """{team_key: team_conf} for teams whose track in this match is verified (empty for v1 matches)."""
    if not is_v2(match):
        return {}
    out = {}
    for t in match.get("tracks") or []:
        tk, c = t.get("team"), t.get("team_conf")
        if tk and c is not None and c >= VERIFIED_CONF:
            out[tk] = max(out.get(tk, 0.0), float(c))
    return out


def team_coverage(matches, played=None):
    """matches: iterable of match dicts (with "key").  played: optional {team_key: n matches played (TBA)}.
    -> {team_key: {"n": verified matches, "keys": [...], "last": last key, "of": played or None,
                   "tier": "fact" | "grey" | "none"}}"""
    cov = {}
    for m in matches:
        for tk in verified_teams(m):
            c = cov.setdefault(tk, {"n": 0, "keys": []})
            c["n"] += 1; c["keys"].append(m.get("key"))
    for tk, c in cov.items():
        c["last"] = c["keys"][-1] if c["keys"] else None
        c["of"] = (played or {}).get(tk)
        c["tier"] = tier(c["n"])
    return cov


def tier(n):
    return "fact" if n >= SHOW_N else "grey" if n >= 1 else "none"


def posted(tba_match):
    """when TBA had this match's result (unix time)"""
    m = tba_match
    return m.get("post_result_time") or (m.get("actual_time") or m.get("time") or m.get("predicted_time") or 0) + POST_LAG


def match_order(key):
    """Sort key for match keys in play order: quals, then playoffs (sf/f) by set and match number."""
    k = str(key or "").split("_")[-1]

    m = re.match(r"([a-z]+)(\d+)(?:m(\d+))?", k)
    if not m:
        return (9, 0, 0)
    lvl = {"qm": 0, "ef": 1, "qf": 2, "sf": 3, "f": 4}.get(m.group(1), 5)
    return (lvl, int(m.group(2)), int(m.group(3) or 0))


def short(key):
    """Match names as the site writes them: Q12, SF3 (one match per set), F2."""
    s = str(key or "").split("_")[-1]
    s = "Q" + s[2:] if s.startswith("qm") else s.upper()
    return re.sub(r"^F1M(\d+)$", r"F\1", re.sub(r"^(SF\d+)M1$", r"\1", s))


GATE = float(os.environ.get("RECON_GATE", "0.2"))


def reconcile(match, unattributed_max=None, over_tol=0.03):
    """Credited robot FUEL vs the TBA alliance count for one verified (v2) match.
    -> {alliance: {"tba", "credited", "human", "unattributed", "lower_bound", "over", "scale", "teams": {team: made}}}
    `credited` = made shots credited to a verified team; `human` = made by the human player (from the shot reconcile),
    capped at tba - credited; unattributed = 1 - (credited + human_capped) / tba.  gate: "ok" | "under" (> 20% of the
    alliance FUEL uncredited) | "over" (robots credited > 120% of TBA) -- only "ok" results feed team FUEL stats.  lower_bound: > unattributed_max of the alliance's FUEL is not credited to
    any robot, so a robot's count is a floor ("≥X") and must never be read as "under-rated".  over: credited + human
    exceeds TBA (double counting) -> scale = tba / (credited + human) shrinks the robots' counts to the TBA total."""
    unattributed_max = GATE if unattributed_max is None else unattributed_max
    ver = verified_teams(match)
    rec = match.get("reconcile") or {}
    tracks = match.get("tracks") or []
    out = {}
    for al in ("red", "blue"):
        r = rec.get(al) or {}
        tba = (r.get("total") or {}).get("tba")
        human = int((r.get("by_shooter") or {}).get(f"human:{al}", 0) or 0)
        per = {}
        for s in match.get("shots") or []:
            sh = s.get("shooter") or {}
            if sh.get("kind") != "robot" or s.get("outcome") != "made":
                continue
            k = sh.get("track_idx")
            tm = s.get("team")
            if k is None or k >= len(tracks) or tracks[k].get("alliance") != al or not tm or tm not in ver:
                continue
            if tracks[k].get("team") != tm:
                continue
            per[tm] = per.get(tm, 0) + 1
        cred = sum(per.values())
        if not tba:
            out[al] = {"tba": tba, "credited": cred, "human": human, "unattributed": None, "lower_bound": True,
                       "over": False, "scale": 1.0, "teams": per, "gate": "no_tba"}
            continue
        hcap = max(0, min(human, tba - cred))            # human-player credit capped at TBA - credited robots
        ratio = (cred + hcap) / float(tba)
        un = 1.0 - ratio
        over = cred > tba * (1 + over_tol)
        gate = "under" if ratio < 1 - unattributed_max else "over" if cred > tba * (1 + unattributed_max) else "ok"
        out[al] = {"tba": tba, "credited": cred, "human": human, "human_capped": hcap, "ratio": round(ratio, 3),
                   "unattributed": round(max(0.0, un), 3), "lower_bound": un > unattributed_max, "over": bool(over),
                   "scale": round(tba / float(cred), 3) if over and cred else 1.0, "teams": per,
                   "gate": gate}   # per-match gate for team FUEL stats: only "ok" alliance results feed them
    return out


# ------------------------------------------------------------------------------------------------- shots seen
def fuel_seen_share(match):
    """FUEL the shot tracking saw / official FUEL count, both alliances together; None when either is unknown."""
    r = (match or {}).get("reconcile") or {}
    tot = [((r.get(a) or {}).get("total") or {}) for a in ("red", "blue")]
    tba = sum(t.get("tba") or 0 for t in tot)
    if not tba or all(t.get("traced_made") is None for t in tot):
        return None
    return round(sum(t.get("traced_made") or 0 for t in tot) / float(tba), 3)


def shots_tracked(match):
    """False when the shot tracking saw (next to) nothing in this match: its zeros are not a robot's zeros."""
    s = fuel_seen_share(match)
    return s >= SHOTS_SEEN_MIN if s is not None else bool((match or {}).get("shots"))


def id_low(match):
    """Lowest robot ID confidence (0-1) among the match's tracks; None before any robot was identified."""
    c = [t["team_conf"] for t in (match or {}).get("tracks") or [] if t.get("team_conf") is not None]
    return round(float(min(c)), 2) if c else None


def id_doubt(match):
    """The robots the tracker isn't sure about, least sure first -> [{"alliance", "team" (None: no number read), "conf"}] | None."""
    r = [{"alliance": t.get("alliance"), "team": t.get("team"), "conf": round(float(t["team_conf"]), 2)}
         for t in (match or {}).get("tracks") or [] if t.get("team_conf") is not None and t["team_conf"] < ID_SURE]
    return sorted(r, key=lambda x: x["conf"]) or None


# ------------------------------------------------------------------------------------------------- shots credited
def credited(match, k):
    """What the robot on track k did with its shots, counting only the ones credited to it (we knew who it was at launch:
    `team` set, not `unattributed`) -> {"made", "missed", "attempts", "passes", "accuracy", "points", "by_period": {period:
    {"a", "m"}}}.  None when the match's shots were not tracked.  analytics.scoring counts every shot of the track, also those
    of a moment when it could have been another robot, so its numbers can be far higher; reconcile() and scout.json use
    the same credited shots as this."""
    if match.get("shots") is None:
        return None
    t = match["tracks"][k]
    idx, hub = t.get("idx", k), f"{t.get('alliance')}_hub"
    made = missed = passes = points = 0
    by = {}
    for s in match["shots"]:
        sh = s.get("shooter") or {}
        if sh.get("kind", "robot") != "robot" or sh.get("track_idx") != idx or not s.get("team") or s.get("unattributed"):
            continue
        o = s.get("outcome")
        if o == "pass" or (o == "missed" and s.get("target") not in (None, hub)):      # (a "miss" at the other hub clears FUEL)
            passes += 1
        elif o in ("made", "missed"):
            made += o == "made"
            missed += o == "missed"
            points += o == "made" and s.get("hub_active") is not False
            if s.get("period"):
                d = by.setdefault(s["period"], {"a": 0, "m": 0})
                d["a"] += 1
                d["m"] += o == "made"
    n = made + missed
    return {"made": made, "missed": missed, "attempts": n, "passes": passes, "accuracy": round(made / n, 3) if n >= 3 else None,
            "points": points, "by_period": by or None}


def apply_credited(match):
    """Put credited() into every track's analytics.scoring of a site match, next to the counts of all its shots.
    -> True when something changed."""
    changed = False
    for k in range(len(match.get("tracks") or [])):
        an = match.get("analytics") or []
        sc = ((an[k] if k < len(an) else None) or {}).get("scoring")
        c = credited(match, k) if sc else None
        if c is not None and sc.get("credited") != c:
            sc["credited"] = c
            changed = True
    return changed


# ------------------------------------------------------------------------------------------------- stops
def _clock(t, match):
    """replay seconds from the start of auto -> match clock (the pause before teleop does not count)."""
    T = float(match.get("t_teleop_start") or 23.5) - 0.5
    return t if t <= 20.0 else 20.0 if t < T else t - (T - 20.0)


def robot_stops(match, k):
    """Stops >= STOP_MIN_S of the robot on track k of a site m/<key>.json -> [{"t0", "s", "shots", "intakes"}] in play
    order.  shots / intakes = seen during the stop, None when this match's shots were not tracked.  None (not []) when
    the file predates the stop list."""
    an = match.get("analytics") or []
    rel = ((an[k] if k < len(an) else None) or {}).get("reliability") or {}
    if rel.get("stops") is None:
        return None
    idx = (match["tracks"][k] or {}).get("idx", k)
    seen = shots_tracked(match)
    during = lambda rows, a, b: sum(1 for t in rows if a <= _clock(t, match) <= b)
    sh = [float(s.get("match_t") or 0) for s in match.get("shots") or []
          if (s.get("shooter") or {}).get("track_idx") == idx and (s.get("shooter") or {}).get("kind", "robot") == "robot"]
    it = [float(i.get("match_t") or 0) for i in match.get("intakes") or [] if i.get("track_idx") == idx]
    return [{"t0": s["t0"], "s": s["s"],
             "shots": during(sh, s["t0"], s["t0"] + s["s"]) if seen else None,
             "intakes": during(it, s["t0"], s["t0"] + s["s"]) if seen else None}
            for s in rel["stops"] if (s.get("s") or 0) >= STOP_MIN_S]


def start_xy(match, k):
    """[x, y] m where the robot on track k of a site m/<key>.json was first seen as auto started, from its own end (own wall at
    x = LEN, its drivers' left = low y); None when the video didn't find it before START_S (the file fills such a gap backwards
    with the place where it turned up).  Replay frame 0 is 0.5 s before the start."""
    t = match["tracks"][k]
    xy, obs, conf = t.get("xy") or [], t.get("obs"), t.get("conf")
    if not isinstance(conf, list) or len(conf) != len(xy):
        conf = [next((t[f] for f in ("team_conf", "id_conf") if t.get(f) is not None), 0)] * len(xy)
    for i in range(min(len(xy), int((START_S + 0.5) * (match.get("hz") or 10)))):
        if (not obs or obs[i]) and (conf[i] or 0) >= 0.5:
            x, y = xy[i][0] / 100.0, xy[i][1] / 100.0
            return [round(LEN - x, 2), round(WID - y, 2)] if t.get("alliance") == "blue" else [round(x, 2), round(y, 2)]
    return None


def start_spot(xy):
    """start_xy() -> "left" | "centre" | "right", None = not seen in its own end (the video found it too late)"""
    if not xy or xy[0] < START_X:
        return None
    return "left" if xy[1] < START_Y[0] else "right" if xy[1] > START_Y[1] else "centre"


def is_dead(stops):
    """One stop >= DEAD_MIN_S with nothing shot and nothing picked up; None when that can't be told."""
    if stops is None:
        return None
    long_ = [s for s in stops if s["s"] >= DEAD_MIN_S]
    if any(s["shots"] == 0 and s["intakes"] == 0 for s in long_):
        return True
    return None if any(s["shots"] is None for s in long_) else False


def apply_stops(match):
    """Put the shared rule's answer into every track's analytics.reliability (stops, dead) of a site match.
    -> True when something changed."""
    changed = False
    for k in range(len(match.get("tracks") or [])):
        an = match.get("analytics") or []
        rel = ((an[k] if k < len(an) else None) or {}).get("reliability")
        st = robot_stops(match, k) if rel else None
        if st is None:
            continue
        dead = is_dead(st)
        new = {"stops": st, "dead": None if dead is False and rel.get("dead_s") is None else dead}   # hardly seen: can't rule it out
        if any(x not in rel or rel[x] != v for x, v in new.items()):
            rel.update(new)
            changed = True
    return changed


def score_dropped(score, expected):
    """Did the alliance score well under what its robots normally add up to?  None without an expectation."""
    return None if score is None or not expected else bool(score < DEAD_TBA_FRAC * expected)


def team_stops(rows):
    """rows: [{"m": "Q12", "stops": robot_stops(..), "corroborated": bool|None}] of one team's verified matches, in play
    order -> (stops, of): the longest stop of every match that had one, and the number of matches looked at."""
    out, of = [], 0
    for r in rows:
        if r.get("stops") is None:
            continue
        of += 1
        if r["stops"]:
            s = max(r["stops"], key=lambda x: x["s"])
            out.append({"m": r["m"], "s": s["s"], "t0": s["t0"], "corroborated": r.get("corroborated"),
                        "shots": s["shots"], "dead": is_dead(r["stops"])})
    return out, of


def stops_text(stops, of):
    """"Stopped in 3 of 8 tracked matches: Q2 19 s, Q6 23 s, Q17 140 s" (None when it never stopped)."""
    if not stops:
        return None
    note = lambda s: " while shooting" if s["shots"] and s["shots"] >= 0.4 * s["s"] else ""      # parked, not broken
    return (f"Stopped in {len(stops)} of {of} tracked match{'es' if of != 1 else ''}: "
            + ", ".join(f"{s['m']} {s['s']:.0f} s{note(s)}" for s in stops))


def load_matches(match_dir):
    """All match JSONs in a directory, sorted by file name order of play is NOT guaranteed -- callers that need
    "last" in play order should sort by the match's TBA time."""
    out = []
    for p in sorted(glob.glob(os.path.join(match_dir, "*.json"))):
        if p.endswith(".fuel.json"):          # fuel tracks sidecar, not a match
            continue
        try:
            with open(p) as f:
                out.append(json.load(f))
        except (OSError, ValueError):
            pass
    return out


def label(c, short=lambda k: (k or "").split("_")[-1].upper()):
    """'n=2 (QM12, QM17)' style label for a coverage row (None -> 'no verified video')."""
    if not c or not c.get("n"):
        return "no verified video"
    ks = ", ".join(short(k) for k in c["keys"][-4:])
    return f"n={c['n']}{'/' + str(c['of']) if c.get('of') else ''} ({ks})"
