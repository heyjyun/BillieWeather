# Report export fonts

`NotoSansCJK-Report-Regular.ttf` is the Unicode font the Reports 2.0 PDF exporter
(`packages/reporting/src/export/pdf.ts`) uses when a report contains text the standard PDF fonts cannot
draw: Chinese (zh-CN, zh-TW), Japanese, Korean, Greek or Cyrillic. Latin-only reports never load it.

- Source: Noto Sans CJK SC Regular 2.004, `Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf` from
  https://github.com/notofonts/noto-cjk (sha256 of the source OTF:
  `2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b`).
- License: SIL Open Font License 1.1, full text with the copyright line in `OFL.txt`. This is a modified
  (subset) version, renamed "Noto Sans CJK SC Report Subset"; the OFL's Reserved Font Name ("Source")
  is not used.
- Subset: `build-subset.py` (fontTools). 20,772 glyphs covering every character of GB 2312, Big5,
  JIS X 0208 and KS X 1001 Hangul, plus kana, CJK punctuation, full-width forms, Latin, Greek and
  Cyrillic. CFF outlines converted to TrueType; no hinting or OpenType layout (pdf-lib does not shape).
  About 5.9 MB; the exporter embeds only the glyphs a report uses (typically a few hundred kB).
- One file serves every CJK locale; glyph shapes follow the Simplified Chinese design. Characters
  outside these standard sets (rare Han, emoji) render as an empty box.

Loading: never from a CDN. The exporter takes a `loadFont(locale) → Promise<Uint8Array>` callback.
Web serves this file from a same-origin public path (e.g. `public/reports-studio/fonts/`); the desktop app
imports it as a Vite asset. Both read the bytes and pass them in, only when the export needs them.
