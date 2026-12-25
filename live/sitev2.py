"""v2 site JSON: map live/analytics.py output onto the web data contract (top of web/app.js).

analytics.py stays the source of truth for metric definitions; this module only
renames/reshapes, builds team-frame shot/intake maps, and the event table summary.
"""
import numpy as np

LEN, WID = 16.541, 8.069


def _g(d, *path, default=None):
    for p in path:
        if not isinstance(d, dict) or p not in d or d[p] is None:
            return default
        d = d[p]
    return d


def _lvl(v):
    return {"Level1": 1, "Level2": 2, "Level3": 3}.get(v or "", 0)


def web_track_analytics(a):
    """One robot-match: analytics.match_analytics()['tracks'][k] -> web contract tree."""
    fu = a.get("fuel") or {}
    bp = fu.get("by_period") or {}
    sd = fu.get("shot_distance") or {}
    ints = fu.get("intakes") or {}
    zc = ints.get("zone_counts") or {}
    mv = a.get("movement") or {}
    au = a.get("auto") or {}
    de = a.get("defense") or {}
    eg = a.get("endgame") or {}
    re = a.get("reliability") or {}
    st = a.get("strategy") or {}
    att = None if fu.get("n_shots") is None else (fu.get("n_made") or 0) + (fu.get("n_missed") or 0)
    auto_p = bp.get("auto") or {}
    return {
        # every shot of the track; coverage.apply_credited adds scoring.credited: only the shots we are sure were this robot's
        "scoring": {
            "attempts": att, "made": fu.get("n_made"), "missed": fu.get("n_missed"),
            "passes": _g(fu, "passes", "n"), "accuracy": fu.get("accuracy"),
            "points": fu.get("est_points"), "uncounted": fu.get("uncounted_made"),
            "by_period": {p: {"a": v.get("made", 0) + v.get("missed", 0), "m": v.get("made", 0)}
                          for p, v in bp.items() if p not in ("pause", "other")} or None,
            "fire_rate": fu.get("fire_rate_in_volley"), "volley_size": fu.get("volley_size_mean"),
            "volley_max": fu.get("volley_size_max"), "volleys": fu.get("volleys"),
            "cycle_s": fu.get("cycle_time_s"), "dist_mean": sd.get("mean"),
            "on_move_rate": fu.get("shoot_on_move_frac"),
            "first_shot_auto": fu.get("time_first_shot_auto_s"),
            "first_shot_teleop": fu.get("time_first_shot_teleop_s"),
            "launch_cv": _g(fu, "launch_speed", "cv"), "miss_pattern": fu.get("miss_pattern"),
        },
        "collection": {"intakes": ints.get("n"), "per_min": ints.get("per_min"),
                       "by_loc": {"neutral": zc.get("neutral", 0), "own": zc.get("own", 0), "opp": zc.get("opp", 0),
                                  "outpost": ints.get("near_outpost", 0)} if ints else None,
                       "per_cycle": ints.get("per_cycle")},
        "movement": {"distance_m": mv.get("distance_m"), "mean_speed": mv.get("moving_speed_mean"),
                     "p95_speed": mv.get("moving_speed_p95"), "max_accel": mv.get("max_accel_p99"),
                     "pct_moving": mv.get("pct_moving"), "zone": mv.get("zone_frac"),
                     "lanes": {k: v for k, v in (mv.get("lane_counts") or {}).items() if k != "unknown"} or None,
                     "near_side_pct": mv.get("frac_crossings_high_y_canon"),
                     "trench_capable": mv.get("trench_capable"), "crossings": mv.get("n_crossings")},
        "auto": {"routine": a.get("_routine"), "start_xy": au.get("start_xy"), "end_xy": au.get("end_xy"),
                 "distance_m": au.get("distance_m"), "neutral_cross": au.get("enters_neutral"),
                 "shots": None if not auto_p else auto_p.get("made", 0) + auto_p.get("missed", 0),
                 "made": auto_p.get("made") if auto_p else None,
                 "climb": None if au.get("tba_auto_tower") is None else au.get("tba_auto_tower") != "None"},
        "defense": {"time_s": de.get("defending_s"), "contacts": de.get("n_contacts"), "pins": de.get("pins_made"),
                    "effect": _g(de, "defense_effectiveness", "reduction")},
        "defended": {"time_s": de.get("defended_s"), "rate_retained": _g(de, "retained_rate", "retained"),
                     "escape_s": de.get("mean_defended_run_s")},
        "endgame": {"level": _lvl(eg.get("tba_end_level")), "status": eg.get("climb_status"),
                    "attempted": eg.get("climb_attempt_detected") or _lvl(eg.get("tba_end_level")) > 0,
                    "arrive_t": eg.get("arrival_s"), "duration_s": eg.get("climb_duration_proxy_s"),
                    "stop_scoring_t": eg.get("last_shot_s") or eg.get("left_scoring_area_s"),
                    "points": eg.get("climb_points")},
        # stops: every stand-still >= 15 s in teleop; shots / intakes during it and the "dead" verdict are the shared rule's
        # (coverage.apply_stops, in verified_team_files): it needs the match's shots, which this function doesn't see
        "reliability": {"dead_s": re.get("dead_s"), "dead": None, "stalls": re.get("n_stalls_5_15s"),
                        "stops": [{"t0": r["t0"], "s": r["dur"]} for r in re.get("stationary_runs_ge15s") or []
                                  if r.get("kind") == "dead"] if re else None,
                        "low_coverage": re.get("low_coverage_flag")},
        "congestion": st.get("congestion_frac"), "role": st.get("role"), "role_basis": st.get("role_basis"),
        "coverage": {"feed_ok": _g(a, "coverage", "feed_ok"), "observed": re.get("observed_frac")},
    }


