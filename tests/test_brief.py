"""web/brief.js: the match / team brief says the same things from old and new dashboard JSON, puts an order only where the
data gives one, and in replay never reads (or shows) what came later. web/dash.js: the Dashboard's first card fits the moment.
web/matchfield.js: points per period come from the one prediction. Runs the files in node with the app's helpers stubbed."""
import copy, json, re, shutil, subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "web"
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(not NODE, reason="needs node")

EV, T0 = "2026xx", 1_792_944_000
RED, BLUE = ["frc1", "frc2", "frc3"], ["frc4", "frc5", "frc6"]
STUB = r"""
const fs = require('fs'), vm = require('vm'), IN = JSON.parse(fs.readFileSync(0, 'utf8')), asked = [];
globalThis.window = globalThis; globalThis.document = { addEventListener() {}, getElementById: () => ({}), createElement: () => ({ setAttribute() {}, querySelectorAll: () => [], style: {} }) };
globalThis.CS = { route() {}, help: () => '', icon: () => '', isStream: r => !!(r && r.stream), notesAll: async () => IN.notes, picks: async () => ({ stars: new Set(IN.stars || []), dnp: new Set(IN.dnp || []), reasons: { frc4: 'SECRET' }, order: [] }) };
globalThis.cleanup = []; globalThis.esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';'); globalThis.num = k => k.replace('frc', '');
globalThis.pct = v => Math.round(v * 100) + '%'; globalThis.fx = v => v == null ? '–' : (+v).toFixed(1); globalThis.fmtDay = t => 'day ' + t; globalThis.tipA = () => ''; globalThis.covPill = c => c ? c.n + '/' + c.of : '';
globalThis.shortKey = k => String(k).split('_').pop().replace('qm', 'Q').toUpperCase();
globalThis.api = async p => { asked.push(p); if (!(p in IN.files)) throw new Error(p + ': 404'); return JSON.parse(JSON.stringify(IN.files[p])); };
const real = Date.now, off = IN.now * 1000 - real(); Date.now = () => real() + off;       // the test's own moment
globalThis.scoutData = ev => api(ev + '/scout.json').catch(() => null); globalThis.getTeam = (ev, t) => api(`${ev}/t/${t}.json`);
for (const f of process.argv.slice(1)) vm.runInThisContext(fs.readFileSync(f, 'utf8'));
(async () => { let out; try { out = await vm.runInThisContext('(async IN => { ' + IN.js + ' })')(IN); } catch (e) { out = { error: String(e.stack) }; }
  process.stdout.write(JSON.stringify({ out, asked })); process.exit(0); })();
"""


