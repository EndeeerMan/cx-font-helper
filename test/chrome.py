"""Run the userscript against a local fixture in an isolated, disposable Chrome profile."""
from pathlib import Path
import base64, hashlib, html, json, os, re, struct, subprocess, tempfile, sys
from io import BytesIO
from fontTools.ttLib import TTFont
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
base = Path(__file__).resolve().parent.parent
browser = Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "Google/Chrome/Application/chrome.exe"
def synthetic_font(text):
    """Draw locally generated glyphs from the reference grid. No course page is needed."""
    data=(base/'font_ref_cx.bin').read_bytes()
    n=struct.unpack_from('<I',data,4)[0]
    points=struct.unpack_from('<'+str(n)+'I',data,20)
    builder=FontBuilder(360,isTTF=True)
    cmap={0xe100+i:'glyph'+str(i) for i in range(len(text))}
    order=['.notdef',*cmap.values()]
    glyphs={'.notdef':TTGlyphPen(None).glyph()}
    for name,ch in zip(cmap.values(),text):
        index=points.index(ord(ch))
        p=20+36*n+72*index
        q=20+4*n+32*index
        pen=TTGlyphPen(None)
        # Both reference grids must agree. A solid 24x24 bitmap alone
        # artificially thickens thin strokes and can lose the coarse shortlist.
        def dot(col,row,side):
            x,y=col*10-60,384-row*10
            pen.moveTo((x,y))
            pen.lineTo((x+side,y))
            pen.lineTo((x+side,y-side))
            pen.lineTo((x,y-side))
            pen.closePath()
        def coarse(col,row):
            k=(row//3)*16+col//3
            return data[q+k//8] & (128>>(k%8))
        for i in range(24*24):
            if not data[p+i//8] & (128>>(i%8)):continue
            cells=[((i%24)*2+a,(i//24)*2+b) for a in (0,1) for b in (0,1)]
            chosen=[xy for xy in cells if coarse(*xy)]
            for col,row in (chosen or cells):
                dot(col,row,9 if chosen else 4)
        glyphs[name]=pen.glyph()
    builder.setupGlyphOrder(order)
    builder.setupCharacterMap(cmap)
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics({name:(360,getattr(g,'xMin',0)) for name,g in glyphs.items()})
    builder.setupHorizontalHeader(ascent=350,descent=-90)
    builder.setupNameTable({'familyName':'CXFixture','styleName':'Regular'})
    builder.setupOS2(sTypoAscender=350,sTypoDescender=-90,usWinAscent=350,usWinDescent=90)
    builder.setupPost()
    out=BytesIO()
    builder.save(out)
    return out.getvalue()

fixture = json.loads((base/'test/fixtures/outline.json').read_text(encoding='utf8'))
font_path = Path(sys.argv[1]) if len(sys.argv)>1 else None
expected = sys.argv[2] if len(sys.argv)>2 else fixture['expected']
raw_font=font_path.read_bytes() if font_path else synthetic_font(expected)
font_data = base64.b64encode(raw_font).decode("ascii")
method = 'gray' if not font_path else None
if font_path:
    digest = hashlib.sha256(raw_font).hexdigest()
    if digest == fixture['sha256']:
        method = 'outline'
    elif font_path.with_name('mapping.json').is_file() and len(sys.argv)==2:
        local = json.loads(font_path.with_name('mapping.json').read_text(encoding='utf8'))
        if local.get('sha256') != digest or local['encodedCount'] != local['matchedCount']:
            raise ValueError('Supply the expected text for this font explicitly')
        expected = ''.join(row['decoded'] for row in local['rows'])
        if len(expected) == 14:
            method = 'outline'
test = (base / "test/fixture.js").read_text(encoding='utf8')
def request_checks():
    """Build offline OCS extractors directly from the two local Git tags."""
    if not (base.parent/'ocsjs'/'.git').exists():
        print('Optional OCS request checks skipped: no sibling ocsjs checkout.',file=sys.stderr)
        return 'const OCS_FIXTURE_RUNNERS = null;'
    build = """
      const { browserSource } = require('./ocs-flow.cjs');
      const entries = ['5.7.1', '5.9.0'].map(v => JSON.stringify(v) + ': ' + browserSource(v));
      process.stdout.write('const OCS_FIXTURE_RUNNERS = {' + entries.join(',') + '};');
    """
    result = subprocess.run(
        ['node', '--no-warnings', '-e', build], cwd=base / 'test', capture_output=True,
        encoding='utf-8', timeout=30, check=True, creationflags=subprocess.CREATE_NO_WINDOW)
    return result.stdout + '\n' + (base / 'test/verify-requests.js').read_text(encoding='utf8')

dist=base / "cx-font-helper.user.js"
if not dist.exists():
    raise SystemExit('Build cx-font-helper.user.js first')
runner=dist.read_text(encoding='utf8')
# Expose only the recognizer from a copy of the actual release. The two DOM
# tests load the unmodified release in separate closures below.
entrypoint='runHelper(document,location);'
if runner.count(entrypoint) != 1:
    raise SystemExit('Expected exactly one userscript entry point')
libs=runner.replace(entrypoint, 'Object.assign(globalThis,{prepareFace});')
with tempfile.TemporaryDirectory(prefix='cx-glyph-regression-') as d:
    folder=Path(d)
    page=folder / "fixture.html"
    head=('<!doctype html><html><head><meta charset="utf-8">'
          '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'; img-src data:; font-src data:">'
          '<script src="release.js"></script><script src="test.js"></script></head><body><main></main></body></html>')
    page.write_text(head, encoding='utf8')
    # Load the large file before Chrome can advance virtual time during dynamic imports.
    (folder/'release.js').write_text('function startRelease(location){\n'+runner+'\n}',encoding='utf8')
    js='const TEST_FONT='+json.dumps(font_data)+';\nconst EXPECTED='+json.dumps(expected,ensure_ascii=False)+';\n'
    js+='const EXPECTED_METHOD='+json.dumps(method)+';\n'
    if method == 'outline':
        woff=TTFont(BytesIO(raw_font))
        woff.flavor='woff'
        temp=BytesIO()
        woff.save(temp)
        js+='const WOFF_FONT='+json.dumps(base64.b64encode(temp.getvalue()).decode('ascii'))+';\n'
        # Move just one glyph by 1/1000 em. Exact point pairs no longer match,
        # while the raster remains close to the reference. Its neighbors must
        # still take the outline path in this same font.
        mixed=TTFont(BytesIO(raw_font))
        cmap=mixed.getBestCmap()
        mixed['glyf'][cmap[min(cmap)]].coordinates.translate((0,1))
        temp=BytesIO()
        mixed.save(temp)
        js+='const MIXED_FONT='+json.dumps(base64.b64encode(temp.getvalue()).decode('ascii'))+';\n'
    swapped=TTFont(BytesIO(raw_font))
    changed=set()
    for subtable in swapped['cmap'].tables:
        if subtable.isUnicode() and len(subtable.cmap)>=2 and id(subtable.cmap) not in changed:
            changed.add(id(subtable.cmap))
            a,b=sorted(subtable.cmap)[:2]
            subtable.cmap[a],subtable.cmap[b]=subtable.cmap[b],subtable.cmap[a]
    temp=BytesIO()
    swapped.save(temp)
    js+='const OTHER_FONT='+json.dumps(base64.b64encode(temp.getvalue()).decode('ascii'))+';\nconst OTHER_EXPECTED='+json.dumps(expected[1]+expected[0]+expected[2:])+';\n'
    blank = TTFont(BytesIO(raw_font))
    chars = blank.getBestCmap()
    blank['glyf'][chars[sorted(chars)[1]]] = TTGlyphPen(None).glyph()
    temp=BytesIO()
    blank.save(temp)
    js+='const UNCERTAIN_FONT='+json.dumps(base64.b64encode(temp.getvalue()).decode('ascii'))+';\n'
    js+=libs+'\n'+request_checks()+'\n'+test
    (folder/'test.js').write_text(js,encoding='utf8')
    proc=subprocess.run([str(browser),'--headless','--user-data-dir='+str(folder/'profile'),'--no-first-run','--no-default-browser-check','--disable-sync','--disable-extensions','--disable-background-networking','--disable-component-update','--disable-default-apps','--disable-gpu','--virtual-time-budget=12000','--dump-dom',page.as_uri()],capture_output=True,timeout=55,creationflags=subprocess.CREATE_NO_WINDOW)
    doc=proc.stdout.decode('utf-8','replace')
    found=re.search(r'<pre id="report">([^<]+)</pre>',doc)
    if not found:
        print('No test output',proc.returncode,len(doc),ascii(doc[:800]),proc.stderr.decode('utf-8','replace')[-460:]);sys.exit(1)
    obj=json.loads(html.unescape(found[1]))
    # The synthetic font uses private-use codepoints outside the Windows GBK console charset.
    sys.stdout.reconfigure(encoding='utf-8')
    print(json.dumps(obj,ensure_ascii=False,indent=1))
    if obj.get('error') or not obj.get('pass'):sys.exit(1)
