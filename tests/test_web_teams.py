"""web/teams2.js + web/quant.js: the Teams list and the team page. A number nobody knows stays unknown (never "no" or 0), each
question's order puts teams without a number last, and the spreadsheet says the same as the page. web/event.js + web/defense.js: a
warning in the data is never left out where teams are compared, a letter in a team number is never dropped, and nobody who is gone is
offered as a pick. Runs the files in node with the app's helpers stubbed."""
import json, re, shutil, subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "web"
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(not NODE, reason="needs node")

EV = "2026xx"
STUB = r"""
const fs = require('fs'), vm = require('vm'), IN = JSON.parse(fs.readFileSync(0, 'utf8'));
const el = () => ({ appendChild() {}, append() {}, setAttribute() {}, addEventListener() {}, querySelectorAll: () => [], style: {}, classList: { add() {}, toggle() {} } });
globalThis.window = globalThis; globalThis.document = { addEventListener() {}, getElementById: () => null, createElement: el, head: el(), body: el() };
const LS = {}; globalThis.localStorage = { getItem: k => LS[k] ?? null, setItem(k, v) { LS[k] = String(v); }, removeItem(k) { delete LS[k]; } }; globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
const T = new Proxy({}, { get: (_, k) => ({ name: String(k), label: String(k), title: String(k), how: String(k) }) });
globalThis.CS = { route() {}, globalRoute() {}, help: () => '', icon: () => '', terms: T, term: k => k, picksNow: () => null, notesNow: () => null, matchTrust: r => { const s = r.fuel_seen_share; return { none: s != null && s < .1, few: s != null && s >= .1 && s < .5 }; } };
globalThis.NODE = { fs, vm }; globalThis.cleanup = []; globalThis.esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';'); globalThis.num = k => k.replace('frc', '');
globalThis.pct = v => Math.round(v * 100) + '%'; globalThis.tipA = () => ''; globalThis.covPill = () => ''; globalThis.dataBanner = () => ''; globalThis.sideOf = (m, t) => m.red.includes(t) ? 'red' : m.blue.includes(t) ? 'blue' : null;
globalThis.shortKey = k => String(k).split('_').pop().replace('qm', 'Q').toUpperCase(); globalThis.many = (n, a, b) => `${n} ${n === 1 ? a : b || a + 's'}`;
globalThis.api = async p => { if (!(p in IN.files)) throw new Error(p + ': 404'); return JSON.parse(JSON.stringify(IN.files[p])); };
globalThis.scoutData = async ev => { const s = await api(ev + '/scout.json').catch(() => null); if (s) s.by = Object.fromEntries(s.teams.map(t => [t.team, t])); return s; };
for (const f of IN.web) vm.runInThisContext(fs.readFileSync(process.argv[1] + '/' + f, 'utf8'), { filename: f });
(async () => { let out; try { out = await vm.runInThisContext('(async () => { ' + IN.js + ' })')(); } catch (e) { out = { error: String(e.stack) }; }
  process.stdout.write(JSON.stringify(out)); process.exit(0); })();
"""


