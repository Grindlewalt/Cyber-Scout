"""The videos live on their own disk (cfg.MEDIA), often a network one. When that hangs, a read or even a stat never comes
back, and the threads that answer every page and /auth/check are few: none of them may touch it.

    look(key, fn)   for pages that only want to know something about the videos: fn runs in a thread of its own and is
                    waited for shortly; while the disk hangs the last answer is given at once
    @route          for routes that work on the videos (clips for helping machines): their own few threads, and a plain 503
                    while the disk hangs"""
import functools, os, threading, time

import anyio
from fastapi import HTTPException

from .config import cfg

HANGS = "the server's video disk doesn't answer. It is tried again by itself; if this goes on, somebody should check that disk"
WAIT_S = 1.0            # a page waits this long for a look
HANG_S = 3.0            # the disk hasn't answered the simplest question for this long: it hangs
PROBE_S = 5.0           # ... which is asked this often, while anyone wants something from the disk
_looks, _lock = {}, threading.Lock()
_threads = anyio.CapacityLimiter(8)


class _Look:
    started = at = value = error = None

    def __init__(self):
        self.done = threading.Event()


def _start(key, fn, every=0.0) -> _Look:
    """The look at `key`: the one under way, else a new one (when the last answer is older than `every`)."""
    def run():
        try:
            v, e = fn(), None
        except Exception as x:
            v, e = None, x
        with _lock:
            k.value, k.error, k.at, k.started = v, e, time.monotonic(), None
        k.done.set()
    with _lock:
        k = _looks.setdefault(key, _Look())
        if k.started is None and (k.at is None or time.monotonic() - k.at >= every):
            k.done.clear()
            k.started = time.monotonic()
            threading.Thread(target=run, daemon=True, name="mediadisk").start()
    return k


def _out(k):
    t = k.started
    return time.monotonic() - t if t is not None else 0.0


def hangs() -> bool:
    """Never waits: asks the disk in the background and says whether the last question is still open."""
    return _out(_start((cfg.MEDIA, "probe"), lambda: os.statvfs(cfg.MEDIA), PROBE_S)) > HANG_S      # (never cached by the OS)


def look(key, fn, default=None, wait=WAIT_S):
    """fn()'s answer; while the disk doesn't give one, the last answer, `default` before there was any. Errors are fn's own."""
    key = (cfg.MEDIA, *key)
    if hangs():
        k = _looks.get(key)
    else:
        k = _start(key, fn)
        with _lock:                                        # one slow look is waited for once, not once per page part
            slow = any(_out(x) > WAIT_S for x in _looks.values())
        k.done.wait(0.05 if slow else wait)
    if k is None or k.at is None:
        return default
    if k.error is not None:
        raise k.error
    return k.value


async def run(fn, *a, **kw):
    """fn in the few threads that may wait for the disk."""
    if hangs():
        raise HTTPException(503, HANGS)
    return await anyio.to_thread.run_sync(functools.partial(fn, *a, **kw), limiter=_threads)


def route(fn):
    @functools.wraps(fn)
    async def call(*a, **kw):
        return await run(fn, *a, **kw)
    return call
