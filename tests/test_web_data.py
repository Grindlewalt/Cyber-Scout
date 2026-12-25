"""web/picks.js, event.js, pull.js and notes.js without a browser: the picklist's save / merge / conflict steps against a small fake
server, whose turn it is in alliance selection, when a compared value counts as better, the spreadsheet and install lines, the note
tags and the match a new note starts at. Needs node (skipped without it)."""
import json, shutil, subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "web"
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(not NODE, reason="needs node")

SETUP = r"""
const vm = require('vm'), fs = require('fs');
globalThis.window = globalThis; globalThis.location = { hash: '#/2026x/dash', href: 'http://192.168.1.20:7560/', origin: 'http://192.168.1.20:7560' };
const LS = {}; globalThis.localStorage = { getItem: k => k in LS ? LS[k] : null, setItem: (k, v) => { LS[k] = String(v); }, removeItem: k => { delete LS[k]; } };
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } };
const L = {}; globalThis.document = { hidden: false, addEventListener: (t, f) => (L[t] = L[t] || []).push(f), removeEventListener: () => {}, dispatchEvent: e => { (L[e.type] || []).forEach(f => f(e)); },
  querySelectorAll: () => [], querySelector: () => null, getElementById: () => null, body: { classList: { toggle() {} } } };
globalThis.addEventListener = () => {}; globalThis.setInterval = () => 0;
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'test' }, configurable: true });
globalThis.lsGet = (k, d) => { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); };
globalThis.lsSet = (k, v) => localStorage.setItem(k, JSON.stringify(v));
globalThis.num = k => (k || '').replace('frc', ''); globalThis.esc = s => String(s ?? ''); globalThis.shortKey = k => k.split('_')[1].replace('qm', 'Q');
// a server that keeps versions and refuses a save based on an old one (the marks merge is tested in server/tests/test_picklist_merge.py)
const S = { v: 0, data: null, by: null, puts: [], fail: null };
const out = () => ({ name: 'main', version: S.v, data: JSON.parse(JSON.stringify(S.data)), updated_by: S.by, updated_at: 1000 + S.v });
const save = (data, by) => { S.v++; S.data = JSON.parse(JSON.stringify(data)); S.by = by; };
globalThis.CS = { routes: {}, globalRoutes: {}, navItems: [], platform: true, user: { id: 1, display_name: 'Me' }, can: () => true, route() {}, app: async (m, p, b) => {
  if (S.fail) throw Object.assign(new Error('down'), { status: S.fail });
  if (m === 'GET') { if (/picklists$/.test(p)) return S.v ? [out()] : []; if (!S.v) throw Object.assign(new Error('none'), { status: 404 }); return out(); }
  S.puts.push(JSON.parse(JSON.stringify(b)));
  if (S.queue) return { queued: true };
  if (b.base_version !== S.v) throw Object.assign(new Error('changed'), { status: 409, data: { detail: { current: out() } } });
  save(b.data, CS.user); return out(); } };
const load = f => vm.runInThisContext(fs.readFileSync(process.env.WEB + '/' + f, 'utf8'), { filename: f });
const EV = '2026x', sleep = ms => new Promise(r => setTimeout(r, ms)), done = async () => { await sleep(560); while (plBusy(EV)) await sleep(20); };
const st = () => vm.runInThisContext(`(plSt['${EV}'] || {}).k`), eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || '') + ' got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b)); };
const other = { id: 2, display_name: 'Sam' };
"""


def js(body, *files):
    code = SETUP + "".join(f"load('{f}');\n" for f in files) + "(async () => {\n" + body + "\n})().then(() => process.exit(0), e => { console.error(e.stack); process.exit(1); });"
    r = subprocess.run([NODE, "-e", code], capture_output=True, text=True, timeout=60, env={"WEB": str(WEB), "PATH": "/usr/bin:/bin"})
    assert r.returncode == 0, r.stderr[-1500:]


