const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const samples = require('./fixtures/samples.cjs');
const load = name => fs.readFileSync(path.join(__dirname, '..', name));
const reader = Function(load('src/outline-reader.js') + '\nreturn createOutlineReader;')();

function words(...values) {
  const b = Buffer.alloc(2 * values.length);
  values.forEach((v, i) => b.writeUInt16BE(v & 65535, i * 2));
  return b;
}

function sfnt(glyphs, long = false) {
  const head = Buffer.alloc(54);
  head.writeUInt16BE(1000, 18);
  head.writeUInt16BE(+long, 50);
  const maxp = words(1, 0, glyphs.length);
  const loca = Buffer.alloc((glyphs.length + 1) * (long ? 4 : 2));
  let size = 0;
  const glyf = Buffer.concat(glyphs.map((g, i) => {
    if (!long && g.length % 2) g = Buffer.concat([g, Buffer.alloc(1)]);
    size += g.length;
    if (long) loca.writeUInt32BE(size, 4 * (i + 1));
    else loca.writeUInt16BE(size / 2, 2 * (i + 1));
    return g;
  }));
  const directory = Buffer.alloc(12 + 4 * 16);
  directory.writeUInt32BE(0x10000);
  directory.writeUInt16BE(4, 4);
  let pos = directory.length;
  const tables = {head, maxp, loca, glyf};
  for (const [i, [tag, data]] of Object.entries(tables).entries()) {
    directory.write(tag, 12 + i * 16);
    directory.writeUInt32BE(pos, 20 + i * 16);
    directory.writeUInt32BE(data.length, 24 + i * 16);
    pos += data.length;
  }
  return Buffer.concat([directory, ...Object.values(tables)]);
}

function unpack(keys) {
  return keys.map(k => [k >> 16, k << 16 >> 16]);
}

const square = Buffer.concat([
  words(1, 0, 0, 10, 10, 4, 0),
  Buffer.from([0x31, 0x33, 0x35, 0x23, 0x15, 10, 10, 10, 10])
]);
const composite = (...args) => words(-1, -100, -100, 100, 100, ...args);

for (const {label, font, rows} of samples) {
  test(label + ': every packed anchor set has the independent fontTools fingerprint', () => {
    const read = reader(font);
    for (const row of rows) {
      const pts = unpack(read(row.glyphId) ?? []).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      assert.equal(pts.length, row.subsetPoints);
      const binary = Buffer.alloc(8 * pts.length);
      pts.flat().forEach((v,i) => binary.writeInt32BE(v, 4 * i));
      assert.equal(createHash('sha256').update(binary).digest('hex'), row.subsetAnchorHash);
    }
  });
}

test('both loca formats read sliced buffers, repeated flags, hints, controls and signed deltas', () => {
  const g = Buffer.concat([
    words(2, -600, -500, 40, 20, 2, 4, 2, 0xabcd),
    Buffer.from([0x01, 0x3f, 1, 0x12, 0x01]),
    words(-600), Buffer.from([5, 5, 12]), words(538),
    words(-500), Buffer.from([10, 10]), words(102, 398)
  ]);
  for (const long of [true, false]) {
    const font = sfnt([Buffer.alloc(0), square, g], long);
    const padded = Buffer.concat([Buffer.alloc(7), font, Buffer.alloc(12)]);
    const read = reader(padded.subarray(7, 7 + font.length));
    for (const id of [0, 3, -1, 1.5, null, '1']) assert.equal(read(id), null);
    assert.deepEqual(unpack(read(1)), [[0, 0], [10, 0], [10, 10], [0, 10]]);
    const pts = read(2);
    assert.ok(pts.every(k => Number.isInteger(k) && k >= 0 && k <= 0xffffffff));
    assert.deepEqual(unpack(pts), [[-600, -500], [-595, -490], [-590, -480], [-40, 20]]);
  }
});

test('composite offsets, scaling, rotation, nested components and point attachment', () => {
  const read = reader(sfnt([
    square,
    composite(0x080b, 0, 6, -8, 8192),
    composite(0x0082, 0, 0xff02, 0, 16384, -16384, 0),
    composite(0x0023, 1, 1, 1, 0x0000, 0, 0x0200),
    composite(0x1143, 0, 4, -6, 16384, 8192, 2, 0xabcd)
  ]));
  assert.deepEqual(unpack(read(1)), [[3,-4],[8,-4],[8,1],[3,1]]);
  assert.deepEqual(unpack(read(2)), [[-1,2],[-1,12],[-11,12],[-11,2]]);
  assert.deepEqual(unpack(read(3)), [[4,-3],[9,-3],[9,2],[4,2],[19,2],[19,12],[9,12]]);
  assert.deepEqual(unpack(read(4)), [[4,-6],[14,-6],[14,-1],[4,-1]]);
});

test('unsupported fonts, invalid offsets, missing and overlapping tables return null', () => {
  const valid = sfnt([square, square]);
  for (const input of [null, {}, 'font', new Uint16Array(12)]) assert.equal(reader(input), null);
  for (let i = 0; i < valid.length; ++i) assert.equal(reader(valid.subarray(0, i)), null);
  for (const [off, value] of [[0,0x4f54],[4,513],[12,0],[28,0x6865],[36,0xffff],
    [38,80],[76+18,2048],[76+50,2],[76+52,1],[136+4,1],[136+4,0xffff]]) {
    const changed = Buffer.from(valid);
    changed.writeUInt16BE(value, off);
    assert.equal(reader(changed), null, 'field at ' + off);
  }
});

test('broken lengths, cycles, ambiguous transforms and fractional anchors fall back per glyph', () => {
  const bad = [
    ...Array.from({length:square.length}, (_, i) => square.subarray(0,i)),
    words(1, 0, 0, 0, 0, 1, 0, 0x3902),
    words(2, 0, 0, 0, 0, 3, 2, 0),
    words(1, 0, 0, 0, 0, 65535, 0),
    composite(2, 65535, 0),
    composite(0, 0, 0),
    composite(0x1802, 0, 0),
    composite(0x000a, 0, 0, 8193),
    composite(0x0102, 0, 0, 10),
    composite(0x004a, 0, 0, 8192, 8192)
  ];
  bad.push(composite(2, bad.length + 1, 0));
  const read = reader(sfnt([square, ...bad, square], true));
  for (let i = 1; i <= bad.length; i++) assert.equal(read(i), null, 'glyph ' + i);
  assert.deepEqual(read(bad.length + 1), read(0));
});