def _leaf(m, key, conf_scale=1.0):
    x = m.get(key)
    if not x or x.get("mean") is None:
        return None
    n = x.get("n") or 0
    conf = min(1.0, (x.get("coverage") or 0) * min(1.0, n / 6.0)) * conf_scale
    return {"v": x["mean"], "n": n, "conf": round(conf, 2), "trend": x.get("trend")}


def credited_totals(per_match_web):
    """The team's credited shots (coverage.credited) over its matches: totals, and means per match (None: no match has them)."""
    cs = [c for c in ((x.get("scoring") or {}).get("credited") for x in per_match_web if x) if c]
    if not cs:
        return None
    n, made, att, byp = len(cs), sum(c["made"] for c in cs), sum(c["attempts"] for c in cs), {}
    for c in cs:
        for p, v in (c["by_period"] or {}).items():
            d = byp.setdefault(p, {"a": 0, "m": 0}); d["a"] += v["a"]; d["m"] += v["m"]
    return {"n": n, "made": round(made / n, 2), "attempts": round(att / n, 2), "made_total": made, "attempts_total": att,
            "accuracy_pooled": round(made / att, 3) if att else None,
            "by_period": {p: {k: round(x / n, 2) for k, x in v.items()} for p, v in byp.items()}}


def web_team_analytics(agg, per_match_web, id_conf=1.0):
    """analytics.team_aggregate() output (+ the per-match web trees) -> team analytics tree."""
    m = agg.get("metrics") or {}
    L = lambda k: _leaf(m, k, id_conf)
    made = sum((x["scoring"]["made"] or 0) for x in per_match_web)
    att = sum((x["scoring"]["attempts"] or 0) for x in per_match_web)
    levels = {}
    for x in per_match_web:
        levels[str(x["endgame"]["level"])] = levels.get(str(x["endgame"]["level"]), 0) + 1
    byp = {}
    for x in per_match_web:
        for p, v in (x["scoring"]["by_period"] or {}).items():
            d = byp.setdefault(p, {"a": 0, "m": 0, "k": 0}); d["a"] += v["a"]; d["m"] += v["m"]; d["k"] += 1
    nm = max(1, len(per_match_web))
    rc = agg.get("role_counts") or {}
    role = max(rc, key=rc.get) if rc else None
    return {
        "n": agg.get("n_matches"),
        "scoring": {"attempts": L("fuel.n_shots"), "made": L("fuel.n_made"), "accuracy": L("fuel.accuracy"),
                    "passes": L("fuel.passes.n"), "points": L("fuel.est_points"), "uncounted": L("fuel.uncounted_made"),
                    "fire_rate": L("fuel.fire_rate_in_volley"), "volley_size": L("fuel.volley_size_mean"),
                    "volleys": L("fuel.volleys"), "cycle_s": L("fuel.cycle_time_s"),
                    "dist_mean": L("fuel.shot_distance.mean"), "on_move_rate": L("fuel.shoot_on_move_frac"),
                    "first_shot_auto": L("fuel.time_first_shot_auto_s"),
                    "first_shot_teleop": L("fuel.time_first_shot_teleop_s"),
                    "made_total": made, "attempts_total": att,
                    "accuracy_pooled": round(made / att, 3) if att else None,
                    "by_period": {p: {"a": round(v["a"] / nm, 2), "m": round(v["m"] / nm, 2)} for p, v in byp.items()},
                    "credited": credited_totals(per_match_web)},
        "collection": {"intakes": L("fuel.intakes.n"), "per_min": L("fuel.intakes.per_min")},
        "movement": {"distance_m": L("movement.distance_m"), "mean_speed": L("movement.moving_speed_mean"),
                     "p95_speed": L("movement.moving_speed_p95"), "max_accel": L("movement.max_accel_p99"),
                     "pct_moving": L("movement.pct_moving"),
                     "zone": {z: L(f"movement.zone_frac.{z}") for z in ("own", "neutral", "opp")},
                     "lanes_total": {k: v for k, v in (agg.get("lane_totals") or {}).items() if k != "unknown"},
                     "trench_capable": agg.get("trench_capable"),
                     "near_side_pct": L("movement.frac_crossings_high_y_canon")},
        "auto": {"distance_m": L("auto.distance_m"), "neutral_cross": L("auto.enters_neutral")},
        "defense": {"time_s": L("defense.defending_s"), "contacts": L("defense.n_contacts"),
                    "pins": L("defense.pins_made"), "effect": L("defense.defense_effectiveness.reduction")},
        "defended": {"time_s": L("defense.defended_s"), "rate_retained": L("defense.retained_rate.retained")},
        "endgame": {"levels": levels,
                    "climb_rate": round(sum(v for k, v in levels.items() if k != "0") / nm, 2),
                    "attempt_rate": round(sum(1 for x in per_match_web if x["endgame"]["attempted"]) / nm, 2),
                    "arrive_t": L("endgame.arrival_s"), "duration_s": L("endgame.climb_duration_proxy_s"),
                    "stop_scoring_t": L("endgame.left_scoring_area_s"), "n": len(per_match_web)},
        "reliability": {"dead_matches": sum(1 for x in per_match_web if (x.get("reliability") or {}).get("dead")),
                        "stopped_matches": sum(1 for x in per_match_web if (x.get("reliability") or {}).get("stops")),
                        "n": agg.get("n_matches"),
                        "mean_dead_s": L("reliability.dead_s"), "low_coverage_matches": agg.get("low_coverage_matches")},
        # teleop shifts 1-4 split by whether the team's own hub was active (analytics._hub_phases)
        "hub": {ph: {**{k: L(f"strategy.hub_{ph}.{k}") for k in ("observed_s", "shots_pm", "made_pm", "passes_pm",
                                                             "intakes_pm", "defending_frac")},
                     "zone": {z: L(f"strategy.hub_{ph}.zone.{z}") for z in ("own", "neutral", "opp")}} for ph in ("on", "off")},
        "role": {"v": role, "scores": {k: round(v / max(1, sum(rc.values())), 2) for k, v in rc.items()},
                 "n": sum(rc.values()), "conf": round(id_conf, 2)},
    }


