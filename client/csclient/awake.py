"""Keep this computer awake while it helps: a laptop that falls asleep drops the match it tracks and the stream it
records.  macOS: caffeinate; Windows: SetThreadExecutionState; Linux: systemd-inhibit.  Each ends by itself when this
program ends, however it ends.  Only against falling asleep when idle: closing the lid still puts a laptop to sleep
(the page says so)."""
import logging
import os
import shutil
import subprocess
import sys
import threading

log = logging.getLogger("cyberscout.awake")

ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001


class _WindowsHold:
    """SetThreadExecutionState holds for as long as the thread that called it lives: a thread that only waits."""

    def __init__(self, call=None):
        self.call = call or self._kernel32
        self.done = threading.Event()
        self.t = threading.Thread(target=self._run, name="awake", daemon=True)
        self.t.start()

    @staticmethod
    def _kernel32(flags):
        import ctypes
        return ctypes.windll.kernel32.SetThreadExecutionState(ctypes.c_uint(flags))

    def _run(self):
        if not self.call(ES_CONTINUOUS | ES_SYSTEM_REQUIRED):
            log.warning("Windows refused to stay awake while helping")
        self.done.wait()
        self.call(ES_CONTINUOUS)

    def end(self):
        self.done.set()


class _ProcessHold:
    """A helper program that keeps the computer awake until it ends; it ends when its stdin (us) closes."""

    def __init__(self, cmd, popen):
        self.p = popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def end(self):
        try:
            self.p.stdin.close()
            self.p.terminate()
            self.p.wait(5)
        except (OSError, subprocess.SubprocessError):
            pass


def command(platform=None, pid=None, which=shutil.which):
    """The helper command of this system, or None (Windows needs none; elsewhere: nothing to use)."""
    plat = platform or sys.platform
    if plat == "darwin":
        c = which("caffeinate")
        return [c, "-i", "-w", str(pid or os.getpid())] if c else None
    if plat.startswith("linux"):
        c = which("systemd-inhibit")
        return [c, "--what=idle:sleep", "--who=Cyber-Scout Client", "--why=Helping to process matches",
                "--mode=block", "cat"] if c else None
    return None


class KeepAwake:
    """set(True) / set(False), from any thread, as often as you like."""

    def __init__(self, platform=None, popen=subprocess.Popen, winapi=None, which=shutil.which):
        self.platform, self.popen, self.winapi, self.which = platform or sys.platform, popen, winapi, which
        self.lock = threading.Lock()
        self.hold = None
        self.failed = False                     # nothing here can do it: don't try before every match

    @property
    def on(self):
        return self.hold is not None

    def set(self, want):
        with self.lock:
            if want and self.hold is None and not self.failed:
                try:
                    if self.platform.startswith(("win", "cygwin")):
                        self.hold = _WindowsHold(self.winapi)
                    else:
                        cmd = command(self.platform, which=self.which)
                        if not cmd:
                            raise OSError("no caffeinate / systemd-inhibit here")
                        self.hold = _ProcessHold(cmd, self.popen)
                    log.info("keeping this computer awake while it helps")
                except (OSError, ValueError) as e:
                    self.failed = True
                    log.info("can't keep this computer awake: %s", e)
            elif not want and self.hold is not None:
                h, self.hold = self.hold, None
                h.end()
                log.info("this computer may sleep again")