def test_a_star_sets_and_survives_a_teammates_save():
    js("""
    save({ stars: ['frc1'], dnp: [], order: [] }, other);
    await CS.picks(EV);
    save({ stars: ['frc1', 'frc2'], dnp: [], order: [] }, other);           // Sam stars 2 after this page loaded
    await CS.setPick(EV, 'frc2', 'star', true); await done();                // here 2 still looked unstarred: the tap means "star it"
    eq(S.data.stars, ['frc1', 'frc2'], 'star kept'); eq(st(), 'saved');
    await CS.setPick(EV, 'frc3', 'star', true); await done(); eq(S.data.stars, ['frc1', 'frc2', 'frc3']);
    await CS.setPick(EV, 'frc2', 'star', false); await done(); eq(S.data.stars, ['frc1', 'frc3']);
    """, "picks.js")


def test_steps_go_on_top_of_a_newer_list():
    js("""
    save({ stars: [], dnp: [], order: ['frc1', 'frc2', 'frc3', 'frc4'] }, other); await CS.picks(EV);
    plEdit(EV, [{ k: 'move', t: 'frc4', to: 'frc1', after: false }, { k: 'dnp', t: 'frc9', on: true }]);
    save({ stars: ['frc2'], dnp: ['frc8'], order: ['frc2', 'frc1', 'frc3', 'frc4'] }, other);
    await done();
    eq([S.data.stars, S.data.dnp, S.data.order], [['frc2'], ['frc8', 'frc9'], ['frc2', 'frc4', 'frc1', 'frc3']]); eq(st(), 'saved'); eq(CS.picksNow(EV).version, 3);
    """, "picks.js")


def test_two_new_orders_ask_and_either_choice_keeps_the_marks():
    js("""
    const start = async () => { save({ stars: [], dnp: [], order: ['frc1', 'frc2'] }, other); await plLoad(EV);
      plEdit(EV, [{ k: 'order', v: ['frc2', 'frc1'], was: ['frc1', 'frc2'] }, { k: 'star', t: 'frc5', on: true }]);
      save({ stars: ['frc7'], dnp: [], order: ['frc3'] }, other); await done(); eq(st(), 'conflict'); eq(S.data.order, ['frc3'], 'nothing overwritten'); };
    await start(); await plChoose(EV, true); await done(); eq([S.data.order, S.data.stars, st()], [['frc2', 'frc1'], ['frc7', 'frc5'], 'saved']);
    await start(); await plChoose(EV, false); await done(); eq([S.data.order, S.data.stars, st()], [['frc3'], ['frc7', 'frc5'], 'saved']);
    // the page is closed on a conflict: it is still there after a reload
    await start(); delete plMeta[EV]; delete plData[EV]; plOps[EV] = []; await plLoad(EV); eq(st(), 'conflict'); eq(plData[EV].order, ['frc2', 'frc1']);
    """, "picks.js")


def test_an_unsent_change_is_kept_and_sent_again():
    js("""
    save({ stars: ['frc1'], dnp: [] , order: [] }, other); await CS.picks(EV);
    await CS.setPick(EV, 'frc2', 'star', true); S.fail = 500; await done(); eq(st(), 'error');
    delete plMeta[EV]; delete plData[EV]; plOps[EV] = []; S.fail = null;                 // reload; Sam saved meanwhile
    save({ stars: ['frc1', 'frc3'], dnp: [], order: [] }, other);
    const d = await plLoad(EV); eq(d.stars, ['frc1', 'frc3', 'frc2']); eq(st(), 'error'); eq(S.data.stars, ['frc1', 'frc3']);
    await plRetry(EV); await done(); eq(S.data.stars, ['frc1', 'frc3', 'frc2']); eq(st(), 'saved'); eq(Object.keys(LS).filter(k => /unsaved/.test(k)), []);
    """, "picks.js")


def test_a_list_that_does_not_load_is_never_overwritten():
    js("""
    LS['cyberscout:picks:' + EV] = JSON.stringify({ stars: ['frc9'] }); S.fail = 500;
    eq(await CS.setPick(EV, 'frc2', 'star', true), false); await done(); eq([st(), S.puts.length], ['loaderr', 0]);
    S.fail = null; save({ stars: ['frc1'], dnp: [], order: ['frc1'] }, other);
    await plPoll(EV); await done();                                                      // it can be reached again: only the star goes out
    eq([S.data.stars, S.data.order, st()], [['frc1', 'frc2'], ['frc1'], 'saved']);
    """, "picks.js")


