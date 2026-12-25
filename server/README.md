# server

The api: accounts, notes, picklists, video set-up, machines, and the record of who changed what. FastAPI with SQLite. How it
works, what each group of endpoints is for and how to add one: [docs/guide/server.md](../docs/guide/server.md). Who may do what
and how it is protected: [docs/guide/security.md](../docs/guide/security.md).

## Run and test

From the top of the repository:

```bash
python3 -m venv .venv && .venv/bin/pip install -r server/requirements-dev.txt
.venv/bin/python -m pytest -q server/tests
DATA=/tmp/cs .venv/bin/uvicorn server.main:app --port 8000        # only the api; the setup code is in /tmp/cs/setup-code.txt
```

Always one process: the limits on sign-ins and changes are kept in memory. The web app needs nginx in front (`web/nginx.conf`), so
run the whole thing in Docker: [deploy/README.md](../deploy/README.md).

## The schema

`server/openapi.json` lists every endpoint with its fields. After changing one, write it again:

```bash
DATA=$(mktemp -d) .venv/bin/python -c "import json, server.main as m; json.dump(m.app.openapi(), open('server/openapi.json', 'w'), indent=1)"
```

A running server shows the same to admins at `/app/v1/openapi.json`. There is no Swagger page.

## From a terminal on the server

```bash
cyber-scout password                 # the accounts
cyber-scout password <username>      # prints a new password, ends their sessions
docker compose exec api python -m server.manage make-admin <username>       # in the Cyber-Scout folder
```

## Files

`main.py` puts it together. `config.py` settings from the environment, `db.py` tables, `deps.py` sessions and roles, `security.py`
hashes and limits, `audit.py` the log, `idempotency.py` changes sent twice, `textrules.py` what text is allowed, `tba.py` The Blue
Alliance, `workerconf.py` settings for the worker, `workerstatus.py`, `jobs.py` and `readiness.py` what the machines are doing and
whether an event is ready, `mediadisk.py` the only way pages look at the videos' disk, `detector.py` the robot detector file, `syncindex.py` files for offline copies, `manage.py` the commands above, `routers/` the endpoints.
