"""Offline Source Han CN 1.000 outline comparison for an extracted sfnt subset."""
import argparse
from collections import defaultdict
import csv
from hashlib import sha256
from html import escape
import json
from pathlib import Path
import re
import struct
import sys
import unicodedata

from fontTools.misc import eexec
from fontTools.misc.psCharStrings import T1CharString
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = ROOT / 'font-samples'
BASE = SAMPLES / 'source-han-1.000'
SAMPLE = ROOT / 'test' / 'fixtures' / 'outline.ttf'
FONT_SHA = 'd1d0a0bc93ee2367733902810410322dc58a42cef0b7eb2926a98801cba39a74'
MAP_SHA = '62910ecb736a8ea0c8103da1a0a71f07be305f4e44f6207a9d909b030e6162e9'


def checked(path, digest):
    data = path.read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError('Unexpected input for '+path.name)
    return data


def parse_cmap(text):
    entries = {}
    for typ, lines in re.findall(r'begin(cidchar|cidrange)\s+(.*?)end\1',text,re.S):
        for row in lines.strip().splitlines():
            pts = row.split()
            first = int(pts[0][1:-1],16)
            last = first if typ == 'cidchar' else int(pts[1][1:-1],16)
            for cp in range(first,last+1):
                cid = int(pts[-1]) + cp-first
                if cp in entries and entries[cp] != cid:
                    raise ValueError('Ambiguous Unicode mapping')
                entries[cp] = cid
    return entries


class SourceHan:
    """Read the pinned Adobe CIDFont data without executing a PostScript interpreter."""
    def __init__(self):
        font = checked(BASE/'cidfont.ps.CN', FONT_SHA)
        table = parse_cmap(checked(BASE/'UniSourceHanSansCN-UTF32-H', MAP_SHA).decode('utf-8'))
        header, payload = font.split(b'StartData ',1)
        # Layout specific to this sha256-checked release. All 19 font dictionaries
        # point to the same Type 1 subroutines. Offsets are relative to StartData.
        for key, value in [('CIDMapOffset',57),('FDBytes',1),('GDBytes',3),('CIDCount',65485),
                           ('SubrMapOffset',0),('SDBytes',1),('SubrCount',5)]:
            found = {int(v) for v in re.findall(rb'/'+key.encode()+rb'\s+(\d+)',header)}
            if found != {value}:
                raise ValueError('Unexpected CID layout: '+key)
        length = int(re.search(rb'\(Binary\) (\d+) $', header).group(1))
        self.data = payload[:length]
        self.offsets = [int.from_bytes(self.data[p:p+3],'big') for p in range(58,58+4*65486,4)]
        if not all(0 <= a <= b <= length for a,b in zip(self.offsets,self.offsets[1:])):
            raise ValueError('Invalid CID offsets')
        self.subrs = []
        for i in range(5):
            self.subrs.append(self._decode(self.data[i], self.data[i+1]))
        # The UTF-32 CMap is shared with the larger family. Empty CID slots
        # in cidfont.ps.CN are not renderable and must not enter the dictionary.
        self.cmap = {cp:cid for cp,cid in sorted(table.items()) if self.offsets[cid+1]>self.offsets[cid]}
        if len(self.cmap) != 30757 or len(set(self.cmap.values())) != 30373:
            raise ValueError('Unexpected CN coverage')

    def _decode(self, a, b):
        decoded = eexec.decrypt(self.data[a:b],4330)[0][4:]
        return T1CharString(bytecode=decoded,subrs=self.subrs)

    def glyph(self, cid):
        a, b = self.offsets[cid:cid+2]
        if a == b:
            raise ValueError('Empty CID')
        return self._decode(a,b)


def cpstr(cp):
    return f'U+{cp:04X}'


def safe_char(cp):
    ch = chr(cp)
    return "'"+ch if ch in '=+-@＝＋－＠' or ch.isspace() else ch


def reference_index():
    data = checked(ROOT/'font_ref_cx.bin','ccd62711c2b401b8c851c28fd51b9903f14fb9d10ee6bae2c043eb51cf05ec4f')
    return {cp:i+1 for i,cp in enumerate(struct.unpack_from('<7027I',data,20))}


def points_key(points):
    return sha256(b''.join(struct.pack('>ii',x,y) for x,y in sorted(points))).hexdigest()


