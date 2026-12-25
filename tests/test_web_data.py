"""web/picks.js, event.js, pull.js and notes.js without a browser: the picklist's save / merge / conflict steps against a small fake
server, whose turn it is in alliance selection, when a compared value counts as better, the spreadsheet and install lines, the note
tags and the match a new note starts at; and the outbox (sync.js, picks.js and sw.js together) through random days on one shared phone.
Needs node (skipped without it)."""
import json, random, shutil, subprocess
from concurrent.futures import ThreadPoolExecutor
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
    // results lag: the last one that started, not the oldest without a score; and one whose score never came doesn't hold the page back
    eq(CS.matchNow([m('q1', T - 1000), m('q2', T - 500), m('q3', T), m('q4', T + 500)], T + 60), 'q3');
    eq(CS.matchNow([m('q1', T - 1000), m('q2', T - 500, true), m('q3', T + 500)], T), 'q2');
    """, "notes.js")


NOTE_PAGE = """
    const node = () => ({ value: '', textContent: '', innerHTML: '', className: '', dataset: {}, isConnected: true, classList: { add() {}, toggle() {} }, setAttribute() {}, focus() { FOCUS = this; }, closest: () => null,
      nodes: {}, chips: {}, querySelector(q) { return q === '.nt-who' ? /nt-who/.test(this.querySelector('.nt-about').innerHTML) ? node() : null : this.nodes[q] = this.nodes[q] || node(); },
      querySelectorAll(q) { const k = (/^\\[data-(tag|who)\\]$/.exec(q) || [])[1]; if (!k) return []; const src = k === 'who' ? this.querySelector('.nt-about').innerHTML : this.innerHTML;
        return [...src.matchAll(new RegExp(`data-${k}="([^"]*)"`, 'g'))].map(m => { const c = this.chips[k + m[1]] = this.chips[k + m[1]] || node(); c.dataset[k] = m[1]; return c; }); } });
    let FOCUS = null, sent = [], answer = null;
    document.head = { appendChild() {} }; document.createElement = node; CS.help = () => ''; CS.icon = () => ''; CS.fmtWhen = t => t + ' o clock';
    CS.teamKeyOf = x => { const m = /^(?:frc)?(\\d{1,5})([a-z]?)$/i.exec(x || ''); return m && 'frc' + m[1] + m[2].toUpperCase(); };
    const red = ['frc1', 'frc2', 'frc3'], blue = ['frc4', 'frc5', 'frc9990B'];
    globalThis.api = async p => /event/.test(p) ? { teams: [...red, ...blue].map(key => ({ key, nickname: 'N' + key })), matches: [] } : { matches: [{ key: EV + '_qm1', short: 'Q1', time: Date.now() / 1000 - 60, red, blue }, { key: EV + '_qm2', short: 'Q2', time: Date.now() / 1000 + 600, red, blue }] };
    CS.app = async (m, p, b) => { if (m === 'GET') return []; sent.push(b); await new Promise(r => { answer = r; }); return { id: 1 }; };
    const open = async o => { const el = node(); CS.notes.mount(el, EV, o); await sleep(20); return el; }, add = async el => { el.nodes['#ntNew'].onsubmit({ preventDefault() {} }); await sleep(5); };
    const type = (el, t) => { const x = el.nodes['#ntText']; x.value = t; x.oninput(); };
