"""Which files count as the robot detector (live/modelfile.py): a whole ONNX file whose output can be robot boxes.  Everything
the file leaves open stays allowed: refusing a detector that works would stop the tracking of a whole competition."""
import glob
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "live"))

import modelfile as M  # noqa: E402


def vi(n):
    out = b""
    while n > 127: out += bytes([n & 127 | 128]); n >>= 7
    return out + bytes([n])


def ld(k, b): return vi(k << 3 | 2) + vi(len(b)) + b                                   # a field with a length
def num(k, n): return vi(k << 3) + vi(n)


def value(name, shape):
    """ValueInfoProto; a size: a number, a name (left open) or None (nothing written); shape None: no shape at all"""
    dims = b"".join(ld(1, b"" if d is None else ld(2, d.encode()) if isinstance(d, str) else num(1, d)) for d in shape or ())
    return ld(1, name.encode()) + ld(2, ld(1, num(1, 1) + (b"" if shape is None else ld(2, dims))))


def onnx(*outputs):
    """input -> Identity -> every output, and 1.5 MB of weights nobody uses"""
    node = b"".join(ld(1, ld(1, b"x") + ld(2, b"y%d" % i) + ld(4, b"Identity")) for i in range(len(outputs)))
    weights = ld(5, num(1, 3 << 17) + num(2, 1) + ld(8, b"w") + ld(9, bytes(3 << 19)))
    g = node + ld(2, b"g") + weights + ld(11, value("x", outputs[0] if outputs else None)) + b"".join(ld(12, value(f"y{i}", s)) for i, s in enumerate(outputs))
    return num(1, 8) + ld(7, g) + ld(8, ld(1, b"") + num(2, 17))


@pytest.mark.parametrize("shapes", [
    [(1, 5, 14280)],                                       # ours: x, y, w, h, robot
    [(1, 6, 14280)], [("batch", 5, "anchors")], [(1, 5, None)],
    [(1, "a", "b")], [None], [()], []])                    # the file doesn't say
def test_a_detector_counts(tmp_path, shapes):
    p = tmp_path / "robot.onnx"; p.write_bytes(onnx(*shapes))
    assert M.problem(str(p)) is None


@pytest.mark.parametrize("shapes", [
    [(1, 300, 6)],                                         # YOLO exported with its own box filter: the decoder would read it sideways
    [(1, 1000)], [(1, 1, 640, 640)], [(1, 4, 14280)], [(None, None, 6625)], [((1 << 64) - 1, (1 << 64) - 1, 6625)]])
def test_another_kind_of_model_does_not(tmp_path, shapes):
    p = tmp_path / "robot.onnx"; p.write_bytes(onnx(*shapes))
    assert M.problem(str(p)) == "other"
    p.write_bytes(onnx((1, 5, 14280))); assert M.problem(str(p)) is None                # (looked at again when the file changes)
    p.write_bytes(onnx(*shapes)[:-9]); assert M.problem(str(p)) == "damaged"


def test_the_repos_text_readers_are_whole_but_no_detector():
    ms = glob.glob(os.path.join(ROOT, "live", "models", "**", "*.onnx"), recursive=True)
    assert ms and {M.problem(m) for m in ms} == {"other"}


def test_what_counts_is_what_the_tracker_reads(tmp_path):
    """the synthetic files above are real ones to ONNX Runtime, and it reads the same sizes"""
    ort = pytest.importorskip("onnxruntime")
    p = tmp_path / "robot.onnx"; p.write_bytes(onnx((1, 5, 20)))
    out = ort.InferenceSession(str(p), providers=["CPUExecutionProvider"]).get_outputs()[0]
    with open(p, "rb") as f: assert M._output(f, os.path.getsize(p)) == out.shape == [1, 5, 20]
