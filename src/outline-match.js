// CXO1 is a point -> glyph inverted index. All fields are little-endian.
// Keep the large tables as views on the single decompressed buffer.
function parseOutlineIndex(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = view.getUint32(4, true), points = view.getUint32(8, true), hits = view.getUint32(12, true);
  if (view.getUint32(0) !== 0x43584f31 || n !== 30373 || points !== 669730 ||
      hits !== 1878380 || bytes.length !== 16 + 5 * n + 6 * points + 2 * hits ||
      new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) throw Error('轮廓索引格式无效');
  let offset = bytes.byteOffset + 16;
  function field(type, size) {
    const values = new type(bytes.buffer, offset, size);
    offset += values.byteLength;
    return values;
  }
  const targets = field(Uint32Array, n), keys = field(Uint32Array, points);
  const counts = field(Uint16Array, points), owners = field(Uint16Array, hits);
  const sizes = field(Uint8Array, n), start = new Uint32Array(points + 1);
  let key = 0;
  for (let i = 0; i < points; i++) {
    key += keys[i];
    if ((i && !keys[i]) || key > 0xffffffff) throw Error('轮廓端点顺序无效');
    keys[i] = key;
    start[i + 1] = start[i] + counts[i];
  }
  if (start[points] !== hits) throw Error('轮廓索引长度无效');
  return {targets, keys, start, owners, sizes};
}

// One matcher per document. Only glyphs sharing a point can have a nonzero
// score. Reuse the scratch arrays between synchronous queries.
function outlineMatcher({targets, keys, start, owners, sizes}) {
  const hits = new Uint16Array(targets.length), touched = new Uint16Array(targets.length);
  return points => {
    // A reference has at most 232 points. Above this bound even complete
    // overlap cannot reach the minimum Jaccard similarity.
    if (!points || points.length < 4 || points.length > 232 / 0.85) return null;
    let count = 0;
    for (const point of points) {
      let lo = 0, hi = keys.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (keys[mid] < point) lo = mid + 1;
        else hi = mid;
      }
      if (keys[lo] !== point) continue;
      for (let i = start[lo]; i < start[lo + 1]; i++) {
        const id = owners[i];
        if (hits[id]++ === 0) touched[count++] = id;
      }
    }
    let best = 0, second = 0, common = 0, winner = -1;
    for (let i = 0; i < count; i++) {
      const id = touched[i], overlap = hits[id];
      hits[id] = 0;
      const score = overlap / (sizes[id] + points.length - overlap);
      if (score > best) {
        second = best;
        best = score;
        winner = id;
        common = overlap;
      } else if (score > second) second = score;
    }
    // Zero denotes an ambiguous CID. Never silently promote the runner-up.
    if (common < 4 || best < 0.85 || best - second < 0.12 || !targets[winner]) return null;
    return {method:'outline', reliable:true, ch:String.fromCodePoint(targets[winner]),
      common, similarity:best, second};
  };
}

let outlineTask;
function loadOutlineMatcher() {
  if (!outlineTask) {
    outlineTask = inflate(fromBase64(PACKED_OUTLINES), 'gzip', 7927021)
      .then(parseOutlineIndex).then(outlineMatcher).catch(() => {
        console.warn('[超星字体校正] 轮廓索引不可用，改用灰度识别。');
        return null;
      });
  }
  return outlineTask;
}
