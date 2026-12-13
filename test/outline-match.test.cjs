const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const samples = require('./fixtures/samples.cjs');
const read = path => fs.readFileSync(join(__dirname, '..', path));
const code = ['cmap', 'outline-reader', 'outline-match', 'recognize']
  .map(name => read('src/' + name + '.js')).join('\n');
const {readCmap, createOutlineReader, parseOutlineIndex, outlineMatcher} =
  Function(code + '\nreturn {readCmap,createOutlineReader,parseOutlineIndex,outlineMatcher};')();

for (const {label, font, rows} of samples) {
  test(label + ': accepted characters and top two scores agree with fontTools', () => {
    const match = outlineMatcher(parseOutlineIndex(read('outline_ref.bin')));
    const points = createOutlineReader(font);
    const ids = new Map();
    readCmap(font, ids);
    assert.equal(ids.size, rows.length);
    for (const row of rows) {
      const id = ids.get(row.encoded.codePointAt(0));
      assert.equal(id, row.glyphId);
      const actual = match(points(id));
      if (row.decoded === null) {
        assert.equal(actual, null);
        continue;
      }
      assert.equal(actual.method, 'outline');
      assert.equal(actual.ch, row.decoded);
      assert.equal(actual.common, row.commonPoints);
      assert.equal(+actual.similarity.toFixed(6), row.jaccard);
      assert.equal(+actual.second.toFixed(6), row.nextJaccard);
    }
  });
}

test('ties, close runners, ambiguous winners and insufficient overlap fail closed', () => {
  // The first candidate has points 0..9. The other shares its first k points.
  const query = Array.from({length:10}, (_,i) => i);
  function matcher(k, target=65) {
    const owners = [], start = [0];
    for (const i of query) {
      owners.push(0);
      if (i < k) owners.push(1);
      start.push(owners.length);
    }
    return outlineMatcher({targets:[target,66], keys:query, sizes:[10,k], start, owners});
  }
  assert.equal(matcher(10)(query), null);
  assert.equal(matcher(9)(query), null);
  assert.equal(matcher(8,0)(query), null);
  const match = matcher(4);
  assert.equal(match(query.slice(0,3)), null);
  assert.equal(match(query.slice(0,8)), null);
  assert.equal(match(query.slice(0,9)).ch, 'A');
  assert.equal(match(query).ch, 'A');
  assert.equal(match(null), null);
});

test('the packed index rejects an invalid directory and truncated data', () => {
  const bytes = read('outline_ref.bin');
  assert.throws(() => parseOutlineIndex(bytes.subarray(0, -1)));
  bytes[0] ^= 1;
  assert.throws(() => parseOutlineIndex(bytes));
});
