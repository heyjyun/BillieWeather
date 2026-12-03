// Garbled numeric tokens: an OCR engine replaced digits of a number with letters, typically the
// last digits of a right-aligned amount ("36,237.9łł", "52.175,3ą" from Apple Vision, reported at
// confidence 1.0; tools/ocr-bench/RESULTS.md). Pure, shared by the OCR layer (the page is re-read
// by another engine) and the financial layer (such a value must never be accepted as an amount).
//
// A token is garbled when, after signs, currency symbols and closing punctuation are removed, it
//   - consists only of digits, the separators . , ' and letters,
//   - starts with a digit, contains a separator and at least three digits ("1'234.5é"), and
//   - contains a Latin letter with a diacritic or a combining mark ("ł", "ą"), or one or two plain
//     letters between digits ("1,2O4.50").
// Units, identifiers, dates with month names and CJK counters are not garbled: "12kg", "ABC123",
// "INV-2026-01", "12.Mar.2026", "1,234.56円".

const EDGE = /^[\s(+\-−–$€£¥₩₹]+|[\s)%.,;:!?]+$/gu;
const SHAPE = /^\d[\p{L}\p{M}\d.,']*$/u;
const ACCENTED_LATIN = /[\p{M}]|(?![A-Za-z])\p{Script=Latin}/u;
const LETTERS_BETWEEN_DIGITS = /\d[.,']?[A-Za-z]{1,2}[.,']?\d/;

export function isGarbledNumericToken(raw: string): boolean {
  const token = raw.normalize("NFC").replace(EDGE, "");
  if (!SHAPE.test(token) || !/[.,]/.test(token) || !/\p{L}|\p{M}/u.test(token)) return false;
  if ((token.match(/\d/g)?.length ?? 0) < 3) return false;
  if (ACCENTED_LATIN.test(token)) return true;
  return LETTERS_BETWEEN_DIGITS.test(token) && !/[A-Za-z]{3}/.test(token) && !/[^\x00-\x7F]/.test(token);
}

/** The garbled numeric tokens in a piece of recognised text (tokens are separated by white space). */
export function garbledNumericTokens(text: string): string[] {
  return text.split(/\s+/u).filter((token) => token !== "" && isGarbledNumericToken(token));
}

export function hasGarbledNumericToken(text: string): boolean {
  return garbledNumericTokens(text).length > 0;
}
