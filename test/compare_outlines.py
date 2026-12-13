"""Compare both methods using the identical set of synthetic, remapped outlines."""
from collections import Counter
import csv
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from fontTools.ttLib import TTFont
from benchmark_source import make_font, OUTPUT
from outline_map import SourceHan, compare, reference_index, safe_char, cpstr


def main():
    source = SourceHan()
    baseline = json.loads((OUTPUT/'source.json').read_text(encoding='utf8'))
    if sha256((OUTPUT/'source.csv').read_bytes()).hexdigest() != baseline['sha256']['csv']:
        raise ValueError('Run benchmark_source.py first to generate a matching baseline.')
    with (OUTPUT/'source.csv').open(encoding='utf-8-sig',newline='') as f:
        previous = list(csv.DictReader(f))
    codes = list(reference_index())
    with TemporaryDirectory(prefix='cx-compare-') as tmp:
        font = Path(tmp)/'reference.ttf'
        make_font(font,source,codes)
        if sha256(font.read_bytes()).hexdigest() != baseline['sha256']['temporaryTTF']:
            raise ValueError('The synthetic font changed. Refresh the browser benchmark first.')
        with TTFont(font) as tt:
            rows = compare(tt,tt.getBestCmap(),source)
    header = ['参考序号','标准码点','标准字','原脚本首选','原脚本状态','轮廓结果','轮廓码点','轮廓状态',
              '交并比','次高交并比','端点重合数','候选码点','轮廓优先来源','轮廓优先结果','轮廓优先码点']
    data, review = [header], [header]
    counts, subset, combined = Counter(),Counter(),Counter()
    for i,(cp,prev,match) in enumerate(zip(codes,previous,rows,strict=True),1):
        if prev['码点'] != cpstr(cp) or prev['测试码点'] != match['encodedCodePoint']:
            raise ValueError('Row order mismatch')
        outcome = 'abstained' if not match['decoded'] else 'correct' if match['decoded']==chr(cp) else 'wrong'
        counts[outcome] += 1
        # No expected character participates in the choice. Both accepted
        # statuses are treated alike, then the chosen code is checked separately.
        chosen = match['decoded']
        method = '轮廓' if chosen else '待核'
        if not chosen and prev['结果'] in ('采纳正确','采纳错误'):
            chosen = chr(int(prev['候选码点'][2:],16))
            method = '原脚本'
        combined['abstained' if not chosen else 'correct' if ord(chosen)==cp else 'wrong'] += 1
        label = {'correct':'采纳正确','abstained':'待核','wrong':'采纳错误'}[outcome]
        result = safe_char(ord(match['decoded'])) if match['decoded'] else ''
        row = [i,cpstr(cp),safe_char(cp),prev['候选字'],prev['结果'],result,match['decodedCodePoint'],label,
               match['jaccard'],match['nextJaccard'],match['commonPoints'],
               ' '.join(cpstr(ord(ch)) for ch in match['candidates']),method,
               safe_char(ord(chosen)) if chosen else '',cpstr(ord(chosen)) if chosen else '']
        data.append(row)
        if prev['结果'] != '采纳正确':
            subset[outcome] += 1
            review.append(row)
    for file,records in [('outlines.csv',data),('review.csv',review)]:
        with (OUTPUT/file).open('w',newline='',encoding='utf-8-sig') as f:
            csv.writer(f,quoting=csv.QUOTE_ALL).writerows(records)
    def report(c):
        return dict(total=sum(c.values()),correct=c['correct'],wrong=c['wrong'],abstained=c['abstained'])
    info = dict(
        scope='用同一份临时合成 TTF 对比脚本和离线轮廓法。源字形与轮廓索引同源，仅测试对重编码和曲线转换的适应性。',
        note='未改动油猴。review.csv 仅列出原脚本采纳错误或未采纳的样本。原脚本首选包括拒绝采纳的候选。',
        fontSha256=baseline['sha256']['temporaryTTF'],baseline=baseline['counts'],
        outline=report(counts),outlineOnBaselineExceptions=report(subset),
        simulation='先采纳离线轮廓匹配，未通过时再使用现有脚本已采纳的结果。只作离线对照。',
        outlineFirst=report(combined))
    (OUTPUT/'outlines.json').write_text(json.dumps(info,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(info['outline'],info['outlineOnBaselineExceptions'],info['outlineFirst'])


if __name__=='__main__':
    main()
