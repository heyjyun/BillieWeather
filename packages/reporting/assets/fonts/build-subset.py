#!/usr/bin/env python3
# Rebuilds NotoSansCJK-Report-Regular.ttf (Reports 2.0 PDF export font) from the official Noto Sans CJK SC
# Regular OTF. Requires fontTools (pip install fonttools). Run with -I from an empty directory:
#
#   curl -sSLo NotoSansCJKsc-Regular.otf https://github.com/notofonts/noto-cjk/raw/main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf
#   python3 -I build-subset.py NotoSansCJKsc-Regular.otf NotoSansCJK-Report-Regular.ttf
#
# Coverage: ASCII, Latin-1, Latin Extended A/B and Additional, Greek, Cyrillic, general punctuation,
# currency, letterlike, arrows, math, box/shapes, CJK symbols and punctuation, kana, Hangul compatibility
# jamo, half/full-width forms, and every character of GB 2312, Big5, JIS X 0208 and KS X 1001 (Hangul
# syllables and symbols). Layout tables and hinting are dropped (pdf-lib does not shape text); CFF
# outlines are converted to TrueType because pdf-lib/fontkit subsets glyf fonts reliably.
import subprocess, sys, tempfile, os
from fontTools.ttLib import TTFont, newTable
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen

def codepoints():
    cps = set(range(0x20, 0x7F)) | set(range(0xA0, 0x180))
    for a, b in [(0x180,0x24F),(0x2B0,0x2FF),(0x300,0x36F),(0x370,0x3FF),(0x400,0x4FF),(0x1E00,0x1EFF),(0x2000,0x206F),(0x20A0,0x20BF),(0x2100,0x214F),(0x2190,0x21FF),(0x2200,0x22FF),(0x2460,0x24FF),(0x2500,0x257F),(0x25A0,0x25FF),
                 (0x3000,0x303F),(0x3040,0x309F),(0x30A0,0x30FF),(0x31F0,0x31FF),(0x3200,0x32FF),(0x3300,0x33FF),(0x3130,0x318F),(0xFF00,0xFFEF),(0xFE30,0xFE4F)]:
        cps |= set(range(a, b + 1))
    def dbcs(codec, lead, trail):
        out = set()
        for hi in lead:
            for lo in trail:
                try: s = bytes([hi, lo]).decode(codec)
                except Exception: continue
                if len(s) == 1: out.add(ord(s))
        return out
    cps |= dbcs('gb2312', range(0xA1, 0xF8), range(0xA1, 0xFF))
    cps |= dbcs('big5', range(0xA1, 0xFA), list(range(0x40, 0x7F)) + list(range(0xA1, 0xFF)))
    cps |= dbcs('euc_jp', range(0xA1, 0xF5), range(0xA1, 0xFF))
    cps |= dbcs('euc_kr', range(0xA1, 0xAD), range(0xA1, 0xFF))
    cps |= dbcs('euc_kr', range(0xB0, 0xC9), range(0xA1, 0xFF))
    return sorted(cps)

def to_truetype(font):
    order = font.getGlyphOrder(); glyphs = font.getGlyphSet()
    glyf = newTable("glyf"); glyf.glyphOrder = order; glyf.glyphs = {}
    for name in order:
        pen = TTGlyphPen(glyphs); glyphs[name].draw(Cu2QuPen(pen, 1.0, reverse_direction=True)); glyf[name] = pen.glyph()
    font["glyf"] = glyf; font["loca"] = newTable("loca")
    for tag in ("CFF ", "VORG"):
        if tag in font: del font[tag]
    maxp = font["maxp"]; maxp.tableVersion = 0x00010000
    for attr in ("maxZones", "maxTwilightPoints", "maxStorage", "maxFunctionDefs", "maxInstructionDefs", "maxStackElements", "maxSizeOfInstructions", "maxComponentElements", "maxComponentDepth"):
        setattr(maxp, attr, 0)
    maxp.maxZones = 1
    font["head"].indexToLocFormat = 0; font["head"].glyphDataFormat = 0
    font["post"].formatType = 3.0
    font.sfntVersion = "\x00\x01\x00\x00"

def rename(font):
    name = font["name"]
    for rec in list(name.names):
        if rec.nameID in (1, 4, 16): name.setName("Noto Sans CJK SC Report Subset", rec.nameID, rec.platformID, rec.platEncID, rec.langID)
        elif rec.nameID == 6: name.setName("NotoSansCJKsc-ReportSubset", 6, rec.platformID, rec.platEncID, rec.langID)
        elif rec.nameID == 3: name.setName("2.004;BillieWeather;NotoSansCJKsc-ReportSubset", 3, rec.platformID, rec.platEncID, rec.langID)

def main(src, dst):
    with tempfile.TemporaryDirectory() as tmp:
        unicodes = os.path.join(tmp, "unicodes.txt"); sub = os.path.join(tmp, "sub.otf")
        open(unicodes, "w").write(",".join("U+%04X" % c for c in codepoints()))
        subprocess.run([sys.executable, "-I", "-m", "fontTools.subset", src, f"--unicodes-file={unicodes}", f"--output-file={sub}", "--layout-features=",
                        "--no-hinting", "--desubroutinize", "--name-IDs=*", "--drop-tables+=GSUB,GPOS,GDEF,VORG,vhea,vmtx,DSIG"], check=True)
        font = TTFont(sub); to_truetype(font); rename(font); font.save(dst)

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