def preferred_text(candidates):
    if len(candidates)==1:
        return candidates[0]
    # One CID can represent a unified Han character plus radicals or
    # compatibility forms. Keep all aliases, use ordinary text for this task.
    unified = [cp for cp in candidates if unicodedata.name(chr(cp),'').startswith('CJK UNIFIED IDEOGRAPH-')]
    if len(unified)==1 and all(cp==unified[0] or 0x2E80<=cp<=0x2FDF or
                              unicodedata.normalize('NFKC',chr(cp))==chr(unified[0]) for cp in candidates):
        return unified[0]
    return None


def compare(tt, cmap, src, *, write_csv=True):
    from collections import Counter
    by_cid = defaultdict(list)
    for cp, cid in src.cmap.items():
        by_cid[cid].append(cp)
    query = {}
    owners = defaultdict(list)
    scores = {}
    runner_up = defaultdict(float)
    for name in sorted(set(cmap.values())):
        g = tt['glyf'][name]
        coords, _, flags = g.getCoordinates(tt['glyf'])
        points = {tuple(xy) for xy,flag in zip(coords,flags) if flag & 1}
        query[name] = points
        for point in points:
            owners[point].append(name)
    signature_counts = Counter()
    fingerprints = {}
    for cid in sorted(by_cid):
        pen = RecordingPen()
        src.glyph(cid).draw(pen)
        # Cubics and quadratics use different controls, starting points and
        # winding. Compare only unique on-curve endpoints, regardless of order.
        points = {args[-1] for op,args in pen.value if args}
        key = points_key(points)
        signature_counts[key] += len(by_cid[cid])
        fingerprints[cid] = key, len(points)
        hits = Counter(name for point in points for name in owners.get(point,()))
        for name, common in hits.items():
            similarity = common / (len(points)+len(query[name])-common)
            best = scores.get(name)
            if best is None or similarity > best[0]:
                if best is not None:
                    runner_up[name] = best[0]
                scores[name] = similarity,cid,common
            elif similarity > runner_up[name]:
                runner_up[name] = similarity
    positions = reference_index()
    if write_csv:
        with (BASE/'unicode-cid.csv').open('w',encoding='utf-8-sig',newline='') as f:
            w = csv.writer(f)
            w.writerow(['Unicode','标准字符','CN字形CID','同一CID的码点数','轮廓端点数','端点集合SHA256','相同端点集的码点数','OCS表内序号(从1起)'])
            for cp,cid in src.cmap.items():
                key,n = fingerprints[cid]
                w.writerow([cpstr(cp),safe_char(cp),cid,len(by_cid[cid]),n,key,signature_counts[key],positions.get(cp,'')])
    mappings = []
    for cp, name in sorted(cmap.items()):
        top, cid, common = scores.get(name,(0,None,0))
        runner = runner_up[name]
        candidates = by_cid.get(cid,[])
        # Do not break ties by Unicode or frequency. No FRB2 data or previously
        # recorded expected answers enter this decision.
        target = preferred_text(candidates) if top>=0.85 and top-runner>=0.12 and common>=4 else None
        accept = target is not None
        mappings.append(dict(
            encoded=chr(cp), encodedCodePoint=cpstr(cp), glyphId=tt.getGlyphID(name), glyphName=name,
            decoded=chr(target) if accept else None, decodedCodePoint=cpstr(target) if accept else None,
            sourceCID=cid, candidates=[chr(v) for v in candidates],
            subsetPoints=len(query[name]), sourcePoints=fingerprints[cid][1] if cid is not None else 0,
            commonPoints=common, jaccard=round(top,6), nextJaccard=round(runner,6),
            referenceRow=positions.get(target), subsetAnchorHash=points_key(query[name])))
    print('Source code points',len(src.cmap),'distinct CIDs',len(by_cid),'anchor sets',len(signature_counts),
          'points in nonunique sets',sum(c for c in signature_counts.values() if c>1),flush=True)
    return mappings


def render_preview(tt, rows, digest, out):
    # Embed only numeric SVG contours, no active content, URLs, or font install.
    glyphs = tt.getGlyphSet()
    def outline(glyph):
        pen = SVGPathPen(glyphs)
        glyph.draw(pen)
        return ('<svg viewBox="-40 -40 1080 1080" aria-hidden="true"><path fill="currentColor" '
                'transform="translate(0,880) scale(1,-1)" d="'+escape(pen.getCommands())+'"/></svg>')
    cards = []
    for item in rows:
        decoded = item['decoded'] or '待核'
        cards.append('<article><header><span>'+escape(item['encodedCodePoint'])+'</span><span>GID '+str(item['glyphId'])+
                     '</span></header><section>'+outline(glyphs[item['glyphName']])+'<em>→</em><b>'+escape(decoded)+'</b></section>'+
                     '<footer>原码 '+escape(item['encoded'])+'　·　重合端点 '+str(item['commonPoints'])+'/'+str(item['sourcePoints'])+
                     '</footer></article>')
    page = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>超星字体 · 字形对照</title><style>
