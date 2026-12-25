"""Is the robot detector (robot.onnx) there and whole? Standard library only: the tracker asks before it takes a match
(live/worker.py), the server before it says tracking can run or hands the file on (server/detector.py)."""
import os

MIN_BYTES = 1 << 20           # (a detector's weights are tens of MB)
_seen: dict = {}              # path -> ((size, mtime), problem)


def _varint(b, i):
    n = shift = 0
    while True:
        n |= (b[i] & 0x7F) << shift
        i += 1
        if b[i - 1] < 0x80: return n, i
        shift += 7


def _whole(p, size) -> bool:
    """An ONNX file is one protobuf message: its fields (format version = 1, graph = 7 with the weights) must follow each
    other to exactly the end of the file. A half copy, a web page or a zip doesn't get there."""
    seen, off = set(), 0
    with open(p, "rb") as f:
        for _ in range(100000):
            if off >= size: break
            f.seek(off)
            b = f.read(20)
            try:
                tag, i = _varint(b, 0)
                if tag & 7 == 2: n, i = _varint(b, i)
                elif tag & 7 == 0: _, i = _varint(b, i); n = 0
                else: n = {1: 8, 5: 4}[tag & 7]
            except (IndexError, KeyError):
                return False
            seen.add(tag >> 3)
            off += i + n
    return off == size and {1, 7} <= seen


def problem(p):
    """None: the file can be used; else 'missing' or 'damaged' (cut off, or something else under its name)."""
    try:
        st = os.stat(p)
        k = (st.st_size, st.st_mtime_ns)
        if _seen.get(p, (None,))[0] != k:
            ok = os.path.isfile(p) and MIN_BYTES <= st.st_size and _whole(p, st.st_size)
            _seen[p] = (k, None if ok else "damaged")
        return _seen[p][1]
    except FileNotFoundError:
        return "missing"
    except OSError:
        return "damaged"
