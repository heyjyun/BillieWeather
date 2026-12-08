# Lexicon collision data

Inputs of `packages/finance-core/test/nlp/collisionCheck.ts` (run by `test/nlp/collisions.test.ts`). The check runs the real
merchant resolver on ordinary-language probes and fails on any merchant name they reach that is not in `allowlist.json`.

| File | What | Provenance and licence |
| --- | --- | --- |
| `enable1-words.txt.gz` | ENABLE word list (Enhanced North American Benchmark Lexicon), gzip, one word per line, words of three letters or more | Public domain; fetched 2026-12-08 from https://github.com/dolph/dictionary (`enable1.txt`) |
| `statement-tokens.txt` | Statement vocabulary, street and place words, everyday words, other-language statement words | Written by hand by BillieWeather engineering (claude-852f5f73-lex); no statement or third-party list copied |
| `statement-phrases.txt` | Realistic multi-word statement openings that name no lexicon business | Same |
| `cjk-common.txt` | Ordinary Chinese, Japanese and Korean words, street and place words, statement words | Same |
| `allowlist.json` | Reviewed, intended collisions: alias, probes, reason | Reviewed by the same session; an entry that stops matching fails the test |

Fixing a collision, least destructive first: list the alias under `x` (exact-only strong name: whole words, no compact,
OCR-skeleton or edit-distance match) in the merchant file; move it to `w` (weak: only at the start of the merchant text,
a descriptive term outranks it) when the ordinary meaning is the more common one; remove the alias; or allowlist it with a reason.
Bump `version` in `schema/nlp/manifest.json` and refresh the parity fixture (`UPDATE_NLP_FIXTURES=1`).