def test_first_list_marks_and_the_outbox():
    js("""
    eq(await CS.picks(EV).then(p => p.version), null); eq(LS['cyberscout:picks:' + EV], undefined, 'no empty copy');
    await CS.setPick(EV, 'frc2', 'taken', true); CS.setPick(EV, 'frc3', 'tier', 1); await done();
    eq(S.puts[0].base_version, 0, 'never replaces a list made meanwhile'); eq([S.data.taken, S.data.tiers], [['frc2'], { frc3: 1 }]);
    S.queue = true; await CS.setPick(EV, 'frc4', 'taken', true); await done(); eq(st(), 'queued');
    eq(S.puts[1].base_marks, { taken: ['frc2'], tiers: { frc3: 1 } }); eq(S.puts[1].data.taken, ['frc2', 'frc4']);
    // sent by the outbox, merged with someone else's mark on the server
    S.queue = false; save({ ...S.puts[1].data, taken: ['frc2', 'frc8', 'frc4'] }, CS.user);
    document.dispatchEvent(new CustomEvent('cs:sent', { detail: { path: `events/${EV}/picklists/main`, method: 'PUT', data: out() } }));
    eq([st(), [...CS.picksNow(EV).taken]], ['saved', ['frc2', 'frc8', 'frc4']]);
    CS.can = () => false; eq(await CS.setPick(EV, 'frc5', 'star', true), false, 'read-only');
    """, "picks.js")


def test_copied_list_and_compare():
    js("""
    CS.fmtWhen = () => 'Sat 2 PM'; save({ stars: ['frc2'], dnp: ['frc3'], order: ['frc2'], taken: ['frc4'] }, other); await CS.picks(EV);
    CS.notesNow = () => ({ byTeam: { frc3: [{ text: 'saw it' }, { text: 'Do not pick: tips over' }, { text: 'Do not pick: old' }] } });
    const t = CS.picksText({ title: '4911 picklist', event: 'Test Event', order: 'Our order', by: 'Sam', at: 1, us: 'frc4911', picks: CS.picksNow(EV), url: 'http://x/#/y',
      list: [{ key: 'frc2', name: 'Two', rating: 80.4, sd: 9.2, n: 7, of: 9 }, { key: 'frc4911', name: 'Us' }, { key: 'frc3', name: 'Three' }, { key: 'frc4', name: 'Four' }, { key: 'frc5', name: 'Five', rest: true }] }).split('\\n');
    eq(t.slice(0, 7), ['4911 picklist · Test Event', 'Our order · set by Sam · Sat 2 PM', '', '1. 2 Two (star) · 80 ± 9 · video 7/9', 'Not placed yet, by our rating:', '2. 5 Five', '']);
    eq(t.slice(7, 9), ['Do not pick: 3 (tips over)', 'Taken: 4']); eq(t[t.length - 1], 'http://x/#/y');
    CS.setPick(EV, 'frc2', 'tier', 1); eq(CS.picksText({ list: [{ key: 'frc2', name: 'Two' }], picks: CS.picksNow(EV) }).includes('1. 2 Two (star) (1st pick)'), true, 'tiers are words too');
    for (const x of ['frc1', 'frc2', 'frc3', 'frc2', 'frc5']) await CS.compare.add(EV, x); eq(CS.compare.get(EV), ['frc1', 'frc2', 'frc3', 'frc5'], 'up to four, nobody twice');
    CS.ask = async () => 'frc2'; await CS.compare.add(EV, 'frc7'); eq(CS.compare.get(EV), ['frc1', 'frc7', 'frc3', 'frc5'], 'full: asks who goes');
    CS.ask = async () => false; await CS.compare.add(EV, 'frc8'); eq(CS.compare.get(EV), ['frc1', 'frc7', 'frc3', 'frc5'], 'cancelled'); CS.compare.clear(EV); eq(CS.compare.get(EV), []);
    """, "picks.js")


