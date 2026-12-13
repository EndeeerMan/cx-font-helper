"""Generate the local inverted endpoint index from the pinned Adobe CN data."""
from array import array
from collections import defaultdict
from hashlib import sha256
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'test'))
from outline_map import SourceHan, RecordingPen, preferred_text


def little(values):
    if sys.byteorder != 'little':
        values.byteswap()
    return values.tobytes()


def main():
    font = SourceHan()  # verifies hashes of the original CIDFont and Unicode CMap
    by_cid = defaultdict(list)
    for cp, cid in font.cmap.items():
        by_cid[cid].append(cp)
    # Keep ambiguous CIDs in the competition, including for runner-up scores.
    targets, sizes = array('I'), array('B')
    postings = defaultdict(list)
    for index, (cid, codes) in enumerate(sorted(by_cid.items())):
        pen = RecordingPen()
        font.glyph(cid).draw(pen)
        points = {args[-1] for op, args in pen.value if args}
        targets.append(preferred_text(codes) or 0)
        sizes.append(len(points))
        for x, y in points:
            if not (-32768 <= x <= 32767 and -32768 <= y <= 32767):
                raise ValueError('Endpoint out of range')
            postings[((x & 65535) << 16) | (y & 65535)].append(index)

    # Sorted point keys and postings lengths are stored as deltas/counts.
    # Separate lanes let gzip compress the long runs of small deltas.
    keys, counts, owners = array('I'), array('H'), array('H')
    last = 0
    for key, ids in sorted(postings.items()):
        keys.append(key - last)
        last = key
        counts.append(len(ids))
        owners.extend(ids)
    dims = len(targets), len(keys), len(owners)
    if dims != (30373, 669730, 1878380) or sum(sizes) != len(owners):
        raise ValueError('Unexpected outline coverage')
    data = (struct.pack('<4sIII', b'CXO1', *dims) + little(targets) +
            little(keys) + little(counts) + little(owners) + little(sizes))
    (ROOT / 'outline_ref.bin').write_bytes(data)
    print('CXO1:', dims, len(data), 'bytes', sha256(data).hexdigest())


if __name__ == '__main__':
    main()
