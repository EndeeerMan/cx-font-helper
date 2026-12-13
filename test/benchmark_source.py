"""Offline benchmark using fresh Adobe glyph outlines, not the reference bitmaps as input.

Run with python -B cx-font-helper/test/benchmark_source.py.
The temporary PUA font, page and Chrome profile are not retained.
"""
import base64
from collections import Counter
import csv
import gzip
from hashlib import sha256
from html import unescape
import json
import os
from pathlib import Path
import re
import struct
import subprocess
from tempfile import TemporaryDirectory

from fontTools import __version__ as fonttools_version
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

from outline_map import SourceHan, ROOT, FONT_SHA, MAP_SHA

OUTPUT = ROOT / 'font-samples' / 'benchmark'
PUA = 0xF0000  # plane 15 has room for all 7027 distinct codes, unlike the BMP private area
CHROME = Path(os.environ.get('PROGRAMFILES', r'C:\Program Files')) / 'Google/Chrome/Application/chrome.exe'
GROUPS = [(0x4E00, 0x9FFF, '汉字'), (0x21, 0x7E, 'ASCII'),
          (0x3000, 0x303F, '中日韩符号和标点'), (0xFF00, 0xFFEF, '全角和半角形式')]
LABELS = {'correct': '采纳正确', 'wrong': '采纳错误', 'abstained': '未采纳',
          'blank': '空白或未达墨迹阈值'}


def make_font(path, source, codes):
    """Use only the Adobe CID and its metrics for each query. Never read the FRB2 grids here."""
    glyphs = {'.notdef': TTGlyphPen(None).glyph()}
    widths = {'.notdef': 1000}
    mapping = {}
    for i, cp in enumerate(codes):
        name = f'g{i:04d}'
        mapping[PUA+i] = name
        original = source.glyph(source.cmap[cp])
        pen = TTGlyphPen(None)
        original.draw(Cu2QuPen(pen, max_err=1.0, reverse_direction=True))
        glyphs[name] = pen.glyph()
        widths[name] = round(original.width)
    builder = FontBuilder(1000, isTTF=True)
    builder.setupGlyphOrder(list(glyphs))
    builder.setupCharacterMap(mapping)
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics({k: (widths[k], getattr(g, 'xMin', 0)) for k, g in glyphs.items()})
    builder.setupHorizontalHeader(ascent=880, descent=-120)
    builder.setupNameTable({'familyName': 'LocalFixture', 'styleName': 'Regular'})
    builder.setupOS2(sTypoAscender=880, sTypoDescender=-120, usWinAscent=1160, usWinDescent=288)
    builder.setupPost(keepGlyphNames=False)
    builder.font.recalcTimestamp = False
    builder.font['head'].created = builder.font['head'].modified = 3500000000
    builder.save(path)
    with TTFont(path) as font:
        cmap = font.getBestCmap()
        if set(cmap) != set(mapping) or any(font.getGlyphID(cmap[code]) != i+1 for i, code in enumerate(mapping)):
            raise ValueError('Temporary font mapping failed round trip')


RUNNER = """
(async () => {
  const box = document.getElementById('report');
  try {
    const family = 'LocalFixtureTest';
    const face = new FontFace(family, fromBase64(FONT_BYTES));
    const [table] = await Promise.all([loadReference(), face.load()]);
    document.fonts.add(face);
    const rows = [];
    try {
      const render = rasterizer(family);
      for (let i = 0; i < table.count; i++) {
        const pixels = render(String.fromCodePoint(START + i));
        const r = rankGlyph(table, pixels);
        const empty = !pixels.fine.some(v => v > 0);
        rows.push([table.cps[i], r?.ch?.codePointAt(0) ?? null, r?.reliable ?? false,
          r?.gap ?? null, r?.jointGap ?? null, r?.miss ?? null, r?.coarse ?? null, r?.ink ?? 0, empty]);
      }
    } finally {
      document.fonts.delete(face);
    }
    box.textContent = JSON.stringify({rows, agent:navigator.userAgent});
  } catch (err) {
    box.textContent = JSON.stringify({error:String(err)});
  }
})();
"""


def measure(folder, ttf, ref, recognizer):
    def b64(payload):
        return json.dumps(base64.b64encode(payload).decode('ascii'))

    script = (f'const PACKED_REFERENCE={b64(gzip.compress(ref, mtime=0))};\n'
              f'const FONT_BYTES={b64(ttf)}, START={PUA};\n' + recognizer + '\n' + RUNNER)
    (folder / 'measure.js').write_text(script, encoding='utf8')
    page = folder / 'measure.html'
    page.write_text(
        """<!doctype html><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; font-src 'self'">
        <pre id="report"></pre><script src="measure.js"></script>""", encoding='utf8')
    proc = subprocess.run([
        str(CHROME), '--headless', '--user-data-dir=' + str(folder / 'profile'),
        '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-extensions',
        '--disable-background-networking', '--disable-component-update', '--disable-default-apps',
        '--disable-gpu', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND',
        '--virtual-time-budget=90000', '--dump-dom', page.as_uri()
    ], capture_output=True, timeout=240, creationflags=subprocess.CREATE_NO_WINDOW)
    match = re.search(r'<pre id="report">([^<]+)</pre>', proc.stdout.decode('utf8', 'replace'))
    if proc.returncode or not match:
        raise RuntimeError(f'No benchmark report (exit {proc.returncode}): ' +
                           proc.stderr.decode('utf8', 'replace')[-450:])
    result = json.loads(unescape(match[1]))
    if 'error' in result:
        raise RuntimeError(result['error'])
    return result


