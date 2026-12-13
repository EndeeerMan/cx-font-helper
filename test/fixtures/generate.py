"""Rebuild the offline TTF and its expected results from Adobe Source Han Sans CN.

Run python -B test/fixtures/generate.py with Python 3.12 and fontTools 4.67.0.
The two Adobe inputs are pinned by outline_map.SourceHan. No browser is used.
"""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys
from unittest.mock import patch

from fontTools.ttLib import TTFont

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import benchmark_source
import outline_map

TEXT = '方舟载梦行千里一程山水满船星'
NOTICE = 'Copyright 2014 Adobe Systems Incorporated. All Rights Reserved.'
TRADEMARK = 'Source is a trademark of Adobe Systems Incorporated in the United States and/or other countries.'
DESCRIPTION = ('Modified from Adobe Source Han Sans CN Normal 1.000. '
               'Test subset of 14 glyphs converted to quadratic curves and remapped to U+E100..U+E10D.')


def make_subset(source):
    raw = BytesIO()
    with patch.object(benchmark_source, 'PUA', 0xE100):
        benchmark_source.make_font(raw, source, [ord(ch) for ch in TEXT])
    with TTFont(raw, recalcTimestamp=False) as font:
        names = {0: NOTICE, 7: TRADEMARK, 10: DESCRIPTION,
                 13: 'Apache License, Version 2.0', 14: 'https://www.apache.org/licenses/LICENSE-2.0'}
        for key, value in names.items():
            font['name'].setName(value, key, 3, 1, 0x409)
        out = BytesIO()
        font.save(out)
        return out.getvalue()


def main():
    source = outline_map.SourceHan()
    data = make_subset(source)
    with TTFont(BytesIO(data)) as font:
        rows = outline_map.compare(font, font.getBestCmap(), source, write_csv=False)
    if [row['decoded'] for row in rows] != list(TEXT):
        raise ValueError('The reference outlines did not reproduce the expected text')
    info = {
        'expected': TEXT, 'sha256': sha256(data).hexdigest(),
        'description': DESCRIPTION, 'copyright': NOTICE, 'trademark': TRADEMARK,
        'source': 'https://github.com/adobe-fonts/source-han-sans/tree/1.000',
        'fontLicense': 'Apache-2.0',
        'rows': rows,
    }
    (HERE / 'outline.ttf').write_bytes(data)
    (HERE / 'outline.json').write_bytes((json.dumps(info, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
    print('outline.ttf', info['sha256'])


if __name__ == '__main__':
    main()
