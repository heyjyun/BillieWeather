// Folding for user-facing list searches (PWA-150): NFKC so full-width Latin and digits typed through
// a CJK IME ("ＳＴＡＲＢＵＣＫＳ", "１２３") and half-width katakana match their plain forms, then a
// locale-aware lower-case so "É" matches "é". Command and import code already folds this way.
export function fold(text: string | null | undefined): string {
  return (text ?? "").normalize("NFKC").toLocaleLowerCase();
}

// True when the folded `query` occurs in the folded `haystack`.
export function foldIncludes(haystack: string | null | undefined, query: string): boolean {
  return fold(haystack).includes(fold(query));
}