def score(rows):
    n = len(rows)
    counts = Counter(row['status'] for row in rows)
    accepted = counts['correct'] + counts['wrong']
    first = sum(row['expected'] == row['candidate'] for row in rows)
    return dict(total=n, **{k: counts[k] for k in LABELS}, noPixels=sum(row['empty'] for row in rows),
                candidateCorrect=first, accepted=accepted,
                acceptedCoverage=round(accepted/n, 6),
                acceptedPrecision=round(counts['correct']/accepted, 6) if accepted else None,
                correctFraction=round(counts['correct']/n, 6))


def symbol(cp):
    if cp is None:
        return ''
    ch = chr(cp)
    return "'" + ch if ch in '=+-@＝＋－＠' else ch


def code(cp):
    return '' if cp is None else f'U+{cp:04X}'


def export(source, result, digests):
    OUTPUT.mkdir(exist_ok=True, parents=True)
    rows = []
    path = OUTPUT / 'source.csv'
    with path.open('w', encoding='utf-8-sig', newline='') as fp:
        writer = csv.writer(fp, quoting=csv.QUOTE_ALL)
        writer.writerow(['参考序号', '分组', '码点', '原字', 'CID', '测试码点', '候选码点', '候选字',
                         '结果', '精网格间隔', '双网格间隔', '精网格差异格数', '粗网格差异格数', '墨迹格数', '无像素'])
        for i, (cp, guess, accepted, gap, joint, miss, rough, ink, empty) in enumerate(result['rows']):
            group = next((name for a, b, name in GROUPS if a <= cp <= b), '其他标点')
            if guess is None:
                status = 'blank'
            elif not accepted:
                status = 'abstained'
            else:
                status = 'correct' if guess == cp else 'wrong'
            rows.append(dict(index=i+1, group=group, expected=code(cp), candidate=code(guess),
                             status=status, empty=empty))
            writer.writerow([i+1, group, code(cp), symbol(cp), source.cmap[cp], code(PUA+i), code(guess),
                             symbol(guess), LABELS[status], gap, joint, miss, rough, ink, int(empty)])
    groups = {g: score([r for r in rows if r['group'] == g]) for g in dict.fromkeys(r['group'] for r in rows)}
    summary = {
        'scope': 'Adobe Source Han Sans CN Normal 1.000 的 7027 个参考码点。每个码点等权，未使用网页字体或真实题目。',
        'method': '按原始 CID 轮廓转为二次曲线，误差上限 1 字体单位，保留原字宽和 xMin。用 1000 UPM 临时字体在 Chrome Canvas 重新渲染私用区字形，再由 rankGlyph 与 FRB2 全表比较。',
        'limitations': '候选集合预先包含正确码点。未覆盖表外字、超星轮廓扰动、其他字重、页面提取与不同系统的光栅化差异。',
        'labels': LABELS,
        'metrics': '四种结果互斥。noPixels 是 blank 中无像素的子集。candidateCorrect 含未采纳的正确首选。acceptedCoverage 为采纳数除以总数，acceptedPrecision 为采纳正确数除以采纳数，correctFraction 为采纳正确数除以总数。',
        'csv': path.name,
        'notes': '参考序号从 1 开始。CSV 中可能触发表格公式的字符已加前置单引号，以码点为准。',
        'sha256': {**digests, 'csv': sha256(path.read_bytes()).hexdigest()},
        'browser': result['agent'], 'fontTools': fonttools_version,
        'counts': score(rows), 'groups': groups,
        'acceptedErrors': [r for r in rows if r['status'] == 'wrong']
    }
    (OUTPUT / 'source.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    print(json.dumps(summary['counts']))


def main():
    source = SourceHan()
    ref = (ROOT / 'font_ref_cx.bin').read_bytes()
    recognizer = (ROOT / 'src' / 'recognize.js').read_bytes()
    if struct.unpack_from('<4s4I', ref) != (b'FRB2', 7027, 30, 16, 24):
        raise ValueError('Unexpected reference')
    codes = list(struct.unpack_from('<7027I', ref, 20))
    if len(set(codes)) != len(codes) or not all(source.cmap.get(cp) for cp in codes):
        raise ValueError('Source does not cover all 7027 distinct reference code points')
    with TemporaryDirectory(prefix='cx-outline-benchmark-', ignore_cleanup_errors=True) as tmp:
        folder = Path(tmp)
        path = folder / 'fixture.ttf'
        make_font(path, source, codes)
        ttf = path.read_bytes()
        result = measure(folder, ttf, ref, recognizer.decode('utf8'))
    if [r[0] for r in result['rows']] != codes:
        raise ValueError('Unexpected reference ordering in browser')
    export(source, result, {
        'source': FONT_SHA, 'cmap': MAP_SHA, 'temporaryTTF': sha256(ttf).hexdigest(),
        'reference': sha256(ref).hexdigest(), 'recognizer': sha256(recognizer).hexdigest()
    })


if __name__ == '__main__':
    main()
