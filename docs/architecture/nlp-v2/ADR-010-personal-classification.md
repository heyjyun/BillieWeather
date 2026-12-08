# ADR-010 — Personal classification intelligence

Status: proposed (2026-12-08, NLP V2 Phase III workstream C, `claude-852f5f73-sem`). Design only. Builds on
ADR-002 (layers), ADR-004 (feedback scope; its deferred counterparty rules and phrase overrides are delivered
here) and [ADR-009](ADR-009-accounting-semantics-v3.md) (accounting invariants). Read on `main` 0989b3fb.

## 1. What exists (reuse, do not rebuild)

| Piece | What it is | Where |
| --- | --- | --- |
| User-confirmed row | `user_locked_fields` (category, kind, …) with `category_source = user`. Automation only touches `Categorizer.automatic` rows (live, Uncategorized, category not locked) | `categorizer.rb:260-262`; `transaction.rb:109-120` |
| Explicit personal rules (legacy) | `finance_merchant_rules` (user_id, merchant_key = first two words, income, category **name**); written by "remember my change" on every recategorization; line-only lines (P2P, checks, transfers) save none | `app/models/finance/merchant_rule.rb:16-40`; `transactions_controller.rb:111`; `rules.ts:7-14`; SQLite `merchant_rules` (0001/0003) |
| Learned preferences | `Finance::Knowledge` / `finance_knowledge_revisions`: append-only, versioned, per user. The evidence is three distinct person-reviewed expense rows of the exact merchant. States candidate→validated→shadow→active→revoked/expired, 90-day expiry, `rollback!` / `restore_through!`. It is owned by BAIE (learning cycle) | `app/services/finance/knowledge.rb:25-28,110-161,206-248`; `docs/architecture/learning-cycle.md` |
| Tag rules | Multi-condition (merchant_key, category, account, project), AND semantics, per-row suppressions, retroactive sweep. They are a precedent for condition storage, but they are not consulted in `categorize` | `app/models/finance/tag_rule.rb:1-40`; `finance_tag_rules` |
| Explanation | `Categorizer#explain` returns `reason` (learned, transfer, income, nlp, rule, region, none), `key` and the NLP reading | `categorizer.ts:151-216` |
| Category identity | `finance_categories.system_key`, unique per user. Renames rewrite MerchantRule names (`category.rb:336`). A delete retargets rules to the parent (`category.rb:406-410`) | `app/models/finance/category.rb` |
| Isolation | Every rule and knowledge query is scoped by `user_id`. `finance_transactions` has a unique (id, user_id) index for composite FKs | `db/schema.rb` |

**Gaps.**

1. MerchantRule outranks the accounting movements (`categorizer.rb:160-162`, `categorizer.ts:214-216`). A rule
   can therefore re-file a recognized movement as spending. Nothing checks invariants after any layer.
2. Rules key on the first two words only. There is no account, counterparty, amount, direction-only or
   phrase condition, and no personal-vs-business action.
3. Rules store category names, not ids.
4. There is no rule editing beyond delete (`settings_controller.rb:114-123`), no preview, no conflict detection,
   and no undo of the retroactive sweep.
5. An explanation never names the rule, the layer it skipped, or why.

## 2. Precedence (decision)

```
0. Accounting invariants (ADR-009 §2): locked fields; confirmed links; RepaymentRecorder rows; sign/kind guard
1. User-confirmed transaction (locked category/kind, category_source user)
2. Explicit personal rules (ClassificationRule v2, then legacy MerchantRule)
3. Learned preferences (Finance::Knowledge, active personal revisions)
4. Deterministic financial semantics (NLP semantic rules, structural kind inference)
5. Global lexicon (NLP merchant/terms, System 0 keyword lists, reviewed public knowledge)
6. Regional terminology (region-gated rules on import)
7. Optional AI suggestions (L4 / AiCategorizer): proposals only, never applied without a person
```

The owner's order puts learned preferences (3) above deterministic semantics (4). Today the code does the opposite
(movement and structural outrank Knowledge). The order is reconciled by splitting semantics in two:

