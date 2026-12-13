'use strict';
const fs = require('node:fs');
const { join } = require('node:path');
const { gzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const read = file => fs.readFileSync(join(__dirname,file),'utf8').replace(/\r\n/g,'\n').trim();
const source = fs.readFileSync(join(__dirname,'font_ref_cx.bin'));
const hash = createHash('sha256').update(source).digest('hex');
if (hash !== 'ccd62711c2b401b8c851c28fd51b9903f14fb9d10ee6bae2c043eb51cf05ec4f') throw Error('Unexpected font reference');
const outlines = fs.readFileSync(join(__dirname,'outline_ref.bin'));
const outlineHash = createHash('sha256').update(outlines).digest('hex');
if (outlineHash !== 'fb2114f89b0c4121f729b1e2268436e9750bba49e34cbee28ac88ccb5cb6cf08') {
  throw Error('Unexpected outline reference. Rebuild it with python -B build_outline_index.py');
}
function pack(name, bytes) {
  const data = gzipSync(bytes,{level:9}).toString('base64');
  return 'const ' + name + ' =\n' + data.match(/.{1,2048}/g).map(x => "  '" + x + "'").join(' +\n') + ';';
}
const fontDir = 'font-samples/source-han-1.000/';
const notice = read(fontDir + 'UniSourceHanSansCN-UTF32-H').split('\n')
  .filter(line=>line.startsWith('%%Copyright:')).map(line=>line.slice(12).trim()).join('\n');
if (!notice.includes('Copyright 1990-2014 Adobe')) throw Error('Missing CMap notice');
const code = [
  read('src/metadata.txt'),
  '// FRB2 字形参考数据来自 OCS 的 font_ref_cx.bin，仅在本机使用。\n// https://cdn.ocsjs.com/resources/font/font_ref_cx.bin\n// SHA-256 ' + hash,
  '/*\n' + read('OCS-LICENSE.txt') + '\n*/',
  ['/*', 'Modified data: Source Han Sans CN Normal 1.000. Only the on-curve endpoint index and Unicode targets are included.',
    'Copyright 2014 Adobe Systems Incorporated. All Rights Reserved. Source is a trademark of Adobe Systems Incorporated in the United States and/or other countries.',
    'CXO1 SHA-256 ' + outlineHash, read(fontDir + 'LICENSE.txt'), notice, '*/'].join('\n'),
  "(function () {\n'use strict';",
  read('src/cmap.js'),
  read('src/outline-reader.js'),
  read('src/outline-match.js'),
  read('src/recognize.js'),
  pack('PACKED_REFERENCE', source),
  pack('PACKED_OUTLINES', outlines),
  read('src/controller.js'),
  '})();\n'
].join('\n\n');
new Function(code);
fs.writeFileSync(join(__dirname,'cx-font-helper.user.js'),code);
console.log('built',Buffer.byteLength(code),'bytes');