*{box-sizing:border-box}body{margin:auto;max-width:1120px;padding:36px 22px;color:#122b3b;background:#f3f6f7;font:16px/1.6 'Microsoft YaHei',sans-serif}
h1{font-size:30px;line-height:1.25;margin:10px 0 5px}p{margin:4px 0 20px;color:#42596b}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}article{border:1px solid #d6e2e6;border-radius:14px;background:white;padding:12px 17px;break-inside:avoid}
header,section{display:flex;align-items:center;justify-content:space-between}header,small{color:#526677;font:13px/1.5 Consolas,monospace}
section{padding:9px 0;justify-content:space-around}svg{width:63px;height:63px}em{color:#7f98a4;font:24px sans-serif}b{font:54px/1.2 'Microsoft YaHei',sans-serif;color:#007463}
footer{border-top:1px solid #e0e8eb;padding-top:6px;color:#475e6d;font-size:14px}small{word-break:break-all;display:block;margin-top:18px}
</style><body><h1>超星字体 · 字形对照</h1><p>左侧取自页面字体的实际轮廓，右侧为按端点比对得到的标准字符。重合端点以同版思源黑体的端点数为分母。</p><main>"""
    out.write_text(page+''.join(cards)+'</main><small>SHA-256　'+digest+'</small></body></html>',encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('font',nargs='?',type=Path,default=SAMPLE)
    args = parser.parse_args()
    raw = args.font.read_bytes()
    digest = sha256(raw).hexdigest()
    out = SAMPLES / digest[:16]
    out.mkdir(parents=True,exist_ok=True)
    tt = TTFont(args.font)
    if 'glyf' not in tt or tt['head'].unitsPerEm != 1000:
        sys.exit('Requires a 1000 UPM TrueType subset for coordinate comparison.')
    cmap = {}
    for tab in tt['cmap'].tables:
        if tab.isUnicode():
            for cp,name in tab.cmap.items():
                if cp in cmap and cmap[cp]!=name:
                    sys.exit('Conflicting Unicode subtables')
                cmap[cp] = name
    if not cmap or len(cmap)>12000:
        sys.exit('Expected a nonempty subset of up to 12000 characters')
    rows = compare(tt,cmap,SourceHan())
    matched = {row['encoded']:row['decoded'] for row in rows if row['decoded'] is not None}
    info = {
        'scope':'只适用于此 SHA-256 的字体。标准字符通过与 Adobe CN 1.000 轮廓端点比对推定。',
        'sha256':digest,'bytes':len(raw),'font':tt['name'].getDebugName(4),'version':tt['name'].getDebugName(5),
        'unitsPerEm':tt['head'].unitsPerEm, 'glyphCount':tt['maxp'].numGlyphs,
        'unmappedGlyphs':sorted(set(tt.getGlyphOrder())-set(cmap.values())),
        'encodedCount':len(rows),'matchedCount':len(matched),
        'sourceSha256':FONT_SHA,'sourceMapSha256':MAP_SHA,
        'method':'端点集合交并比。至少重合 4 点，交并比不低于 0.85，领先次高不少于 0.12。若同一 CID 兼有部首或兼容字，中文正文采用唯一对应的统一汉字，保留候选。',
        'mapping':matched,'rows':rows}
    (out/'mapping.json').write_text(json.dumps(info,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    with (out/'mapping.csv').open('w',encoding='utf-8-sig',newline='') as f:
        w = csv.writer(f)
        w.writerow(['原码点','网页原字符','字体GID','标准码点','识别结果','Adobe CID','匹配端点','原版端点','网页端点','交并比','次高交并比','OCS参考序号'])
        for x in rows:
            w.writerow([x['encodedCodePoint'],safe_char(ord(x['encoded'])),x['glyphId'],x['decodedCodePoint'],
                        safe_char(ord(x['decoded'])) if x['decoded'] else '待核',x['sourceCID'],x['commonPoints'],
                        x['sourcePoints'],x['subsetPoints'],x['jaccard'],x['nextJaccard'],x['referenceRow']])
    render_preview(tt,rows,digest,out/'preview.html')
    print('Mapped',len(matched),'of',len(rows),'for',digest[:16])
    if len(rows)<=50:
        for x in rows:
            print(x['encodedCodePoint'],x['decodedCodePoint'],x['jaccard'],x['nextJaccard'])


if __name__ == '__main__':
    main()