def team_frame(xy, alliance):
    """Own end on the left (red's end): blue positions are point-reflected."""
    x, y = xy[0], xy[1]
    return (LEN - x, WID - y) if alliance == "blue" else (x, y)


def event_q(team_web):
    """Compact per-team summary for the event table / compare / picklist."""
    a = team_web.get("analytics") or {}
    v = lambda *p: (_g(a, *p) or {}).get("v") if isinstance(_g(a, *p), dict) else _g(a, *p)
    rel, cr = a.get("reliability") or {}, _g(a, "scoring", "credited")
    return {"n": a.get("n"), "acc": _g(a, "scoring", "accuracy_pooled"), "made": v("scoring", "made"),
            "att": v("scoring", "attempts"), "fire": v("scoring", "fire_rate"), "volley": v("scoring", "volley_size"),
            "cycle": v("scoring", "cycle_s"), "intakes": v("collection", "intakes"),
            "climb": _g(a, "endgame", "climb_rate"), "defs": v("defense", "time_s"), "pins": v("defense", "pins"),
            "automade": _g(a, "scoring", "by_period", "auto", "m"),
            "dead": round(rel.get("dead_matches", 0) / max(1, rel.get("n") or 1), 2) if rel else None,
            "role": _g(a, "role", "v"), "speed": v("movement", "p95_speed"), "dist": v("movement", "distance_m"),
            "conf": team_web.get("id_conf"),
            "credited": {"made": cr["made"], "att": cr["attempts"], "acc": cr["accuracy_pooled"],
                         "automade": (cr["by_period"].get("auto") or {}).get("m", 0)} if cr else None}


