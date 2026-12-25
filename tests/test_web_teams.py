"""web/teams2.js + web/quant.js: the Teams list and the team page. A number nobody knows stays unknown (never "no" or 0), each
question's order puts teams without a number last, and the spreadsheet says the same as the page. Runs the files in node with
the app's helpers stubbed."""
import json, shutil, subprocess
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
globalThis.localStorage = { getItem: () => null, setItem() {} }; globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
const T = new Proxy({}, { get: (_, k) => ({ name: String(k), label: String(k), title: String(k), how: String(k) }) });
globalThis.CS = { route() {}, globalRoute() {}, help: () => '', icon: () => '', terms: T, term: k => k, picksNow: () => null, notesNow: () => null, matchTrust: r => { const s = r.fuel_seen_share; return { none: s != null && s < .1, few: s != null && s >= .1 && s < .5 }; } };
globalThis.cleanup = []; globalThis.esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';'); globalThis.num = k => k.replace('frc', '');
globalThis.pct = v => Math.round(v * 100) + '%'; globalThis.tipA = () => ''; globalThis.covPill = () => ''; globalThis.dataBanner = () => ''; globalThis.sideOf = (m, t) => m.red.includes(t) ? 'red' : m.blue.includes(t) ? 'blue' : null;
globalThis.shortKey = k => String(k).split('_').pop().replace('qm', 'Q').toUpperCase(); globalThis.many = (n, a, b) => `${n} ${n === 1 ? a : b || a + 's'}`;
globalThis.api = async p => { if (!(p in IN.files)) throw new Error(p + ': 404'); return JSON.parse(JSON.stringify(IN.files[p])); };
globalThis.scoutData = async ev => { const s = await api(ev + '/scout.json').catch(() => null); if (s) s.by = Object.fromEntries(s.teams.map(t => [t.team, t])); return s; };
for (const f of ['quant.js', 'teams2.js']) vm.runInThisContext(fs.readFileSync(process.argv[1] + '/' + f, 'utf8'), { filename: f });
(async () => { let out; try { out = await vm.runInThisContext('(async () => { ' + IN.js + ' })')(); } catch (e) { out = { error: String(e.stack) }; }
  process.stdout.write(JSON.stringify(out)); process.exit(0); })();
"""


def run(js, files=None):
    r = subprocess.run([NODE, "-e", STUB, str(WEB)], input=json.dumps({"js": js, "files": files or {}}), capture_output=True, text=True, timeout=60)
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
    out = run("""const C = { tk: 'frc1', R: { number: 1 }, list: IN_MS, all: [1, 2, 3, 4, 5].map(i => ({ match: 'E_qm' + i, analytics: AN[i] })), keys: new Set(['E_qm1', 'E_qm2', 'E_qm3', 'E_qm4']),
        missed: k => ({ E_qm2: 'half', E_qm3: 'all' })[k] || '', sc: SC };
      const rows = teamMatchCsv(C), old = teamMatchCsv({ ...C, sc: { video: { dead: { v: 0, n: 5 } } } }); return [rows, old.map(r => r[rows[0].indexOf('Stopped s')])];"""
              .replace("IN_MS", json.dumps(ms).replace(EV, "E")).replace("AN[i]", f"({json.dumps({4: an(reliability={'low_coverage': True})})})[i] || {json.dumps(an())}")
              .replace("SC }", json.dumps({"video": {"stops_of": 4, "stops": [stop("Q1", 40)]}}) + " }"))
    (head, *rows), old = out
    r = [dict(zip(head, x)) for x in rows]
    assert [x["On video"] for x in r] == ["yes", "yes", "yes", "yes", "robot not certain", "no"]
    assert [x["FUEL made"] for x in r] == [30, 30, None, 30, None, None]                    # Q3: the video caught almost nothing
    assert [x["FUEL is a minimum"] for x in r] == ["", "yes", "not seen", "", "", ""]
    assert [x["Stopped s"] for x in r] == [40, 0, 0, None, None, None]                      # Q4: out of view, so a stop could be missed
    assert old[1:] == [None] * 6                                                             # data from before stops were listed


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
    out = run("""return ["Returns to its zone mostly via the trench on the driver's right (26/72 own-side crossings) - a place to meet it.", "Starts most volleys from a stop (17% moving, n=57)."].map(adviceText);""")
    assert out == ["Returns to its zone mostly through the trench on the driver's right (26 of 72 times): a place to meet it.", "Starts most volleys from a stop (17% of 57 were on the move)."]
    assert run("return " + json.dumps(out) + ".map(adviceText);") == out
