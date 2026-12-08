# ADR-005 — Rollout: new rows only, stored rows only on request

Status: accepted (2026-12-08, campaign BW-F12).

## Context

`Finance::Categorizer` (Rails) and `Categorizer` (finance-core) decide the category of a row when it is
imported. Both also run automatically over a person's older Uncategorized rows after every import
(`recategorize_uncategorized!`, `recategorizeUncategorized`), so that better rules clean up older imports.
The NLP engine recognizes far more lines than the keyword lists, and some of what it recognizes moves a row
into the Transfers subtree, which takes it out of income and spending totals. Letting the automatic sweep
use the engine would re-file a large number of stored transactions the first time each person imports
anything after an upgrade, with no preview. The campaign is not authorized to do that.

## Decision

1. Rows being imported are categorized with the engine (`Categorizer.new(user:)`, `new Categorizer(rules, options)`).
2. The automatic sweep over older rows keeps the keyword lists alone (`nlp: false`), exactly as before.
3. Paths a person starts and reviews use the engine: the import preview, "organize" suggestions and
   re-running the categorizer over a statement in the client.
4. Applying the engine to stored Uncategorized rows is a separate, explicit step:
   `bin/rails finance:nlp:preview[user_id]` reports what would change (counts by category and by kind of
   evidence, no descriptions), and `Finance::Categorizer.recategorize_uncategorized!(user:, nlp: true)`
   applies it. The second is an owner decision (OD-2 in the campaign report). It touches only rows that are
   still Uncategorized and not locked by the person, and marks them `category_source: "rule"`.
5. A category a person chose is never changed by any of this.

## Consequences

- A row imported today and an identical row imported last month can differ until the backfill is run. That
  is the cost of not re-filing stored data silently.
- `Categorizer#category_key` (used to decide whether System 0 "already knows" a merchant) includes the
  engine, so reviewed public knowledge and personal learning are judged against what is actually filed.
- Turning the engine off is one argument (`nlp: false`) on either platform; the keyword lists are untouched.