DRAFT = """
    // the real selection of 2026wamil: the ranking after the last qual, and the 16 picks as they were called
    const K = s => s.split(' ').map(n => 'frc' + n), N = l => l.map(x => x && +x.slice(3)), us = 'frc4911';
    const rank = K('2910 2412 948 4089 9450 9023 9990 9993 2928 3663 1778 9988 10079 2990 9995 2930 488 4911 3219 7627 2557 6390 4682 3681 1294 4513 5941 9977 9180');
    const said = K('4089 9023 9993 1778 3681 2990 4513 488 10079 4911 7627 9995 3219 1294 4682 2930'), D = (k, o) => CS.draftBoard(said.slice(0, k), rank, { us, ...o });
"""


def test_alliance_selection_follows_the_real_draft():
    js(DRAFT + """
    let b = D(0); eq([b.of, b.turn], [16, { pick: 1, round: 1, n: 1 }]); eq(N(b.alliances.map(a => a.captain)), [2910, null, null, null, null, null, null, null], 'only the one picking is certain');
    eq(N(b.alliances.map(a => a.captain || a.likely)), [2910, 2412, 948, 4089, 9450, 9023, 9990, 9993]);
    b = D(1); eq(N(b.alliances.map(a => a.captain || a.likely)), [2910, 2412, 948, 9450, 9023, 9990, 9993, 2928], '4089 picked: everyone below moves up');
    b = D(8); eq(b.turn, { pick: 9, round: 2, n: 8 }, 'alliance 8 picks twice in a row');
    b = D(10); eq(b.turn, { pick: 11, round: 2, n: 6 }); eq([b.ours, b.last.team], [7, us]); eq(b.next, [], 'our alliance has made both its picks');
    b = D(16); eq(b.turn, null); eq(N(b.alliances.map(a => a.captain)), [2910, 2412, 948, 9450, 9990, 2928, 3663, 9988], 'the captains there really were');
    eq(b.alliances.map(a => N(a.picks)), [[4089, 2930], [9023, 4682], [9993, 1294], [1778, 3219], [3681, 9995], [2990, 7627], [4513, 4911], [488, 10079]]);
    b = CS.draftBoard([...said, 'frc2557'], rank, { us }); eq([b.extra, b.turn], [['frc2557'], null], 'a backup robot after the last pick');
    """, "picks.js")


def test_our_picks_double_marks_and_small_events():
    js(DRAFT + """
    const o = { us: 'frc2412' }; let b = D(0, o); eq([b.ours, b.next], [2, [2, 15]]); eq(D(1, o).turn.n, 2, 'our turn'); eq(D(2, o).next, [15]);
    // a captain who gets marked as taken too is not a pick; the same team twice counts once
    b = CS.draftBoard(K('2910 4089 4089 9023'), rank, o); eq([b.turn.pick, N(b.alliances[0].picks), N(b.alliances[1].picks)], [3, [4089], [9023]]);
    b = CS.draftBoard([], rank.slice(0, 12), {}); eq([b.alliances.length, b.of], [4, 8], 'twelve teams: four alliances');
    b = CS.draftBoard(K('1 2 3'), [], {}); eq(b.alliances.length, 1, 'no ranking yet: no crash');
    """, "picks.js")


def test_compare_names_a_best_only_when_the_gap_is_bigger_than_the_doubt():
    js("""
    const c = CS.clearBest, v = (...l) => l.map(([v, se]) => ({ v, se }));
    eq(c(v([199, 11], [163, 10], [141, 12])), 0); eq(c(v([109, 11], [100, 11])), -1, 'inside the two together'); eq(c(v([12, 1], [9, 1]), -1), 1, 'lower is better');
    eq(c(v([199, 11], [195, 10], [20, 3])), -1, 'clear of one, not of the other'); eq(c(v([50, null], [10, 2])), -1, 'no doubt known: not marked'); eq(c([{ v: 50, se: 1 }, null]), -1); eq(c(v([50, 1])), -1);
    """, "event.js")