def run(js, files, web=("quant.js", "brief.js"), **kw):
    r = subprocess.run([NODE, "-e", STUB, *(str(WEB / f) for f in web)], input=json.dumps({"js": js, "files": files, "now": kw.pop("now", T0), "notes": kw.pop("notes", None) or {"list": [], "byTeam": {}, "byMatch": {}}, **kw}),
                       capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    x = json.loads(r.stdout)
    assert not (isinstance(x["out"], dict) and x["out"].get("error")), x["out"]
    return x


def plan(**q):
    """our Q9 (we are 1, red, station 1) as the dashboard JSON had it before the watch / periods / strength fields"""
    return {"key": f"{EV}_qm9", "short": "Q9", "label": "Qual 9", "time": T0 + 1200, "alliance": "red", "partners": RED[1:], "opponents": BLUE, "teams": {"red": RED, "blue": BLUE},
            "prediction": {"win_prob": .31, "score": {"red": {"mean": 134, "lo": 64, "hi": 220}, "blue": {"mean": 223, "lo": 150, "hi": 300}}},
            "plan": {"defend": [{"target": "frc4", "expected_gain_fuel": 12, "where": {"zone_ours": "their end, our left bump", "share": .5}}], "endgame": [], "key_factors": [
                {"kind": "top_scorer", "team": "frc4", "alliance": "blue", "text": "Blue's 4 carries ~120 of blue's 210 expected FUEL (57%), mostly in shift 2 and shift 4; fires from ..."}]},
            "queue": {"mode": "win", "lever": None, "win_prob_epa": .42, "auto": {"p_win_auto": .2, "our_expected": 22, "their_expected": 51, "if_won": {"our_active": ["shift2", "shift4"], "win_prob": .5}, "if_lost": {"our_active": ["shift1", "shift3"], "win_prob": .26}},
                      "defend": {"target": "frc4", "defender": "frc3", "when": ["shift2", "shift4"], "denied_fuel": 12, "basis": "assumption", "coverage": "n=5/8", "where": {"zone_ours": "their end, our left bump", "share": .5, "field": [.3, .9]}},
                      "defenders": {"text": "Expect defense from 6.", "likely": [{"team": "frc6"}], "teams": [{"team": "frc6", "n_video": 5, "n_defended": 4, "label": "defended in 4 of 5"}]},
                      "rp": {"shown": ["energized"], "us": {"energized": .8}, "them": {"energized": .97}}, "fouls": {"teams": [], "flag": []}, **q},
            "as_of": {"ts": T0, "quals_played": 8}}


def dash(p=None, asof=None, played=None):
    rate = lambda i, t: {"team": t, "nickname": f"Team {t}", "rank": i + 1, "record": "1-0-0", "blend": {"total": 100 - 10 * i, "sd": 9, "auto": 20, "teleop": 80 - 10 * i}, "coverage": {"n": 5, "of": 8, "tier": "fact"}}
    row = {"key": f"{EV}_qm9", "short": "Q9", "label": "Qual 9", "comp_level": "qm", "time": T0 + 1200, "played": bool(played), "alliance": "red", "partners": RED[1:], "opponents": BLUE, "result": played}
    return {"team": "frc1", "event": {"name": "Test", "asof": asof, "now": asof or T0, "quals_played": 8}, "plans": [p] if p else [], "schedule": [row], "ratings": [rate(i, t) for i, t in enumerate(RED + BLUE)]}


SCHED = {"team": "frc1", "matches": [
    {"key": f"{EV}_qm9", "short": "Q9", "comp_level": "qm", "time": T0 + 1200, "played": True, "red": RED, "blue": BLUE, "result": {"red": 999, "blue": 1, "winner": "red"}},
    {"key": f"{EV}_qm10", "short": "Q10", "comp_level": "qm", "time": T0 + 1800, "played": True, "red": BLUE, "blue": RED[1:] + ["frc7"], "result": {"red": 888, "blue": 1, "winner": "red"}},
    {"key": f"{EV}_sf1m1", "short": "SF1", "comp_level": "sf", "time": T0 + 9000, "played": True, "red": BLUE, "blue": ["frc7", "frc8", "frc9"], "result": {"red": 777, "blue": 1, "winner": "red"}}]}
TEXT = "const b = await CS.matchBrief('%s', '%s_qm9', { asof: IN.asof }); return { b, text: CS.matchBriefText(b), html: CS.matchBriefEl(b, { size: 'full' }).innerHTML };" % (EV, EV)


def test_message_says_the_plan_in_order_and_keeps_the_honesty_words():
    x = run(TEXT, {f"{EV}/dashboard.json": dash(plan())})["out"]
    t = x["text"]
    assert len(t) < 1000 and t.startswith("Q9, ") and "We are RED, station 1." in t.split("\n")[0]
    want = ["Win 30% (EPA says 40%). Score 134 (64 to 220) vs 223 (150 to 300)", "WATCH: 4: about 120 of their 210 FUEL (57%), mostly shifts 2+4, from their end, our left bump.",
            "AUTO: We likely lose it: 20% to win, 22 FUEL to 51. Our hub is then on in shifts 1+3 (2+4 if we win auto).", "DEFEND: 3 defends 4 in shifts 2+4", "[assumption]", "THEIR DEFENSE: Expect it from 6.", "RP: ENERGIZED: us 80%, them >95%."]
    assert [t.index(w) for w in want] == sorted(t.index(w) for w in want)
    assert [r["side"] for r in x["b"]["robots"]] == ["them"] * 3 + ["us"] * 3 and "simulation" in x["html"]


@pytest.mark.parametrize("q,start", [({"strength": "option"}, "Consider 3 on 4"), ({"strength": "skip"}, "No defender: keep all three robots scoring"), ({"goal_note": "x"}, "No defender"), ({"denied_fuel": 4}, "No defender"), ({"denied_fuel": 6}, "Consider"), ({"strength": "order", "denied_fuel": 6}, "3 defends 4")])
def test_defend_is_an_order_only_when_it_is_worth_one(q, start):
    p = plan()
    p["queue"]["defend"].update(q)
    b = run(TEXT, {f"{EV}/dashboard.json": dash(p)})["out"]["b"]
    assert next(x for x in b["lines"] if x["k"] == "defend")["text"].startswith(start)


def test_new_plan_fields_win_over_the_old_sentence():
    p = plan()
    p.update(start_est=p["time"] + 900, watch=[{"team": "frc5", "fuel": 90, "share": .6, "periods": ["s1", "endgame"], "where": "midfield"}],
             robots={"frc2": {"start": {"text": "left side", "n": 3, "of": 4, "at": "station 2"}}})
    stops = {"frc5": [{"m": "Q2", "s": 19, "shots": 0}, {"m": "Q6", "s": 15, "shots": 32}], "frc6": [{"m": "Q6", "s": 15, "shots": 32}]}
    x = run(TEXT, {f"{EV}/dashboard.json": dash(p), f"{EV}/scout.json": {"teams": [{"team": t, "video": {"stops_of": 5, "stops": s}} for t, s in stops.items()]}})["out"]
    assert "running 15 min late" in x["text"] and "WATCH: 5: about 90 of their 150 FUEL (60%), mostly shift 1 and endgame, from midfield." in x["text"] and "STARTS: 2 left half (3 of 4 from this station)" in x["text"]
    tags = {r["number"]: [t["t"] for t in r["tags"]] for r in x["b"]["robots"]}
    assert "Stopped in 2 of 5" in tags["5"] and not any("Stopped" in t for t in tags["6"])          # parked to shoot is no warning


def starts(left, centre, right, station=None):
    return {"text": "x", "n": max(left, centre, right), "of": left + centre + right, "left": left, "centre": centre, "right": right, "station": station}


@pytest.mark.parametrize("one,two,says", [
    (starts(0, 8, 0), starts(1, 5, 1), "1 and 2 both mostly start in the middle"), (starts(2, 2, 0), starts(4, 0, 0), None),            # half of them is no habit
    (starts(0, 0, 3), starts(3, 0, 0), None), ({"text": "left side", "n": 2, "of": 2, "at": "any station"}, {"text": "left side", "n": 3, "of": 3}, None)])       # an older file only knows the half of the field
def test_agree_on_spots_only_when_both_really_start_there(one, two, says):
    p = plan(); p["robots"] = {"frc1": {"start": one}, "frc2": {"start": two}}
    x = run(TEXT, {f"{EV}/dashboard.json": dash(p)})["out"]
    assert (says in x["text"] and says in x["html"]) if says else "agree on spots" not in x["text"] + x["html"]
    assert "side" not in next(l for l in x["text"].split("\n") if l.startswith("STARTS: "))


@pytest.mark.parametrize("need,tag,why", [
    (("assumed", "assumed"), "[assumes 100 and 360 FUEL]", ["We assume that ENERGIZED takes 100 and SUPERCHARGED takes 360 FUEL: no result here has settled it yet."]),
    (("results", "assumed"), "[assumes SUPERCHARGED takes 360 FUEL]", ["ENERGIZED takes 100 FUEL, by this event's results.", "We assume that SUPERCHARGED takes 360 FUEL: no result here has settled it yet."]),
    (("results", "results"), "", ["ENERGIZED takes 100 and SUPERCHARGED takes 360 FUEL, by this event's results."])])
def test_bonus_odds_say_what_they_assume(need, tag, why):
    rp = {"shown": ["energized", "supercharged"], "us": {"energized": .7, "supercharged": .1}, "them": {"energized": .9, "supercharged": .1}, "need": {b: {"need": n, "need_basis": k} for b, n, k in zip(("energized", "supercharged"), (100, 360), need)}}
    x = run(TEXT, {f"{EV}/dashboard.json": dash(plan(rp=rp))})["out"]
    line, said = next(l for l in x["b"]["lines"] if l["k"] == "rp"), next(l for l in x["text"].split("\n") if l.startswith("RP: "))
    assert said.endswith("them 10%." + (" " + tag if tag else "")) and line["why"][:len(why)] == why
    assert (tag.strip("[]") in x["html"]) if tag else line["basis"]["t"] == "simulation"
    # TRAVERSAL is counted in tower points
    rp.update(shown=["traversal"], need={"traversal": {"need": 50, "need_basis": "assumed"}})
    assert "[assumes 50 tower points]" in run(TEXT, {f"{EV}/dashboard.json": dash(plan(rp=rp))})["out"]["text"]


@pytest.mark.parametrize("effect,measured", [(None, False), ({"retained": .85, "n": 82}, True), ({"retained": .75, "measured": False}, False), ({"retained": .85, "measured": True}, True)])
def test_a_rule_of_thumb_is_never_said_as_a_measurement(effect, measured):
    p = plan(); p["plan"]["defend"][0]["rate_retained"] = .75; p["queue"]["defenders"]["effect"] = effect
    why = " ".join(next(l for l in run(TEXT, {f"{EV}/dashboard.json": dash(p)})["out"]["b"]["lines"] if l["k"] == "defend")["why"])
    assert ("defense has not been shown to slow scorers at this event (a defended robot kept about 75% of its shot rate)" in why) == measured
    assert ("rule of thumb (a defended robot keeps about 75% of its shot rate)" in why) == (not measured)


@pytest.mark.parametrize("after,cd,note", [(-600, "in 10 min", "running 15 min late"), (120, "about now", ""), (720, "", "was due then, no result yet")])
def test_a_start_time_that_has_passed_is_no_delay(after, cd, note):
    p = plan(); p["start_est"] = p["time"] + 900
    js = """const cd = { dataset: { t: IN.t } }, late = {}, mk = document.createElement; document.createElement = () => ({ ...mk(), querySelectorAll: s => s === '.br-cd' ? [cd] : s === '.br-late' ? [late] : [] });
      globalThis.setInterval = () => 0; const b = await CS.matchBrief('%s', '%s_qm9'); CS.matchBriefEl(b, { size: 'card' }); return { cd: cd.textContent, late, text: CS.matchBriefText(b).split('\\n')[0] };""" % (EV, EV)
    x = run(js, {f"{EV}/dashboard.json": dash(p)}, now=p["start_est"] + after, t=p["start_est"])["out"]
    assert x["cd"] == cd and x["late"]["textContent"].startswith(note) and x["late"]["hidden"] == (not note)
    assert (f"({note})" in x["text"]) if note else "(" not in x["text"]


def test_a_teams_next_match_has_the_time_the_other_pages_have():
    due = {**SCHED["matches"][0], "played": False, "result": None}
    theirs = {**SCHED["matches"][1], "played": False, "result": None}
    p = plan(); p["start_est"] = p["time"] + 420
    files = {f"{EV}/dashboard.json": dash(p), f"{EV}/schedule.json": {**SCHED, "matches": [due, theirs]}, f"{EV}/event.json": {"matches": [{"key": due["key"], "pred": due["time"] + 60}, {"key": theirs["key"], "pred": theirs["time"] + 300}]}}
    js = "const at = t => CS.say.clock(t, %d); return { us: (await CS.teamBrief('%s', 'frc1')).next.when, them: (await CS.teamBrief('%s', 'frc7')).next.when, want: [at(%d), at(%d)] };" % (T0, EV, EV, due["time"] + 420, theirs["time"] + 300)
    x = run(js, {**files, f"{EV}/t/frc7.json": {"key": "frc7"}})["out"]
    assert [x["us"], x["them"]] == x["want"]
    files[f"{EV}/event.json"]["matches"][1]["pred"] = theirs["time"] + 5 * 3600                    # an old estimate is none
    assert run(js.replace("%d" % (theirs["time"] + 300), str(theirs["time"])), {**files, f"{EV}/t/frc7.json": {"key": "frc7"}})["out"]["them"] == run("return CS.say.clock(%d, %d);" % (theirs["time"], T0), {})["out"]
    # between two playoff matches ours is known to come, only not against whom
    d = {**dash(), "next_playoff": {"set": 9, "label": "Playoff 9", "time": None}}
    b = run("const b = await CS.teamBrief('%s', 'frc1'); return [CS.teamBriefText(b), CS.teamBriefEl(b, {}).innerHTML, CS.teamBriefText(await CS.teamBrief('%s', 'frc2'))];" % (EV, EV), {f"{EV}/dashboard.json": d, f"{EV}/schedule.json": SCHED})["out"]
    assert "Next: Playoff 9, opponent not set yet" in b[0] and "Playoff 9, opponent not set yet" in b[1] and "Next:" not in b[2]


def test_the_first_screen_has_the_six_teams_and_the_text_every_partners_start():
    p = plan()
    p["queue"]["defend"]["when_alt"] = ["shift1", "shift3"]
    p["robots"] = {"frc1": {"start": starts(3, 1, 0)}, "frc2": {"start": starts(1, 0, 0)}, "frc3": {"start": starts(2, 2, 2, {"left": 0, "centre": 0, "right": 2, "of": 2, "no": 3})}}
    x = run(TEXT.replace("return {", "const el = CS.matchBriefEl(b, { size: 'card' }).innerHTML; return { el,"), {f"{EV}/dashboard.json": dash(p)})["out"]
    s = re.search(r'class="br-six.*?</div></div>', x["el"], re.S).group(0)
    assert re.findall(r'href="#/2026xx/t/frc(\d+)"', s) == ["2", "3", "4", "5", "6"] and "With" in s and "Against" in s and x["el"].index("br-six") < x["el"].index("we win")
    line = next(l for l in x["text"].split("\n") if l.startswith("STARTS: "))
    assert line == "STARTS: 1 left 3, centre 1 of 4; 2 left 1 of 1; 3 left 2, centre 2, right 2 of 6. 1 and 2 both mostly start left: agree on spots."
    assert any("3 left 2, centre 2, right 2 of 6 (from station 3: right 2 of 2)." in w for w in next(l for l in x["b"]["lines"] if l["k"] == "auto")["why"])
    assert "3 defends 4 in shifts 2+4 (1+3 if we win auto)" in x["text"]                                   # the order still fits if auto goes the other way


def test_the_likely_defenders_first_label_is_that_it_defends():
    stops = {"frc6": [{"m": "Q2", "s": 28, "shots": 0}, {"m": "Q3", "s": 20, "shots": 0}]}
    sc = {"teams": [{"team": t, "video": {"stops_of": 5, "stops": s, "def_matches": 4, "def_of": 5}} for t, s in stops.items()]}
    b = run(TEXT, {f"{EV}/dashboard.json": dash(plan()), f"{EV}/scout.json": sc})["out"]["b"]
    tags = [t["t"] for r in b["robots"] if r["number"] == "6" for t in r["tags"]]
    assert tags[0].startswith("Defends in ") and any(t.startswith("Stopped in 2 of 5") for t in tags)


def test_replay_reads_only_its_snapshot_and_hides_what_came_later():
    note = lambda t, at: {"team": "frc4", "text": t, "author": {"display_name": "Sam"}, "created_at": at}
    notes = {"list": [], "byMatch": {}, "byTeam": {"frc4": [note("LATER", T0 + 60), note("before <b>", T0 - 60)]}}
    files = {f"{EV}/dash/{T0}.json": dash(plan(), asof=T0), f"{EV}/dashboard.json": dash(played={"red": 999, "blue": 1, "won": True}), f"{EV}/schedule.json": SCHED, f"{EV}/mp/{EV}_qm9.json": {"as_of": T0 + 1200}}
    x = run(TEXT, files, asof=str(T0), notes=notes, dnp=["frc4"])
    o = x["out"]
    assert sorted(x["asked"]) == [f"{EV}/dash/{T0}.json", f"{EV}/scout/{T0}.json"]
    assert o["b"]["phase"] == "before" and not any(w in o["html"] + o["text"] for w in ("999", "LATER", "SECRET")) and "NOTE 4: before <b>" in o["text"]
    assert "before &#60;b&#62;" in o["html"] and "<b>”" not in o["html"]                              # what a scout typed is never markup
    both = run("const r = []; for (const k of ['qm10', 'sf1m1']) r.push(CS.matchBriefText(await CS.matchBrief('%s', '%s_' + k, { asof: IN.asof }))); r.push(CS.teamBriefText(await CS.teamBrief('%s', 'frc4', { asof: IN.asof }))); return r;" % (EV, EV, EV), files, asof=T0)
    assert not any(n in t for t in both["out"] for n in ("888", "777", "999")) and "wasn't on the schedule yet" in both["out"][1] and "Next: Q9" in both["out"][2]
    assert not any("/t/" in p or "/spec/" in p or p.endswith("dashboard.json") for p in both["asked"])


def test_after_the_match_it_compares_with_the_plan_from_before():
    p = plan(mode="goal", lever={"bonus": "energized", "p": .6, "expected": 126, "needed": 100, "lo": 57, "hi": 210})
    files = {f"{EV}/dashboard.json": dash(played={"red": 240, "blue": 120, "won": True, "tie": False, "rp": 3, "bonus": {"energized": False}}), f"{EV}/dash/index.json": [{"ts": T0 - 1800}, {"ts": T0}, {"ts": T0 + 3600}], f"{EV}/dash/{T0}.json": dash(p, asof=T0)}
    x = run(TEXT, files)["out"]
    assert x["b"]["phase"] == "after" and "Won 240 to 120." in x["text"] and x["b"]["lessons"][0] == "Our win chance was 30%, and we won."
    assert "They scored 120; the plan said 223 (150 to 300), below the range." in x["b"]["lessons"] and "We went for the ENERGIZED RP and missed it (the plan said 60%)." in x["b"]["lessons"] and "WATCH" not in x["text"]
    d = copy.deepcopy(files)
    d[f"{EV}/dashboard.json"]["last_match"] = {"key": f"{EV}_qm9", "lines": ["The server's own words."]}
    assert run(TEXT, d)["out"]["b"]["lessons"] == ["The server's own words.", "We went for the ENERGIZED RP and missed it (the plan said 60%)."]
    d[f"{EV}/dashboard.json"]["last_match"]["lines"] = ["We went for the ENERGIZED RP and missed it: 3 RP from this match."]
    assert len(run(TEXT, d)["out"]["b"]["lessons"]) == 1                                                  # said once


def test_message_keeps_our_marks_and_notes_on_partners_to_ourselves():
    n = {"team": "frc2", "text": "arm is weak", "author": {"display_name": "Sam"}, "created_at": T0 - 5}
    x = run(TEXT, {f"{EV}/dashboard.json": dash(plan())}, notes={"list": [n], "byMatch": {}, "byTeam": {"frc2": [n]}}, dnp=["frc2"])["out"]
    assert "arm is weak" in x["html"] and "Do not pick" in x["html"] and "arm is weak" not in x["text"] and "not pick" not in x["text"].lower()


def test_team_brief_ranks_only_on_enough_video():
    m = lambda v, n=6: {"v": v, "raw": v, "n": n, "tier": "fact" if n >= 3 else "grey"}
    teams = [{"team": f"frc{i}", "nickname": "", "coverage": {"n": 6, "of": 8, "tier": "fact"}, "rating": {"blend": 90 - i, "sd": 8, "auto": 30 - i, "teleop": 60 - i}, "video": {"fire": m(10 - i, 2 if i == 1 else 6), "acc": m(.1 * i), "stops": [{"m": "Q2", "s": 19, "shots": 0}, {"m": "Q5", "s": 140, "shots": 70}] if i == 1 else [], "stops_of": 6, "def_matches": 0}, "climb": {"rate": 0, "n": 8}} for i in range(1, 10)]
    files = {f"{EV}/dashboard.json": dash(), f"{EV}/scout.json": {"teams": teams, "event_stats": {"climb_matters": False}}, f"{EV}/schedule.json": SCHED}
    t = run("return CS.teamBriefText(await CS.teamBrief('%s', 'frc1'));" % EV, files)["out"]
    assert "Strong: Auto (1st of 9) and teleop (1st of 9)" in t and "Weak: Accuracy (9th of 9)" in t and "ire rate" not in t
    assert "Stops: Stopped in 2 of 6 tracked matches: Q2 19 s, Q5 140 s while shooting" in t and "Climb" not in t and "Never seen defending in 6 tracked matches" in t


# ------------------------------------------------------------------------------------------------ the Dashboard (dash.js)
PAGE = r"""
Object.assign(globalThis, { crumbs() {}, $updated: {}, location: { hash: IN.hash || '' }, addEventListener() {}, setInterval: () => 0, $app: { innerHTML: '', querySelector: () => ({}) }, fmtDay: t => 'day ' + t });
Object.assign(document, { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], removeEventListener() {}, createElement: () => ({}), head: { appendChild() {} } });
Object.assign(CS, { here: () => () => true, term: () => 'Our rating', terms: { rating: {}, epa: {}, coverage: {} }, liveTag: () => '<i>LIVE</i>', picksNow: () => null, matchBriefEl: () => null });
await dashPage('%s', IN.ts || null); const h = $app.innerHTML, text = t => t.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
return { h2: text(/<h2 id="q-h">(.*?)<\/h2>/.exec(h)[1]), card: text(/id="plans"[^>]*>([^]*?)<\/section>/.exec(h)[1]), last: text((/id="lm-h">(.*?)<\/h2>/.exec(h) || ['', ''])[1]), strip: text((/<nav[^]*?<\/nav>/.exec(h) || [''])[0]), html: h };
""" % EV
FILES3 = ("dash.js", "matchfield.js", "brief.js")


def board(d, **kw):
    ts = d["event"]["asof"]
    return run(PAGE, {f"{EV}/dash/{ts}.json" if ts else f"{EV}/dashboard.json": d, f"{EV}/event.json": {"updated": 1, "matches": kw.pop("matches", [])}}, web=FILES3, ts=ts, **kw)["out"]


LOST = {"red": 90, "blue": 120, "won": False, "tie": False, "rp": 0, "rp_them": 3}


@pytest.mark.parametrize("phase,extra,h2,has", [
    ("quals", {"plans": True}, "Next match", "Q9"),
    ("quals", {}, "Get the picklist ready", "Our quals are played: 1st of 6"),
    ("selection", {}, "Alliance selection is next", "so we pick: have the list open"),
    ("playoffs", {"next_playoff": {"set": 5, "label": "Playoff 5", "time": T0 + 900, "feeders": ["loser of playoff 2"], "candidates": [{"alliance": 4, "teams": ["frc4"]}, {"alliance": 5, "teams": ["frc5"]}]}}, "Playoff 5 is next", "We play the loser of playoff 2: alliance 4 or alliance 5"),
    ("playoffs", {}, "Our next playoff match isn't set yet", "The Blue Alliance"),
    ("out", {}, "We are out of the playoffs", "Our best score: 90 in Q9"),
    ("done", {}, "The event is over", "finished the quals 1st of 6"),
    ("done", {"last_match": {"key": f"{EV}_f1m2", "short": "F2", "time": T0 + 9000, "won": True, "tie": False, "ours": 300, "theirs": 200, "lines": ["We scored <300>."]}}, "We won the event", "Event brief"),
    (None, {"over": True}, "No match of ours left to play", "finished the quals"),        # dashboards from before the phase field
    (None, {"schedule": []}, "No matches yet", "once The Blue Alliance has the schedule")])
def test_first_card_fits_the_moment(phase, extra, h2, has):
    x, d = dict(extra), dash(played=LOST)
    if x.pop("plans", None):
        d = dash(plan())
    if x.pop("over", None):
        d["event"]["quals_total"] = 8
    d.update(x, **({"phase": phase} if phase else {}))
    b = board(d)
    assert b["h2"].startswith(h2) and has in b["card"]
    assert "undefined" not in b["html"] and "NaN" not in b["html"] and "<300>" not in b["html"]


def test_dashboard_swaps_to_a_livestream_result_and_counts_to_the_estimated_start():
    p, q = plan(), plan()
    q.update(key=f"{EV}_qm12", short="Q12", label="Qual 12", time=T0 + 4000, start_est=T0 + 4600)
    d = dash(p)
    d["plans"].append(q)
    d["schedule"].append({**d["schedule"][0], "key": q["key"], "short": "Q12", "label": "Qual 12", "time": q["time"]})
    before = board(d)
    after = board(d, matches=[{"key": p["key"], "stream": True, "red": {"score": 70}, "blue": {"score": 60}, "winner": "red"}])
    assert "for Q9" in before["card"] and before["last"] == "" and "for Q12" in after["card"]
    assert after["last"].startswith("Last match: Q9, won 70 to 60") and "LIVE" in after["last"] and "70–60" in after["strip"]
    clock = run("return CS.say.clock(%d, null);" % (T0 + 4600), {})["out"]
    assert clock in after["strip"]                                                                        # the strip says when it really starts
    named = board(d, hash=f"#/{EV}/dash/live/q12")
    assert named["h2"] == "Later match" and "Back to Q9" in named["card"]


def test_best_robots_left_follow_the_picklist_and_skip_who_is_gone():
    """one order everywhere: the Picklist page's (CS.pickOrder), without the teams that are taken (CS.gone)"""
    order = [{"team": "frc6", "group": "1st"}, {"team": "frc4", "group": "1st"}, {"team": "frc99", "group": "2nd"}, {"team": "frc2", "group": "2nd"}]
    js = "CS.pickOrder = () => IN.order; const r = CS.bestPicks(IN.d, null, 'e'); delete CS.pickOrder; const o = CS.bestPicks(IN.d, null, 'e'); return [r.ordered, r.list.map(x => x.team || x), o.ordered, o.list.length];"
    ordered, l, plain, n = run(js, {}, d=dash(), order=order)["out"]
    assert ordered and l[:3] == ["frc6", "frc4", "frc2"] and not plain and n                              # not here (99): left out


def test_a_finished_match_is_never_the_next_match():
    """the plan list can lag behind the schedule: a plan whose match has a result is over"""
    d = dash(plan(), played=LOST)
    d.update(phase="playoffs")
    b = board(d)
    assert b["h2"] == "Our next playoff match isn't set yet" and "Next match" not in b["card"]
    named = board(d, hash=f"#/{EV}/dash/live/q9")
    assert named["h2"] == "Just played"


def test_what_to_work_on_shows_the_teams_pages_numbers():
    """the worker says what gains most; the numbers next to it are the scouting data's, as on the Teams and team pages"""
    d = dash(played=LOST)
    d["our_team"] = {"levers": [{"name": "cycle_s", "gap_rank": 1, "ours": 9.6, "event_best": 7.7, "event_best_team": "frc6", "event_median": 10.5, "n_eff": 7.2}],
                     "trend": [{"short": "Q1", "blend_total": 50, "fuel_made": 22}, {"short": "Q9", "blend_total": 60, "fuel_made": 106}]}
    teams = [{"team": t, "video": {"cycle_s": {"v": v, "n": n}, "made_pm": {"v": 50, "n": 5, "per_match": [{"m": "Q1", "made": 23}, {"m": "Q9", "made": 113}] if t == "frc1" else []}}}
             for t, v, n in [("frc1", 8.6, 8), ("frc2", 5.2, 8), ("frc3", 10, 6), ("frc4", 12, 6), ("frc5", 11, 5), ("frc6", 2.0, 1)]]
    page = "CS.teams = { fields: [{ id: 'cycle', get: R => R.sc && R.sc.video.cycle_s }] };" + PAGE
    h = run(page, {f"{EV}/dashboard.json": d, f"{EV}/event.json": {"updated": 1, "matches": []}, f"{EV}/scout.json": {"teams": teams}}, web=FILES3)["out"]["html"]
    t = " ".join(re.sub(r"<[^>]*>", " ", h).split())
    assert "Cycle time (s) 8.6" in t and "middle 10.0" in t and re.search(r"best 5\.2 by 2\b", t) and "From 8 matches" in t          # 6 has one match only: no best
    assert "9.6" not in t and "7.7" not in t and "23 in Q1, 113 in Q9" in t


def test_periods_are_the_simulators_and_never_the_old_models():
    ps = [{"k": k, "ours": o, "theirs": t, "our_active_p": a} for k, o, t, a in [("auto", 40, 67, None), ("s1", 32, 9, .89), ("endgame", 38, 72, None)]]
    p = plan()
    p["prediction"]["periods"] = ps
    old = {"us": "red", "played": False, "alliances": {a: {"predicted": {"score": 257, "win_prob": .9, "periods": [{"period": "auto", "pts": 257}]}} for a in ("red", "blue")}, "robots": []}
    x = run("const t = h => h.replace(/<[^>]*>/g, ' ').replace(/\\s+/g, ' '); return { sim: t(CS.matchPeriods(null, { sim: IN.p })), both: t(CS.matchPeriods(IN.old, { sim: IN.p })), none: [CS.matchPeriods(null, {}), CS.matchPeriods(IN.old, {}), CS.matchPeriods(null, { sim: IN.bare })] };",
            {}, web=("matchfield.js", "brief.js"), p=p, old=old, bare=plan())["out"]
    for t in (x["sim"], x["both"]):
        assert "134" in t and "223" in t and "red hub on 89%" in t and "simulation" in t and "257" not in t
    assert not any("257" in t for t in x["none"]) and x["none"][0] == ""


def test_habits_say_how_often_and_admit_when_they_are_unclear():
    h = "return IN.l.map(CS.say.habit);"
    assert run(h, {}, l=[{"text": "passes FUEL (about 60 a minute)", "n": 6}, {"text": "defends (3 of 6 matches)", "n": 6}, {"text": "no clear job", "n": 5, "unclear": True}, {"text": "collects in midfield", "n": 1}, None])["out"] == [
        "passes FUEL (about 60 a minute, 6 matches)", "defends (3 of 6 matches)", "unclear, it varied (5 matches)", "collects in midfield (1 match)", ""]


def test_a_defender_worth_nothing_is_not_suggested():
    p = plan()
    p["queue"]["defend"].update(denied_fuel=.3)
    b = run(TEXT, {f"{EV}/dashboard.json": dash(p)})["out"]["b"]
    assert next(x for x in b["lines"] if x["k"] == "defend")["text"] == "No defender: keep all three robots scoring. No opponent is worth one."


def test_a_slow_connection_does_not_hold_the_match_up():
    """dead Wi-Fi: the plan from before a played match and its starting spots are on the server only; the result and the robots show at once"""
    files = {f"{EV}/dashboard.json": dash(played={"red": 240, "blue": 120, "won": True, "tie": False, "rp": 3}), f"{EV}/dash/index.json": [{"ts": T0}], f"{EV}/dash/{T0}.json": dash(plan(), asof=T0), f"{EV}/mp/{EV}_qm9.json": {"as_of": T0}}
    x = run("""const slow = /mp\\/|dash\\//, was = api; globalThis.api = p => slow.test(p) ? new Promise(r => setTimeout(r, 900)).then(() => was(p)) : was(p);
      const t0 = Date.now(), b = await CS.matchBrief('%s', '%s_qm9'), ms = Date.now() - t0, first = { late: !!b.late, plan: !!b.plan, lines: b.lines.length, robots: b.robots.length, ours: b.result.ours };
      await b.late; return { ms, first, late: b.late, plan: !!b.plan, lessons: b.lessons, robots: b.robots.length };""" % (EV, EV), files)["out"]
    assert x["ms"] < 800 and x["first"] == {"late": True, "plan": False, "lines": 0, "robots": 6, "ours": 240}
    assert x["late"] is None and x["plan"] and x["robots"] == 6 and any("the plan said 134" in t for t in x["lessons"])


def test_a_result_the_dashboard_does_not_have_yet_comes_from_the_event_file():
    ev = {"matches": [{"key": f"{EV}_qm9", "red": {"score": 200}, "blue": {"score": 90}, "winner": "red"}]}
    b = run(TEXT, {f"{EV}/dashboard.json": dash(), f"{EV}/event.json": ev})["out"]["b"]
    assert b["phase"] == "after" and (b["result"]["ours"], b["result"]["theirs"], b["result"]["won"], b["result"]["stream"]) == (200, 90, True, False)


def test_one_win_chance_per_match():
    """the server works a played match's chance out again; the Dashboard's list and the match page show the same one. 0.5246 in the plan is 0.525 in the list"""
    d = dash(played={"red": 90, "blue": 120, "won": False, "tie": False, "rp": 0})
    d["schedule"][0]["win_prob"] = .67
    p = plan()
    p["prediction"]["win_prob"] = .71
    b = run(TEXT, {f"{EV}/dashboard.json": d, f"{EV}/dash/index.json": [{"ts": T0}], f"{EV}/dash/{T0}.json": dash(p, asof=T0)})["out"]["b"]
    assert b["odds"]["text"] == "65%" and b["lessons"][0] == "Our win chance was 65%, and we lost." and b["plan"]
    assert run("return [.5246, .525, .049, .0496, .96, null].map(CS.say.wp5);", {})["out"] == ["55%", "55%", "<5%", "5%", ">95%", "–"]


def test_the_servers_sentences_use_the_pages_words():
    p = plan()
    p["queue"]["defenders"]["text"] = "Expect defense from 6 (4/5 verified matches)."
    p["plan"]["suggested_defender"] = {"team": "frc3", "why": "3 gives up the least feeding while our hub is inactive (~0 passes/min on video)"}
    t = json.dumps(run(TEXT, {f"{EV}/dashboard.json": dash(p)})["out"]["b"]["lines"])
    assert "(4/5 tracked matches)" in t and "while our hub is off (about 0 passes a minute on video)" in t and "verified" not in t and "inactive" not in t


def test_a_bonus_target_nobody_has_reached_yet_is_called_assumed():
    lever = {"bonus": "energized", "p": .8, "text": "x", "expected": 152, "needed": 100, "lo": 77, "hi": 233, "unit": "FUEL"}
    say = lambda **kw: run(TEXT, {f"{EV}/dashboard.json": dash(plan(mode="goal", lever={**lever, **kw}))})["out"]  # noqa: E731
    for x in (say(need_basis="assumed")["text"], say(need_basis="assumed")["html"]):
        assert "it takes 100 (assumed: no result here has settled it yet)." in x
    assert "it takes 100." in say(need_basis="results")["text"] and "it takes 100." in say()["text"]


def test_the_team_brief_carries_every_warning_in_the_data():
    flags = [{"k": "auto_not_tracked", "text": "The video credited it only 9 FUEL a match in auto."}, {"k": "video_lower", "text": "The video credited it 68 FUEL a match, EPA says 176."}, {"k": "something_new", "text": "not for people"}]
    teams = [{"team": "frc1", "nickname": "", "coverage": {"n": 6, "of": 8, "tier": "fact"}, "rating": {"blend": 90, "sd": 8, "auto": 30, "teleop": 60}, "video": {}, "flags": flags}]
    t = run("const b = await CS.teamBrief('%s', 'frc1'); return { flags: b.flags, text: CS.teamBriefText(b) };" % EV, {f"{EV}/dashboard.json": dash(), f"{EV}/scout.json": {"teams": teams, "event_stats": {}}, f"{EV}/schedule.json": SCHED})["out"]
    assert t["flags"] == [f["text"] for f in flags[:2]] and all(f in t["text"] for f in t["flags"])
