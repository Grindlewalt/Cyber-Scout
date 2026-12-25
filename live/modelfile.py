"""Is the robot detector (robot.onnx) there, whole and one that can find robots? Standard library only: the tracker asks before
it takes a match (live/worker.py), the server before it says tracking can run or hands the file on (server/detector.py)."""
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


def _fields(f, off, end):
    """(number, offset, length, value) of every field of the protobuf message f[off:end]; ValueError: it isn't a whole one."""
    for _ in range(100000):
        if off >= end: break
        f.seek(off)
        b = f.read(20)
        v = None
        try:
            tag, i = _varint(b, 0)
            if tag & 7 == 2: n, i = _varint(b, i)
            elif tag & 7 == 0: v, i = _varint(b, i); n = 0
            else: n = {1: 8, 5: 4}[tag & 7]
        except (IndexError, KeyError):
            raise ValueError("no protobuf") from None
        if not tag >> 3: raise ValueError("no protobuf")
        yield tag >> 3, off + i, n, v
        off += i + n
    if off != end: raise ValueError("cut off")


def _whole(f, size) -> bool:
    """An ONNX file is one protobuf message: its fields (format version = 1, graph = 7 with the weights) must follow each
    other to exactly the end of the file. A half copy, a web page or a zip doesn't get there."""
    try:
        return {1, 7} <= {k for k, *_ in _fields(f, 0, size)}
    except ValueError:
        return False


def _output(f, size):
    """The sizes of the graph's first output, the one live/detector.py reads (None: left open); None: the file doesn't say."""
    part = lambda at, k: next(((o, o + n) for j, o, n, _ in _fields(f, *at) if j == k), None)
    at = (0, size)
    try:
        for k in (7, 12, 2, 1, 2):                             # graph, output, type, tensor_type, shape
            at = part(at, k)
            if at is None: return None
        ns = [next((v for j, _, _, v in _fields(f, o, o + n) if j == 1), None) for k, o, n, _ in _fields(f, *at) if k == 1]
        return [n if n and n < 1 << 63 else None for n in ns]      # (some exporters write an open size as 0 or -1)
    except ValueError:
        return None


def _boxes(out) -> bool:
    """Can this output be what live/detector.py decodes, (1, 4 + classes, N): x, y, width, height and a score for each of N
    boxes?  Only what the file itself rules out is a no (another number of sizes, no room for a score, sides swapped)."""
    if not out: return True
    if len(out) != 3: return False
    k, n = out[1:]
    return n is None if k is None else k >= 5 and (n is None or n >= k)


def problem(p):
    """None: the file can be used; else 'missing', 'damaged' (cut off, or something else under its name) or 'other' (a whole
    model, but what it gives out can't be robot boxes: every match would be tracked without a robot)."""
    try:
        st = os.stat(p)
        k = (st.st_size, st.st_mtime_ns)
        if _seen.get(p, (None,))[0] != k:
            why = "damaged"
            if os.path.isfile(p) and MIN_BYTES <= st.st_size:
                with open(p, "rb") as f:
                    if _whole(f, st.st_size): why = None if _boxes(_output(f, st.st_size)) else "other"
            _seen[p] = (k, why)
        return _seen[p][1]
    except FileNotFoundError:
        return "missing"
    except OSError:
        return "damaged"