"""


def test_what_is_typed_while_a_note_is_sent_is_the_next_note():
    js(NOTE_PAGE + """
    const el = await open({ all: true }); el.chips.whofrc4.onclick(); el.chips.tagBroke.onclick(); type(el, 'chain came off');
    await add(el); eq(sent, [{ text: 'Broke: chain came off', team: 'frc4', match: EV + '_qm1' }]);
    type(el, 'chain came off, fixed in the pit'); el.chips.tagFixed.onclick();
    answer(); await sleep(30); eq([el.nodes['#ntText'].value, JSON.parse(LS['cs:notedraft:' + EV + '||']).tags], [', fixed in the pit', ['Fixed']]);
    await add(el); eq(sent[1], { text: 'Fixed: , fixed in the pit', team: 'frc4', match: EV + '_qm1' }, 'still about that robot');
    answer(); await sleep(30); eq([el.nodes['#ntText'].value, LS['cs:notedraft:' + EV + '||']], ['', undefined]);
    """, "notes.js")


def test_a_waiting_note_has_edit_and_delete():
    js(NOTE_PAGE + """
    const note = (key, text, at, then) => ({ key, method: 'POST', path: `events/${EV}/notes`, body: { text }, at, then });
    let Q = [note('k1', 'spins', 3e12), note(null, 'on an older Client', 2e12), note('k3', 'going again', 1e12, { text: null })];
    CS.user = { id: 3, display_name: 'Mia', role: 'scout' }; CS.sync = { pending: f => Q.filter(x => !f || f(x)) };
    const el = await open({ all: true }), li = [...el.nodes['.nt-body'].innerHTML.matchAll(/<li.*?<\\/li>/gs)].map(m => m[0]);
    eq(li.map(x => [/spins|an older|going again/.exec(x)[0], /data-id="([^"]*)"/.exec(x)?.[1], [...x.matchAll(/data-act="(\\w+)"/g)].map(m => m[1]), /(\\w+ )?waiting to send</.exec(x)[1]]),
      [['going again', 'qk3', [], 'delete '], ['an older', undefined, [], undefined], ['spins', 'qk1', ['edit', 'delete'], undefined]]);
    eq(CS.notesNow(EV).list.map(n => n.text), ['on an older Client', 'spins'], 'a deleted one counts nowhere else');
    """, "notes.js")


def test_a_quick_tag_asks_which_robot():
    js(NOTE_PAGE + """
    const el = await open({ all: true }), ask = () => el.nodes['#ntAsk'].textContent;
    eq(/Q1 · \\d+\\.?\\d* o clock · about now/.test(el.nodes['.nt-about'].innerHTML), true, 'its start time, and which one is on');
    el.chips.tagBroke.onclick(); eq(ask(), 'Which robot? Tap its number, or Whole match.'); await add(el); eq(sent.length, 0, 'not sent before that');
    el.chips.who.onclick(); eq(ask(), ''); await add(el); eq(sent, [{ text: 'Broke', match: EV + '_qm1' }]); answer(); await sleep(30);
    type(el, 'great match'); eq(ask(), ''); await add(el); eq(sent[1], { text: 'great match', match: EV + '_qm1' }, 'words alone may be about the match'); answer(); await sleep(30);
    // 9990B is a team of its own, never 9990
    el.nodes['#ntMatch'].value = ''; el.nodes['#ntMatch'].onchange(); const t = el.nodes['#ntTeam']; type(el, 'x');
    t.value = '9990'; t.oninput(); eq(el.nodes['#ntTn'].textContent, "9990 isn't at this event"); await add(el); eq(sent[2], { text: 'x' }); answer(); await sleep(30);
    t.value = '9990b'; t.oninput(); type(el, 'y'); await add(el); eq(sent[3], { text: 'y', team: 'frc9990B' }); answer();
    """, "notes.js")


def test_one_pick_order_and_who_is_gone():
    js("""
    const T = 'frc'; globalThis.api = async p => { await sleep(5); return /dashboard/.test(p) ? { team: 'frc9', ratings: [1, 2, 3, 4, 5, 6, 9].map(n => ({ team: T + n, blend: { total: n * 10 } })) } : { teams: [1, 2, 3, 4, 5, 6, 9].map((n, i) => ({ key: T + n, rank: i + 1 })), matches: MS }; };
    let MS = [], news = 0; document.addEventListener('cs:picklist', () => news++); const say = () => CS.pickOrder(EV).map(x => num(x.team) + (x.group === 'rest' ? '' : x.group[0]));
    save({ stars: ['frc3'], dnp: ['frc6'], order: ['frc2', 'frc1'], taken: [], tiers: { frc3: 2, frc4: 1, frc1: 2 } }, other); await CS.picks(EV);
    eq(say(), ['41', '12', '32', '2', '5'], 'first picks, second picks (in our order), the rest of our order, then by rating; not us, not a do-not-pick');
    eq([...CS.gone(EV)], [], 'nobody before the first pick');
    await CS.setPick(EV, 'frc5', 'taken', true); eq([...CS.gone(EV)].sort(), ['frc1', 'frc2', 'frc5'], 'the captain who picked, the one picked, and the captain whose turn it is'); eq(say().includes('5'), true, 'taken teams stay in the order');
    // the playoffs: whoever really is in an alliance
    MS = [{ level: 'sf', red: { teams: ['frc3', 'frc1', 'frc5'] }, blue: { teams: ['frc4', 'frc2', 'frc6'] } }, { level: 'sf', red: { teams: ['frc1', 'frc5', 'frc9'] }, blue: { teams: ['frc2', 'frc4', 'frc6'] } }];
    eq(CS.playoffAlliances(MS, { frc1: 1, frc2: 2, frc3: 3, frc4: 4, frc5: 5, frc6: 6, frc9: 7 }), [{ n: 1, captain: 'frc1', picks: ['frc3', 'frc5'] }, { n: 2, captain: 'frc2', picks: ['frc4', 'frc6'] }], 'a backup robot makes no third alliance');
    // drawn before the ratings are here: the page hears when they are
    const E = '2026y'; news = 0; eq(CS.pickOrder(E), []); await sleep(30); eq([news, CS.pickOrder(E).length], [1, 6]); eq([...CS.gone(E)].length, 6);
    """, "picks.js")


# ---------------------------------------------------------------- "Wrong team?" (notes.js), against the server's own merge
def test_corrections_merge_like_on_the_server():
    from server.routers.scouting import merge_fixes
    rnd = random.Random(11); some = lambda: {al: {str(i): f"frc{rnd.randint(1, 4)}" for i in rnd.sample(range(4), rnd.randint(0, 3))} for al in ("red", "blue") if rnd.random() < .8}
    cases = [(some(), some(), some()) for _ in range(400)]
    want = [[{**{"red": {}, "blue": {}}, **merge_fixes(*c)}[al] for al in ("red", "blue")] for c in cases]
    js(f"const cases = {json.dumps(cases)}, want = {json.dumps(want)}; const flat = o => Object.entries(o).sort().join(';');"
       "cases.forEach((c, i) => { const m = CS.idFix.merge(...c); eq([flat(m.red), flat(m.blue)], want[i].map(flat), JSON.stringify(c)); });", "notes.js")


# the form on a page that is only its text; the server is one match's corrections with a scout's or a strategist's rules
FORM = """
    const T = 'frc', tracks = [0, 1, 2, 3, 4, 5].map(i => ({ idx: i, alliance: i < 3 ? 'red' : 'blue', team: T + (i + 1), label: String(i + 1), color: 'x' })), teams = { red: ['frc1', 'frc2', 'frc3'], blue: ['frc4', 'frc5', 'frc6'] }, M = EV + '_qm1';
    const V = { cur: {}, pend: [], sent: [], queue: [], off: false }, clean = e => Object.fromEntries(Object.entries(e).filter(([, v]) => Object.keys(v).length)); let strat = false;
    CS.can = r => strat || r === 'scout'; CS.help = () => ''; CS.icon = () => ''; CS.ask = async () => true;
    CS.sync = { pending: f => V.queue.filter(f), queuedMsg: () => 'waits' };
    const put = b => { V.sent.push(b); if (strat) { V.cur = clean(CS.idFix.merge(b.base, b, V.cur)); return { entry: V.cur, status: 'applied' }; }
      const want = V.pend.reduce((a, p) => CS.idFix.merge(p.base, p.data, a), V.cur); V.pend = [{ id: V.sent.length, match: M, by: { id: 1 }, at: 1, base: V.cur, data: clean(CS.idFix.merge(b.base, b, want)) }]; return { status: 'pending' }; };
    CS.app = async (m, p, b) => { b = b && JSON.parse(JSON.stringify(b)); if (m === 'GET') return JSON.parse(JSON.stringify({ overrides: Object.keys(V.cur).length ? { [M]: V.cur } : {}, pending: V.pend, mode: 'review' }));
      if (V.off) { V.queue.push({ method: m, path: p, body: b }); return { queued: true }; } return put(b); };
    const page = () => { let html = '', S = [], B = {}; const el = { isConnected: true, contains: () => false, getBoundingClientRect: () => ({ top: 100, bottom: 200 }), get innerHTML() { return html; }, set innerHTML(v) { html = v; B = {};
        S = [...v.matchAll(/<select data-idx="(\\d+)"[^]*?<\\/select>/g)].map(x => ({ dataset: { idx: x[1] }, focus() {}, value: (/value="([^"]*)" selected/.exec(x[0]) || [])[1] || '' })); },
        querySelectorAll: q => q === 'select[data-idx]' ? S : [], querySelector: q => q === 'select' || /^select/.test(q) ? S[0] : q === '[data-clear]' && !/data-clear/.test(html) ? null : (B[q] = B[q] || {}) };
      const f = CS.idFix.mount(el, EV, M, tracks, teams); f.open();
      return { el, says: () => S.map(s => num(s.value)).join(''), pick: async (i, t) => { S[i].value = T + t; S[i].onchange(); await sleep(5); }, send: async () => { B['[data-send]'].onclick(); await sleep(20); }, clear: async () => { B['[data-clear]'].onclick(); await sleep(20); },
        line: w => (new RegExp('<b>' + w + ':</b> (.*?)(?: ·| <span|</span>|$)').exec(html) || [])[1], n: () => +(/data-send>[^<]*\\((\\d)\\)/.exec(html) || [0, 0])[1] }; };
    globalThis.CSS = { escape: x => x }; globalThis.innerHeight = 900; globalThis.matchMedia = () => ({ matches: true }); document.createElement = () => ({}); document.head = { appendChild() {} };
"""


def test_a_second_correction_keeps_the_first():
    js(FORM + """
    const a = page(); await sleep(20); eq(a.says(), '123456');
    await a.pick(0, 2); eq([a.says(), a.n()], ['213456', 2]); await a.send();
    eq([a.says(), a.n(), a.line('Waiting for review')], ['213456', 0, 'red: robot shown as 1 → 2, robot shown as 2 → 1'], 'the lists start where the last correction left them');
    await a.pick(3, 5); await a.send(); eq([V.pend.length, V.pend[0].data], [1, { red: { 0: 'frc2', 1: 'frc1' }, blue: { 3: 'frc5', 4: 'frc4' } }]);
    // and a third robot of the same alliance: a swap on top of the first swap, no team twice
    await a.pick(1, 3); await a.send(); eq([a.says(), V.pend[0].data.red], ['231546', { 0: 'frc2', 1: 'frc3', 2: 'frc1' }]);
    // a page opened later starts there too; "ask to clear" is about what this person sees
    const b = page(); await sleep(20); eq(b.says(), '231546');
    """, "notes.js")


def test_corrections_made_without_a_connection_all_arrive():
    js(FORM + """
    strat = true; V.off = true; const a = page(); await sleep(20);
    await a.pick(0, 2); await a.send(); eq([a.says(), a.n(), a.line('Waiting to send')], ['213456', 0, 'red: robot shown as 1 → 2, robot shown as 2 → 1']);
    await a.pick(3, 5); await a.send(); eq(V.queue.length, 2); eq(/blue: robot shown as 4 → 5, robot shown as 5 → 4 <span/.test(a.el.innerHTML), true, 'each says only what it changes');
    V.cur = { red: { 2: 'frc9' } };                                                       // somebody else, meanwhile
    V.off = false; for (const q of V.queue.splice(0)) put(q.body); eq(V.cur, { red: { 0: 'frc2', 1: 'frc1', 2: 'frc9' }, blue: { 3: 'frc5', 4: 'frc4' } });
    // clearing what this page shows; what comes in before it arrives stays
    const b = page(); await sleep(20); V.off = true; await b.clear(); V.cur.blue[5] = 'frc6'; for (const q of V.queue.splice(0)) put(q.body); eq(V.cur, { blue: { 5: 'frc6' } });
    """, "notes.js")


# ---------------------------------------------------------------- the outbox: sync.js, picks.js and sw.js as they run on a phone
def outbox(*args, body=None):
    r = subprocess.run([NODE, str(WEB.parent / "tests/fixtures/web_outbox.cjs"), str(WEB), *args], input=body, capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr[-1500:]
    return json.loads(r.stdout)


def test_no_change_is_lost_doubled_or_sent_as_somebody_else():
    """random days on one shared phone: two people who take turns, two tabs and the service worker, a teammate elsewhere, slow, lost and
    doubled answers, reloads in the middle; then the same with a storage that fills up"""
    # (the first six: days that lost a mark or a pick round before the queue replayed them right)
    days = [(n, "80") for n in ("1184", "1749", "1027", "1138", "1153", "20520")] + [(str(n), "80") for n in range(1, 101)] + [(str(n), "70", "full") for n in range(1000, 1050)]
    with ThreadPoolExecutor(8) as ex:
        res = list(ex.map(lambda d: outbox(*d), days))
    bad = [(r["seed"], k, r[k][:3]) for r in res for k in ("lost", "doubled", "wrong", "left", "errors") if r[k]]
    assert not bad, bad[:5]                                                     # (rerun one: node tests/fixtures/web_outbox.cjs web <seed> 80)
    assert sum(r["marks"] for r in res) > 1500 and sum(r["notes"] for r in res) > 1200 and sum(r["syncs"] for r in res) > 500


def test_a_waiting_note_can_be_corrected_or_deleted():
    """a wrong robot number typed without a connection; and one that went out while its answer got lost, which the server may have already"""
    outbox("script", body="""
    const a = openTab(), note = (t, o) => a.CS.app("POST", `events/${EV}/notes`, { team: "frc1", text: t }, { quiet: true }), key = t => a.CS.sync.pending(x => x.body && x.body.text === t)[0].key, on = () => S.notes.filter(n => !n.gone).map(n => n.text);
    await sleep(3000); await a.signIn(1); setLink(() => ({ refuse: true })); await note("on the way");           // (this one was tried)
    phone.online = false; a.win.say("offline"); await sleep(50); await note("4911 is fast"); await note("wrong"); await note("stays");
    a.run(`globalThis.NEWS = 0; document.addEventListener("cs:outbox", () => { NEWS++; })`);
    eq([await a.CS.sync.amend(key("4911 is fast"), "4912 is fast"), await a.CS.sync.amend(key("wrong"), null), await a.CS.sync.amend("k-none", "x")], [true, true, false]); eq(a.run("NEWS") > 0, true, "the pages hear of it");
    phone.online = true; setLink(() => ({ up: 20, down: 20 })); a.win.say("online"); await sleep(60000); eq([on().sort(), S.notes.length, disk().length], [["4912 is fast", "on the way", "stays"], 3, 0]);
    eq(await a.CS.sync.amend("k-none", null), false);

    // its answer got lost: the change goes out behind it, under the note's number
    let lose = true; setLink((p, m) => m === "POST" && /notes$/.test(p) && lose ? { up: 20, down: 20, lostDown: true } : { up: 20, down: 20 });
    for (const [t, to] of [["one", "one, corrected"], ["two", null], ["three", "x"]]) { lose = true; await note(t); const k = key(t); eq(await a.CS.sync.amend(k, to), true); if (t === "three") await a.CS.sync.amend(k, t);      // (and back again)
      eq(a.CS.sync.pending().length, 1); lose = false; await sleep(400000); eq(disk().length, 0, t); }
    eq(on().sort(), ["4912 is fast", "on the way", "one, corrected", "stays", "three"]); eq(S.got.filter(g => g[0] === "PATCH" || g[0] === "DELETE").map(g => g[0]), ["PATCH", "DELETE"]);
    """)


def test_somebody_elses_waiting_change_waits_for_them():
    outbox("script", body="""
    const a = openTab(); await sleep(3000); await a.signIn(1); setLink(() => ({ refuse: true }));
    await a.CS.app("POST", `events/${EV}/notes`, { team: "frc1", text: "one's note" }, { quiet: true }); eq(disk().map(x => x.uid), ["1"]);
    setLink(() => ({ up: 20, down: 20 })); await a.signOut(); await a.signIn(2); await sleep(60000);
    eq([S.notes.length, disk().length], [0, 1], "kept, not sent as the next person");
    await a.CS.app("POST", `events/${EV}/notes`, { team: "frc1", text: "two's note" }, { quiet: true }); eq(S.notes.map(n => [n.text, n.author]), [["two's note", 2]], "and it holds nobody up");
    phone.sync = true; await worker().sync(); eq([S.notes.length, disk().length], [1, 1], "the worker knows whose it is, too");
    await a.signOut(); let e = null; await a.CS.app("POST", `events/${EV}/notes`, { team: "frc1", text: "nobody's" }, { quiet: true }).catch(x => { e = x; }); eq([e && e.status, S.notes.length], [401, 1], "signed out: nothing is written");
    await a.signIn(1); await sleep(60000); eq(S.notes.map(n => [n.text, n.author]), [["two's note", 2], ["one's note", 1]]); eq(disk().length, 0);
    """)


def test_a_tab_nobody_is_signed_in_on_writes_nothing():
    outbox("script", body="""
    const a = openTab(), b = openTab(); await sleep(3000); await a.signIn(1); await b.CS.reauth(); eq(b.CS.user.id, 1);
    await a.signOut(); await sleep(3000); eq(b.CS.user, null); await a.signIn(2); await sleep(1000); eq(b.CS.user, null, "the other tab still shows the sign-in page");
    let e = null; await b.CS.app("POST", `events/${EV}/notes`, { team: "frc1", text: "typed as 1" }, { quiet: true }).catch(x => { e = x; });
    await sleep(60000); eq([e && e.status, S.notes.length, disk().length], [401, 0, 0], "not with the next person's cookie");
    """)


def test_the_queue_waits_as_long_as_the_server_says():
    outbox("script", body="""
    const a = openTab(); await sleep(3000); await a.signIn(1); phone.limits = 1;
    for (const n of [1, 2, 3]) a.CS.app("POST", `events/${EV}/notes`, { team: "frc1", text: "n" + n }, { quiet: true });
    await sleep(40000); eq([S.notes.length, disk().length], [0, 3]); phone.limits = 0; await sleep(9000);
    eq([S.notes.map(n => n.text), disk().length], [["n1", "n2", "n3"], 0], "five seconds, however often it was refused before");
    """)


def test_signing_out_takes_what_the_person_saw_off_the_device():
    outbox("script", body="""
    const a = openTab(); await sleep(3000); await a.signIn(1); saveList({ stars: ["frc7"], dnp: [], order: [] }, 9); await a.CS.picks(EV);
    for (const k of ["cs:notes:" + EV, "cs:notedraft:" + EV + "||", "cs:odds:" + EV, "cyberscout:cmp:" + EV]) phone.ls[k] = '{"uid":"1"}';
    eq(Object.keys(phone.ls).includes("cyberscout:picks:" + EV), true); await a.signOut();
    eq(Object.keys(phone.ls).filter(k => /^(cs:note|cs:odds|cyberscout:)/.test(k)), []);
    """)


def test_we_are_never_our_own_pick_before_there_is_a_dashboard():
    """a new competition has teams but no dashboard.json or schedule.json yet: which team is ours comes from the server's settings"""
    js("""
    globalThis.api = async p => { if (/event/.test(p)) return { teams: [1, 2, 9].map(n => ({ key: 'frc' + n, rank: null })), matches: [] }; throw new Error(p + ': 404'); };
    const real = CS.app; CS.app = async (m, p) => p === 'settings' ? { team_number: 9 } : real(m, p);
    let news = 0; document.addEventListener('cs:picklist', () => news++);
    CS.pickOrder(EV); await sleep(30); eq(CS.pickOrder(EV).map(x => x.team).sort(), ['frc1', 'frc2'], 'not us'); eq(news >= 1, true, 'the page draws again');
    eq(await CS.ourTeam(EV), 'frc9'); CS.app = async () => { throw new Error('down'); }; eq(await CS.ourTeam(EV), '', 'nobody can say');
    globalThis.api = async p => ({ team: 'frc7' }); eq(await CS.ourTeam(EV), 'frc7', "the event's own file first");
    """, "picks.js")


def test_share_says_what_it_copied():
    js("""
    const said = [], copied = []; CS.toast = t => said.push(t); CS.platform = false; globalThis.matchMedia = () => ({ matches: false });
    document.createElement = () => ({ setAttribute() {}, style: {}, select() { copied.push(this.value); }, setSelectionRange() {}, remove() {} }); document.body.appendChild = () => {}; document.execCommand = () => true;
    const btn = w => { const lab = { innerHTML: 'Share', textContent: 'Share', offsetWidth: w, isConnected: true }; return { lab, isConnected: true, offsetHeight: 44, style: { height: '' }, querySelector: () => lab }; };
    let b = btn(60); await CS.share({ title: 't', text: 'the plan', hash: '#/2026x/rankings' }, b); eq([b.lab.textContent, b.style.height], ['Text and link copied', '44px']); eq(copied.pop(), 'the plan\\nhttp://192.168.1.20:7560/#/2026x/rankings');
    await sleep(2100); eq([b.lab.innerHTML, b.style.height], ['Share', ''], 'its own words again');
    b = btn(60); await CS.share({ title: 't', hash: '#/2026x/rankings' }, b); eq(b.lab.textContent, 'Link copied');
    b = btn(60); await CS.copy('x', b); eq(b.lab.textContent, 'Copied'); eq(said, []);
    b = btn(1); await CS.share({ text: 'x' }, b); eq([b.lab.textContent, said], ['Share', ['Text and link copied.']], 'a phone shows only the icon: said beside it');
    """, "pull.js")
