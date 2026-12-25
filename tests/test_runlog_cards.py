"""Without Docker nvidia-smi shows every card of the machine: a service's log lists only its own, numbered as in a container."""
import os, sys, types

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "live"))
import runlog  # noqa: E402

CARDS = {"0": "0, NVIDIA GeForce RTX 3060 Ti, 5, 300, 8192", "1": "1, NVIDIA GeForce RTX 3060, 90, 700, 12288"}


@pytest.mark.parametrize("own,want", [(None, [(0, "3060 Ti"), (1, "3060")]), ("1", [(0, "3060")]), ("0,1", [(0, "3060 Ti"), (1, "3060")]), ("1,0", [(0, "3060"), (1, "3060 Ti")])])
def test_only_its_own_cards(monkeypatch, own, want):
    def run(cmd, **_):
        ids = cmd[cmd.index("-i") + 1].split(",") if "-i" in cmd else ["0", "1"]
        return types.SimpleNamespace(returncode=0, stdout="\n".join(CARDS[i] for i in sorted(ids)))
    monkeypatch.setattr(runlog.shutil, "which", lambda _: "nvidia-smi")
    monkeypatch.setattr(runlog.subprocess, "run", run)
    monkeypatch.setitem(runlog._GPU, "at", 0.0)
    if own is None:
        monkeypatch.delenv("CS_CARDS", raising=False)
    else:
        monkeypatch.setenv("CS_CARDS", own)
    got = [(g["index"], g["name"].replace("NVIDIA GeForce RTX ", "")) for g in runlog.gpu_stats(now=1e9)]
    assert sorted(got) == sorted(want)
