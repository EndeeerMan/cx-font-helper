const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {gzipSync} = require('node:zlib');
const bytes = fs.readFileSync(join(__dirname, '../font_ref_cx.bin'));
const code = fs.readFileSync(join(__dirname, '../src/recognize.js'), 'utf8');
const {rankGlyph, gridCosts, loadReference} =
  Function('PACKED_REFERENCE', code + '\nreturn {rankGlyph,gridCosts,loadReference};')(gzipSync(bytes).toString('base64'));
const data = loadReference();

function raster(ref, i) {
  function unpack(grid, size) {
    return Float32Array.from({length:size}, (_, b) =>
      grid[(i * size + b) >> 3] & (128 >> (b & 7)) ? 90 : 0);
  }
  return {fine:unpack(ref.fine,576), coarse:unpack(ref.coarse,256)};
}

test('lookup agrees with a per-pixel weighted comparison for all byte values', () => {
  const values = [0.2, 110, 29.5, 30, 0, 255, 30.1, 1];
  const {bits,costs,ink} = gridCosts(values,30);
  assert.equal(bits[0],0b01000110);
  assert.equal(ink,3);
  for (let v = 0; v < 256; ++v) {
    const expected = values.reduce((sum, x, i) =>
      sum + (!!(v & (128 >>> i)) !== (x > 30) ? Math.abs(x - 30) : 0), 0);
    assert.ok(Math.abs(costs[v] - expected) < 0.0001);
  }
});
test('zero ink, all-ink noise and the actual FRB2 24x24 duplicate cannot pass', async () => {
  const table = await data;
  const glyph = raster(table,table.cps.indexOf('〜'.codePointAt(0)));
  const tied = rankGlyph(table,glyph);
  assert.equal(tied.gap,0);
  assert.equal(tied.reliable,false);
  glyph.fine.fill(0);
  assert.equal(rankGlyph(table,glyph),null);
  glyph.fine.fill(255);
  assert.equal(rankGlyph(table,glyph).reliable,false);
});
test('a second scale that contradicts a perfect fine match is rejected', async () => {
  const t = await data;
  const first = raster(t,t.cps.indexOf('程'.codePointAt(0)));
  const other = raster(t,t.cps.indexOf('裎'.codePointAt(0)));
  first.fine = first.fine.map(v=>v ? 33 : 27);
  first.coarse = other.coarse.map(v=>v ? 255 : 0);
  const result = rankGlyph(t,first);
  assert.equal(result.ch,'程');
  assert.equal(result.reliable,false);
});
test('fine match outside a forty-glyph coarse shortlist is still considered', async () => {
  const {pop} = await data;
  const count=42;
  const t={pop,count,threshold:30,fine:new Uint8Array(count*72),coarse:new Uint8Array(count*32),
    cps:Uint32Array.from({length:count},(_,i)=>0x4e00+i)};
  t.fine.fill(0xff,41*72,41*72+16);
  t.coarse.fill(0xff,41*32,41*32+1);
  const glyph = raster(t,41);
  glyph.coarse.fill(29.9);
  const result = rankGlyph(t,glyph);
  assert.equal(result.ch,String.fromCodePoint(t.cps[41]));
  assert.equal(result.reliable,true);
});
test('a narrow win under the fine threshold is not enough', async () => {
  const {pop} = await data;
  const t={pop,count:2,threshold:30,fine:new Uint8Array(144),coarse:new Uint8Array(64),cps:[0x4e00,0x4e01]};
  t.fine.fill(255,0,8);
  t.fine.fill(255,72,80);
  t.fine[72]=0;
  const glyph=raster(t,0);
  glyph.fine.fill(30.1,0,8);
  glyph.fine[64]=40;
  const result=rankGlyph(t,glyph);
  assert.ok(result.gap>0 && result.gap<0.10);
  assert.equal(result.reliable,false);
});
test('a deterministic spread of 256 noisy synthetic shapes across the table', async () => {
  const table = await data;
  let seed=778;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  let accepted=0;
  for (let n=0;n<256;n++) {
    const i=Math.floor(n*table.count/256);
    const glyph=raster(table,i);
    for(const grid of [glyph.fine,glyph.coarse]) {
      for (let j=0;j<grid.length;j++) {
        // A few cells on each stroke boundary cross the threshold by 1-3.
        if (random()<0.05) grid[j]=grid[j] ? 27+random()*2 : 31+random()*2;
      }
    }
    const result=rankGlyph(table,glyph);
    if (!result?.reliable) continue;
    assert.equal(result.ch,String.fromCodePoint(table.cps[i]));
    accepted++;
  }
  assert.ok(accepted>=230, 'too many abstentions: '+(256-accepted));
  console.log('Synthetic noisy grids: '+accepted+' confirmed, '+(256-accepted)+' abstained');
});