# ------------------------------------------------------------------------------------------------ verified-only team files
def _imp():
    try:
        from live import analytics as AN, coverage as COV
    except ImportError:          # worker context: live/ on sys.path
        import analytics as AN
        import coverage as COV
    return AN, COV


def patch_matches(tf, ms):
    """t/<team>.json matches[].analytics := what the match file says by the shared rules (stops / dead, credited shots)."""
    for m in tf.get("matches") or []:
        d = ms.get(m.get("match"))
        k = next((i for i, t in enumerate((d or {}).get("tracks") or []) if t.get("team") == tf.get("key")), None)
        an = (d or {}).get("analytics") or []
        if m.get("analytics") and k is not None and k < len(an) and an[k]:
            m["analytics"]["reliability"] = an[k].get("reliability")
            if (an[k].get("scoring") or {}).get("credited") and m["analytics"].get("scoring"):
                m["analytics"]["scoring"]["credited"] = an[k]["scoring"]["credited"]


def patch_event_matches(evj, ms):
    """event.json matches[]: id_low (lowest robot ID confidence), id_doubt (which robots are doubtful, so Check robots needn't load
    the match files) and fuel_seen_share (FUEL seen / official), when known."""
    _, COV = _imp()
    for r in evj.get("matches") or []:
        d = ms.get(r.get("key"))
        for k, v in (("id_low", COV.id_low(d)), ("id_doubt", COV.id_doubt(d)), ("fuel_seen_share", COV.fuel_seen_share(d))):
            if v is None:
                r.pop(k, None)
            else:
                r[k] = v


