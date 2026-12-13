// The reference is the OCS FRB2 table captured from its local cache, packed by build.cjs.
// No remote requests or page text are used to build this table.
function fromBase64(s) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s);
  const str = atob(s);
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i);
  return bytes;
}

async function inflate(bytes, type, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(type)).getReader();
  const out = new Uint8Array(limit);
  let used = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (used + value.length > limit) throw Error('解压长度超出限制');
      out.set(value, used);
      used += value.length;
    }
    if (used !== limit) throw Error('解压长度不符');
    return out;
  } finally {
    reader.releaseLock();
  }
}

// Reconstruct only the sfnt tables required by our local readers. A damaged
// optional outline table must not prevent us from reading cmap for Canvas.
async function unpackWoff(bytes, outlines) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const count = view.getUint16(12);
  const end = 44 + 20 * count;
  if (count > 512 || end > bytes.length) throw Error('WOFF 目录无效');
  const tables = [];
  for (let i = 0; i < count; ++i) {
    const p = 44 + 20 * i, tag = view.getUint32(p);
    if (outlines && tag === 0x67766172) throw Error('可变字体不匹配静态轮廓');
    if (tag !== 0x636d6170 && tag !== 0x6d617870 &&
        !(outlines && [0x68656164, 0x6c6f6361, 0x676c7966].includes(tag))) continue;
    const start = view.getUint32(p + 4), len = view.getUint32(p + 8), raw = view.getUint32(p + 12);
    const max = tag === 0x676c7966 ? 8000000 : 2000000;
    if (start < end || start + len > bytes.length || !len || len > raw || raw > max ||
        tables.some(t => t.tag === tag)) {
      throw Error('WOFF 数据无效');
    }
    const data = bytes.subarray(start, start + len);
    tables.push({ tag, data: len === raw ? data : await inflate(data, 'deflate', raw) });
  }
  let offset = 12 + tables.length * 16;
  const sfnt = new Uint8Array(offset + tables.reduce((sum, item) => sum + item.data.length, 0));
  const v = new DataView(sfnt.buffer);
  v.setUint32(0, view.getUint32(4));
  v.setUint16(4, tables.length);
  tables.forEach(({tag, data}, i) => {
    v.setUint32(12 + 16 * i, tag);
    v.setUint32(20 + 16 * i, offset);
    v.setUint32(24 + 16 * i, data.length);
    sfnt.set(data, offset);
    offset += data.length;
  });
  return sfnt;
}

let referenceTask;
async function loadReference() {
  const bytes = await inflate(fromBase64(PACKED_REFERENCE), 'gzip', 758936);
  const view = new DataView(bytes.buffer);
  const count = view.getUint32(4, true), threshold = view.getUint32(8, true);
  if (view.getUint32(0) !== 0x46524232 || count !== 7027 ||
      view.getUint32(12, true) !== 16 || view.getUint32(16, true) !== 24 || threshold !== 30) {
    throw Error('内置 FRB2 参考表不匹配');
  }
  const cps = Uint32Array.from({ length: count }, (_, i) => view.getUint32(20 + 4 * i, true));
  const coarse = bytes.subarray(20 + 4 * count, 20 + 36 * count);
  const fine = bytes.subarray(20 + 36 * count);
  const pop = Uint8Array.from({length:256}, (_, i) => i.toString(2).split('1').length - 1);
  return {count, threshold, cps, coarse, fine, pop};
}

// Match the reference raster coordinates, keeping coverage levels for final ranking.
function rasterizer(family) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 480;
  const ctx = cv.getContext('2d', {willReadFrequently:true});
  if (!ctx) throw Error('无法创建离屏画布');
  ctx.font = '360px "' + family + '"';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#fff';
  return ch => {
    ctx.clearRect(0, 0, 480, 480);
    ctx.fillText(ch, (480 - ctx.measureText(ch).width) / 2, 384);
    const px = ctx.getImageData(0, 0, 480, 480).data;
    const grid = (n) => {
      const size = 480 / n, out = new Float32Array(n * n);
      for (let y = 0; y < n; ++y) {
        for (let x = 0; x < n; ++x) {
          let sum = 0;
          const pos = (y * 480 + x) * size * 4 + 3;
          for (let j = 0; j < size; j++) {
            let p = pos + j * 1920;
            for (let i = 0; i < size; i++, p += 4) sum += px[p];
          }
          out[y * n + x] = sum / (size * size);
        }
      }
      return out;
    };
    return {coarse:grid(16), fine:grid(24)};
  };
}

