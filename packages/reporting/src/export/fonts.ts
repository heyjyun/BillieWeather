// Fonts for PDF export.
//
// pdf-lib's standard fonts (Helvetica) only encode WinAnsi (Latin-1 plus a few typographic marks), so
// they cannot draw Chinese, Japanese, Korean, Greek or Cyrillic. For those the PDF exporter asks the
// injected `loadFont(locale)` for a Unicode font, only when the document's text actually needs it.
//
// The bundled font is packages/reporting/assets/fonts/NotoSansCJK-Report-Regular.ttf (SIL OFL 1.1, see
// OFL.txt and README.md there): Noto Sans CJK SC Regular subset to the national standard character sets
// (GB 2312, Big5, JIS X 0208, KS X 1001 Hangul) plus Latin, Greek, Cyrillic, kana and CJK punctuation,
// converted to TrueType outlines. One file serves zh-CN, zh-TW, ja and ko (pan-CJK coverage; glyph shapes
// follow the Simplified Chinese design). It is never fetched from a CDN: web serves it from a same-origin
// public path, desktop imports it as a Vite asset; both pass the bytes through `loadFont`.

export const REPORT_FONT_FILE = "NotoSansCJK-Report-Regular.ttf";
export const REPORT_FONT_LICENSE_FILE = "OFL.txt";

// U+0080–U+009F in WinAnsi map to these code points.
const WIN_ANSI_EXTRA = new Set([0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178]);

export function isWinAnsi(codePoint: number): boolean {
  return (codePoint >= 0x20 && codePoint <= 0x7e) || (codePoint >= 0xa0 && codePoint <= 0xff) || WIN_ANSI_EXTRA.has(codePoint) || codePoint === 0x0a || codePoint === 0x09 || codePoint === 0x0d;
}

/** True when some text cannot be drawn with the standard PDF fonts. */
export function needsUnicodeFont(texts: Iterable<string>): boolean {
  for (const text of texts) for (const ch of text) if (!isWinAnsi(ch.codePointAt(0)!)) return true;
  return false;
}

/** The bundled font file for a locale (the one CJK subset covers every app locale's non-Latin text). */
export function reportFontFile(_locale: string): string {
  return REPORT_FONT_FILE;
}
