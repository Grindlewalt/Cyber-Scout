"""The files a server is started with: things that must stay as they are, because nothing else would notice (there is no
Docker and no nginx where these tests run)."""
import os, re

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def read(*p):
    with open(os.path.join(ROOT, *p), encoding="utf-8") as f:
        return f.read()


def service(name):
    """One service's block of docker-compose.yml, as text without comments."""
    m = re.search(rf"^  {re.escape(name)}:\n((?:    .*\n|\s*\n)+)", re.sub(r"(?m)^\s*#.*\n|\s+#.*$", "", read("deploy", "docker-compose.yml")), re.M)
    assert m, name
    return m.group(1)


def test_the_api_may_write_the_video_folder():
    """Clips that other computers cut and the videos people upload are saved by the api: read-only here means every one of
    them fails with an error 500."""
    vols = re.findall(r"^      - (\S+)$", service("api"), re.M)
    assert "${MEDIA_DIR:-./data/media}:/media" in vols, vols


def test_every_tracking_job_knows_its_card():
    for i in (0, 1):
        s = service(f"processor-gpu{i}")
        assert f'HOST_GPU: "{i}"' in s
        assert f"${{PROCESSOR_GPU{i}_DRIVER:-${{PROCESSOR_GPU_DRIVER:-${{GPU_DRIVER:-nvidia}}}}}}" in s
        assert re.search(rf"\$\{{PROCESSOR_GPU{i}_ID:-", s) and f"${{PROCESSORS_GPU{i}:-0}}" in s


def test_only_the_web_container_is_reachable_from_outside():
    for name in ("api", "worker", "recorder", "processor-gpu0", "processor-gpu1"):
        assert "ports:" not in service(name), name
    assert "docker.sock" not in read("deploy", "docker-compose.yml")
    assert "./data/downloads:/usr/share/nginx/html/downloads:ro" in service("web")


NGINX = re.sub(r"(?m)^\s*#.*$", "", read("web", "nginx.conf"))


def location(head):
    """A location block with the ones inside it."""
    i = NGINX.index(f"location {head} {{")
    depth, j = 0, NGINX.index("{", i)
    for k in range(j, len(NGINX)):
        depth += {"{": 1, "}": -1}.get(NGINX[k], 0)
        if depth == 0:
            return NGINX[j + 1:k]


def test_nginx_braces():
    assert NGINX.count("{") - len(re.findall(r'"[^"\n]*\{[^"\n]*"', NGINX)) == NGINX.count("}") - len(re.findall(r'"[^"\n]*\}[^"\n]*"', NGINX))


def test_guessing_is_slowed_down():
    """A password, an invite link and a machine code are all somebody guessing until it fits."""
    for path in ("/app/v1/auth/login", "/app/v1/auth/key-login", "/app/v1/machines/join"):
        b = location(f"= {path}")
        assert "limit_req zone=" in b and "proxy_pass" in b, path


@pytest.mark.parametrize("name,served", [
    ("cyberscout-client-macos-arm64", True), ("cyberscout-client-windows-x64.exe", True), ("cyberscout-android.apk", True),
    ("get-client.sh", True), ("get-client.ps1", True), ("SHA256SUMS", True), ("VERSION", True), ("README.txt", True),
    ("robot.onnx", False), ("cyberscout-src.tar.gz", False), ("install.sh", False), ("app.db", False), (".env", False),
    ("cyberscout-client-x/../../../etc/passwd", False)])
def test_downloads_hands_out_the_client_and_nothing_else(name, served):
    b = location("^~ /downloads/")
    allowed = re.findall(r"location ~ (\S+) \{", b)
    assert allowed and re.search(r"return 404;\s*$", b.strip())
    assert any(re.search(rx.strip('"'), "/downloads/" + name) for rx in allowed) is served


def test_the_detector_fits_through():
    """PUT /admin/detector: up to 300 MB, and never through the web container's 64 MB of scratch room."""
    b = location("= /app/v1/admin/detector")
    assert "client_max_body_size 300m;" in b and "proxy_request_buffering off;" in b and "proxy_pass $api;" in b
    assert "client_max_body_size 25m;" in location("^~ /app/v1/")


def test_the_updater_knows_what_the_api_is_built_from():
    """The update page says what gets rebuilt from this list; it has to follow server/Dockerfile."""
    built = read("server", "Dockerfile").split("\nFROM ")[-1]
    copied = [w for line in re.findall(r"^COPY (?!--from)(.+) \S+$", built, re.M) for w in line.split()]
    assert "server/" in copied and "live/" in copied
    paths = re.search(r"^API_PATHS = \((.*?)\)", read("deploy", "updater", "cs-updater.py"), re.M).group(1)
    known = re.findall(r'"([^"]+)"', paths)
    for c in copied:
        assert any(c == k or c.startswith(k) for k in known), c
