# ADR-007 — Language and script detection: keep `en | zh | mixed`, add a finer `language`

Status: accepted (2026-12-08, campaign NLP V2 Phase II, task D6).

## Context

Language was represented in exactly one place: the `lang` field of a benchmark case, derived by
`tools/nlp-bench/build-corpus.mjs` (`language()`): any CJK character (Han, kana, Hangul) gives `zh`, CJK plus two
or more Latin letters in a row gives `mixed`, everything else `en`. The classification engine
(`packages/finance-core/src/nlp`, `app/services/finance/nlp`) does not detect or use a language: it only has
`hasCjk`/`cjk?` to choose between word and substring matching. The bench consumes `lang` in one place
(`baseline-region` in `run.ts`: `en` gives region US, anything else CN). Consequences: Japanese and Korean
lines are labelled `zh`/`mixed`, Traditional Chinese cannot be told from Simplified, and non-English Latin text
(German, French, Spanish) is labelled `en`. The frozen held-out set also has five hand-written `lang` labels that
disagree with the rule (h0061, h0101, h0235 labelled `en` although they contain Hangul or kana; h0233, h0238
labelled `zh` although they contain Latin words).

## Decision

1. **`lang` is unchanged** (`en | zh | mixed`, same rule, same results for every dev and validation case, which a
   test asserts). Existing corpora are not rewritten; the JSONL files are byte for byte as before.
2. **A second, finer value `language`** is computed by `detectLanguage(text)` (TypeScript) and
   `Finance::Nlp::Language.detect(text)` (Ruby), with identical behaviour, returning `{ lang, script, language }`:
   - `ja` if the text has any kana; `ko` if it has Hangul and no kana (Japanese text with kanji only is not
     decidable and falls to `zh`); kana wins over Hangul and Han.
   - Han only: `zh-Hans` if it contains characters that exist only in Simplified, `zh-Hant` if only in Traditional,
     `zh` if neither or both. The two character lists are short and conservative (about 60 characters, none of them
     Japanese shinjitai), so the code is correct when given and `zh` is the honest default.
   - No CJK: `latin` for Latin script. **The language of Latin text is not guessed.** `latin` is not `en`.
     A specific code (`de`, `fr`, `es`, ...) is only ever a hand label on a corpus case, never detector output.
   - `cyrillic`, `arabic`, `other` (letters of another script), `und` (no letters).
   - `script` is `han | kana | hangul | latin | cyrillic | arabic | other | none`.
3. **Detection stays out of classification.** No engine output changes, so `engine-cases.json` is not regenerated
   and lexicon/engine behaviour is identical. A new hand-written oracle, `fixtures/nlp/language-cases.json`,
   is replayed by `test/nlp/language.test.ts` and `test/services/finance/nlp/language_test.rb`.
4. **Bench.** A corpus case may carry an optional `language` label (validated against a list in `build-corpus.mjs`);
   when absent `run.ts` calls the detector. `run.sh <set> --by-language` prints and (with `--json`) records a
   per-language table; labels outside the table count as `other`. Without the flag the report is unchanged.

## Alternatives considered

- Replace `lang` values (`ja`, `ko` ...) in place: breaks the published figures, the held-out freeze, and
  `baseline-region`. Rejected.
- Add `language` to every JSONL row: a rewrite of three frozen or published files for no new information.
  Rejected; detection at run time gives the same answer.
- Guess Latin-script languages from stopwords: transaction descriptors are mostly brand names and codes; the
  accuracy would be poor and a wrong claim worse than `latin`. Rejected.
- Use Unicode "Script_Extensions" or a library (CLD, franc): a dependency and a divergence risk between the
  two ports, for text that is typically 2 to 6 tokens. Rejected.

## Consequences and limits

- Japanese lines written only in kanji, and short Han strings without a distinguishing character, are `zh`.
- The engine's `lang` also counts halfwidth katakana as CJK (the bench regex does not); no corpus line has one.
- Nothing yet consumes `language` outside the bench. A future consumer (region guess, statement locale) should
  read `language`, not `lang`.
