"""The robot detector (robot.onnx): the one file tracking needs that isn't part of the code. Is it there and whole, and a new
one from the browser (PUT /admin/detector) or a helping machine's download (GET /processing/pipeline/model.onnx)?"""
import os, shutil

from live import modelfile

from .config import cfg

MAX_BYTES = 300 << 20


def path():
    return os.environ.get("MODEL") or os.path.join(cfg.DATA, "models", "robot.onnx")


def problem(p=None) -> str | None:
    """None: the file can be used; else 'missing', 'damaged' (cut off, or something else under its name) or 'other' (another kind of model)."""
    return modelfile.problem(p or path())


def install(tmp):
    """The checked file `tmp` (same folder) becomes the detector; the one before it stays next to it as robot.onnx.prev."""
    dst = path()
    if problem(dst) is None:                               # (a broken one isn't worth the last good copy)
        keep = dst + ".prev"
        if os.path.exists(keep): os.remove(keep)
        try:
            os.link(dst, keep)
        except OSError:
            shutil.copyfile(dst, keep)
    os.replace(tmp, dst)