// Cost of matching an 8-pixel group against each possible reference byte.
// This lets us score every glyph at both resolutions, including all near ties.
function gridCosts(values, threshold) {
  const n = values.length >>> 3;
  const bits = new Uint8Array(n), costs = new Float32Array(n * 256);
  let ink = 0;
  for (let i = 0; i < n; i++) {
    const base = i * 256;
    let blank = 0;
    for (let j = 0; j < 8; j++) {
      const d = values[8 * i + j] - threshold;
      if (d > 0) {
        blank += d;
        bits[i] |= 128 >>> j;
        ink++;
      }
    }
    costs[base] = blank;
    for (let mask = 1, j = 7; mask <= 128; mask *= 2, j--) {
      const delta = threshold - values[8 * i + j];
      for (let v = 0; v < mask; v++) costs[base + mask + v] = costs[base + v] + delta;
    }
  }
  return {bits, costs, ink};
}

function rankGlyph(table, glyph) {
  const {count, threshold, coarse, fine, cps, pop} = table;
  const detail = gridCosts(glyph.fine, threshold);
  if (!detail.ink || count < 2) return null;
  const shape = gridCosts(glyph.coarse, threshold);
  let winner = -1, jointWinner = -1;
  let best = Infinity, next = Infinity, joint = Infinity, runnerUp = Infinity;
  for (let i = 0; i < count; i++) {
    let cost = 0, wide = 0;
    for (let k = 0; k < 72; k++) cost += detail.costs[k * 256 + fine[i * 72 + k]];
    for (let k = 0; k < 32; k++) wide += shape.costs[k * 256 + coarse[i * 32 + k]];
    // Float32 table rounding can make an exact match very slightly negative.
    cost = Math.max(0, cost);
    const combined = cost + Math.max(0, wide);
    if (cost < best) {
      next = best;
      best = cost;
      winner = i;
    } else if (cost < next) next = cost;
    if (combined < joint) {
      runnerUp = joint;
      joint = combined;
      jointWinner = i;
    } else if (combined < runnerUp) runnerUp = combined;
  }
  if (winner < 0) return null;
  let miss = 0, rough = 0;
  for (let k = 0; k < 72; k++) miss += pop[detail.bits[k] ^ fine[winner * 72 + k]];
  for (let k = 0; k < 32; k++) rough += pop[shape.bits[k] ^ coarse[winner * 32 + k]];
  const gap = next > 0.01 ? 1 - best / next : 0;
  const jointGap = runnerUp > 0.01 ? 1 - joint / runnerUp : 0;
  // A close rival, conflicting scales or a poor absolute match stays undecided.
  const reliable = winner === jointWinner && gap >= 0.18 && jointGap >= 0.13 &&
    miss <= 72 && rough <= 32 && miss <= detail.ink * 0.6;
  return {ch:String.fromCodePoint(cps[winner]), gap, jointGap, miss, coarse:rough, ink:detail.ink, reliable};
}

let serial = 0;
function openFont(encoded) {
  if (encoded.length > 6000000) throw Error('内嵌字体过大');
  const bytes = fromBase64(encoded);
  const woff = new DataView(bytes.buffer).getUint32(0) === 0x774f4646;
  const glyphIds = new Map();
  const coverage = woff ? null : readCmap(bytes, glyphIds);
  if (coverage && coverage.size > 12000) throw Error('不是预期的超星子集字体');
  return {bytes, coverage, glyphIds};
}
async function prepareFace(encoded, font = openFont(encoded)) {
  const {bytes, glyphIds} = font;
  const sfnt = font.coverage ? bytes :
    await unpackWoff(bytes, true).catch(() => unpackWoff(bytes, false));
  const coverage = font.coverage || readCmap(sfnt, glyphIds);
  if (coverage.size > 12000) throw Error('不是预期的超星子集字体');
  const read = createOutlineReader(sfnt);
  const family = 'cxLocalGlyph' + (++serial);
  const face = new FontFace(family, bytes);
  const [match, table] = await Promise.all([
    read ? loadOutlineMatcher() : null,
    referenceTask || (referenceTask = loadReference()), face.load()
  ]);
  const map = new Map();
  return {
    coverage, map,
    identify(chars) {
      const fallback = [];
      for (const ch of chars) {
        const cp = ch.codePointAt(0);
        if (!coverage.has(cp) || map.has(ch)) continue;
        const gid = glyphIds.get(cp);
        const result = match && gid ? match(read(gid)) : null;
        if (result) map.set(ch, result);
        else fallback.push(ch);
      }
      if (!fallback.length) return;
      document.fonts.add(face);
      try {
        const render = rasterizer(family);
        for (const ch of fallback) {
          const result = rankGlyph(table, render(ch));
          if (result) result.method = 'bitmap';
          map.set(ch, result);
        }
      } finally {
        document.fonts.delete(face);
      }
    }
  };
}
