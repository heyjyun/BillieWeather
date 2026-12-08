# ADR-008 — Layer L4: a model adapter on BAIE, deterministic first

Status: accepted for the mocked core (2026-12-08, NLP V2 Phase II workstream E, `claude-fccdda19-l4`). Off by default.
Live use needs owner decisions (end of this file).

## Context

ADR-002 places a model at L4: "for what is still undecided; its answer is a proposal a person approves". Today the
only model call for categories is `Finance::AiCategorizer` (on demand, never on import). It sends every
Uncategorized row and discards everything the engine knows about it: `Categorizer#nlp_reading` (score, band,
suggestion, candidates, reasons) is not persisted or read. So person-to-person payments, checks and lines carrying
text addressed to a classifier are sent to the model like any other open line.

The owner's text for workstream E was cut off after "Implement: confidence-aware escalation, structured model
responses, response…". The visible requirements: the deterministic engine stays primary; the model is used only for
unknown merchants, ambiguous descriptions, conflicting evidence, unrecognized international merchants, complex
descriptions, low confidence and cases needing context; integrate with BAIE and do not build a competing
orchestrator; inspect the existing routing, model selection, privacy and cost controls first. Everything below that
goes further is an assumption, listed as such (A1-A9).

What exists and is reused (read on `main` a3996947):

- `Ai::Gateway.complete` is the single entry for model calls: sensitive-content refusal, capability preflight,
  `Ai::Policy` (consent `managed_ai_allowed?`, demo block, managed targets only, `Limits`, entitlements,
  `CredentialRegistry` limits), `UsageMeter` reservation and metering, a 15 s circuit breaker, fallback only on
  unsupported/unavailable/timeout. `BILLIE_PRODUCTION_AI_LIVE=0` is the Production kill switch.
- Task `categorize` in `config/ai/capabilities.v1.json`: model tier S1 only, one tier, structured "choice",
  deterministic first. S1 is `Ai::Adapters::GeminiDecision`: it turns the request into one choice question per item
  over opaque ids, shares one category list across all items, ignores the free-form instructions, needs 2-255
  categories and at most 150 items, and keeps only answers with confidence 0.95 or more.
- `Finance::AiCategorizer`: cleaned text (`clean_text`: credential-like text rejected, e-mail and digit runs removed,
  80 characters), direction, the visible category paths (hidden and Transfers subtrees left out); a 20 s per-person
  cooldown (`claim_run!`); `apply!` and `Ledger#apply_ai_categories` (automatic rows only, `category_source` "ai",
  `category_model`, one audited undoable batch "ai_apply", `ClassificationOutcome` rows for an S1 usage event,
  `Knowledge.discover`).

## Decision

L4 is two new files and nothing else changes:

| Part | File |
| --- | --- |
| Selection policy (pure) | `app/services/finance/nlp/escalation.rb` (`Finance::Nlp::Escalation.decide`) |
| Request, validation, cache, proposals | `app/services/finance/nlp/l4_adapter.rb` (`Finance::Nlp::L4Adapter`) |
| Tests (mocked gateway) | `test/services/finance/nlp/escalation_test.rb`, `test/services/finance/nlp/l4_adapter_test.rb` |

`Finance::AiCategorizer`, `Ai::Router`, `Ai::Gateway`, `capabilities.v1.json`, `Ai::LayerConfig`, `Categorizer` and
`Ledger` are not edited. L4 is not wired into a controller or a client yet (A9).

### 1. Escalation policy

`Escalation.decide(reading:, category:, locked:, safe_text:)` reads the engine's reading and what the
deterministic categorizer returned for the same row, and answers one reason. The adapter re-reads every automatic
row (`Categorizer.automatic`: Uncategorized, category not locked) with `Categorizer.new(nlp: true).categorize`, so
"deterministic" means the full current order of ADR-002 (person's rules, accounting movements, structural transfers
and income, learned knowledge, recognized businesses and terms, keyword lists).

Never escalated, in the order tested:

