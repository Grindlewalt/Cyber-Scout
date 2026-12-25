# Every file

One line for each file in the repository. Pictures, fonts and icons are listed as groups. Paths in a table are relative to its heading.

The two folders to know are [`live/`](#live-the-video-pipeline) (worker) and [`web/`](#web-the-app) (what people see); [`server/`](#server-the-api) and
[`client/`](#client-the-cyber-scout-client) come next. `src/` and `tools/*.html` are the research code of the tracker this project started from, and only three files of it are still used.

## Top level

| file | what |
|---|---|
| `README.md` | what this is and how to start |
| `CLAUDE.md` | notes for coding assistants |
| `INSTRUCTIONS.md` | history: walkthrough of the original tracker |
| `LICENSE` | MIT |
| `Dockerfile` | image of the worker, recorder and processors |
| `requirements.txt` | Python packages of the research code in `src/` |
| `.dockerignore` | what stays out of images |
| `.gitignore` | what stays out of git |

### `.github/workflows/`

| file | what |
|---|---|
| `installers.yml` | tests of the installers on Linux, macOS and Windows |
| `client.yml` | tests and builds of the Client for each system |
| `android.yml` | tests and builds of the Android app |

### `docs/`

| file | what |
|---|---|
| `guide/README.md` | start here: the whole system in ten minutes |
| `guide/architecture.md` | services, files, environment variables |
| `guide/pipeline.md` | from video to numbers |
| `guide/strategy.md` | from numbers to predictions and picks |
| `guide/server.md` | the API |
| `guide/web.md` | the web app and the design lab |
| `guide/deploy.md` | running a server |
| `guide/security.md` | the security model |
| `guide/files.md` | this list |
| `DATA.md` | the site's JSON files, for people who want the data |
| `SYNC.md` | the offline copies: contract between server, Client and browser |
| `STRATEGIST_REVIEW.md` | history: the reviews behind the rules for showing numbers |
| `PLAN_UNIVERSAL.md` | history: the plan for sources, setup and accounts |
| `COMPONENTS.md` | history: accuracy measurements of the original tracker |
| `AUTOSCOUT_README.md` | history: about the original tracker |
| `demo.gif` | its demo picture |

## `live/`: the video pipeline

Explained in [pipeline.md](pipeline.md).

| file | what |
|---|---|
| `worker.py` | the worker: watches TBA, tracks matches, builds the site; also the recorder's and processors' entry |
| `process.py` | one video to six robot paths |
| `detector.py` | finds robots in a frame (ONNX) |
| `modelfile.py` | is the detector file whole? |
| `camera.py` | field position to pixel and back |
| `calibrate.py` | fits a camera from AprilTags, points and lines |
| `camcheck.py` | was the camera bumped? Re-aims it before each match |
| `dynpose.py` | camera position in every frame of a program feed; automatic set-up |
| `layout.py` | where field, clock and graphics are in a picture |
| `ocr.py` | reads bumper numbers |
| `fuse.py` | which robot is which team: solves the six paths |
| `identity.py` | robot fixes; the older identity method |
| `integrity.py` | wrong video, substitute robots |
| `fuel.py` | finds and tracks FUEL |
| `shots.py` | who shot, and did it go in |
| `intakes.py` | pickups from the carpet |
| `analytics.py` | robot numbers of a match |
| `enrich.py` | runs FUEL, shots, pickups and numbers for one match |
| `enrich_all.py` | the same for matches already tracked |
| `reprocess.py` | tracks matches again from kept videos |
| `sitev2.py` | site files of a match and a team |
| `coverage.py` | which video numbers may be shown |
| `scouting.py` | team sheets, defense library, `scout.json` |
| `videoplan.py` | picks the video for each match |
| `videos.py` | finds and downloads match videos |
| `sources.py` | video sources, Video setup jobs, link checks |
| `livestream.py` | records a stream and cuts out matches |
| `liveingest.py` | keeps recorders running; hands their clips to the worker |
| `stationcam.py` | driver-station cameras: timing and position |
| `station_ocr.py` | bumper numbers from them |
| `hubcam.py` | checks shots with them |
| `station_export.py` | their data for the replay |
| `proxies.py` | small copies of kept videos |
| `claims.py` | who tracks which match, and the order |
| `runlog.py` | the live log shown under Machines |
| `tba.py` | asks The Blue Alliance |
| `overlay.py` | video with everything drawn on it, for checking |
| `verify_ids.py` | sheet of robot crops, for checking teams by eye |
| `bglabel.py` | robot proposals without a model, for labelling |
| `make_labels.py` | training pictures from event videos (older way) |
| `analytics_demo.py` | runs `analytics.py` on local samples |
| `entrypoint.sh` | start of the worker container |
| `requirements-ytdlp.txt` | pinned yt-dlp |
| `HANDOFF.md` | history: what was measured while the pipeline was built |
| `SPEC_V2.md` | history: plan of the second version |

### `live/field/` and `live/models/`

| file | what |
|---|---|
| `field/rebuilt_rules.json` | periods, points and field geometry of the 2026 game |
| `field/rebuilt_rules.md` | the same in words, with sources |
| `field/2026-rebuilt-welded.csv` | AprilTag positions |
| `field/2026-rebuilt-welded.json` | AprilTag positions, original format |
| `models/ocr/ch_PP-OCRv3_det_infer.onnx` | finds text in a crop |
| `models/ocr/ch_PP-OCRv3_rec_infer.onnx` | reads it |
| `models/ocr/README` | where these two come from |

### `live/strategy/`

Explained in [strategy.md](strategy.md).

| file | what |
|---|---|
| `__init__.py` | makes it a package; one thread for matrix work |
| `data.py` | TBA results and tracked matches as records |
| `model.py` | the robot model: our rating |
| `epa.py` | EPA; TBA and Statbotics requests |
| `sim.py` | match simulator |
| `rank.py` | ranking points and rank projection |
| `baselines.py` | OPR and EPA for comparison |
| `backtest.py` | compares prediction methods |
| `dashboard.py` | `dashboard.json` |
| `matchday.py` | queue card, coverage and backtest of the dashboard |
| `preview.py` | key factors of a match |
| `matchplan.py` | `mp/`: what each robot will probably do |
| `behavior.py` | a team's habits, for `matchplan.py` |
| `timeline.py` | second-by-second path, for `matchplan.py` |
| `district.py` | district points |
| `goals.py` | season odds, `rankings.json`, `schedule.json` |
| `selection.py` | `selection.json` |
| `README.md` | fields of these files |
| `DASHBOARD.md` | fields of `dashboard.json` |

### `live/train/`: the robot detector

| file | what |
|---|---|
| `README.md` | how to train a detector |
| `cstrain.py` | the training command |
| `cstrain_core.py` | its helpers |
| `setup_env.sh` | makes its Python environment |
| `review/server.py` | label review tool |
| `review/index.html` | its page |
| `review/review.js` | its code |
| `review/review.css` | its style |
| `dl.py` | leftover: downloads the first training pictures |
| `pool.py` | leftover: puts them together |
| `r2.sh` | leftover: the second training round |

## `server/`: the API

Explained in [server.md](server.md).

| file | what |
|---|---|
| `main.py` | puts the app together |
| `config.py` | settings from the environment |
| `db.py` | the SQLite database and its tables |
| `deps.py` | session, role and CSRF checks |
| `security.py` | passwords, tokens, keys, sign-in limits |
| `textrules.py` | rules for text people write |
| `audit.py` | the activity log |
| `idempotency.py` | the same change sent twice counts once |
| `syncindex.py` | file lists and bundles for offline copies |
| `readiness.py` | is a competition ready, is the server well |
| `detector.py` | the robot detector file: there, whole, replaced by an upload |
| `mediadisk.py` | the only way to the video disk, so a slow one holds nothing up |
| `jobs.py` | what every machine does and what waits |
| `workerconf.py` | writes the worker's settings file |
| `workerstatus.py` | reads the worker's status |
| `tba.py` | TBA for the API |
| `manage.py` | command line for emergencies: list accounts, reset a password, make an admin |
| `openapi.json` | every endpoint, generated |
| `Dockerfile` | its image |
| `entrypoint.sh` | its start |
| `requirements.txt` | packages |
| `requirements-dev.txt` | packages for the tests |
| `README.md` | how to run and test it |
| `__init__.py` | makes it a package |
| `routers/__init__.py` | the same for the routers |
| `tests/__init__.py` | the same for the tests |

### `server/routers/`

| file | what |
|---|---|
| `auth.py` | sign in and out, first setup, nginx's session check |
| `users.py` | teammates, roles, connection keys |
| `admin.py` | server checks, detector upload, activity log, undo, safety switches |
| `settings.py` | team, TBA key, addresses, worker options |
| `events.py` | competitions |
| `scouting.py` | picklists, notes, robot fixes |
| `sources.py` | video sources, boxes, cameras, video plan |
| `machines.py` | the Machines page |
| `processing.py` | work for helping computers |
| `sync.py` | offline copies |
| `logs.py` | live logs |
| `update.py` | updates and server settings through the host updater |

### `server/tests/`

| file | tests |
|---|---|
| `conftest.py` | shared set-up |
| `test_addresses.py` | the server's addresses |
| `test_auth.py` | sign in, first setup |
| `test_auto_setup_api.py` | automatic camera set-up |
| `test_calib_accept.py` | saving a camera |
| `test_comps.py` | competitions stay separate |
| `test_connect_keys.py` | connection keys |
| `test_data.py` | settings, events, picklists |
| `test_deploy_files.py` | compose file and start scripts |
| `test_detector.py` | uploading the detector |
| `test_hardening.py` | log, undo, limits, text rules |
| `test_jobs.py` | what machines do |
| `test_livestream.py` | recorder status |
| `test_logs.py` | live logs |
| `test_machines.py` | machines and their keys |
| `test_mediadisk.py` | a video disk that hangs |
| `test_notes_ui.py` | notes and "Wrong team?" |
| `test_picklist_merge.py` | picklist changes from two devices |
| `test_processing.py` | helping computers |
| `test_proxies.py` | small video copies |
| `test_readiness.py` | ready or not |
| `test_roles.py` | who may do what |
| `test_server_env.py` | server settings through the updater |
| `test_sources_api.py` | adding sources |
| `test_sync.py` | offline copies |
| `test_update.py` | updates |
| `test_ux_a.py` | processing state, setup messages |
| `test_video_links_api.py` | which links are taken |
| `test_video_mode_api.py` | uploads or livestream only |
| `test_video_plan_api.py` | the video of each match |
| `test_video_setup_flow.py` | setting up an event, step by step |
| `test_web_perf.py` | nginx: caching and headers |

## `web/`: the app

Explained in [web.md](web.md).

| file | what |
|---|---|
| `index.html` | the frame and the list of scripts |
| `app.js` | registry, router, navigation, shared helpers, the words |
| `setup.js` | session, sign-in, roles, first-run setup, my account |
| `dash.js` | Dashboard |
| `brief.js` | what matters about a match or a team |
| `schedule.js` | Schedule and match pages |
| `matchfield.js` | the field drawing of a match |
| `player.js` | the replay |
| `teams2.js` | Teams list, one number of a team |
| `quant.js` | team page, charts |
| `rankings.js` | Rankings, Odds, router of the Picks pages |
| `event.js` | Picklist and Compare |
| `picks.js` | the picklist's data |
| `defense.js` | Defense |
| `notes.js` | Notes, "Wrong team?" |
| `machines.js` | Machines |
| `sources.js` | Video setup |
| `admin.js` | Admin |
| `audit.js` | Activity, Check robots |
| `settings.js` | This device |
| `ready.js` | ready or not, health |
| `jump.js` | search box |
| `pull.js` | copy, share, print, spreadsheet |
| `qr.js` | QR codes |
| `sync.js` | the outbox, the offline layer, connection to a Client |
| `sw.js` | service worker |
| `style.css` | everything but colours |
| `themes.css` | colours of all themes; written by the lab |
| `theme.js` | picks the theme before the page is drawn; written by the lab |
| `fonts.css` | the fallback font |
| `field.jpg` | the field from above |
| `manifest.webmanifest` | makes it installable |
| `nginx.conf` | web server: session check, caching, content rules |
| `Dockerfile` | its image |
| `fonts/*.woff2` | fonts of the themes |
| `icons/*` | app icons |

## `client/`: the Cyber-Scout Client

Explained in [`client/README.md`](../../client/README.md).

| file | what |
|---|---|
| `README.md` | how to install, use and build it |
| `cyberscout_client.py` | the program |
| `.gitignore` | what stays out of git |

### `client/csclient/`

| file | what |
|---|---|
| `__init__.py` | version |
| `app.py` | command line, start |
| `web.py` | the local web server |
| `sync.py` | keeps the copy up to date, sends changes |
| `store.py` | settings, session, waiting changes |
| `mirror.py` | the copied files |
| `net.py` | talks to the server |
| `install.py` | Stop and Uninstall |
| `machine.py` | this computer as a machine of the server |
| `processor.py` | "Help with this computer": takes matches |
| `procrunner.py` | tracks one of them with the server's code |
| `procsetup.py` | sets up Python for that |
| `procnet.py` | speed test |
| `procui.py` | its own page for helping |
| `clipper.py` | Recording only |
| `gpu.py` | can this computer track? |
| `awake.py` | no sleep while helping |
| `util.py` | small helpers |

### `client/build/`

| file | what |
|---|---|
| `build.sh` | builds it on macOS and Linux |
| `build.ps1` | builds it on Windows |
| `cyberscout.spec` | PyInstaller settings |
| `make_bundle.py` | copies `web/` into it |
| `smoke_test.py` | tries a finished build |
| `runtime_check.py` | tries the set-up for tracking |
| `icon.ico` | Windows icon |

### `client/tests/`

| file | what |
|---|---|
| `test_client.py` | copy, changes, local server |
| `test_install.py` | keys, stop, uninstall |
| `test_machine.py` | a computer that helps by itself |
| `test_processor.py` | tracking for the server |
| `fakeserver.py` | a pretend server |
| `fakeprocessing.py` | its work for helping computers |
| `e2e/run_e2e.py` | real API and Client together |
| `e2e/front.py` | a small stand-in for nginx |

## `android/`: the Android app

Explained in [`android/README.md`](../../android/README.md).

| file | what |
|---|---|
| `README.md` | install and build |
| `build.gradle.kts` | build settings of the project |
| `settings.gradle.kts` | names the project and where packages come from |
| `gradle.properties` | options of Gradle |
| `app/build.gradle.kts` | build settings of the app |
| `gradlew` | starts Gradle on macOS and Linux |
| `gradlew.bat` | starts Gradle on Windows |
| `gradle/wrapper/gradle-wrapper.jar` | used by those two |
| `gradle/wrapper/gradle-wrapper.properties` | the Gradle version |
| `.gitignore` | what stays out of git |
| `tools/mock_server.py` | a pretend server for its tests |
| `app/src/main/AndroidManifest.xml` | permissions and screens |
| `app/src/main/java/**/MainActivity.kt` | shows the web app |
| `app/src/main/java/**/SetupActivity.kt` | asks for the server's address |
| `app/src/main/java/**/ServerAddress.kt` | reads addresses |
| `app/src/main/java/**/ConnectionTest.kt` | "Test connection" |
| `app/src/main/java/**/Insets.kt` | room for system bars |
| `app/src/main/res/**` | pictures, layouts, texts and colours |
| `app/src/test/java/**/ServerAddressTest.kt` | addresses |
| `app/src/test/java/**/ConnectionTestTest.kt` | the connection test |
| `app/src/androidTest/java/**/SmokeTest.kt` | start it on a device |

## `deploy/`: servers

Explained in [deploy.md](deploy.md).

| file | what |
|---|---|
| `README.md` | install a server |
| `install.sh` | installer for Linux and macOS |
| `install.ps1` | installer for Windows |
| `push.sh` | install or update a server from a laptop, over ssh |
| `cyber-scout` | the command that looks after a server |
| `docker-compose.yml` | the services |
| `docker-compose.cpu.yml` | for a server without an NVIDIA card |
| `env.example` | the settings file, explained |
| `client-downloads.sh` | what laptops need to install the Client |
| `updater/README.md` | one-click updates |
| `updater/cs-updater.py` | the updater, on the host |
| `updater/cs-updater.service` | runs the updater once |
| `updater/cs-updater.path` | starts it when Admin asks for an update |
| `updater/cs-updater.timer` | starts it every minute |
| `updater/install-updater.sh` | installs it |
| `native/cs-native.sh` | a Linux server without Docker: does what `docker compose` does |
| `macos/README.md` | a server on a Mac without Docker |
| `macos/install-server.sh` | installs that |
| `macos/deploy.sh` | updates it over ssh |
| `tests/test-installers.sh` | checks of all installers |
| `tests/test-server.sh` | installer and server command on a pretend server |
| `tests/test-native.sh` | the install without Docker, for real (throwaway machines only) |
| `tests/test-install.ps1` | the Windows server installer |
| `tests/test-get-client.ps1` | the Windows Client installer |
| `tests/fake-server.sh` | the pretend server |
| `tests/drive.py` | answers an installer's questions |

## `site/`: demo and downloads

Explained in [`site/README.md`](../../site/README.md).

| file | what |
|---|---|
| `README.md` | build and publish it |
| `index.html` | home page |
| `docs.html` | install guide |
| `download.html` | downloads |
| `assets/site.css` | its look |
| `assets/site.js` | menu, light or dark |
| `assets/mode.js` | light or dark before the page is drawn |
| `assets/download.js` | install commands with the site's own address |
| `downloads/README.txt` | what goes into the downloads folder |
| `tools/build_demo.py` | makes the demo |
| `tools/demo/demo-boot.js` | starts the app without a server |
| `tools/demo/demo-tail.js` | says so when a page is not in the demo |
| `tools/demo/demo.css` | its look |
| `tools/get-client.sh.in` | installs the Client on macOS and Linux |
| `tools/get-client.ps1.in` | installs the Client on Windows |
| `tools/nginx.conf` | its web server |
| `tools/publish_downloads.sh` | publishes it |
| `img/*` | pictures |
| `fonts/*` | its font |

## `lab/`: the design lab

Explained in [web.md](web.md#11-the-design-lab).

| file | what |
|---|---|
| `index.html` | the lab |
| `themes.js` | themes |
| `ext/a.js` | more themes and the Notebook layout |
| `ext/a.css` | style of that layout |
| `ext/b.js` | more themes and the Command layout |
| `ext/b.css` | style of that layout |
| `ext/c.js` | more themes and a phone layout |
| `ext/c.css` | style of that layout |
| `ext/d.js` | Sand & Earth, Jet |
| `ext/d.css` | empty place for their style |
| `lab-boot.js` | sets the theme before the page is drawn |
| `lab.js` | the lab's panel |
| `lab.css` | its style and the layouts |
| `gallery.html` | all themes at a glance |
| `phone.html` | a phone-sized frame |
| `tools/site-themes.mjs` | writes the themes into `web/` |
| `tools/port-theme.mjs` | prints one theme |
| `tools/shoot.sh` | screenshots of everything |
| `tools/probe.sh` | does anything run off a phone screen? |
| `tools/selftest.js` | the lab tests itself |
| `api/events.json` | the lab's one event |
| `api/2026wasam/dash/index.json` | its list of dashboards |
| `api/2026wasam/dash/1774195200.json` | the frozen dashboard |
| `app.js` | old copy of `web/app.js` |
| `setup.js` | old copy of `web/setup.js` |
| `dash.js` | old copy of `web/dash.js` |
| `player.js` | old copy of `web/player.js` |
| `event.js` | old copy of `web/event.js` |
| `quant.js` | old copy of `web/quant.js` |
| `teams2.js` | old copy of `web/teams2.js` |
| `schedule.js` | old copy of `web/schedule.js` |
| `rankings.js` | old copy of `web/rankings.js` |
| `defense.js` | old copy of `web/defense.js` |
| `sources.js` | old copy of `web/sources.js` |
| `admin.js` | old copy of `web/admin.js` |
| `audit.js` | old copy of `web/audit.js` |
| `style.css` | old copy of `web/style.css` |
| `fonts.css` | old copy of `web/fonts.css` |
| `field.jpg` | old copy of `web/field.jpg` |
| `fonts/*.woff2` | fonts |
| `shots/*` | screenshots |

## `tests/`: tests of the pipeline and the web app

| file | tests |
|---|---|
| `test_auto_setup.py` | automatic camera set-up |
| `test_behavior.py` | a team's habits |
| `test_brief.py` | match and team briefs |
| `test_calib_robust.py` | camera fits with a bad tag |
| `test_camcheck.py` | bumped cameras |
| `test_cstrain.py` | detector training |
| `test_dynpose.py` | camera per frame |
| `test_fuel_cuts.py` | FUEL across cuts |
| `test_get_client.py` | the Client's installer |
| `test_goals_scale.py` | season odds: units |
| `test_goals_snapshot.py` | season odds: snapshots |
| `test_hub_phases.py` | hub on and off |
| `test_liveingest.py` | stream clips to the worker |
| `test_livestream_only.py` | events without uploads |
| `test_match_pages.py` | Schedule and match pages |
| `test_matchday.py` | queue card |
| `test_matchplan.py` | match plans |
| `test_ocr_device.py` | number reading without a graphics card |
| `test_overlay_layouts.py` | scoreboards on streams |
| `test_process_only.py` | processors |
| `test_qr.py` | QR codes |
| `test_recorder_dvr.py` | recorder after a gap |
| `test_runlog.py` | live log, nothing secret in it |
| `test_site_writes.py` | unchanged files stay untouched |
| `test_source_urls.py` | links and private addresses |
| `test_strategy_contracts.py` | what the strategy numbers promise |
| `test_timeline.py` | second-by-second paths |
| `test_train_review.py` | label review tool |
| `test_undefined_names.py` | misspelled names in the pipeline |
| `test_videoplan.py` | the video of each match |
| `test_web_connect.py` | what people paste on the connection page |
| `test_web_data.py` | picklist, compare, notes |
| `test_web_machines.py` | Machines, Admin, Activity |
| `test_web_shell.py` | addresses, navigation, search, service worker |
| `test_web_teams.py` | Teams and team pages |
| `test_web_video.py` | Video setup |
| `test_worker_comps.py` | several competitions |
| `test_worker_queue.py` | why a match waits |
| `fixtures/web_shell.cjs` | runs the web app's files in node |
| `fixtures/web_sw.cjs` | runs the service worker in node |
| `fixtures/web_outbox.cjs` | runs the outbox in node, page and service worker together |
| `fixtures/*.jpg` | pictures of scoreboards |

## `tools/`

| file | what |
|---|---|
| `priority.py` | puts matches of our next opponents first |
| `helper.py` | tracks matches for a server over ssh, for developers |
| `eval_timeline.py` | measures the play-through model |
| `calib.html` | mark points for a camera fit |
| `label.html` | mark robots |
| `lines.html` | mark straight lines |
| `pair.html` | mark the same robot in two cameras |
| `trace.html` | trace a robot's path |

## `events/2026wasam/`: an example event

| file | what |
|---|---|
| `event.json` | which uploads to use |
| `camera.json` | its camera |
| `calib_input.json` | the points it was made from |
| `station_red.json` | its red driver-station camera |
| `station_blue.json` | its blue one |

## `src/`: the original tracker

From [autoscout](https://github.com/samdev-7/autoscout). The pipeline still uses the first three; the rest is kept for reference and described in `INSTRUCTIONS.md`.

| file | what |
|---|---|
| `track.py` | **used:** joins boxes into pieces of path |
| `fit6.py` | **used:** smooths paths |
| `assign.py` | **used:** joins pieces, looks of robots |
| `appear.py` | what a robot looks like |
| `bench_models.py` | compares detectors |
| `build_final.py` | the final set of training pictures |
| `build_multival.py` | test pictures from many events |
| `calib3d_robust.py` | camera fit with its uncertainty |
| `calib_station_full.py` | full fit of a driver-station camera |
| `solve_station.py` | camera from carpet points and AprilTags |
| `solve_api.py` | one entry to the solvers, for the marking pages |
| `lines_solve.py` | lens from straight lines |
| `carpet.py` | edges of the carpet |
| `plates.py` | pictures of the empty field |
| `ckpt_sweep.py` | which training checkpoint is best |
| `imgsz_sweep.py` | which picture size is best |
| `conf_sweep.sh` | detections at several confidence limits |
| `eval_sweep.sh` | their accuracy |
| `cont640.py` | training continued at a smaller size |
| `fullrun.py` | the long training run |
| `train.py` | a first training run |
| `train_kaggle.py` | training on Kaggle |
| `detect_match.py` | robots in a whole match |
| `project_dets.py` | those boxes as field positions |
| `eval_trace.py` | paths against hand-traced ones |
| `evaluate.py` | the detector on other events |
| `uncertainty.py` | how exact a position is, per camera |
| `extract_frames.py` | frames to label |
| `pair_frames.py` | frames of all cameras at the same moment |
| `trace_frames.py` | frames for tracing |
| `fetch_datasets.py` | downloads the training pictures |
| `prep_val.py` | test set from our labels, in tiles |
| `prep_val_full.py` | the same with whole frames |
| `prep_yolo.py` | training set in tiles |
| `fuse_track.py` | tracker with several cameras |
| `geom.py` | field to picture and back, wide camera |
| `mcam.py` | the same for every camera |
| `write_cams.py` | writes all cameras to one file |
| `render.py` | video of the tracked match |
| `render_cmp.py` | two trackers side by side |
| `show_dets.py` | detections against labels |
| `viz.py` | broadcast next to the field |
| `serve.py` | serves the marking pages |
| `tags_multi.py` | AprilTag corners in all cameras |
| `tags_views.py` | AprilTags for the marking page |

### `src/experiments/`

One-off scripts, not part of anything. `README.md` says how to run one.

| file | what |
|---|---|
| `README.md` | about this folder |
| `aabb_bias.py` | error from upright boxes |
| `click_accuracy.py` | error of a clicked point |
| `distortion_impact.py` | error from ignoring the lens |
| `field_positions.py` | all labelled robots on the field |
| `appear2.py` | another way to describe a robot's looks |
| `crossings.py` | moments where robots cross |
| `link.py` | joins pieces into six paths |
| `pipeline.py` | boxes to six paths, first version |
| `repair.py` | undoes swapped robots |
| `run_assign.py` | runs `assign.py` |
| `run_tracks.py` | runs `track.py` and `fit6.py` |
| `eval_tracks.py` | paths against labels |
| `summary.py` | six paths and their coverage in one picture |
| `audit.py` | checks every data set |
| `source_audit.py` | checks every source video |
| `source_dedupe.py` | removes repeated source videos |
| `dedupe_calib.py` | tunes the search for repeated pictures |
| `dedupe_check.py` | tests that search |
| `dedupe_v2.py` | a finer one |
| `make_pdf.py` | sample pages of a data set |
| `check_labels.py` | are labels plausible? |
| `bench_infer.py` | detector speed by size |
| `bench_mps.py` | graphics speed without loading |
| `check_accel.py` | is the graphics card used? |
| `mosaic_test.py` | training with and without mosaics |
| `speed_test.py` | training speed by settings |
| `smoke.py` | a two-epoch training run |
| `smoke2.py` | the same for a given data set |
| `smoke3.py` | the same, then a test |
| `rate_sampler.sh` | logs training speed |
| `bg_plate.py` | picture of the empty field |
| `broadcast_detect.py` | finds match graphics |
| `layout_scan.py` | broadcast layout of every frame |
| `panel_geom.py` | exact edges of each camera's part |
| `probe_layout.py` | a first look at the layout |
| `top_view.py` | AprilTags marked on one frame |
| `overlay.py` | field lines drawn on match frames |
| `bow_check.py` | how bent are straight edges? |
| `distortion.py` | lens distortion from lines |
| `calib3d.py` | full camera fit |
| `calib_station.py` | driver-station camera from AprilTags only |
| `calibrate.py` | flat field fit |
| `orient_test.py` | which way round is the field? |
| `outliers.py` | which points fit badly |
| `solve_vp.py` | camera from vanishing points |
| `calib_v1.html.bak` | old copy of a marking page |
| `build_arms.py` | two training sets to compare |
| `build_arms2.py` | the same with clean test clips |
| `build_train.py` | first pooled training set |
| `build_train2.py` | the same without repeats |
| `propose.py` | robot boxes from movement and colour |
| `propose2.py` | the same with stricter colours |
| `confound.py` | is it the model or the test set? |
| `eval_field.py` | ranks detectors by field error |
| `miss_analysis.py` | are missed robots random? |
| `make_chart.py` | training chart |
| `fetch2.py` | downloads data sets, second round |
| `fetch3.py` | third round |
| `fetch4.py` | fourth round |
| `probe5.py` | looks at one data set |
| `probe_ds.py` | looks at five data sets |
| `probe_ds2.py` | looks at four more |
| `tag_accum.py` | AprilTags over a whole match |
| `tag_plate.py` | AprilTags on the empty-field picture |
| `tag_probe.py` | can AprilTags be seen at all? |
| `tag_visibility.py` | which AprilTags face a camera |
| `train_ext.py` | training on outside pictures only |
| `go.sh` | starts `fullrun.py` |
| `handoff.sh` | stops one training run and starts `cont640.py` |
| `watch_train.sh` | watches a run |
