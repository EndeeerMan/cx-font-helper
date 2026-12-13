'use strict';

// node cx-font-helper/test/full-reference.cjs
// Internal regression only. The input is the FRB2 table itself, never course text
// or an encrypted font. No DOM, browser, server, external packages or network.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {gzipSync} = require('node:zlib');
const assert = require('node:assert/strict');

const base = path.resolve(__dirname, '..');
const target = path.join(base, 'font-samples', 'reference');
const sha256 = contents => createHash('sha256').update(contents).digest('hex');
const unicode = cp => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
const label = cp => ({codePoint:unicode(cp), character:String.fromCodePoint(cp)});

function csvCell(value) {
  let s = String(value ?? '');
  // Quoting alone does not prevent formula interpretation by spreadsheets.
  if (/^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"','""') + '"';
}

// One FRB2 bit becomes one binary sample. Both grids have the same MSB-first
// layout used by gridCosts() in src/recognize.js.
function unpack(bytes) {
  const pixels = new Float32Array(bytes.length * 8);
  for (let j = 0; j < pixels.length; j++) pixels[j] = (bytes[j >> 3] & (128 >> (j & 7))) ? 255 : 0;
  return pixels;
}

function groupsFor(rows, key) {
  const byValue = new Map();
  for (const row of rows) {
    const k = key(row);
    if (!byValue.has(k)) byValue.set(k, []);
    byValue.get(k).push(row);
  }
  const groups = [...byValue.values()].filter(list => list.length > 1);
  const others = new Map();
  for (const group of groups) {
    for (const row of group) others.set(row, group.filter(other => other !== row)
      .map(other => other.csvLine + ' ' + other.codePoint).join(' / '));
  }
  return {
    others,
    summary: {
      unique:byValue.size,
      duplicateGroups:groups.length,
      affectedRows:others.size,
      groups:groups.map(list => list.map(row => row.id))
    }
  };
}

async function main() {
  const reference = fs.readFileSync(path.join(base, 'font_ref_cx.bin'));
  const recognizer = fs.readFileSync(path.join(base, 'src', 'recognize.js'), 'utf8');
  const {loadReference, rankGlyph} = Function('PACKED_REFERENCE',
    recognizer + '\nreturn {loadReference, rankGlyph};')(gzipSync(reference).toString('base64'));
  const table = await loadReference();
  assert.equal(table.count, 7027);
  assert.equal(table.coarse.length, table.count * 32);
  assert.equal(table.fine.length, table.count * 72);
  const rows = Array.from(table.cps, (cp, i) => {
    const id = {index:i + 1, csvLine:i + 2, ...label(cp)};
    const coarse = Buffer.from(table.coarse.subarray(i * 32, (i + 1) * 32));
    const fine = Buffer.from(table.fine.subarray(i * 72, (i + 1) * 72));
    return {id, ...id, cp, coarse, fine};
  });
  const byCodePoint = groupsFor(rows, r => r.cp);
  const coarse = groupsFor(rows, r => r.coarse.toString('hex'));
  const fine = groupsFor(rows, r => r.fine.toString('hex'));
  const combined = groupsFor(rows, r => r.coarse.toString('hex') + r.fine.toString('hex'));
  const header = ['参考序号','CSV行号','参考码点','参考字','内部自检结果','候选码点','候选字','候选与参考相同',
    '可靠','24×24差距','双网格差距','24×24不同格数','16×16不同格数','24×24墨迹格数',
    '同码点的其他行','16×16相同的其他行','24×24相同的其他行','双网格相同的其他行'];
  const csv = [header];
  const counts = {total:rows.length, reliableCorrect:0, reliableWrong:0, abstained:0,
    noCandidate:0, unreliableCandidate:0, candidateMismatch:0};
  const review = [];
  for (const r of rows) {
    const match = rankGlyph(table, {coarse:unpack(r.coarse), fine:unpack(r.fine)});
    const same = match?.ch === r.character;
    const reliable = !!match?.reliable;
    const candidate = match ? label(match.ch.codePointAt(0)) : null;
    const status = reliable ? (same ? '通过' : '错误') : (match ? '不可靠，未采纳' : '无候选');
    if (match && !same) counts.candidateMismatch++;
    if (reliable) {
      if (same) counts.reliableCorrect++;
      else counts.reliableWrong++;
    } else {
      counts.abstained++;
      if (match) counts.unreliableCandidate++;
      else counts.noCandidate++;
    }
    if (!reliable || !same) review.push({...r.id, status, candidate, reliable,
      candidateMatches:match ? same : null, gap:match?.gap ?? null, jointGap:match?.jointGap ?? null});
    csv.push([r.index, r.csvLine, r.codePoint, r.character, status,
      candidate?.codePoint, candidate?.character, match ? (same ? '是' : '否') : '', reliable ? '是' : '否',
      match?.gap, match?.jointGap, match?.miss, match?.coarse, match?.ink,
      byCodePoint.others.get(r), coarse.others.get(r), fine.others.get(r), combined.others.get(r)]);
  }
  assert.equal(counts.reliableCorrect + counts.reliableWrong + counts.abstained, counts.total);
  assert.equal(counts.noCandidate + counts.unreliableCandidate, counts.abstained);
  const text = '\uFEFF' + csv.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const summary = {
    scope:'OCS FRB2 参考表内部自检。未使用超星实际加密字体，不是密文映射字典，也不代表实测识别准确率。',
    method:'将每行的 16×16 和 24×24 原始网格按高位在前展开为 0 或 255，交给同一版 rankGlyph 在完整参考表内自匹配。',
    interpretation:'通过要求候选正确且被认可。候选不一致包含未采纳的候选，可靠误认单独统计。重复组可重叠。',
    csv:'full-reference.csv',
    csvNotes:'参考序号从 1 开始。CSV 第一行为表头。为防止表格公式执行，危险起始字符已前置单引号，以码点为准。',
    sha256:{reference:sha256(reference), recognizer:sha256(recognizer), csv:sha256(text)},
    counts,
    duplicates:{codePoint:byCodePoint.summary, coarse16:coarse.summary, fine24:fine.summary, combined:combined.summary},
    review
  };
  fs.mkdirSync(target, {recursive:true});
  fs.writeFileSync(path.join(target, summary.csv), text);
  fs.writeFileSync(path.join(target, 'summary.json'), JSON.stringify(summary,null,2) + '\n');
  console.log('FRB2 internal self-check', counts);
  console.log('Output', target);
  // The current reference intentionally leaves the duplicate pair undecided.
  if (counts.reliableWrong || counts.abstained !== combined.others.size ||
      review.some(item => !combined.others.has(rows[item.index - 1]))) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