- **Invariants (layer 0)** are facts: a confirmed or paired link, a loan record, a lock, the account structure.
  Nothing outranks them, and a person changes them only by editing the row itself (which makes it layer 1).
- **Semantic classification (layer 4)** is wording evidence ("MORTGAGE PMT", "ZELLE TO"). Preferences may
  outrank it, under the **kind-class guard**:
  - An implicit preference (layer 3) may change the category only *within the kind class the lower layers
    produce* (expense↔expense, income↔income, transfer↔transfer). It may never turn a movement into
    income/expense or the reverse.
  - An explicit rule (layer 2) may cross kind classes, because a person stated it. It still cannot override
    layer 0.
  - The guard also forbids any automatic decision that puts money out into an income-kind category (audit X-3).
    Only a person's own row edit may do that.

A candidate that fails the guard is skipped, the next layer decides, and the explanation records the skip. This is
one pure function, `PersonalPrecedence.resolve(candidates, invariants)`, ported to Ruby and TypeScript with a
shared fixture. `categorize` stays the single entry.

## 3. Storage

**`finance_classification_rules`** (PostgreSQL) and **`classification_rules`** (SQLite) are additive. Planned
columns:

- `id`, `user_id` (FK), `uuid`
- `conditions` jsonb/TEXT JSON, validated by a schema in finance-core:
  - `merchant_key`, `counterparty_key` (for P2P: the normalized payee after "zelle to/from"),
  - `account_id` (own account, composite FK with user), `direction` (in|out|any),
  - `amount_min_minor`, `amount_max_minor`, `currency`,
  - `contains` (a literal phrase, folded with `nlp/fold`; **no user regex**, ADR-006),
  - `recurring_rule_id`.
- `category_id`, a FK to `finance_categories` with a composite (id, user_id) so a rule can never point to another
  person's category.
- `kind_class` (null | expense | income | transfer | review), `business` (null | true | false; drives
  `tax_review` and the project), `priority` (small int, default 0), `active`, `origin` (correction | manual |
  imported_legacy)
- `created_from_transaction_id`, `lock_version`, `deleted_at` (soft delete, for undo), timestamps

The table name avoids `feedback_learning_signals` (migration 20261206010000) and Tax's "treatment" vocabulary.
`category_id` survives renames and moves, and sync uses `system_key` or the name as the portable reference
(`OfficialAccountSync::Catalog` entry added next to `merchant_rules`).

**Legacy MerchantRule** stays read-compatible. It is read as a one-condition rule
(`merchant_key`, `direction`, category by name) ranked after v2 rules. A one-time, per-person, previewed
conversion ("upgrade my rules") copies rows into v2 with `origin: imported_legacy` and keeps the old row until
the person confirms. No silent migration of data.

**Learned preferences** stay in `finance_knowledge_revisions`. No parallel store is created. Extending them beyond
an exact merchant (account, counterparty) is a BAIE change, coordinated and out of this ADR's first tasks.

**Training truth.** Only confirmed data teaches:

- Knowledge evidence comes only from `review` of person-reviewed rows (`knowledge.rb:121-150`). A prediction
  adds no evidence (`:109`).
- A new rule is created only by an explicit person action: a correction with "remember", or the rule editor.
- Unconfirmed AI proposals (`classification_outcomes.correct IS NULL`), engine output and imported file categories
  never create rules or evidence.
- Nothing personal is ever written to the lexicon or to `ReviewedKnowledge`.

## 4. Behaviour

- **Matching and conflicts.** Among active v2 rules that match, the most specific wins: the number of conditions,
  with account and counterparty counting double, a narrower amount range winning, then `priority`, then the
  latest `updated_at`.
  - Saving a rule computes its overlap with existing rules. When the outcome differs, the editor shows the
    conflicting rule and asks the person to pick: narrow, change priority, or replace. Two rules with identical
    conditions are refused (unique index on user plus normalized conditions).
  - A rule never changes a locked row.
  - A learned preference that contradicts an explicit rule for the same merchant is suppressed, as
    `Knowledge.public_rules` already suppresses occupied keys.