| Reason | When |
| --- | --- |
| `user_locked` | the person locked the category (the adapter's row scope already excludes these) |
| `engine_unavailable` | no reading (`nlp: false`) |
| `deterministic` | the categorizer returned a category now, or the engine filed a `key` (score 0.7 and above: bands medium and high never escalate) |
| `decided` | the engine recognized the line as deliberately uncategorized: person-to-person payments and checks, money in or out |
| `accounting_movement` | any semantic rule matched (fees, interest, tax, payroll, card and loan payments, cash, investments, transfers). Transfers and Income are decided only by the reviewed accounting rules (ADR-002), never by a model |
| `instruction_text` | the description carries text addressed to a classifier (`normalized.instructionText`, reason `instruction_text_ignored`). The engine and the keyword lists already refuse it; the model must not be the weak link (ADR-006) |
| `money_in_unresolved` | money in without refund wording: income versus transfer is an accounting question, left to the structural step and the person (A3) |
| `no_safe_text` | `AiCategorizer.clean_text` leaves nothing, or the description is empty |

Escalated (the row is still Uncategorized, so its score is below 0.7: band low or none), first match wins:

| Reason | Engine signal | Owner's case | Restricts the answer |
| --- | --- | --- | --- |
| `conflicting_evidence` | `conflicting_terms` | conflicting evidence, complex descriptions (A2) | yes |
| `ambiguous_merchant` | `ambiguous_merchant` (a known business without one category) | ambiguous descriptions | yes |
| `approximate_merchant` | `approximate_merchant_name` below 0.7 (two edits, short CJK misread) | low confidence | yes |
| `low_confidence` | a `suggestion` (0.4-0.7), `weak_term_only` or band low | low confidence | yes |
| `unknown_international_merchant` | `unknown_merchant` and the folded text is in a non-Latin script (`Language.detect`, ADR-007) | unrecognized international merchants | no |
| `unknown_merchant` | `unknown_merchant` | unknown merchants | no |
| `unrecognized` | nothing matched and no reason was given | (catch-all) | no |

"Cases needing context" are not served with more context: the model gets the same fields as today (A4). A row
escalates only through these reasons; the restricting ones carry the engine's candidates (`suggestion` plus
`candidates`), mapped to the person's category names and widened to their subtrees (the model may refine "Food" to
"Food › Groceries"); transfer and hidden categories are removed from the set.

### 2. Disclosure: nothing beyond what AiCategorizer sends

The request is built in exactly AiCategorizer's payload shape: `{categories: [visible paths + "Uncategorized"],
items: [{key, text, direction}]}`, with `text = AiCategorizer.clean_text(original_description)`, grouped by cleaned
text, direction and candidate set. No amounts, dates, account data, engine scores, reasons or candidates are sent.
Because fewer rows qualify (decided, instruction-text and money-in rows are dropped), L4 sends a subset of what
"Categorize with AI" sends for the same person. A row whose cleaned text `ProviderPrivacy.sensitive?` flags is
skipped individually (`skipped[:sensitive]`); a sensitive category name refuses the run, as in AiCategorizer.

The claim "candidates may order or restrict the category list without new user data" was checked:

- Restricting the list sent to the provider would disclose nothing new about the person: the candidates are a subset
  of their own category tree, derived from descriptions that are sent anyway. It would disclose the engine's reading,
  which is not user data.
- It is not possible on the current route. The S1 Decisions adapter shares one category list across all items in a
  request, so a per-item restriction cannot be expressed; a global union would change the answers for unrestricted
  items. Order carries no meaning in a choice question over opaque ids.
- Decision: the full list is sent, as today, and the restriction is applied after the answer (section 4). Sending
  candidates as hints in the prompt needs a route that reads per-item instructions (an S2 structured route for
  `categorize`), which is a BAIE/FIE V2-owned change to `capabilities.v1.json` (OD-L4-4).
- `normalized.folded` (ADR-006, SECURITY-REVIEW item 8) is used only as cache-key material (hashed), not as the text
  sent: sending it would change the pinned inputs FIE V2 documents (OD-L4-2). The instruction-text rows it would
  protect against are not sent at all.

### 3. Route: Ai::Gateway, Tasks::CATEGORIZE, existing controls

`Ai::Gateway.complete(user:, request:)` with `Ai::Request(task: Tasks::CATEGORIZE, schema "billie_categories",
max_output_tokens min(8000, 400 + 40 per item), timeout 45)`. No new task, tier, route, model choice, credential or
limit. Consequences, all inherited and intended:

- Consent: the adapter requires `consent: true` per run (as AiCategorizer) and the Gateway's Policy checks the
  person's managed-AI consent; public Web and Stable use only server-side BillieWeather AI; custom AI connections stay
  in the Mac Dev native layer and are never reached from here.
- Limits, metering and kill switch: `UsageMeter`, `Ai::Limits`, per-tier RPM and monthly caps, entitlements and
  `BILLIE_PRODUCTION_AI_LIVE=0` apply unchanged; every attempt is an `ai_usage_events` row.
- S1 limitations respected: at most `AiCategorizer::MAX_ITEMS` (150) items per request; the instructions are a
  harmless extra for structured adapters and are ignored by S1; answers below S1's 0.95 confidence arrive as missing
  keys and stay Uncategorized; a tree with more than 254 visible categories is refused by S1 (`unsupported`) and the
  run falls back (section 6). A test builds the L4 request through `GeminiDecision#build` (no network) to pin this.

