"""A file source saved in a container (/media/..., /data/...) still works on a server without Docker, and nothing else opens up."""
import os, sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "live"))
import sources as S  # noqa: E402


@pytest.fixture
def here(tmp_path, monkeypatch):
    for n in ("media", "data"):
        (tmp_path / n).mkdir()
        monkeypatch.setenv(n.upper(), str(tmp_path / n))
    monkeypatch.delenv("CS_SOURCE_ROOTS", raising=False)
    (tmp_path / "media" / "q1.mp4").write_bytes(b"x")
    return tmp_path


def test_a_path_from_a_container_means_the_same_file(here):
    want = str(here / "media" / "q1.mp4")
    assert S.media_ok("/media/q1.mp4") == want
    assert S.setup_media("2026demo", dict(kind="file", url="/media/q1.mp4")) == (want, "file")
    assert S.media_ok(want) == want
    assert S.local_path("/data/x.mp4") == str(here / "data" / "x.mp4")


@pytest.mark.parametrize("p", ["/media/../etc/passwd", "/etc/passwd", "/mediax/q1.mp4", "/media/../../data.db"])
def test_nothing_else_opens(here, p):
    with pytest.raises(ValueError):
        S.media_ok(p)


def test_a_link_out_of_the_folder_is_refused(here):
    os.symlink("/etc/passwd", here / "media" / "l.mp4")
    with pytest.raises(ValueError):
        S.media_ok("/media/l.mp4")


def test_what_is_saved_stays_as_typed(here):
    assert S.classify_url("/media/q1.mp4")["url"] == "/media/q1.mp4"


def test_nothing_changes_in_a_container(monkeypatch):
    monkeypatch.setenv("MEDIA", "/media"); monkeypatch.setenv("DATA", "/data")
    assert S.local_path("/media/q1.mp4") == "/media/q1.mp4" and S.media_ok("/media/q1.mp4") == "/media/q1.mp4"