def verified_team_files(DATA, ev, log=print):
    """Rewrite site/api/<ev>/t/<team>.json aggregates from VERIFIED matches only (trust rule in live/coverage.py: v2 tracker
    and team_conf >= 0.6).  Unverified matches stay in `matches[]` (flag verified: false, replay links) but feed nothing:
    analytics, shots_map, intakes_map, heat, autos and routines are rebuilt from the verified ones; event.json teams[].q too.
    starts: where it started in each of them, by the same rule as the match plan (coverage.start_spot); one that isn't listed wasn't seen.
    Also finishes what needs the whole match file: stops / dead and credited shots per robot (m/<key>.json, t/<team>.json),
    event.json matches[] id_low / id_doubt / fuel_seen_share.
    Pure post-processing of the files build_site wrote (+ DATA/events/<ev>/analytics/<k>.json for the raw per-track metrics)."""
    import json
    import os
    AN, COV = _imp()
    api = os.path.join(DATA, "site", "api", ev)
    rd = lambda p: json.load(open(p)) if os.path.exists(p) else None

    def wr(p, o):
        tmp = p + ".tmp"
        with open(tmp, "w") as f:
            json.dump(o, f, separators=(",", ":"))
        os.replace(tmp, p)
    mdir, tdir = os.path.join(api, "m"), os.path.join(api, "t")
    if not os.path.isdir(tdir):
        return 0
    ms = {}
    for fn in os.listdir(mdir) if os.path.isdir(mdir) else []:
        if fn.endswith(".json") and not fn.endswith(".fuel.json"):
            d = rd(os.path.join(mdir, fn))
            if d and d.get("key"):
                if COV.apply_stops(d) | COV.apply_credited(d):        # (| : both run)
                    wr(os.path.join(mdir, fn), d)
                ms[d["key"]] = d
    ver = {k: COV.verified_teams(d) for k, d in ms.items()}
    raw = {}

    def raw_an(k):
        if k not in raw:
            raw[k] = (rd(os.path.join(DATA, "events", ev, "analytics", f"{k}.json")) or {}).get("tracks") or {}
        return raw[k]
    L, W, G = LEN, WID, 0.5
    nx, ny = int(np.ceil(L / G)), int(np.ceil(W / G))
    teams, auto_paths = {}, {}
    for fn in os.listdir(tdir):
        if not fn.endswith(".json"):
            continue
        tf = rd(os.path.join(tdir, fn))
        if not tf or not tf.get("key"):
            continue
        tk = tf["key"]
        keys = sorted((k for k, v in ver.items() if tk in v), key=COV.match_order)
        an, an_web, confs, shorts, intakes, heat, paths, starts = [], [], [], set(), [], None, [], []
        for k in keys:
            d = ms[k]
            tr = [t for t in d.get("tracks") or [] if t.get("team") == tk]
            if not tr:
                continue
            t = max(tr, key=lambda t: t.get("team_conf") or 0)
            pos = d["tracks"].index(t)
            idx = t.get("idx", pos)
            confs.append(t.get("team_conf") or 0.0)
            shorts.add(d.get("short"))
            spot = COV.start_spot(COV.start_xy(d, pos))
            if spot:
                starts.append({"match": k, "short": d.get("short"), "spot": spot})
            a_ = raw_an(k).get(str(idx)) or raw_an(k).get(idx)
            w = (d.get("analytics") or [None] * (pos + 1))[pos] if pos < len(d.get("analytics") or []) else None
            if a_:
                a_.setdefault("meta", {})["team"] = tk
                an.append(a_)
                an_web.append(w)
                au = a_.get("auto") or {}
                if au.get("path"):
                    paths.append({"match": k, "alliance": t["alliance"], "path": au["path"], "coverage": au.get("coverage") or 0})
            for it in d.get("intakes") or []:
                if it.get("track_idx") == idx and it.get("xy"):
                    x, y = team_frame(it["xy"], t["alliance"])
                    intakes.append([round(x * 100), round(y * 100)])
            xy = np.array(t["xy"], float) / 100.0
            if len(xy):
                if t["alliance"] == "blue":
                    xy = np.c_[L - xy[:, 0], W - xy[:, 1]]
                hz = d.get("hz", 10)
                ft = int(d.get("t_teleop_start", 23.5) * hz)
                live = np.ones(len(xy), bool)
                for g0, g1 in d.get("feed_gaps") or []:
                    live[int(g0 * hz):int(g1 * hz) + 1] = False
                ok = live[ft:] & np.isfinite(xy[ft:]).all(1)
                H = np.histogram2d(xy[ft:][ok, 0], xy[ft:][ok, 1], bins=[nx, ny], range=[[0, L], [0, W]])[0]
                heat = H if heat is None else heat + H
        tf["verified_only"] = True
        tf["verified_n"] = len(shorts)
        for m in tf.get("matches") or []:
            m["verified"] = m.get("match") in set(keys)
        patch_matches(tf, ms)
        tf["id_conf"] = round(float(np.mean(confs)), 2) if confs else None
        tf["team_conf"] = tf["id_conf"]
        tf["analytics"] = None
        if an:
            try:
                tf["analytics"] = web_team_analytics(AN.team_aggregate(an), an_web, tf["id_conf"] or 0.0)
            except Exception as ex:
                log(f"sitev2: {tk} aggregate failed: {ex!r}")
        tf["shots_map"] = [p for p in tf.get("shots_map") or [] if p.get("m") in shorts]
        tf["intakes_map"] = intakes
        tf["heat"] = None if heat is None else (heat / max(heat.sum(), 1)).round(5).tolist()
        tf["grid"] = G
        tf["autos"] = [a for a in tf.get("autos") or [] if a.get("match") in set(keys)]
        tf["starts"] = starts
        tf["routines"] = []
        auto_paths[tk] = paths
        teams[tk] = tf
    try:
        routines = AN.cluster_autos({tk: p for tk, p in auto_paths.items() if p})
    except Exception as ex:
        log(f"sitev2: cluster_autos failed: {ex!r}")
        routines = {}
    for tk, tf in teams.items():
        rt = routines.get(tk)
        if rt:
            short = {a["match"]: a["short"] for a in tf["autos"]}
            for au in tf["autos"]:
                au["routine"] = rt["labels"].get(au["match"])
            tf["routines"] = [{"id": r_["id"], "name": f"Auto {r_['id']}", "n": r_["n"], "of": rt.get("n_autos"),
                               "freq": r_.get("freq"), "matches": [short.get(x, x) for x in r_.get("matches", [])],
                               "xy": [[round(a_ * 100), round(b_ * 100)] for a_, b_ in r_.get("rep_path_red_frame", [])],
                               "start_xy": r_.get("start"), "end_xy": r_.get("end"),
                               "kind": r_.get("kind"), "consistency": r_.get("mean_intra_dist")}
                              for r_ in rt.get("routines", [])]
        else:
            for au in tf["autos"]:
                au["routine"] = None
        tf["q"] = event_q(tf)
        wr(os.path.join(tdir, f"{tk}.json"), tf)
    evp = os.path.join(api, "event.json")
    evj = rd(evp)
    if evj:
        for t in evj.get("teams") or []:
            tf = teams.get(t.get("key"))
            if tf:
                t["q"], t["id_conf"], t["verified_n"] = tf["q"], tf["id_conf"], tf["verified_n"]
        patch_event_matches(evj, ms)
        wr(evp, evj)
    log(f"sitev2: {len(teams)} team files rebuilt from verified matches only")
    return len(teams)
