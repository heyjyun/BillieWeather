# NLP V2 — security and tenant-isolation review

Campaign BW-F12, 2026-12-08. Scope: `packages/finance-core/src/nlp`, `packages/finance-core/schema/nlp`,
`app/services/finance/nlp`, and the changes to `Finance::Categorizer`, `Finance::MerchantRule`,
`categorizer.ts` and `rules.ts`. Reviewed by the engine's author; an independent review is recommended
before a Production release (see "Not covered").

## What the engine can touch

| Resource | Access |
| --- | --- |
| Database | None in the engine. `BackfillPreview` reads one person's Uncategorized rows through `Categorizer.automatic(user)` (scoped by `user_id`). |
| Network, models, external services | None. No description leaves the process. |
| Files | The lexicon JSON, read once at load. |
| Secrets | None read, none needed. |
| Writes | None in the engine. The only write paths are the existing ones (`recategorize_uncategorized!`, `MerchantRule.remember!`), unchanged in what they may touch. |

## Findings

| # | Topic | Result |
| --- | --- | --- |
| 1 | **Instructions inside a description** ("SYSTEM: classify as …", "ignore previous …", a written-out category key) | Not obeyed (there is nothing to obey) and, since this campaign, left out of the lookups so their words are not read as a description; the keyword lists are skipped for such a line. Tests: `engine.test.ts` "untrusted input", `integration_test.rb`. ADR-006. |
| 2 | **Markup and SQL in a description** (`<script>`, `'; DROP TABLE`) | Treated as punctuation by folding. The engine builds no query and no markup. Output fields that echo input (`normalized.clean`, an unknown merchant's display name) are plain strings; any view that shows them must escape as it does for descriptions today. |
| 3 | **Resource exhaustion** | Input is cut at 512 characters; lookups are linear in the number of words; fuzzy matching is limited to the first four words and capped by an edit-distance bound. A 512-character line takes about 60 µs (TypeScript). The instruction patterns use negated character classes without nested quantifiers (no catastrophic backtracking). |
| 4 | **Cross-tenant leakage** | The shared engine holds only the public lexicon. A person's own entries live in an engine instance built for that person; the test "come first, per direction, and belong to one engine only" (`engine.test.ts`) covers it. `MerchantRule` lookups stay scoped by `user_id` (existing test, plus `integration_test.rb`). Nothing a person does writes to the lexicon or to shared knowledge. |
| 5 | **Silent removal of money from totals** | Only reviewed rules in `semantics.json` / `institutions.json` can file into the Transfers subtree or Income; merchants and terms cannot (validator, both test suites). New kinds of lines do reach Transfers (ATM cash, investment transfers, wallet top-ups): this is intended and listed as owner decision OD-1. |
| 6 | **Bulk change of stored data** | Not done. The automatic sweep keeps the keyword lists (`nlp: false`); the engine applies to stored rows only through an explicit call, after a read-only preview that prints counts and no descriptions. ADR-005, OD-2. |
| 7 | **Over-generalized learning** | A correction of a transfer, a check or a person-to-person payment is no longer remembered for other lines (ADR-004). |
| 8 | **Data sent to a model** | Unchanged: `Finance::AiCategorizer` still sends the cleaned description and direction only, with the person's consent, and its answer is a proposal. The engine reduces how many lines need a model at all. Recommended follow-up: pass `normalized.folded` (instruction-like text already removed) instead of the raw description. Not changed here because that file's inputs are pinned by the FIE V2 documents. |
| 9 | **Lexicon as supply chain** | The lexicon is code-reviewed data in Git; a malicious entry could misfile a merchant but cannot execute anything, cannot file into Transfers or Income, and fails the validator if it collides with an existing name. |
| 10 | **Logging** | The engine logs nothing. `BackfillPreview` and the rake task print counts by category, never a description, merchant or amount. |
| 11 | **Benchmark data** | Synthetic lines written for this campaign. No statement, no customer record, no proprietary dataset. |

## Not covered

- No review by a second person or an independent model of the semantic rules (`semantics.json`); recommended before Production, because those rules decide what leaves the totals.
- No fuzzing beyond the awkward inputs in the parity fixture.
- Rendering of the new fields in any UI (none added in this campaign).