- **Explanations.** The `Explanation` gains `layer` (0-7), `source_id` (rule uuid or knowledge version),
  `skipped[]` (`{layer, reason}`: guard, locked, conflict, hidden_category) and `invariant` (which fact fixed
  the kind).
  - It is computed on demand by deterministic replay, so stage one needs no column. The UI shows
    "Why this category?" and "Stored decision differs from today's rules" when the replay disagrees.
  - Persisting `classification_source_id` per row is a later additive migration (PCI-11).
- **Retroactive application, undo and reset.**
  - Creating or editing a rule previews its matches first (a count plus up to 20 rows). On apply, it touches only
    `Categorizer.automatic` rows, in one audited batch (`finance_audit_events` `batch_update` with an `undo_data`
    id list).
  - Undo reverts only rows that are unchanged since the batch.
  - Deleting a rule soft-deletes it. The person picks "keep the rows" (the default) or "also revert rows this rule
    filed", using the same unchanged-since check.
  - "Reset my classification learning" soft-deletes every v2 rule, deletes legacy rules, and revokes active
    Knowledge heads (append `revoked`; `rollback!` restores them). Stored rows stay as they are unless the person
    also asks to revert batches.
  - `Finance::DataDeletion` and the export include the new table.
- **Category hierarchy changes.**
  - Rename: nothing to do (id).
  - Move within the same root kind: the rule follows.
  - Move to a root of another kind (expense↔income): revalidate the rule's `kind_class`; mismatching rules are
    deactivated, with a notice.
  - Delete or merge: retarget to the parent or merge target, as MerchantRule does today, with an audit event and a
    notice.
  - Hide: the rule is inactive while the category is hidden, as `Knowledge.usable?` already requires.
- **Personal vs business.** The `business` action is a separate dimension. It sets `tax_review` and an optional
  project, and never chooses the category by itself.
- **Isolation.**
  - Every read is scoped by `user_id`, and the composite FKs forbid cross-user references.
  - The client keeps rules in the person's own SQLite. The sync catalog is per account.
  - L4 and AiCategorizer receive no rules.
  - Tests cover a second synthetic user with identical descriptions.

## 5. Parity

Ruby `Categorizer#categorize`/`explain` and finance-core `Categorizer#explain` implement the same
`PersonalPrecedence`. The new fixtures `personal-rules-cases.json` and `precedence-guard-cases.json` run in both
ports. The PostgreSQL and SQLite tables have identical columns and checks, with the condition schema in
`packages/finance-core/schema/classification-rule.json`.

## 6. Owner decisions

| ID | What | Why | Alternatives | Recommendation | Consequences | Work continues? |
| --- | --- | --- | --- | --- | --- | --- |
| OD-C1 | Production migration of `finance_classification_rules` (Development additive migration is covered by the dev-update authorization) | Production schema change | Keep MerchantRule only; JSON column on users; new table | New table | Rules gain conditions and survive renames | Yes: PCI-1..5 need no migration |
| OD-C2 | Enforce the kind-class guard on legacy MerchantRule (today it outranks movements) | It can change the category of new imports for people whose rules cross a movement | Shadow only; enforce | Shadow (count and log) for one Development cycle, then enforce | Rare rules stop re-filing transfers as spending | Yes |

The precedence order in §2 is an architecture decision within the delegation, not an owner decision.

## 7. Coordination

- **BAIE** owns Knowledge. This ADR only reads it and adds a revocation entry point for reset.
- **FIE V2** pins AiCategorizer inputs. Personal rules are never sent.
- **Task 01.** Retroactive batches must bump `updated_at` and the future data version. `sync_kinds_for_category!`
  does not (Task 01 inventory).

## 8. Implementation tasks (ordered; Sonnet-sized)