def run(js, files=None, web=("quant.js", "teams2.js")):
    r = subprocess.run([NODE, "-e", STUB, str(WEB)], input=json.dumps({"js": js, "files": files or {}, "web": web}), capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    assert not (isinstance(out, dict) and out.get("error")), out
    return out


def site(teams, ratings=None, ranks=None):
    """teams = {number: scout.json video}; ratings / ranks = what dashboard.json / rankings.json say"""
    f = {f"{EV}/event.json": {"team": "frc1", "teams": [{"key": f"frc{n}", "number": n, "nickname": f"Team {n}"} for n in teams]},
         f"{EV}/scout.json": {"event_stats": {"climb_matters": False}, "teams": [{"team": f"frc{n}", "number": n, "video": v or {}, "rating": {"blend": 100 - n, "sd": 9, "auto": 10, "teleop": 90 - n}} for n, v in teams.items()]}}
    if ratings is not None:
        f[f"{EV}/dashboard.json"] = {"team": "frc1", "ratings": ratings}
    if ranks is not None:
        f[f"{EV}/rankings.json"] = {"teams": ranks}
    return f


def stop(m, s, shots=0):
    return {"m": m, "s": s, "t0": 40, "shots": shots}


def test_stops_say_unknown_not_never():
    out = run("""const S = robotStops, v = x => { const r = S({ video: x }); return r && [r.k, r.n, r.text]; };
      return { none: S(null), novideo: v({}), old: v({ dead: { v: 0, n: 8 } }), never: v({ stops_of: 8, stops: [] }),
        three: v({ stops_of: 8, stops: [{ m: 'Q2', s: 18.8, t0: 1, shots: 1 }, { m: 'Q6', s: 23.3, t0: 1, shots: 0 }, { m: 'Q6', s: 16, t0: 9, shots: 0 }, { m: 'Q9', s: 9, t0: 1, shots: 0 }] }),
        shooting: v({ stops_of: 4, stops: [{ m: 'Q2', s: 20, t0: 1, shots: 30 }] }) };""")
    assert out["none"] is None and out["novideo"] is None
    assert out["old"] is None                                            # its "dead" count is 0 for a robot that stood still for two minutes
    assert out["never"] == [0, 8, "Never stopped for 15 s in 8 tracked matches"]
    assert out["three"] == [2, 8, "Stopped in 2 of 8 tracked matches: Q2 19 s, Q6 23 s, Q6 16 s"]          # matches are counted once; under 15 s isn't a stop
    assert out["shooting"][2] == "Stopped in 1 of 4 tracked matches: Q2 20 s while shooting"


def test_orders_put_teams_without_a_number_last():
    v = lambda made, **k: {"made_pm": {"v": made, "n": 5}, "stops_of": 8, "stops": [], **k}
    teams = {1: v(20), 2: v(90), 3: None, 4: v(50, stops=[stop("Q1", 40)]), 5: v(10, stops_of=2)}
    out = run(f"""const D = await CS.teams.data('{EV}'), o = by => CS.teams.order(D, by).rows.map(r => r.number);
      return {{ rating: o('rating'), made: o('made'), stops: o('stops'), video: o('number') }};""", site(teams))
    assert out["rating"] == [1, 2, 3, 4, 5]
    assert out["made"] == [2, 4, 1, 5, 3]
    assert out["stops"] == [1, 2, 4, 3, 5]                               # 5 has only 2 matches on video, 3 has none: nobody knows, so not "reliable"
    assert out["video"] == [1, 2, 3, 4, 5]


def test_rank_comes_from_the_dashboard_not_an_older_ranking():
    f = site({1: None, 2: None}, ratings=[{"team": "frc1", "rank": 1, "record": "9-0-0", "blend": {"total": 50}}], ranks=[{"team": "frc1", "rank": 7}, {"team": "frc2", "rank": 3, "record": "2-1-0"}])
    out = run(f"return (await CS.teams.data('{EV}')).rows.map(r => [r.rank, r.record]);", f)
    assert out == [[1, "9-0-0"], [3, "2-1-0"]]


def test_without_a_dashboard_or_rankings_the_list_still_works():
    out = run(f"const D = await CS.teams.data('{EV}'); return D.rows.map(r => [r.rank, r.blend.total]);", site({1: None, 2: None}))
    assert out == [[None, 99], [None, 98]]


def test_the_spreadsheet_leaves_unknown_cells_empty():
    teams = {1: {"made_pm": {"v": 0, "n": 4, "lower_bound": True}, "stops_of": 4, "stops": [stop("Q1", 40)]}, 2: None}
    head, one, two = run(f"const D = await CS.teams.data('{EV}'); return CS.teams.sheet(D, D.rows);", site(teams))
    assert len(head) == len(one) == len(two) and len(set(head)) == len(head)
    a, b = dict(zip(head, one)), dict(zip(head, two))
    assert a["made"] == 0 and a["made, from matches"] == 4 and a["FUEL made is a minimum"] == "yes" and a["Stops"] == "Q1 40 s"
    assert b["made"] is None and b["made, from matches"] is None and b["Stops"] == "" and b["stops, matches"] is None


def test_a_teams_matches_as_rows_say_what_the_page_says():
    an = lambda **k: {"scoring": {"made": 30, "attempts": 40, "accuracy": .75}, "auto": {"made": 5}, "defense": {"time_s": 0}, "reliability": {}, **k}
    ms = [{"key": f"{EV}_qm{i}", "short": f"Q{i}", "red": ["frc1"], "blue": ["frc2"], "played": True, "result": {"red": 9, "blue": 3, "winner": "red"}} for i in range(1, 7)]
    ms.append({"key": f"{EV}_qm7", "short": "Q7", "red": ["frc1"], "blue": ["frc2"], "played": False, "result": None, "time": 1000})
    out = run("""const C = { tk: 'frc1', D: { e: { matches: [{ key: 'E_qm7', pred: 1300 }] } }, R: { number: 1 }, list: IN_MS, all: [1, 2, 3, 4, 5].map(i => ({ match: 'E_qm' + i, analytics: AN[i] })), keys: new Set(['E_qm1', 'E_qm2', 'E_qm3', 'E_qm4']),
        missed: k => ({ E_qm2: 'half', E_qm3: 'all' })[k] || '', sc: SC };
      const rows = teamMatchCsv(C), old = teamMatchCsv({ ...C, sc: { video: { dead: { v: 0, n: 5 } } } }); CS.fmtWhen = t => 't' + t; return [rows, old.map(r => r[rows[0].indexOf('Stopped s')]), teamMatchesHtml(C)];"""
              .replace("IN_MS", json.dumps(ms).replace(EV, "E")).replace("AN[i]", f"({json.dumps({4: an(reliability={'low_coverage': True})})})[i] || {json.dumps(an())}")
              .replace("SC }", json.dumps({"video": {"stops_of": 4, "stops": [stop("Q1", 40), stop("Q2", 15, 30)]}}) + " }"), web=("quant.js", "teams2.js", "brief.js"))
    (head, *rows), old, html = out
    r = [dict(zip(head, x)) for x in rows]
    assert [x["On video"] for x in r] == ["yes", "yes", "yes", "yes", "robot not certain", "no", "no"]
    assert [x["FUEL made"] for x in r] == [30, 30, None, 30, None, None, None]              # Q3: the video caught almost nothing
    assert [x["FUEL is a minimum"] for x in r] == ["", "yes", "not seen", "", "", "", ""]
    assert [x["Stopped s"] for x in r] == [40, 15, 0, None, None, None, None]               # Q4: out of view, so a stop could be missed
    assert "<b>40 s</b></td>" in html and "<b>15 s</b> <small>while shooting</small>" in html            # the page's top says "Q2 15 s while shooting"
    assert "<small>t1300</small>" in html                                                    # not played yet: the running estimate, like the Schedule
    assert old[1:] == [None] * 7                                                             # data from before stops were listed


def test_left_and_right_are_said_with_whose_drivers():
    """a place on "the driver's right" is on our left when we face that robot: the match plan says our side only"""
    s = "Returns to its zone mostly through the bump on the driver's right (13 of 39 times): a place to meet it."
    them, us, page = run(f"return ['them', 'us', ''].map(x => adviceText({json.dumps(s)}, x));")
    assert "bump on our left (13" in them and "bump on our right (13" in us and "bump on its drivers' right, our left when we face it (13" in page


def test_starts_are_counted_like_in_the_match_plan():
    """seen within 3 s and inside its own end; the path's first points are filled in backwards until the robot is seen"""
    at = lambda x, y, seen, n=30: {"short": f"Q{seen}", "xy": [[x, y]] * n, "obs": [int(i >= seen) for i in range(n)]}  # noqa: E731
    autos = [at(1310, 60, 0), at(1310, 405, 17), at(1310, 60, 18), at(1100, 60, 1), {**at(1310, 600, 5), "obs": None}]
    js = "const C = { tk: %s, D: { team: 'frc1' }, R: { blend: null }, autos: %s, starts: %s, routines: [] }; const el = { querySelector: () => ({}), innerHTML: '' }; globalThis.PALETTE = ['#000']; globalThis.liveCanvas = () => ({}); C.cov = { n: 5 }; let html = ''; document.createElement = () => ({ dataset: {}, querySelector: () => ({}), set innerHTML(v) { html = html || v; } }); teamBlocks({ append() {} }, C, ['autos']); return html.replace(/<[^>]*>/g, '');"
    said = lambda tk, starts: run(js % (json.dumps(tk), json.dumps(autos), json.dumps(starts)))  # noqa: E731
    old = said("frc2", None)
    assert "Starts: its drivers' left 1 of 3 (Q0); centre 1 of 3 (Q17); its drivers' right 1 of 3 (Q5)." in old and "In 2 more the start wasn't in view." in old
    new = said("frc1", [{"match": "a", "short": "Q1", "spot": "left"}, {"match": "b", "short": "Q2", "spot": "left"}])            # the server's own count, when it is there
    assert "Starts: our left 2 of 2 (Q1, Q2)." in new


def test_before_the_schedule_is_posted_teams_go_by_number_without_places():
    f = site({30: None, 2: None, 111: None, 1: None})
    f[f"{EV}/scout.json"]["teams"] = []
    js = "const D = await CS.teams.data('%s'), O = CS.teams.order(D); return [O.rows.map(r => r.number), O.places, O.label];" % EV
    assert run(js, f) == [[1, 2, 30, 111], False, "team number"]
    out = run(js.replace("return [", "const later = { ...D, rows: D.rows.map(r => ({ ...r, blend: { total: r.number } })) }, P = CS.teams.order(later); return [P.rows.map(r => r.number), P.places, ").replace("O.rows.map(r => r.number), O.places, O.label", "P.label"), f)
    assert out == [[111, 30, 2, 1], True, "best overall"]                                     # and back to our rating when there is one


def test_every_section_name_is_an_address():
    out = run("return teamSections();")
    assert out[0] == "matches" and {"scoring", "auto", "defense", "reliability", "notes", "numbers"} <= set(out)
    assert all(s.isalnum() and s.islower() for s in out)                                      # the router only lets such addresses through


def test_a_robot_is_credited_only_with_the_shots_we_are_sure_of():
    """5941 in Q12: 64 FUEL made on its track, 5 of them surely its own; every page shows 5"""
    shot = lambda m, o, p="auto": {"m": m, "o": o, "p": p}
    an = {"scoring": {"made": 64, "missed": 10, "attempts": 74, "passes": 2, "accuracy": .86, "cycle_s": 4, "fire_rate": 9, "by_period": {"auto": {"a": 8, "m": 5}, "shift1": {"a": 66, "m": 59}}}, "auto": {"made": 9, "shots": 12}}
    good = {"scoring": {"made": 4, "missed": 0, "attempts": 4, "passes": 0, "accuracy": 1, "cycle_s": 4}, "auto": {"made": 0, "shots": 0}}
    f = {"shots_map": [shot("Q12", "made")] * 5 + [shot("Q12", "missed")] * 3 + [shot("Q12", "pass")] + [shot("Q15", "made", "shift1")] * 4,
         "matches": [{"match": f"{EV}_qm12", "short": "Q12", "analytics": an}, {"match": f"{EV}_qm15", "short": "Q15", "analytics": good}, {"match": f"{EV}_qm20", "short": "Q20", "verified": False, "analytics": good},
                     {"match": f"{EV}_qm21", "short": "Q21", "analytics": {"scoring": {"made": 30, "attempts": 40, "credited": {"made": 7, "missed": 1, "attempts": 8, "passes": 0, "accuracy": .875, "by_period": {}}}, "auto": {"made": 3, "shots": 3}}}]}
    a, b, c, d = run(f"return (await getTeam('{EV}', 'frc1')).matches.map(m => m.analytics);", {f"{EV}/t/frc1.json": f})
    s = a["scoring"]
    assert (s["made"], s["missed"], s["attempts"], s["passes"], s["unsure"], a["auto"]["made"]) == (5, 3, 8, 1, 59, 5) and s["accuracy"] == .625
    assert s["cycle_s"] is None and s["fire_rate"] is None                                          # worked out from shots that may be another robot's
    assert (b["scoring"]["made"], b["scoring"]["unsure"], b["scoring"]["cycle_s"]) == (4, 0, 4) and c["scoring"]["made"] == 4 and "unsure" not in c["scoring"]
    assert (d["scoring"]["made"], d["scoring"]["unsure"], d["auto"]["made"]) == (7, 23, 0)           # the server's own credited count wins


def test_old_advice_is_said_in_todays_words():
    out = run("""return ["Returns to its zone mostly via the trench on the driver's right (26/72 own-side crossings) - a place to meet it.", "Starts most volleys from a stop (17% moving, n=57)."].map(t => adviceText(t));""")
    assert out == ["Returns to its zone mostly through the trench on its drivers' right, our left when we face it (26 of 72 times): a place to meet it.", "Starts most volleys from a stop (17% of 57 were on the move)."]
    assert run("return " + json.dumps(out) + ".map(adviceText);") == out


# ---------------------------------------------------------------- the picks pages (event.js, defense.js) on a page that only keeps its html
PAGE = r"""
const L = {}; Object.assign(document, { activeElement: null, dispatchEvent(e) { (L[e.type] || []).forEach(f => f(e)); }, addEventListener(t, f) { (L[t] = L[t] || []).push(f); }, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [] });
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }; globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
for (const n of ['addEventListener', 'removeEventListener', 'scrollTo', 'chipRow', 'drawShotChart', 'drawPath', 'chips']) globalThis[n] = () => {}; globalThis.setInterval = () => 0; globalThis.liveCanvas = () => ({ redraw() {} });
Object.assign(globalThis, { FIELD: { complete: true }, LEN: 16.54, WID: 8.07, location: { hash: '' }, history: {} });
const node = () => { const kids = {}; return { html: '', dataset: {}, style: {}, isConnected: true, classList: { add() {}, toggle() {}, remove() {} }, set innerHTML(v) { this.html = v; }, get innerHTML() { return this.html; }, appendChild() {}, append() {}, replaceWith() {}, contains: () => true, addEventListener() {}, focus() {}, blur() {}, select() {},
  querySelector: q => q[0] === '#' || q[0] === '.' ? kids[q] = kids[q] || node() : null, querySelectorAll: () => [] }; };
const text = h => h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), rowsOf = h => [...h.matchAll(/<tr class="pr[^"]*" data-k="frc(\w+)"/g)].map(m => m[1]), EV = '2026xx', toasts = [];
Object.assign(CS, { here: () => () => true, fmtWhen: t => 'at ' + Math.round(t), icon: () => '', navItems: [], routes: {}, globalRoutes: {}, toast: t => toasts.push(t), can: () => true }); lsSet('cs:plview:' + EV, { v: 'list', at: Date.now() });
const picklist = async () => { const el = node(); await CS.picklistPane(el, await api(EV + '/event.json'), EV, ''); el.tap = (d, k, v) => { const b = { dataset: { do: d, k, v }, closest: q => q === '[data-do]' ? b : null }; return el.onclick({ target: b, preventDefault() {} }); };
  el.type = v => el.onsubmit({ preventDefault() {}, target: { dataset: {}, querySelector: () => ({ value: v }) } }); return el; };
const compare = async l => { const el = node(); await CS.comparePane(el, await api(EV + '/event.json'), EV, l); return el; };
"""
WEBS = ("quant.js", "teams2.js", "picks.js", "event.js", "defense.js")


def picks(js, files):
    src = PAGE + js
    # the stubs have to be there before picks.js and event.js load: so those are loaded from the test's own code
    load = f"for (const f of {json.dumps(WEBS[2:])}) vm.runInThisContext(fs.readFileSync(process.argv[1] + '/' + f, 'utf8'), {{ filename: f }});"
    return run("const { vm, fs } = globalThis.NODE; " + src.replace("Object.assign(CS, {", load + "\nObject.assign(CS, {", 1), files, WEBS[:2])


def event(teams):
    """teams = {number: {rank, video, blend, epa, flags, denied}}; 1 is us"""
    f = site({})
    f[f"{EV}/event.json"]["teams"] = [{"key": f"frc{n}", "number": n, "nickname": f"Team {n}", "rank": t.get("rank")} for n, t in teams.items()]
    f[f"{EV}/scout.json"]["teams"] = [{"team": f"frc{n}", "video": {"made_pm": t.get("made"), "def_denied_pm": t.get("denied")}, "flags": t.get("flags") or [], "coverage": {"n": 8, "of": 9, "keys": []},
                                      "rating": {"blend": t.get("blend", 100), "sd": 5, "auto": 20, "teleop": t.get("blend", 100) - 20, "epa": t.get("epa", 100)}} for n, t in teams.items()]
    f[f"{EV}/dashboard.json"] = {"team": "frc1", "ratings": [{"team": x["team"], "blend": {"total": x["rating"]["blend"], "sd": 5, "auto": 20, "teleop": x["rating"]["teleop"]}} for x in f[f"{EV}/scout.json"]["teams"]]}
    for n in teams:
        f[f"{EV}/t/frc{n}.json"] = {"matches": []}
    return f


def fuel(v):
    return {"v": v, "n": 5, "tier": "fact", "per_match": [{"gate": "ok", "scaled": v + d} for d in (-3, 0, 3, -2, 2)]}


LOW_OLD = {"k": "video_lower", "text": "video lower (68 vs 176) in 5 reconciled matches: check the replays -- low video counts were attribution loss every time at 2026wasam"}
LOW = {"k": "video_lower", "text": "The video credited it 68 FUEL a match, EPA says 176 (5 matches). Look at the replays: a low count is usually shots the video couldn't credit"}


def test_the_datas_warnings_are_said_in_the_same_plain_words():
    old = [{"k": "auto_not_tracked", "text": "auto not tracked: video credited 9 auto FUEL/match, TBA-based model says ~31"}, LOW_OLD]
    new = [{"k": "auto_not_tracked", "text": "The video credited it only 9 FUEL a match in auto, its official scores say about 31"}, LOW]
    a, b, low, none = run(f"return [dataFlags({json.dumps({'flags': old})}), dataFlags({json.dumps({'flags': new})}), countTooLow({json.dumps({'flags': new})}), [dataFlags(null), countTooLow({{ video: {{}} }})]];")
    assert a == b and [f["short"] for f in a] == ["auto not tracked", "video count too low"] and low is True and none == [[], False]
    assert all(f["text"].endswith(".") and not re.search(r"2026wasam|TBA|attribution|--|reconciled", f["text"]) for f in a)
    f = site({1: {}, 2: {}})
    f[f"{EV}/scout.json"]["teams"][0]["flags"] = old
    head, one, _ = run(f"const D = await CS.teams.data('{EV}'); return CS.teams.sheet(D, D.rows);", f)
    assert dict(zip(head, one))["Careful"] == " ".join(x["text"] for x in b)


def test_a_moment_reads_like_the_replays_clock():
    assert run("return [115.4, 0, 12.2, 20, 100.4, 159.7, 170].map(matchClock);") == ["0:44 left", "0:20 left in auto", "0:07 left in auto", "2:20 left", "0:59 left", "0:00 left", "0:00 left"]


def test_a_letter_in_a_team_number_is_never_dropped():
    out = run("""return [['9990B', 'frc9990b', '4089, 9990', '2910 Jack in the Bot', '123456', 'Team B', ''].map(typedTeams), ['9990B', 10234, 9990, 488].sort(teamNoOrder)];""")
    assert out == [[["frc9990B"], ["frc9990B"], ["frc4089", "frc9990"], ["frc2910"], [], [], []], [488, 9990, "9990B", 10234]]
    f = event({1: {"rank": 9}, 9990: {"rank": 8}, "9990B": {"rank": 7}, **{n: {"rank": n - 1} for n in range(2, 8)}})
    f[f"{EV}/event.json"]["teams"][2]["number"] = 9990                                  # as sites built before write it
    out = picks("""const el = await picklist(); await el.tap('view', 'draft'); el.type('9990b'); const one = [...CS.picksNow(EV).taken]; el.type('9990 5'); el.type('hello');
      const D = await CS.teams.data(EV), c = await compare('9990b,frc2'); return [one, [...CS.picksNow(EV).taken], CS.compare.get(EV), CS.teams.order(D, 'number').rows.map(r => String(r.number)).slice(-2), /9990B<.a>/.test(c.html)];""", f)
    assert out == [["frc9990B"], ["frc9990B"], ["frc9990B", "frc2"], ["9990", "9990B"], True]


def test_compare_never_calls_an_undercounted_robot_clearly_worse():
    say = lambda two, three: picks("const h = (await compare('2,3')).html; return text(h.split('cx-t')[0].split('cx-body')[1]);", event({1: {}, 2: {"made": fuel(169), "blend": 163, **two}, 3: {"made": fuel(66), "blend": 141, **three}}))
    ok = say({"epa": 180}, {"epa": 120})
    assert "2 is clearly the strongest" in ok and re.search(r"Clear differences:[^.]*FUEL made \(2\)", ok) and "3: The video" not in ok
    for low in (LOW, LOW_OLD):
        t = say({"epa": 156}, {"epa": 177, "flags": [low]})
        assert "FUEL made (2)" not in t and "3: The video credited it 68 FUEL a match, EPA says 176" in t
        assert "clearly the strongest" not in t and "ranks them the other way: 3 177, 2 156" in t


def test_first_and_second_marks_are_our_order_at_once():
    f = event({n: {"rank": n, "blend": 100 - n} for n in range(1, 10)})
    out = picks("""const el = await picklist(), before = [rowsOf(el.html), text(el.html).includes('There is no team order yet')]; el.tap('tier', 'frc7', 2); el.tap('tier', 'frc5', 1); const stays = rowsOf(el.html), said = text(el.html);
      const again = await picklist(), c = await compare(''); return [before, stays, said.includes('The 1st and 2nd marks are the start of our order'), rowsOf(again.html), CS.pickOrder(EV).map(x => [x.team.slice(3), x.group]), c.html.includes('Top 3 of our order')];""", f)
    rating = [str(n) for n in range(1, 10)]
    assert out[0] == [rating, True] and out[1] == rating and out[2] is True              # marking down the list doesn't move the rows away
    assert out[3] == ["5", "7", "2", "3", "4", "6", "8", "9"]                            # opened again: our order (without us)
    assert [t for t, _ in out[4]] == out[3] and [g for _, g in out[4]] == ["1st", "2nd"] + ["rest"] * 6 and out[5] is True          # and so on every other page


def test_once_selection_runs_captains_and_picks_are_not_offered():
    den = lambda v: {"v": v, "n": 8, "tested": 5}
    f = event({n: {"rank": n, "blend": 100 - n, "denied": den(n)} for n in range(1, 13)})                # 12 teams: 4 alliances
    played = lambda n: {"n": 5, "tested": 5, "denied": 8 * n, "matches": ["Q1"], "methods": {"pin": 3}, "ratio": .7, "secs": 9, "targets": {}}
    f[f"{EV}/defense.json"] = {"episodes": [], "defenders": {f"frc{n}": played(n) for n in range(1, 13)}, "targets": {}, "matches": []}
    out = picks(r"""const el = await picklist(), D = async () => { const r = node(); await CS.defensePane(EV, '', r); return [...r.querySelector('#dxAnswer').html.matchAll(/class="dxd" data-k="frc(\w+)"/g)].map(m => +m[1]); };
      const all = [rowsOf(el.html).length, (await D()).length]; for (const k of ['frc12', 'frc11', 'frc10']) CS.setPick(EV, k, 'taken', true); await new Promise(r => setTimeout(r, 20));
      el.tap('sort', 'def'); const list = rowsOf(el.html).map(Number), gone = text(el.html.split('Gone (')[1] || ''); el.tap('view', 'draft'); el.tap('lens', 'def'); const left = [...el.html.split('dr-left')[1].matchAll(/href="#[^"]*frc(\w+)"/g)].map(m => +m[1]);
      const S = await CS.teams.data(EV).then(d => CS.teams.sheet(d, d.rows)); return [all, list, await D(), left, gone, S.filter(r => r[S[0].indexOf('In an alliance')] === 'yes').map(r => r[0])];""", f)
    assert out[0] == [12, 12]                                                             # before the first pick nobody is gone
    free = [9, 8, 7, 6, 5]
    assert out[1] == free and out[2] == free and out[3] == free                           # 1 to 4 are captains; 1 is us
    assert "captain of alliance 4" in out[4] and "picked by alliance 1" in out[4] and sorted(out[5]) == [1, 2, 3, 4, 10, 11, 12]


def test_before_the_schedule_the_picklist_goes_by_number_without_places():
    f = event({n: {} for n in (30, 2, 1, 111)}); f[f"{EV}/scout.json"]["teams"] = []; f[f"{EV}/dashboard.json"] = {"team": "frc1", "ratings": []}
    places = "[...%s.matchAll(/<td class=\"c-n\">(?:<button.*?<\\/button>)?(\\w*)/g)].map(m => m[1])"
    out = picks(f"""const el = await picklist(), a = el.html; el.tap('tier', 'frc111', 1); el.tap('sort', 'manual'); return [rowsOf(a), {places % 'a'}, text(a).includes('No ratings yet: they show up with the match schedule.'), rowsOf(el.html), {places % 'el.html'}, text(el.html).includes('by our rating')];""", f)
    assert out[:3] == [["1", "2", "30", "111"], ["us", "", "", ""], True]
    assert out[3:] == [["111", "2", "30"], ["1", "", ""], False]                              # a team somebody placed has a place


def test_text_from_a_file_never_becomes_markup_in_a_label():
    out = run("""return perMatchBars({ ok: [{ match: 'x_qm1', short: '"><img src=x onerror=alert(1)>', analytics: {} }], missed: () => '' }, () => 3, '0', 'FUEL', false);""")
    assert "<img" not in out and re.match(r'<div class="pm" role="img" aria-label="[^"<>]*"><span>', out)


def test_a_refresh_never_closes_an_open_sheet():
    # a redraw of the page closes what is being typed in a dialog (a do-not-pick reason, a note): every timer has to look first
    for f in WEB.glob("*.js"):
        for line in f.read_text().splitlines():
            if "setInterval(" in line and re.search(r"\broute\((false)?\)", line):
                assert "dialog[open]" in line, f"{f.name}: {line.strip()[:120]}"


def test_how_much_a_robot_keeps_is_said_only_from_three_defended_moments():
    def says(n, tested, ci=(.2, .6)):
        sp = {"defense": {"received": {"n": n, "tested": tested, "ratio": .4 if tested else None, "ci": ci}}}
        return run(f"""let d; document.createElement = () => ({{ dataset: {{}} }}); teamBlocks({{ append: x => {{ d = x; }} }}, {{ SP: {json.dumps(sp)}, D: {{ team: 'frc1' }}, tk: 'frc2', R: {{ number: 2 }}, cov: {{ n: 5 }}, ev: '{EV}' }}, ['defend']);
            return d.innerHTML.replace(/<[^>]*>/g, '');""", web=("quant.js",))
    assert says(4, 3).strip().startswith("Nothing on video yet") and "While defended it kept 40% of its usual scoring (3 times" in says(4, 3) and "Can't tell" not in says(4, 3)
    wide = says(4, 3, (.1, 2.4))                                                          # a range from a tenth to over double says nothing yet
    assert "Can't tell yet whether defense slows it. While defended it kept 40% of its usual scoring (3 times, could be 10% to 240%)" in wide
    for n, t, more in ((5, 2, ", twice with points at stake"), (4, 1, ", once with points at stake"), (2, 2, ""), (3, 0, "")):
        s = says(n, t)
        assert "%" not in s and f"Seen defended {n} times{more}: too little to say how much it helps." in s
