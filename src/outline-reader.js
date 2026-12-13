// Read unhinted TrueType points in font units. Keep explicit on-curve points
// only, matching outline_map.py. An unsupported glyph can still use Canvas.
function createOutlineReader(bytes) {
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== '[object Uint8Array]' ||
      bytes.byteLength < 12) return null;
  const font = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = font.getUint16(4), end = 12 + 16 * count;
  if (![0x10000, 0x74727565].includes(font.getUint32(0)) || count > 512 || end > bytes.length) return null;
  const tables = new Map();
  for (let p = 12; p < end; p += 16) {
    const tag = String.fromCharCode(...bytes.subarray(p, p + 4));
    if (tag === 'gvar') return null;
    if (!['head', 'maxp', 'glyf', 'loca'].includes(tag)) continue;
    const offset = font.getUint32(p + 8), size = font.getUint32(p + 12);
    if (offset < end || offset + size > bytes.length || tables.has(tag)) return null;
    const start = bytes.byteOffset + offset;
    for (const t of tables.values()) {
      if (start < t.byteOffset + t.byteLength && t.byteOffset < start + size) return null;
    }
    tables.set(tag, new DataView(bytes.buffer, start, size));
  }
  const head = tables.get('head'), maxp = tables.get('maxp');
  const glyf = tables.get('glyf'), loca = tables.get('loca');
  if (!head || !maxp || !glyf || !loca || head.byteLength < 54 || maxp.byteLength < 6 ||
      head.getUint16(18) !== 1000 || head.getInt16(52) !== 0) return null;
  const long = head.getInt16(50), n = maxp.getUint16(4);
  if ((long !== 0 && long !== 1) || !n || loca.byteLength < (n + 1) * (long ? 4 : 2)) return null;
  const offsets = new Uint32Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const pos = long ? loca.getUint32(i * 4) : loca.getUint16(i * 2) * 2;
    if (pos > glyf.byteLength || (i && pos < offsets[i - 1])) return null;
    offsets[i] = pos;
  }

  function read(gid, budget, depth) {
    if (depth > 12 || --budget.glyphs < 0 || gid >= n) return null;
    const start = offsets[gid], size = offsets[gid + 1] - start;
    if (!size) return [];
    // Each DataView ends at the next loca entry, even on truncated input.
    const g = new DataView(glyf.buffer, glyf.byteOffset + start, size);
    const contours = g.getInt16(0);
    let p = 10;
    const u8 = () => g.getUint8(p++);
    const u16 = () => { const value = g.getUint16(p); p += 2; return value; };
    const i16 = () => { const value = g.getInt16(p); p += 2; return value; };
    if (contours >= 0) {
      if (!contours) return [];
      if (contours > budget.points) return null;
      let count = 0;
      for (let i = 0; i < contours; ++i) {
        const last = u16();
        if (last < count) return null;
        count = last + 1;
      }
      if ((budget.points -= count) < 0) return null;
      const hints = u16();
      p += hints;
      const flags = new Uint8Array(count);
      for (let i = 0; i < count;) {
        const flag = u8(), next = i + 1 + (flag & 8 ? u8() : 0);
        if (next > count || (flag & 0x80)) return null;
        flags.fill(flag, i, next);
        i = next;
      }
      // X and Y are separate delta streams. The sign bit doubles as
      // "unchanged coordinate" when the short-vector bit is clear.
      function delta(flag, short, positive) {
        if (flag & short) return flag & positive ? u8() : -u8();
        return flag & positive ? 0 : i16();
      }
      const points = new Array(count);
      let x = 0, y = 0;
      for (let i = 0; i < count; i++) {
        x += delta(flags[i], 2, 16);
        points[i] = [x, 0, flags[i] & 1];
      }
      for (let i = 0; i < count; i++) {
        y += delta(flags[i], 4, 32);
        points[i][1] = y;
      }
      return points;
    }
    if (contours !== -1) return null;
    // Keep all component points (including controls) until any point-index
    // attachments have been resolved. No grid fitting or intermediate rounding.
    const points = [];
    let flags, hints = false;
    do {
      flags = u16();
      const component = u16(), xy = flags & 2, transform = flags & 0xc8;
      if ((flags & 0xe010) || (flags & 0x1800) === 0x1800 || (transform & (transform - 1))) return null;
      const argument = () => flags & 1 ? (xy ? i16() : u16()) : (xy ? g.getInt8(p++) : u8());
      let dx = argument(), dy = argument();
      let a = 1, b = 0, c = 0, d = 1;
      const scale = () => i16() / 16384;
      if (transform === 8) a = d = scale();
      if (transform === 64) { a = scale(); d = scale(); }
      if (transform === 128) { a = scale(); b = scale(); c = scale(); d = scale(); }
      const part = read(component, budget, depth + 1);
      if (!part) return null;
      if (!xy) {
        const target = points[dx], origin = part[dy];
        if (!target || !origin) return null;
        dx = target[0] - (a * origin[0] + c * origin[1]);
        dy = target[1] - (b * origin[0] + d * origin[1]);
      } else if (flags & 0x800) {
        [dx, dy] = [a * dx + c * dy, b * dx + d * dy];
      }
      for (const [x, y, on] of part) {
        points.push([a * x + c * y + dx, b * x + d * y + dy, on]);
      }
      if (flags & 0x100) hints = true;
    } while (flags & 0x20);
    if (hints) {
      const length = u16();
      if (p + length > size) return null;
    }
    return points;
  }

  return gid => {
    if (!Number.isInteger(gid) || gid < 0 || gid >= n) return null;
    try {
      // Bound both nested and wide composite expansion per query.
      const points = read(gid, {glyphs:128, points:8192}, 0);
      if (!points) return null;
      const unique = new Set();
      for (const [x, y, on] of points) {
        if (!on) continue;
        if (!Number.isInteger(x) || !Number.isInteger(y) ||
            x < -32768 || x > 32767 || y < -32768 || y > 32767) return null;
        unique.add(((x & 65535) << 16 | (y & 65535)) >>> 0);
      }
      return unique.size ? Array.from(unique) : null;
    } catch (error) {
      if (error instanceof RangeError) return null; // Truncated glyph data.
      throw error;
    }
  };
}