| ID | Ready | Task | Files | Flag | Tests | Depends | Risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| PCI-1 | **Done (shadow): `personal_precedence.rb`, `personalClassification/precedence.ts`, fixture `precedence-guard-cases.json`; Replay records shadow counters. Hook into `categorize` pending (agent -semimpl owns categorizer.*)** | `PersonalPrecedence.resolve` + kind-class guard as pure functions, shadow mode (decision unchanged, the skip is counted) | `app/services/finance/personal_precedence.rb`, `packages/finance-core/src/personalPrecedence.ts`, fixture `precedence-guard-cases.json` | `pci_invariant_gate` (off = shadow) | parity; existing `classification-precedence-cases.json` unchanged with flag off | SEM-0 | medium (watched files) |
| PCI-2 | **Partly done: resolver `Decision`/`explanation`, `Replay`, TS `explainDecision`; `categorizer.*` Explanation fields and UI pending (flag `BILLIE_PCI_EXPLANATIONS`)** | Explanation contract (layer, source_id, skipped, invariant) + "Why this category?" in Rails and client | `categorizer.rb/.ts`, transaction detail views | `pci_explanations` | parity; replay-differs notice | PCI-1 | low |
| PCI-3 | **Done: `personal_classification_training_truth_test.rb`. Finding: `Knowledge.review` with an existing head accepts an unlocked row (not reachable today; BAIE patch in the test comment)** | Training-truth tests: AI predictions, engine output and file categories never add Knowledge evidence or rules; fix any leak found | `test/services/finance/knowledge_test.rb`, `rules.test.ts` | — | as named | — | low |
| PCI-4 | **Not started** | Audited, undoable retroactive batch for `MerchantRule.remember!` (undo_data ids; unchanged-since check) | `merchant_rule.rb`, `categorizer.rb`, `rules.ts`, audit | `pci_rule_undo` | apply/undo round trip; locked rows untouched; `updated_at` bumped | — | medium |
| PCI-5 | **Done: `personal_classification_isolation_test.rb` (rules, knowledge, replay, locked rows, sync snapshot)** | Cross-user isolation suite (rules, knowledge, explanations, sync catalog) | tests only | — | two synthetic users | — | low |
| PCI-6 | Lead go-ahead (additive dev migration; Production = OD-C1) | `finance_classification_rules` + SQLite `classification_rules` + condition schema | `db/migrate`, `db/schema.rb` (claim), `src-tauri/migrations/0038_*` (claim), `schema/classification-rule.json` | — | migration up/down; composite FK; checks equal in both stores | — | medium |
| PCI-7 | After PCI-6 | Rule model + matcher + specificity/conflict detection, legacy MerchantRule adapter | `app/models/finance/classification_rule.rb`, `packages/finance-core/src/personalRules.ts` | `pci_rules_v2` | `personal-rules-cases.json` parity | PCI-1, PCI-6 | medium |
| PCI-8 | After PCI-7 | Counterparty rules for P2P (ADR-004 deferred; unblocks OD-S7 stage 2) | matcher + NLP counterparty extraction | `pci_rules_v2` | "Zelle to SAM" → Rent only for SAM | PCI-7 | medium |
| PCI-9 | After PCI-7 | Rule editor (create/edit/delete, preview, conflicts, business action) Rails + client | `settings_controller.rb`, views, client settings | `pci_rules_v2` | system + vitest | PCI-7, PCI-4 | medium |
| PCI-10 | After PCI-7 | Hierarchy-change handling (move across kinds, delete, merge, hide) + reset/forget-all + DataDeletion/export | `category.rb`, `data_deletion.rb`, Knowledge revoke entry | `pci_rules_v2` | each change type; reset round trip | PCI-7 | medium |
| PCI-11 | Later (additive migration) | Persist `classification_source_id` per row | migration both stores | — | — | PCI-6 | low |
| PCI-12 | Owner OD-C2 | Enforce the guard on legacy rules | `personal_precedence.*` | `pci_invariant_gate` on | shadow counts reviewed first | PCI-1 | medium |
