// Language and script detection for a transaction description. Ported line for line to
// app/services/finance/nlp/language.rb; both replay fixtures/nlp/language-cases.json. Decision: ADR-007.
//
// Two answers, so that old consumers keep working:
//  - `lang`: the original three values ("en" | "zh" | "mixed"). Any CJK text (Han, kana, Hangul) counts as "zh",
//    CJK plus two or more Latin letters in a row as "mixed", everything else as "en". Unchanged since the first
//    benchmark corpus, so existing labels and figures stay valid. It is a coarse script class, not a language.
//  - `language`: a finer code, given only where the characters decide it: "ja" (any kana), "ko" (Hangul, no
//    kana), "zh-Hans" / "zh-Hant" (Han only, and only characters that exist in one form exclusively), "zh" (Han
//    only, form not decidable), "latin" (Latin script: the language is NOT guessed, "latin" is not "en"),
//    "cyrillic", "arabic", "other" (letters of another script), "und" (no letters).
// `script` names the dominant script family: "han" | "kana" | "hangul" | "latin" | "cyrillic" | "arabic" | "other" | "none".

export type LegacyLang = "en" | "zh" | "mixed";
export type Language = "ja" | "ko" | "zh" | "zh-Hans" | "zh-Hant" | "latin" | "cyrillic" | "arabic" | "other" | "und";
export type Script = "han" | "kana" | "hangul" | "latin" | "cyrillic" | "arabic" | "other" | "none";
export interface Detected { lang: LegacyLang; script: Script; language: Language }

const CJK_ANY = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/u;
const HANGUL = /\p{Script=Hangul}/u;
const HAN = /\p{Script=Han}/u;
const LATIN_RUN = /[A-Za-z]{2,}/;
const LATIN = /\p{Script=Latin}/u;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const ARABIC = /\p{Script=Arabic}/u;
const LETTER = /\p{L}/u;

// Characters that exist in only one of the two Chinese forms (and are not Japanese shinjitai either).
const SIMPLIFIED_ONLY = new Set(Array.from("们这国发务对货银买钱费账单车边关时电话说请还没认让现关优惠结换项应开厅馆饭门问间场报阅书业"));
const TRADITIONAL_ONLY = new Set(Array.from("們這國發務對貨銀買錢費賬單車邊關時電話說請還沒認讓現優惠結換項應開廳館飯門問間場報閱書業"));

export function detectLanguage(text: string): Detected {
  const lang: LegacyLang = CJK_ANY.test(text) ? (LATIN_RUN.test(text) ? "mixed" : "zh") : "en";
  if (KANA.test(text)) return { lang, script: "kana", language: "ja" };
  if (HANGUL.test(text)) return { lang, script: "hangul", language: "ko" };
  if (HAN.test(text)) {
    let simplified = false;
    let traditional = false;
    for (const char of text) {
      if (SIMPLIFIED_ONLY.has(char)) simplified = true;
      else if (TRADITIONAL_ONLY.has(char)) traditional = true;
    }
    const language: Language = simplified === traditional ? "zh" : simplified ? "zh-Hans" : "zh-Hant";
    return { lang, script: "han", language };
  }
  if (LATIN.test(text)) return { lang, script: "latin", language: "latin" };
  if (CYRILLIC.test(text)) return { lang, script: "cyrillic", language: "cyrillic" };
  if (ARABIC.test(text)) return { lang, script: "arabic", language: "arabic" };
  if (LETTER.test(text)) return { lang, script: "other", language: "other" };
  return { lang, script: "none", language: "und" };
}
