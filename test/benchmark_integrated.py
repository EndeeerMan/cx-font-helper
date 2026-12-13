"""Exercise the shipped recognizer on the same 7,027 glyphs as compare_outlines.py.

Run after building the userscript. Only integrated.json is written outside
the temporary directory. No expected results are supplied to Chrome.
"""
import base64
from collections import Counter
import csv
from hashlib import sha256
from html import unescape
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from benchmark_source import CHROME, OUTPUT, PUA, make_font
from outline_map import ROOT, SourceHan, cpstr, reference_index


ENTRY = 'runHelper(document,location);'
RUNNER = """
(async () => {
  const out = document.getElementById('report');
  try {
    const engine = await prepareFace(FONT_BYTES);
    const chars = Array.from({length: COUNT}, (_, i) => String.fromCodePoint(START + i));
    engine.identify(new Set(chars));
    const rows = chars.map(ch => {
      if (!engine.map.has(ch)) throw Error('Missing result for ' + ch.codePointAt(0));
      const hit = engine.map.get(ch);
      if (!hit?.reliable) return ['abstained', null];
      if (!['outline', 'bitmap'].includes(hit.method) || [...hit.ch].length !== 1)
        throw Error('Invalid recognition result for ' + ch.codePointAt(0));
      return [hit.method, hit.ch.codePointAt(0)];
    });
    out.textContent = JSON.stringify({rows, agent: navigator.userAgent});
  } catch (error) {
    out.textContent = JSON.stringify({error: String(error)});
  }
})();
"""


def measure(folder, bundle, ttf, count):
    if bundle.count(ENTRY) != 1:
        raise ValueError('Cannot locate the userscript entry point')
    encoded = base64.b64encode(ttf).decode('ascii')
    runner = f"const FONT_BYTES='{encoded}', START={PUA}, COUNT={count};\n" + RUNNER
    (folder / 'test.js').write_text(bundle.replace(ENTRY, runner), encoding='utf8')
    page = folder / 'test.html'
    page.write_text(
        """<!doctype html><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; font-src 'self'">
        <pre id="report"></pre><script src="test.js"></script>""", encoding='utf8')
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


def compare(codes, results, baseline):
    sources = {'轮廓': 'outline', '原脚本': 'bitmap', '待核': 'abstained'}
    counts, methods = Counter(), Counter()
    exceptions, differences = [], []
    for cp, (method, chosen), row in zip(codes, results, baseline, strict=True):
        if row['标准码点'] != cpstr(cp):
            raise ValueError('Baseline and reference code order differ')
        methods[method] += 1
        status = 'abstained' if chosen is None else 'correct' if chosen == cp else 'wrong'
        counts[status] += 1
        actual = cpstr(chosen) if chosen is not None else None
        expected = row['轮廓优先码点'] or None
        expected_method = sources[row['轮廓优先来源']]
        detail = dict(code=cpstr(cp), method=method, decoded=actual)
        if status != 'correct':
            exceptions.append(detail)
        if (method, actual) != (expected_method, expected):
            differences.append(dict(**detail, expectedMethod=expected_method, expectedDecoded=expected))
    return {
        'counts': dict(total=len(codes), correct=counts['correct'], wrong=counts['wrong'],
                       abstained=counts['abstained']),
        'methods': dict(outline=methods['outline'], bitmap=methods['bitmap'], abstained=methods['abstained']),
        'exceptions': exceptions,
        'differencesFromSimulation': differences,
    }


def main():
    raw = (ROOT / 'cx-font-helper.user.js').read_bytes()
    bundle = raw.decode('utf8')
    version = re.search(r'//\s+@version\s+(\S+)', bundle).group(1)
    codes = list(reference_index())
    baseline = json.loads((OUTPUT / 'outlines.json').read_text(encoding='utf8'))
    with TemporaryDirectory(prefix='cx-integrated-', ignore_cleanup_errors=True) as tmp:
        folder = Path(tmp)
        fixture = folder / 'fixture.ttf'
        make_font(fixture, SourceHan(), codes)
        ttf = fixture.read_bytes()
        digest = sha256(ttf).hexdigest()
        if digest != baseline['fontSha256']:
            raise ValueError('Synthetic font differs from the outline baseline')
        result = measure(folder, bundle, ttf, len(codes))
    path = OUTPUT / 'outlines.csv'
    with path.open(encoding='utf-8-sig', newline='') as f:
        report = compare(codes, result['rows'], csv.DictReader(f))
    report.update(
        scope='在临时 Chrome 中运行发布包的 prepareFace 和 identify，逐字核对采纳来源和结果。测试只替换页面启动入口。',
        limitations='临时 TTF 与轮廓索引同源，不能代表其他字体、平台或章节。此项不测试页面写回。',
        version=version, browser=result['agent'],
        sha256=dict(bundle=sha256(raw).hexdigest(), temporaryTTF=digest, simulationCSV=sha256(path.read_bytes()).hexdigest()))
    (OUTPUT / 'integrated.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    print(version, report['counts'], report['methods'])
    if report['differencesFromSimulation'] or report['counts'] != baseline['outlineFirst']:
        raise SystemExit('Differences from the offline simulation. Inspect integrated.json.')


if __name__ == '__main__':
    main()
