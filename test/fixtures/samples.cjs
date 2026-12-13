const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { join } = require('node:path');

function load(label, ttf, json) {
  const font = fs.readFileSync(ttf);
  const {sha256, rows, expected} = JSON.parse(fs.readFileSync(json, 'utf8'));
  assert.equal(createHash('sha256').update(font).digest('hex'), sha256);
  assert.ok(rows.length > 0);
  return {label, font, rows, expected};
}

const fixture = load('synthetic subset', join(__dirname, 'outline.ttf'), join(__dirname, 'outline.json'));
assert.equal(fixture.rows.length, 14);
assert.equal(fixture.rows.map(r => r.decoded).join(''), fixture.expected);
assert.ok(fixture.rows.every((r, i) => r.encoded.codePointAt(0) === 0xe100 + i));
const samples = [fixture];

// Local samples are optional. Never include their filenames or hashes in test titles.
const folder = join(__dirname, '..', '..', 'font-samples');
if (fs.existsSync(folder)) {
  for (const entry of fs.readdirSync(folder, {withFileTypes:true})) {
    if (!entry.isDirectory()) continue;
    const ttf = join(folder, entry.name, 'original.ttf');
    const json = join(folder, entry.name, 'mapping.json');
    if (fs.existsSync(ttf) && fs.existsSync(json)) {
      samples.push(load('local subset ' + samples.length, ttf, json));
    }
  }
}
module.exports = samples;
