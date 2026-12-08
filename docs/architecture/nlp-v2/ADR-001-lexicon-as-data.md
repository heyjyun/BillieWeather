# ADR-001 — The financial lexicon is data, shared by both platforms

Status: accepted (2026-12-08, campaign BW-F12).

## Context

Before this campaign the knowledge of the categorizer lived in code: ordered regular-expression lists
written twice (`app/services/finance/categorizer.rb`, `packages/finance-core/src/categorizer.ts`), 24
merchant aliases, and per-region lists that exist only in TypeScript. Adding a merchant meant editing two
programs in step, the order of the lists decided conflicts silently, and nothing recorded why a line was
filed where it was.

## Decision

Knowledge lives in JSON files under `packages/finance-core/schema/nlp/`, read by the TypeScript engine
(`src/nlp`) and the Ruby engine (`app/services/finance/nlp`) alike:

| File | Layer | Holds |
| --- | --- | --- |
| `manifest.json` | — | version, layers, thresholds |
| `processors.json` | global | payment channels ("POS DEBIT") and processors ("SQ *", "支付宝-") |
| `semantics.json` | global | accounting movements recognized from wording |
| `institutions.json` | institution | issuer-specific formats (card payment lines) |
| `merchants.global.json`, `.us.json`, `.cn.json`, `.intl.json` | merchant / regional | businesses, their names, default category, alternatives |
| `terms.json` | global | descriptive words in several languages |
| (a person's entries) | user | given to an engine instance at run time; never in a file |

Rules of the format:

- **One folding rule** (F1, `fold.ts`): a lexicon phrase and a description are compared after the same
  folding, so an entry is written once, in lower case, as people would write it.
- **Latin phrases match whole words; CJK phrases match as substrings.**
- **A validator** (`validateLexicon`, `Lexicon.validate`) runs in both test suites and rejects: a name
  claimed by two businesses, a name that is also a descriptive term, unknown category keys, names too short
  to be safe, a term listed under two categories, a merchant or term that files into Transfers or Income.
- **Versioned**: `manifest.json` `version` (YYYY.M.N) is stamped on every classification (`lexicon`), so a
  stored decision can be traced to the lexicon that made it.
- **Provenance**: entries are written from general knowledge of public brand names and banking vocabulary.
  No proprietary dataset, statement or customer record was used.

## Consequences

- Adding or correcting a merchant is a one-line data change, checked by the validator, with no code review of two ports.
- The Ruby and TypeScript engines are kept identical by replaying `fixtures/nlp/engine-cases.json`
  (ADR-002); after a lexicon change the fixture is refreshed and both suites must pass.
- The older keyword lists remain as a fallback behind the engine. They can be retired once the engine has run on real data for a while (owner decision OD-4).
- The lexicon is bundled into the client (about 150 KB of JSON). It contains only public names.
