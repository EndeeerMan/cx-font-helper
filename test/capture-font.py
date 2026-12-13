"""Read only the embedded font of an already open chapter. No navigation or page dump."""
import argparse
import base64
import hashlib
import json
import os
import re
import sys
from io import BytesIO
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from fontTools.ttLib import TTFont
from websockets.sync.client import connect

BASE = Path(__file__).resolve().parents[1] / 'font-samples'
READ_FONTS = r"""(() => {
  const result = new Set();
  for (const style of document.querySelectorAll('style')) {
    if (!style.textContent.includes('font-cxsecret')) continue;
    let rules;
    try { rules = Array.from(style.sheet?.cssRules || []); } catch { continue; }
    for (const rule of rules) {
      if (rule.type !== 5 || rule.style.getPropertyValue('font-family').replace(/["']/g,'').trim() !== 'font-cxsecret') continue;
      const src = rule.style.getPropertyValue('src');
      for (const m of src.matchAll(/url\(\s*['"]?data:[^,]*?;base64,([A-Za-z0-9+/=\s]+?)['"]?\s*\)/ig)) {
        const data = m[1].replace(/\s/g,'');
        if (data.length <= 6000000) result.add(data);
      }
    }
  }
  return [...result];
})()"""

def save(encoded):
    raw = base64.b64decode(encoded, validate=True)
    ext = {b'\x00\x01\x00\x00':'ttf', b'true':'ttf', b'OTTO':'otf', b'wOFF':'woff', b'wOF2':'woff2'}.get(raw[:4])
    if not ext:
        raise ValueError('Unknown font signature')
    font = TTFont(BytesIO(raw), lazy=True)
    points = {cp for table in font['cmap'].tables if table.isUnicode() for cp in table.cmap}
    if not points:
        raise ValueError('No Unicode cmap')
    digest = hashlib.sha256(raw).hexdigest()
    folder = BASE / digest[:16]
    folder.mkdir(exist_ok=True, parents=True)
    dest = folder / ('original.' + ext)
    if dest.exists():
        if dest.read_bytes() != raw:
            raise ValueError('Existing file differs. No data overwritten.')
    else:
        with dest.open('xb') as f:
            f.write(raw)
    print(dest.relative_to(BASE.parent), 'size',len(raw),'cmap',len(points),'glyphs',font['maxp'].numGlyphs,'sha256',digest,flush=True)
    return digest

def frames(tree):
    yield tree['frame']
    for child in tree.get('childFrames', []):
        yield from frames(child)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--chapter',type=int,required=True)
    parser.add_argument('--course',type=int)
    parser.add_argument('--clazz',type=int)
    args = parser.parse_args()
    def matches(url):
        u = urlsplit(url)
        params = parse_qs(u.query)
        return (u.scheme == 'https' and u.hostname == 'mooc1.chaoxing.com' and u.path == '/mycourse/studentstudy' and
                all(v is None or params.get(k) == [str(v)] for k,v in
                    [('chapterId',args.chapter),('courseId',args.course),('clazzid',args.clazz)]))

    path = Path(os.environ['LOCALAPPDATA'])/'Google/Chrome/User Data/DevToolsActivePort'
    port, route = path.read_text().strip().splitlines()
    if port != '9222' or not re.fullmatch(r'/devtools/browser(?:/[A-Za-z0-9-]+)?', route):
        raise RuntimeError('Expected local Chrome debugging port 9222')
    contexts, saved = {}, set()
    seq = 0
    print('Waiting for local Chrome approval',flush=True)
    with connect('ws://127.0.0.1:9222'+route,open_timeout=120,max_size=24*1024*1024,proxy=None,legacy=True) as ws:
        def call(method,params=None,sid=None):
            nonlocal seq
            seq += 1
            req = dict(id=seq,method=method,params=params or {})
            if sid:
                req['sessionId'] = sid
            ws.send(json.dumps(req))
            while True:
                msg = json.loads(ws.recv(timeout=20))
                if msg.get('id') == seq:
                    if 'error' in msg:
                        raise RuntimeError('Chrome could not complete '+method)
                    return msg['result']
                if msg.get('method') == 'Runtime.executionContextCreated':
                    ctx = msg['params']['context']
                    aux = ctx.get('auxData',{})
                    if aux.get('isDefault'):
                        contexts[(msg.get('sessionId'),aux.get('frameId'))] = ctx['id']
        pages = [t for t in call('Target.getTargets')['targetInfos'] if t['type']=='page' and matches(t['url'])]
        print('Matching chapters',len(pages),flush=True)
        for t in pages:
            sid = call('Target.attachToTarget',dict(targetId=t['targetId'],flatten=True))['sessionId']
            call('Runtime.enable',sid=sid)
            tree = call('Page.getFrameTree',sid=sid)['frameTree']
            if not matches(tree['frame']['url']):
                continue
            for f in frames(tree):
                u = urlsplit(f['url'])
                if u.scheme != 'https' or not (u.hostname or '').endswith('.chaoxing.com'):
                    continue
                if not u.path.rstrip('/').endswith(('/work/doHomeWorkNew','/mooc2/work/dowork')):
                    continue
                ctx = contexts.get((sid,f['id']))
                if ctx is None:
                    continue
                out = call('Runtime.evaluate',dict(expression=READ_FONTS, contextId=ctx,returnByValue=True,silent=True,timeout=15000),sid)
                if 'exceptionDetails' in out:
                    raise RuntimeError('Unable to read inline CSS')
                for value in out['result'].get('value',[]):
                    saved.add(save(value))
    if not saved:
        sys.exit('No matching embedded font found in the open chapter frame.')
    print('Unique embedded fonts',len(saved))

if __name__ == '__main__':
    main()
