"""Builds the v2 fonts (Noto Sans SC / Noto Serif SC, OFL) as static, subset TTFs in assets/fonts/.

Sans: Latin + punctuation + every GB2312 hanzi (body text can be anything).
Serif: Latin + digits + only the hanzi that appear in lib/v2 (titles are fixed strings); rerun after adding titles.
Usage: python -I tool/v2_fonts.py  (from apps/ownline_app)
"""
import glob, io, os, re
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

SRC = {'sans': r'C:/Windows/Fonts/NotoSansSC-VF.ttf', 'serif': r'C:/Windows/Fonts/NotoSerifSC-VF.ttf'}
OUT = 'assets/fonts'
latin = set(range(0x20, 0x7F)) | set(range(0xA0, 0x100)) | {0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2026, 0x00B7, 0x2212, 0x2713}
cjk_punct = set(range(0x3000, 0x3020)) | set(range(0xFF01, 0xFF5F))

def gb2312():
    out = set()
    for hi in range(0xB0, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                out.add(ord(bytes([hi, lo]).decode('gb2312')))
            except UnicodeDecodeError:
                pass
    return out

def v2_hanzi():
    s = set()
    for f in glob.glob('lib/v2/**/*.dart', recursive=True):
        s |= {ord(c) for c in open(f, encoding='utf-8').read() if '\u4e00' <= c <= '\u9fff'}
    return s

def build(kind, weight, chars):
    vf = TTFont(SRC[kind])
    static = instancer.instantiateVariableFont(vf, {'wght': weight})
    opts = subset.Options()
    opts.layout_features = ['*']
    opts.name_IDs = ['*']
    opts.notdef_outline = True
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=chars)
    sub.subset(static)
    path = f'{OUT}/noto-{kind}-sc-{weight}.ttf'
    static.save(path)
    print(path, os.path.getsize(path) // 1024, 'KB')

base = latin | cjk_punct
for w in (400, 600):
    build('sans', w, base | gb2312())
    build('serif', w, base | v2_hanzi() | set(map(ord, '0123456789')))