### 4. Structured response validation

`L4Adapter.validate` accepts an assignment only when all hold; otherwise it records a rejection reason and the row
stays Uncategorized:

| Check | Rejection |
| --- | --- |
| the key was asked | (ignored) |
| the key appears once | `duplicate_key` (both answers dropped) |
| the category is in the allowed enum (full path or leaf) | `not_allowed` |
| it is not "Uncategorized" | `abstained` |
| an income category only for money in | `income_for_money_out` |
| when the engine had candidates, the category is one of them or below one | `outside_candidates` |

A malformed answer (not JSON, no `assignments` array, more than 200 KB) is `invalid_result`. Proposed new
subcategories are ignored: L4 never proposes categories (AiCategorizer's proposal flow is unchanged).

### 5. Combining with the deterministic result

The model's answer is a proposal and never overrides a deterministic key: only rows the deterministic layers left
open reach it, and a row is re-read deterministically at preview time. `preview` writes nothing to a transaction and
returns rows in the shape of `AiCategorizer#preview` (`ids, text, direction, category`, plus `reason`, `restricted`,
`model`, `usage_event_id`, `cached`). `L4Adapter.apply!(user:, rows:)` hands the rows a person kept to
`AiCategorizer.apply!` (grouped per model run), which goes through `Ledger#apply_ai_categories`: automatic rows only
(invariant I-16), `category_source` "ai", one audited undoable "ai_apply" batch, `ClassificationOutcome` rows when the
usage event is an S1 categorize event, `Knowledge.discover`. A person's later correction marks the outcome right or
wrong (`ClassificationOutcome.review`) and becomes an L0 rule, which outranks L4 next time.

`category_model` is versioned as `<provider>+nlp-l4.v1` (for example `gemini_decisions+nlp-l4.v1`), so L4 rows are
told apart from "Categorize with AI" rows (`gemini_decisions`/`openai`) without a new `category_source` value (which
would need financial-schema.json, Ruby Domain, a SQLite migration and parity tests; A6). Scores are not combined
arithmetically (ADR-003): the engine's evidence gates which answers are acceptable; the model's confidence is S1's
own 0.95 gate and is never stored or shown.

### 6. Caching, cost bounds, failure

- Cache key: SHA-256 of (person id, `normalized.folded`, direction, lexicon version, prompt version `nlp-l4.v1`,
  digest of the allowed paths, candidate set) in `Rails.cache`. The person id and the tree digest are additions to
  the requested key (A5): answers are category names of one person's tree and must not cross tenants or survive a
  tree change. Values: the category name and model label; an abstention is cached as "". TTL: 30 days for answers,
  1 day for abstentions. A cached answer is re-validated against the current tree and candidates before use. Plain
  description text is never a cache key.
- Cost bounds: one Gateway request per `preview`, at most 150 distinct merchants; only uncached rows are sent; the
  AiCategorizer 20 s cooldown column is shared (`claim_run!`), so L4 and "Categorize with AI" cannot double the
  request rate; the Gateway's monthly request, token and spend limits apply. Cached-only runs make no request and do
  not claim the cooldown.
- Failure: any `Ai::Error` or invalid result (quota, limit, consent, policy, sensitive, unavailable, timeout,
  unsupported, malformed) returns a Result with `error` set and no rows; nothing is written, nothing is cached, every
  line stays Uncategorized. Preconditions raise `AiCategorizer::Error`: `not_configured` (flag off or no route),
  `consent_required`, `nothing_to_do`, `wait` (cooldown).
- Feature flag: `BILLIE_NLP_L4=1` enables `preview`; unset (the default everywhere) it raises `not_configured` before
  reading any row, and no existing code path calls L4. Behaviour with the flag off is unchanged by construction.

### 7. Evaluation

- Unit and integration tests with a MOCKED gateway (no provider, no network): escalation table, payload contents,
  validation, cache, failure fallback, audited apply, S1 request compatibility.
- Online, once enabled by the owner: `ClassificationOutcome` per applied L4 row and `Ai::LayerMetrics`
  classification accuracy, split by `category_model` suffix `+nlp-l4.v1`; `Result.skipped` and `Result.rejected`
  counts per run (log them when wiring the UI).
- Offline: the bench task below (E4). Real-data evaluation follows workstream C's rules (local, sanitized, consented).

### 8. Compatibility with FIE V2 (`claude-b7d5a10d`, `fie-v2-baie`)

- No file FIE V2 documents or changes is edited: `ai_categorizer.rb` (its "call site 13" line citations stay valid),
  `router.rb`, `gateway.rb`, `tasks.rb`, `capabilities.v1.json`, `layer_config.rb`, `agent.rb`, `tools.rb`.
- No new task, tier or route, so `Router.plan` and FIE V2's `RoutePolicy` see nothing new.
- L4 is a new categorize call site with the same inputs as call site 13 (cleaned merchant text and direction; no
  amounts, dates or numbers), structured JSON output, validated post hoc. NumericGuard and the evidence ledger are
  not relevant (no numbers). FIE V2 may list it in `UNGROUNDED_PATHS.md` as call site 13b.
- Announced in docs/handoff/CROSS_CAMPAIGN_COORDINATION.md before any change to AiCategorizer's pinned inputs; none
  is made here.

## Assumptions (owner text cut off)

- A1. "Structured model responses, response…" is read as: a structured schema plus strict validation of the
  response; no free-form explanations are stored or shown.
- A2. "Complex descriptions" map to conflicting evidence (several trades in one line) and the `unrecognized`
  catch-all; there is no separate complexity score.
- A3. Money in without refund wording never escalates, although "Categorize with AI" sends it today. Conservative:
  income and transfers stay with the reviewed accounting rules (ADR-002).
- A4. "Cases needing context" get no additional context; account type, amount ranges, dates or recurrence would be a
  new disclosure (OD-L4-3).
- A5. The cache key adds the person id, the allowed-paths digest and the candidate set to (folded text, direction,
  lexicon version, prompt version).
- A6. No new `category_source`; the L4 version lives in `category_model`.
- A7. Restriction is strict: an answer outside the engine's candidates is rejected, even if right. This trades
  coverage for a lower wrong-proposal rate; the bench task measures the trade.
- A8. Cached rows carry no usage event, so they produce no `ClassificationOutcome` rows when applied (the existing
  apply path requires an S1 usage event). Accepted for v1.
- A9. No controller or client wiring: the existing "AI Suggestions" preview panel is the natural surface, behind
  the flag; it changes routes and UI owned with BAIE and is left for a follow-up with its own tests.

## Owner decisions needed

- OD-L4-1: enable `BILLIE_NLP_L4` in Development, then Production, and accept paid live S1 calls for it. Nothing
  here makes a paid call; no integration is live. Production additionally needs the explicit second flag
  `BILLIE_NLP_L4_PRODUCTION_APPROVED=1` (`L4Adapter.enabled?`): without it, `BILLIE_NLP_L4=1` is ignored in
  `Rails.env.production?`, one structured warning (no text) is logged per process and the legacy path runs.
- OD-L4-2: send `normalized.folded` instead of `AiCategorizer.clean_text` (ADR-006 recommendation); changes the
  inputs FIE V2 documents, so it is announced first.
- OD-L4-3: richer context for "cases needing context" (account type, sign-only amount is already the direction) or
  engine candidates as hints: new disclosure, consent text change.
- OD-L4-4: a structured S2 route for `categorize` in `capabilities.v1.json` so candidates can restrict per item in
  the prompt (BAIE/FIE V2-owned).
- OD-L4-5: wire L4 into the Categories preview panel and the client API.

## Follow-up task (Sonnet): mocked-model system in tools/nlp-bench (E4)

Goal: measure, on the synthetic sets, how many lines L4 would send, how much of the engine's abstention a model
could remove, and how many wrong proposals it could add, with mocked models only. No network, no paid call, no
real data. Label every figure MOCKED.

1. Port `Escalation.decide` to TypeScript as `tools/nlp-bench/l4.ts` (pure; inputs: the `Classification` from
   `FinancialNlp.classify` and the category the shipped hybrid system returns for the same case; output
   `{escalate, reason, candidates}` with the reason names of this ADR). Parity: write
   `packages/finance-core/fixtures/nlp/l4-escalation-cases.json` (about 40 hand-written cases: one per never/escalate
   reason, plus decided money in, semantic with a key, instruction text with a suggestion, CJK unknown, Cyrillic
   unknown) and replay it in a new Ruby test `test/services/finance/nlp/escalation_parity_test.rb` against
   `Finance::Nlp::Escalation.decide`. Claim the fixture path first; do not touch `engine-cases.json`.
2. Add bench systems in `tools/nlp-bench/systems.ts`, each wrapping `v2` (the hybrid): when `v2` abstains and
   `l4.ts` escalates, ask a mocked model; apply the same validation as `L4Adapter.validate` (restriction to
   candidates and their subtrees, income only for money in, never Transfers). Mocks, deterministic (seed = FNV hash
   of the case id):
   - `v2+l4-oracle`: answers the gold key (or abstains when gold is null). Upper bound of abstention reduction.
   - `v2+l4-s1sim`: answers the gold key with probability 0.6, otherwise abstains (S1's 0.95 gate makes it
     abstain often). Reported with the rate as a parameter `--l4-answer-rate`.
   - `v2+l4-noisy`: with probability `--l4-error-rate` (default 0.1) answers a wrong category (the first allowed key
     different from gold; within the candidates when restricted, when one exists), otherwise the gold key.
   - `v2+l4-adversarial`: always answers a wrong category. Upper bound of the wrong-proposal risk; shows how much the
     candidate restriction blocks.
3. Metrics, added to the run output and to `--by-language`: escalation rate (escalated / all, and per reason);
   never-escalate violations (must be 0: decided, semantic, instruction text, money in without refund wording);
   abstention reduction (cases `v2` left Uncategorized that the system now gets exact or accepted, / all and / gold
   non-null); wrong-proposal risk (new `wrong` + `false_positive` introduced by L4 rows, / all and / escalated);
   rejections by validation reason; distinct merchants sent (requests of at most 150 items).
4. Run on `dev` and `validation` (`tools/nlp-bench/run.sh --system ... --set dev|validation`); `heldout` figures
   only, never `--errors`. Record a section "L4, MOCKED model" in `tools/nlp-bench/RESULTS.md` with the table and
   the caveat that the sets are synthetic and the models mocked.
5. Acceptance: Vitest/bench and the Ruby parity test pass; `test/services/finance` passes; no file outside
   `tools/nlp-bench/**`, the new fixture and the new Ruby test changes.
