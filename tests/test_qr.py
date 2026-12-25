"""web/qr.js: its codes decode to the same text, read back by OpenCV (an independent reader), for every length an invite link
or a connection key can have. Needs node (skipped without it)."""
import json, shutil, subprocess
from pathlib import Path

import pytest

cv2 = pytest.importorskip("cv2")
import numpy as np  # noqa: E402

QR = Path(__file__).resolve().parents[1] / "web" / "qr.js"
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(not NODE, reason="needs node")
RUN = ("globalThis.window = globalThis; require('vm').runInThisContext(require('fs').readFileSync(process.argv[1], 'utf8'));"
       "const t = JSON.parse(require('fs').readFileSync(0, 'utf8')); process.stdout.write(JSON.stringify(t.map(x => CS.qr.matrix(x))))")
LINK = "https://scout.example.org/#/connect?k=7KQ2-M9XA-P4HD-W8NE"


def codes(texts):
    r = subprocess.run([NODE, "-e", RUN, str(QR)], input=json.dumps(texts), capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def read(m, px=6):
    a = np.pad(np.array(m, np.uint8), 4)                              # the quiet zone CS.qr draws
    img = cv2.resize((1 - a) * 255, None, fx=px, fy=px, interpolation=cv2.INTER_NEAREST)
    # OpenCV's older finder misses some clean codes, also ones its own encoder made (version 9, 16-19); the newer one doesn't
    for det in (getattr(cv2, "QRCodeDetectorAruco", cv2.QRCodeDetector), cv2.QRCodeDetector):
        t = det().detectAndDecode(img)[0]
        if t:
            return t
    return ""


def test_links_and_keys_read_back():
    texts = [LINK, "http://192.168.1.20:7560/#/connect?k=7KQ2-M9XA-P4HD-W8NE", "cyberscout:http://192.168.1.20:7560#7KQ2-M9XA-P4HD-W8NE", "x",
             "Équipe 4911 → ok"]
    for t, m in zip(texts, codes(texts)):
        assert read(m) == t


def test_every_size_up_to_300_characters_reads_back():
    texts = [(LINK + "&n=" + "Ab3-" * 80)[:n] for n in range(60, 301, 7)]
    bad = [len(t) for t, m in zip(texts, codes(texts)) if read(m) != t]
    assert not bad, bad
    sizes = {len(m) for m in codes([t for t in texts if len(t) <= 200])}
    assert max(sizes) <= 57                                           # 200 characters: version 10, still easy to scan on a phone


def test_dirt_on_the_code_is_corrected():
    m = codes([LINK])[0]
    n = len(m)
    for y in range(n // 2, n // 2 + 4):
        for x in range(n // 2, n // 2 + 4):
            m[y][x] ^= 1
    assert read(m) == LINK