def test_spreadsheet_cells_and_install_lines():
    js("""
    eq(CS.tsv([['Team', 'Note'], [2910, 'a\\tb\\nc'], [null, '=HYPERLINK("x")'], [-3.5, '-3']]), "Team\\tNote\\n2910\\ta b c\\n\\t'=HYPERLINK(\\"x\\")\\n-3.5\\t-3");
    const k = '7KQ2-M9XA-P4HD-W8NE', a = CS.installLines('http://192.168.1.20:7560/downloads/', k), b = CS.installLines('https://scout.example.org', "x'; rm -rf / #" + k, { process: true });
    eq(a.mac, `curl -fsSL http://192.168.1.20:7560/downloads/get-client.sh | bash -s -- --key 'cyberscout:http://192.168.1.20:7560#${k}'`); eq(a.linux, a.mac);
    eq(a.windows, `$env:CS_KEY='cyberscout:http://192.168.1.20:7560#${k}'; irm http://192.168.1.20:7560/downloads/get-client.ps1 | iex`);
    eq(b.mac.split("'").length, 3, 'nothing gets out of the quotes'); eq(/--process$/.test(b.mac), true);
    eq(CS.installLines('http://192.168.1.20:7580', 'cyberscout:http://192.168.1.20:7560#' + k).mac.includes("--key 'cyberscout:http://192.168.1.20:7560#" + k), true);
    eq(await CS.inviteUrl('cyberscout:http://192.168.1.20:7560#' + k), 'http://192.168.1.20:7560/#/connect?k=' + k);
    CS.sync = { mode: 'client', status: { server: 'https://scout.example.org/' } }; eq(await CS.shareUrl('#/2026x/teams'), 'https://scout.example.org/#/2026x/teams');
    """, "pull.js")


def test_note_tags():
    js("""
    eq(CS.noteTags('Broke, Tippy: chain came off'), { tags: ['Broke', 'Tippy'], text: 'chain came off' }); eq(CS.noteTags('Good driver'), { tags: ['Good driver'], text: '' });
    for (const t of ['Fast cycles all day', 'Broken intake: again', 'fast: lower case', '']) eq(CS.noteTags(t), { tags: [], text: t });
    // one request for everyone, kept for a page that opens without a connection
    let n = 0; const list = [{ id: 2, team: 'frc1', match: '2026x_qm3', text: 'b', created_at: 2 }, { id: 1, team: 'frc1', match: null, text: 'a', created_at: 1 }];
    CS.app = async () => { n++; await sleep(10); return list; };
    const [a, b] = await Promise.all([CS.notesAll(EV), CS.notesAll(EV)]); eq(n, 1); eq([a.byTeam.frc1.length, b.byMatch['2026x_qm3'][0].text, a.saved_at], [2, 'b', null]);
    eq(JSON.parse(LS['cs:notes:' + EV]).uid, '1');
    CS.user = { id: 5 }; CS.app = async () => { throw new Error('offline'); }; let threw = 0; await CS.notesAll(EV).catch(() => { threw = 1; }); eq(threw, 1, "not another account's copy");
    CS.user = { id: 1 }; const c = await CS.notesAll(EV); eq([c.list.length, c.saved_at > 0], [2, true]);
    """, "notes.js")


def test_a_new_note_starts_at_the_match_on_the_field():
    js("""
    const T = 1e6, m = (key, t, played) => ({ key, t, played }), l = [m('q3', T + 1000), m('q1', T - 1000, true), m('q2', T)], at = t => CS.matchNow(l, t);
    eq(at(T - 80), 'q2', 'about to start'); eq(at(T + 300), 'q2', 'on the field, or its score is late'); eq(at(T - 600), 'q1', 'still talking about the last one');
    l[2].played = true; eq(at(T + 400), 'q2'); eq(at(T + 950), 'q3');
    eq(at(T + 9000), '', 'long over: no guess'); eq(CS.matchNow([m('q1', T)], T - 1200), 'q1', 'the first of the day'); eq(CS.matchNow([m('q1', T)], T - 90000), '', 'not a day before'); eq(CS.matchNow([m('q1', null)], T), '');
    """, "notes.js")
