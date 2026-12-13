// 从 sfnt 的 Unicode cmap 获取实际有字形的码点。只读取原始字体，不借助系统回退字体。
function readCmap(bytes, glyphIds) {
  function check(ok, reason) {
    if (!ok) throw new Error('cmap: ' + reason);
  }
  check(ArrayBuffer.isView(bytes) && Object.prototype.toString.call(bytes) === '[object Uint8Array]', '需要 Uint8Array');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = p => view.getUint16(p);
  const u32 = p => view.getUint32(p);
  check(view.byteLength >= 12 && [0x00010000, 0x4f54544f, 0x74727565].includes(u32(0)), '不是受支持的 sfnt 字体');
  const tables = u16(4);
  const directoryEnd = 12 + tables * 16;
  check(tables > 0 && tables <= 512 && directoryEnd <= view.byteLength, '字体目录损坏');
  let start = 0, end = 0, glyphLimit = 0x10000;
  for (let p = 12; p < directoryEnd; p += 16) {
    const tag = u32(p);
    if (tag !== 0x636d6170 && tag !== 0x6d617870) continue; // cmap, maxp
    const offset = u32(p + 8), size = u32(p + 12);
    check(offset >= directoryEnd && offset + size <= view.byteLength, '字体表越界');
    if (tag === 0x636d6170) {
      check(!start && size >= 4, 'cmap 表重复或不完整');
      start = offset;
      end = start + size;
    } else {
      check(size >= 6 && glyphLimit === 0x10000, 'maxp 表损坏');
      glyphLimit = u16(offset + 4);
      check(glyphLimit > 0, 'maxp 字形数无效');
    }
  }
  check(start && u16(start) === 0, '缺少 cmap 或版本无效');
  const records = u16(start + 2);
  const headerEnd = start + 4 + records * 8;
  check(records > 0 && records <= 256 && headerEnd <= end, '编码目录损坏');
  const covered = new Set();
  const visited = new Set();
  // 限制全部子表的累计工作量，防止重复范围以及格式 13 的大范围别名耗尽内存。
  let budget = 524288;
  function reserve(n) {
    budget -= n;
    check(n >= 0 && n <= 131072 && budget >= 0, '字符范围过大');
  }
  function add(cp, gid) {
    if (!gid || (cp >= 0xd800 && cp <= 0xdfff)) return;
    check(gid < glyphLimit, '字形编号越界');
    // Conflicting Unicode subtables must never select an arbitrary outline.
    // Keep coverage for the browser's own glyph selection in the bitmap path.
    if (glyphIds) glyphIds.set(cp, covered.has(cp) && glyphIds.get(cp) !== gid ? 0 : gid);
    covered.add(cp);
    check(covered.size <= 131072, '字符集合过大');
  }
  for (let p = start + 4; p < headerEnd; p += 8) {
    const platform = u16(p), encoding = u16(p + 2);
    // 平台 0 的编码 5 是变体选择符，Windows 的编码 0 是符号字体。
    if (!(platform === 0 && encoding <= 6 && encoding !== 5) &&
        !(platform === 3 && (encoding === 1 || encoding === 10))) continue;
    const base = start + u32(p + 4);
    check(base >= headerEnd && base + 2 <= end, '编码子表偏移无效');
    if (visited.has(base)) continue;
    visited.add(base);
    const format = u16(base);
    if (![0, 4, 6, 12, 13].includes(format)) continue;
    const wide = format === 12 || format === 13;
    const minimum = wide ? 16 : format === 4 ? 24 : format === 6 ? 10 : 262;
    check(base + minimum <= end, '编码子表截断');
    const size = wide ? u32(base + 4) : u16(base + 2);
    const limit = base + size;
    check(size >= minimum && limit <= end, '编码子表长度无效');
    if (wide) {
      const count = u32(base + 12);
      check(!u16(base + 2) && count <= 131072 && 16 + count * 12 <= size, '分组目录损坏');
      let previous = -1;
      for (let i = 0, g = base + 16; i < count; i++, g += 12) {
        const first = u32(g), last = u32(g + 4), gid = u32(g + 8);
        check(first > previous && first <= last && last <= 0x10ffff, '字符分组无效');
        previous = last;
        reserve(last - first + 1);
        check(gid + (format === 12 ? last - first : 0) < glyphLimit, '连续字形编号越界');
        for (let cp = first; cp <= last; cp++) add(cp, format === 12 ? gid + cp - first : gid);
      }
    } else if (format === 4) {
      const n = u16(base + 6) / 2;
      const ends = base + 14, starts = ends + 2 * n + 2;
      const deltas = starts + 2 * n, ranges = deltas + 2 * n, glyphs = ranges + 2 * n;
      check(Number.isInteger(n) && n > 0 && glyphs <= limit && !(size % 2), '分段目录损坏');
      check(u16(starts - 2) === 0 && u16(ends + 2 * n - 2) === 0xffff, '分段结尾无效');
      let previous = -1;
      for (let i = 0; i < 2 * n; i += 2) {
        const first = u16(starts + i), last = u16(ends + i);
        check(first > previous && first <= last, '字符分段重叠或倒置');
        previous = last;
        reserve(last - first + 1);
        const delta = u16(deltas + i), offset = u16(ranges + i);
        // idRangeOffset 相对于它自己的位置，glyphIdArray 中的零值不应用 idDelta。
        const ptr = ranges + i + offset;
        if (offset) check(!(offset % 2) && ptr >= glyphs && ptr + 2 * (last - first + 1) <= limit, '字形数组越界');
        for (let cp = first; cp <= last; cp++) {
          const raw = offset ? u16(ptr + 2 * (cp - first)) : cp;
          if (!offset || raw) add(cp, (raw + delta) & 0xffff);
        }
      }
    } else {
      const first = format === 0 ? 0 : u16(base + 6);
      const count = format === 0 ? 256 : u16(base + 8);
      check(first + count <= 0x10000 && (format === 0 || 10 + 2 * count <= size), '字符数组越界');
      reserve(count);
      for (let i = 0; i < count; i++) add(first + i, format === 0 ? view.getUint8(base + 6 + i) : u16(base + 10 + 2 * i));
    }
  }
  check(covered.size > 0, '没有可用的 Unicode 字形');
  return covered;
}
