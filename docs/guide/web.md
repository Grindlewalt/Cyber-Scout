# The web app (`web/`) and the design lab (`lab/`)

Plain JavaScript in the browser: no framework, no build step. What is in `web/` is what runs. The same files are served by the server, by a
Cyber-Scout Client on a laptop, and inside the Android app.

1. [How a page gets on screen](#1-how-a-page-gets-on-screen)
2. [Pages and addresses](#2-pages-and-addresses)
3. [One file each: who owns what](#3-one-file-each-who-owns-what)
4. [Shared helpers](#4-shared-helpers)
5. [Signing in and roles](#5-signing-in-and-roles)
6. [Working without a connection](#6-working-without-a-connection)
7. [What the browser remembers](#7-what-the-browser-remembers)
8. [Look: themes and layouts](#8-look-themes-and-layouts)
9. [Rules for page code](#9-rules-for-page-code)
10. [Add a page](#10-add-a-page)
11. [The design lab](#11-the-design-lab)

---

## 1. How a page gets on screen

`index.html` holds the frame (sidebar, toolbar, phone tab bar) and lists the scripts. In order:

1. `theme.js` sets the look before anything is drawn.
2. `quant.js`, `event.js`, `player.js`, `dash.js` only define things.
3. `app.js`: the registry, the router, the shell, the shared helpers.
4. The other files register their pages and helpers.

**Lazy files.** Three files are listed as `<link rel="cs-lazy" data-lazy="...">` and loaded when one of their pages is opened: `admin.js`,
`audit.js` and `sources.js`. For people who may use them they also load a few seconds after the first page, so they are there when the Wi-Fi isn't.

**The registry.** A page file announces itself, and nothing else has to change:

| call | gives |
|---|---|
| `CS.route("name", fn)` | the page `#/<event>/name/...`, `fn(ev, ...rest)` |
| `CS.globalRoute("name", fn)` | the page `#/name/...`, for pages without an event |
| `CS.nav({key, href, ...})` | its place in the navigation. Name, order, icon, group and phone tab come from `NAV_ITEMS` in `app.js`; `roles` / `minRole` / `badge` / `show` from the page |

**The router** reads the address after `#`, checks every part of it, translates old and short links (`oldLink`: `#/2026wasam/4911`,
`#/2026wasam/q12`, `matches`, `specs`, ...), clears up the page before (`cleanup`), and calls the page.

**Served by nginx** (`nginx.conf`): `index.html` is always checked for a new version; the image build adds `?v=<hash>` to every script and style, so those are kept for a year and a
deploy still reaches everyone at the next load. The content rules allow scripts only from the app itself.

---

## 2. Pages and addresses

`#/` opens the last competition, else the live one, the next, or the newest. `#/<event>` is its Dashboard.

| in the menu | address | who | file |
|---|---|---|---|
| **Match day** | | | |
| Dashboard * | `#/<ev>/dash[/<time or live>[/<match>]]` | everyone | `dash.js` |
| Schedule * | `#/<ev>/schedule[/<match>]` | everyone | `schedule.js` |
| Teams * | `#/<ev>/teams[/<team>]` | everyone | `teams2.js` |
| Rankings | `#/<ev>/rankings` | everyone | `rankings.js` |
| Defense | `#/<ev>/selection/defense[/<team>]` | everyone | `defense.js` |
| Notes | `#/<ev>/notes` | everyone; scouts write | `notes.js` |
| **Picks** | | | |
| Picklist * | `#/<ev>/selection/picklist[/<time>]` | everyone; strategists change it | `event.js`, `picks.js` |
| Compare | `#/<ev>/selection/compare[/<teams>]` | everyone | `event.js` |
| Odds (only when there is a projection) | `#/<ev>/selection/odds[/<time>]` | everyone | `rankings.js` |
| **Manage** | | | |
| Machines | `#/machines[/add]` | everyone; admins change | `machines.js` |
| Video setup | `#/<ev>/sources[/calib/<camera> or /layout]` | admins | `sources.js` |
| Check robots | `#/<ev>/fixes` | scouts and up | `audit.js` |
| Admin | `#/admin[/status, /users, /events, /settings]` | admins | `admin.js` |
| Activity | `#/activity` | admins | `audit.js` |
| This device | `#/settings` | everyone | `settings.js` |
| What the words mean | `#/words` | everyone | `app.js` |

\* also in the phone's tab bar, next to **More**. Scouts have Notes there instead of Picklist.

Not in the menu:

| page | address | file |
|---|---|---|
| a match: brief before it, result after it | `#/<ev>/match/<match>` | `schedule.js` |
| the replay of a tracked match | `#/<ev>/m/<match>[?t=<seconds>&r=<robot>]` | `player.js` |
| a team | `#/<ev>/t/<team>[/<section or number>]` | `quant.js`, `teams2.js` |
| one-page brief, also for printing | `#/<ev>/brief[/<match>]` | `brief.js` |
| the live log of one of the server's machines (admins) | `#/machines/log/<role>` | `machines.js`, `admin.js` |
| sign in, my account, first-run setup, Client connection | `#/login`, `#/account`, `#/setup`, `#/connect` | `setup.js`, `sync.js` |

**Looking back in time.** Dashboard, Picklist and Odds take a time in the address and show what was known then. The Schedule and match pages follow it.

**Jump** (`jump.js`): `/` or Ctrl/Cmd+K, or the search button, goes to any team, match or page.

---

## 3. One file each: who owns what

So that two pages never say different things, each of these exists once:

| what | file | ask it with |
|---|---|---|
| what matters about a match or team, in ten seconds | `brief.js` | `CS.matchBrief`, `CS.matchBriefEl`, `CS.matchBriefText`, `CS.teamBrief` |
| the six robots of a match on the field, points per period | `matchfield.js` | `CS.matchField`, `CS.matchPeriods` |
| the robots of a tracked match, how far to trust it, what was seen; why a match isn't tracked | `schedule.js` | `CS.matchRobots`, `CS.matchTrust`, `CS.matchSeenText`, `CS.whyUntracked` |
| every number of every team | `teams2.js` | `CS.teams.data`, `CS.teams.numbers`, `CS.teamGlance` |
| the picklist: stars, do not pick, taken, reasons; the one order of picks; who is gone; alliance selection so far | `picks.js` | `CS.picks`, `CS.setPick`, `CS.pickButtons`, `CS.pickOrder`, `CS.gone`, `CS.draftBoard`, `CS.compare` |
| notes and "Wrong team?" | `notes.js`, `schedule.js` | `CS.notes`, `CS.notesAdd`, `CS.idFix`, `CS.fixButton` |
| is this competition ready, is the server well | `ready.js` | `CS.readiness`, `CS.readyStrip`, `CS.healthList` |
| the machines | `machines.js` | `CS.machineLine`, `CS.installPick`, `CS.pauseAll` |
| copy, share, print, spreadsheet, QR codes | `pull.js`, `qr.js` | `CS.copy`, `CS.share`, `CS.print`, `CS.csv`, `CS.qr` |
| session, roles, API calls, forms | `setup.js` | `CS.app`, `CS.can`, `CS.form` |
| connection, saved copies, waiting changes | `sync.js`, `sw.js` | `CS.sync`, `CS.toast` |

The head comment of each file lists all it offers, with arguments.

---

## 4. Shared helpers

From `app.js`, used by every page:

| helper | for |
|---|---|
| `api("<ev>/scout.json")` | a site file. Answers are reused for five seconds; every caller gets its own copy |
| `CS.app("PUT", "...", body)` | the API under `app/v1/`, with session and CSRF token (from `setup.js`) |
| `const here = CS.here()` | after every `await`: `if (!here()) return;`, so a slow page doesn't paint over the next one |
| `cleanup.push(fn)` | undo timers and listeners when the page is left |
| `crumbs([...])` | the title line; set it before waiting for data |
| `esc(text)` | **every** text that comes from data or people, before it goes into HTML |
| `CS.safeHref`, `CS.mediaUrl` | links from data |
| `num`, `pct`, `fx`, `CS.fmtWhen`, `CS.sentence` | team number, percent, decimals, times, a server message as a sentence |
| `CS.help(html)`, `tipA(text)`, `CS.term(word)` | the "?" button, a short hint, a word of the glossary |
| `idPill`, `covPill`, `CS.dataChip` | how sure we are of a robot, how many matches a number rests on |
| `CS.sheet`, `CS.ask`, `CS.toast` | a panel, a question, a short message |
| `CS.icon(name)` | icons |
| `CS.cmd("cyber-scout ...")` | a command to type on the server, the way it is called there, with a Copy button |
| `CS.asofGet(ev)`, `CS.asofSet` | the time looked back to |
| `CS.processing`, `CS.workerDown()` | is tracking paused, is the worker gone |

**Tables.** Wrap them in `.tablewrap` and give headers `data-pri`: columns that don't fit fold into the row's "more" part, least important first. Cells keep working when
folded, so use delegated handlers.

**Events on `window` or `document`:** `cs:route` (a page was opened), `cs:processing`, `cs:picklist`, `cs:compare`, `cs:notes`, `cs:outbox` (what waits changed), `cs:sent` (a waiting change reached the server), `cs:ready`, `cs:style`.

**Teams** are keys like `frc4911`. A second robot at an offseason event has a letter: `frc9990B`, and then `number` in the files is the
text `"9990B"`. So sort and compare by key, not by `number`. Typing 9990B never finds 9990. `CS.teamKeyOf` turns what people type into a key.

---

## 5. Signing in and roles

`setup.js` asks `GET app/v1/session` before the first page. Without a session everything leads to the sign-in page, and a server without any account to the setup wizard
(account, TBA key, team, done).

`viewer < scout < strategist < admin`. `CS.can("strategist")` hides controls; the server checks again, and only that counts ([security.md](security.md)).

**Somebody who came by link** has no password yet (`CS.user.password_set` is false). My account sets the first one without asking for an old one, and signing out asks first: only a new link
lets them back in.

**Another device** joins with a link or QR code (`CS.addDevice`). The key is in the part of the link after `#`, which browsers don't send to servers.

---

## 6. Working without a connection

Details and guarantees: [SYNC.md](../SYNC.md).

* **`sw.js`**, a service worker, keeps the app itself and the site files of a competition. A file comes from the network if it answers within about 1.5 seconds, else from the saved copy; the toolbar then says so, with the copy's
  age. The API is never stored there. Browsers allow service workers only on HTTPS or `localhost`.
* **What is kept**: the main files of the competition on screen, by themselves (about 1 MB), or everything with **Save this event** on This device.
* **Changes** (`sync.js`): notes, picklist and robot fixes go into an outbox in the browser first, then to the server, each with a key so none is applied twice. After two seconds without an answer the page carries on, and the change is sent later.
  Each belongs to the person who made it. A picklist change is kept as steps and done again on the newest list. The page and the service worker run the same code for this: `sw.js` loads `sync.js` and `picks.js`.
* **In a Client**, the laptop's own program does all this for every browser on it, and `CS.sync.mode` is `"client"`.

---

## 7. What the browser remembers

Only convenience; deleting it loses nothing but unsent changes.

| where | what |
|---|---|
| `cs:style`, `cs:mode`, `cs:layout` | the look |
| `cs:lastev` | the last competition |
| `cs:asof:<ev>` (this tab only) | the time looked back to |
| `cyberscout:cmp:<ev>`, `cs:recent:*`, `cs:dash:*`, `cs:odds:*`, `cs:plview:*` | teams put side by side, recent searches, how pages were left |
| `cs:notes:*`, `cyberscout:picks:<ev>` | the last copy of notes and picklist |
| `cs:notedraft:*` | a note being written |
| `cyberscout:picks:unsaved:<ev>:<user>`, `cyberscout:plweights:*` | that person's picklist marks not saved yet, weights of **My mix** |
| `cs:nocopy` | don't keep a copy by itself |
| IndexedDB `cyberscout` | the outbox and saved API answers |

Signing out deletes what belongs to the person: notes and drafts, picklist, compared teams, odds, recent searches. Their unsaved marks and waiting changes stay, for when they are back.
The session is a cookie that scripts can't read.

---

## 8. Look: themes and layouts

18 themes, each light, dark or both; three layouts (Sidebar, Top bar, Command); light, dark or like the system. Chosen on **This device**, kept in this browser. The default is Jet & Paper with the sidebar, like the
system. Phones always get the stacked layout with the tab bar.

* `style.css` has everything except colours: sizes (`--fs-*`), spacing (`--sp-*`), radii, components.
* `themes.css` gives each theme its colours as variables: `--bg`, `--surface`, `--ink`, `--accent`, `--red`, `--blue`, `--caution`, `--good`, `--bad`, ...
* `theme.js` (`window.CSStyle`) sets `data-style`, `data-mode` and `data-layout` on `<html>`.

`themes.css`, `theme.js` and `fonts/` are **generated**: change them in the [design lab](#11-the-design-lab).

**What colours mean.** Red and blue are the alliances and nothing else. The accent colour is us, or where you are. `--caution` is "read with care", `--good` is healthy.

**Fingers.** With a touch screen, buttons and fields are at least 44 px high (`@media (pointer: coarse)`).

---

## 9. Rules for page code

* No inline scripts, no `onclick="..."`, no `eval`: the content rules block them. Inline styles are allowed.
* Nothing from other servers, except YouTube's player and preview pictures. Fonts are in the app, so it works on venue Wi-Fi.
* `esc()` for every text from data or people.
* Colours only through variables, or a theme will break them.
* Numbers keep their labels: how many matches, "at least", "assumption", how sure we are.
* Missing data hides a block, or says why it is missing. It never shows a zero.
* The words on screen are the ones in `CS.terms` (`app.js`); don't invent a second name for something.

---

## 10. Add a page

1. Write `web/pitmap.js`:

   ```js
   "use strict";
   (function () {
     CS.nav({ key: "pitmap", href: ev => `#/${ev}/pitmap`, minRole: "scout" });
     CS.route("pitmap", async (ev, arg) => {
       const here = CS.here();
       crumbs([["Pit map"]]);
       const d = await api(`${ev}/pitmap.json`);
       if (!here()) return;
       $app.innerHTML = `<div class="card"><h2>${esc(d.title)}</h2></div>`;
     });
   })();
   ```

2. Give it a name, place and icon in `NAV_ITEMS` (`app.js`).
3. Add `<script src="pitmap.js"></script>` to `index.html` after `setup.js`, or a `cs-lazy` link if few people open it.
4. If it needs a new site file, write it in the worker's site build and describe it in [DATA.md](../DATA.md).
5. `node --check web/pitmap.js`, then look at it in light and dark, on a phone width, and as a viewer.

A page inside nginx needs a rebuilt `web` image ([deploy.md](deploy.md)).

---

## 11. The design lab

`lab/` shows the Dashboard of a finished event, frozen at one moment, in every theme and layout, without a server. It isn't part of the app; it is where themes are made.

```bash
cd lab && python3 -m http.server 8794 --bind 127.0.0.1
# http://127.0.0.1:8794/index.html?theme=earth&layout=sidebar&mode=light
```

| file | what |
|---|---|
| `themes.js`, `ext/*.js`, `ext/*.css` | the themes and their component rules |
| `lab.css` | the lab's own panel, and the Top bar layout |
| `gallery.html` | all themes at a glance, with contrast |
| `tools/site-themes.mjs` | **writes `web/themes.css`, `web/theme.js` and `web/fonts/`** |
| `tools/shoot.sh`, `tools/probe.sh` | screenshots; a check for sideways scrolling on phones |
| `app.js`, `dash.js`, `style.css` and others | old copies of the web files, only there so the lab has a page to show. Don't take them as the app |

**Change or add a theme:** edit or add it in `ext/`, look at it in the lab and the gallery, add a new one to `SITE` in `tools/site-themes.mjs`, run `node lab/tools/site-themes.mjs`, and commit the generated files
with it.
