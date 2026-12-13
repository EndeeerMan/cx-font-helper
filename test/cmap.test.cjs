const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.resolve(__dirname, '../src/cmap.js'), 'utf8');
const readCmap = Function(src + '\nreturn readCmap;')();

function sfnt(entries, { otf = false, glyphs = null } = {}) {
  const offset = glyphs === null ? 28 : 52;
  const unique = [...new Set(entries.map(entry => entry[2]))];
  const cmap = Buffer.alloc(4 + entries.length * 8 + unique.reduce((n, sub) => n + sub.length, 0));
  cmap.writeUInt16BE(entries.length, 2);
  const offsets = new Map();
  let next = 4 + entries.length * 8;
  for (const sub of unique) {
    offsets.set(sub, next);
    next += sub.copy(cmap, next);
  }
  entries.forEach(([platform, encoding, sub], i) => {
    const pos = 4 + i * 8;
    cmap.writeUInt16BE(platform, pos);
    cmap.writeUInt16BE(encoding, pos + 2);
    cmap.writeUInt32BE(offsets.get(sub), pos + 4);
  });
  const font = Buffer.alloc(offset + cmap.length);
  font.writeUInt32BE(otf ? 0x4f54544f : 0x00010000, 0);
  font.writeUInt16BE(glyphs === null ? 1 : 2, 4);
  font.write('cmap', 12);
  font.writeUInt32BE(offset, 20);
  font.writeUInt32BE(cmap.length, 24);
  if (glyphs !== null) {
    font.write('maxp', 28);
    font.writeUInt32BE(44, 36);
    font.writeUInt32BE(6, 40);
    font.writeUInt32BE(0x00005000, 44);
    font.writeUInt16BE(glyphs, 48);
  }
  cmap.copy(font, offset);
  return font;
}

function words(...values) {
  const b = Buffer.alloc(2 * values.length);
  values.forEach((v, i) => b.writeUInt16BE(v & 0xffff, i * 2));
  return b;
}

function four() {
  return words(4, 46, 0, 6, 4, 1, 2,
    0x43, 0x4e02, 0xffff, 0, 0x41, 0x4e00, 0xffff,
    -0x41, -1, 1, 0, 4, 0, 3, 0, 1);
}

function grouped(format, ...groups) {
  const sub = Buffer.alloc(16 + groups.length * 12);
  sub.writeUInt16BE(format);
  sub.writeUInt32BE(sub.length, 4);
  sub.writeUInt32BE(groups.length, 12);
  groups.flat().forEach((v, i) => sub.writeUInt32BE(v, 16 + 4 * i));
  return sub;
}

const single = sub => sfnt([[0, 3, sub]]);
const reject = font => assert.throws(() => readCmap(font), /cmap:/);

test('format 4 handles delta wrap, relative offsets, raw zero and adjusted zero', () => {
  const font = sfnt([[3, 1, four()]], { glyphs: 3 });
  const padded = Buffer.concat([Buffer.alloc(5), font, Buffer.alloc(12)]);
  const slice = new Uint8Array(padded.buffer, padded.byteOffset + 5, font.length);
  assert.deepEqual(readCmap(slice), new Set([0x42, 0x43, 0x4e00]));
  const ids = new Map();
  readCmap(slice, ids);
  assert.deepEqual([...ids], [[0x42, 1], [0x43, 2], [0x4e00, 2]]);
  assert.deepEqual(Buffer.from(slice), font);
});

test('conflicting Unicode mappings stay covered but are not used for outlines', () => {
  const ids = new Map();
  const font = sfnt([[0, 3, four()], [3, 10, grouped(12, [0x42, 0x42, 2])],
    [0, 4, grouped(13, [0x42, 0x42, 1], [0x30000, 0x30001, 9])]]);
  assert.equal(readCmap(font, ids).has(0x42), true);
  assert.deepEqual([...ids], [[0x42, 0], [0x43, 2], [0x4e00, 2], [0x30000, 9], [0x30001, 9]]);
});

test('OTTO combines Unicode and Windows subtables, ignoring duplicates and non-Unicode records', () => {
  const wide = grouped(12, [0x20000, 0x20002, 0], [0x21000, 0x21000, 3]);
  const ignored = grouped(12, [0x5000, 0x5001, 8]);
  const font = sfnt([[0, 3, four()], [0, 4, wide], [3, 10, wide], [3, 0, ignored], [1, 0, ignored]], { otf: true });
  assert.deepEqual(readCmap(font), new Set([0x42, 0x43, 0x4e00, 0x20001, 0x20002, 0x21000]));
});

test('formats 0, 6, and 13 keep only nonzero glyphs and exclude surrogates', () => {
  const zero = Buffer.alloc(262);
  zero.writeUInt16BE(262, 2);
  zero[6 + 65] = 7;
  const six = words(6, 16, 0, 0x901, 3, 0, 7, 3);
  const aliases = grouped(13, [0xd800, 0xd801, 4], [0x20000, 0x20002, 4], [0x30000, 0x30002, 0]);
  assert.deepEqual(readCmap(sfnt([[0, 0, zero], [3, 1, six], [0, 6, aliases]])),
    new Set([65, 0x902, 0x903, 0x20000, 0x20001, 0x20002]));
});

test('rejects empty, unsupported or truncated tables and bad sfnt offsets', () => {
  reject(null);
  reject(new Uint8Array());
  reject(sfnt([]));
  reject(sfnt([[3, 0, four()]]));
  reject(single(words(14, 0, 0)));
  reject(single(words(6, 12, 0, 1, 1, 0)));
  reject(single(words(6, 12, 0, 1, 2, 1)));
  const good = single(four());
  for (let n = 0; n < good.length; n++) reject(good.subarray(0, n));
  for (const pos of [0, 12, 20, 24, 36]) {
    const bad = Buffer.from(good);
    bad.writeUInt32BE(0xffffffff, pos);
    reject(bad);
  }
});

test('rejects malformed format 4 segments, offsets and invalid glyph indices', () => {
  for (const [pos, value] of [[2, 36], [6, 5], [18, 0xfffe], [24, 0x42], [36, 1], [36, 2], [36, 6]]) {
    const bad = four();
    bad.writeUInt16BE(value, pos);
    reject(single(bad));
  }
  reject(sfnt([[3, 1, four()]], { glyphs: 2 }));
});

test('rejects malformed groups, oversized coverage, invalid scalars and glyph overflow', () => {
  reject(single(grouped(13, [0, 0x10ffff, 1])));
  reject(single(grouped(13, [0, 70000, 1], [80000, 160000, 2])));
  reject(single(grouped(12, [0x110000, 0x110000, 1])));
  reject(single(grouped(12, [9, 8, 1])));
  reject(single(grouped(12, [5, 9, 1], [9, 12, 3])));
  reject(single(grouped(12, [0, 1, 65535])));
  const truncated = grouped(12, [1, 1, 1]);
  truncated.writeUInt32BE(0xffffffff, 12);
  reject(single(truncated));
});
