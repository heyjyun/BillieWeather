# Billie Command Engine — security review (Phase 10.4)

Reviewed 2026-12-01/02 by session `claude-3387de7f` against the code on `main` (see the commit in the handoff).
Method: code reading of every entry point and data path, plus the automated tests named below. Severity uses
critical / high / medium / low. **No open critical or high finding.** Two medium defects found during the review
were fixed before release (marked FIXED).

| # | Area | Finding / control | Evidence | Status |
| --- | --- | --- | --- | --- |
| 1 | Authentication | Every web endpoint `authenticate_user!` (no Live thread: signed-out → 401, never 500); client API `authenticate_client!` (bearer token); admin `developer?` (owner id + 2FA) → 404 otherwise | `billie_command_test.rb` "every endpoint needs a signed-in person", client API tests, admin tests | OK |
| 2 | Authorization / tenant isolation | Executions `owned_by(user)`; undo tokens HMAC'd with the user id; entity resolution only over `user.finance_*`; another person's account/transaction id resolves to nothing; preferences `where(user_id:)`; shadow results/eval runs contain no personal content | gateway tests (other user's execution, undo token, account id, transaction id), shortcuts test | OK |
| 3 | Prompt injection | User text sent as JSON data in its own message (Layer E), core instructions first; model output limited to registered intents and typed parameters; `Protocol.sanitize_plan` + `Validator` before anything runs; System 1 answers most commands without a model | protocol test (injection text not in instructions), gateway "unregistered intent refused", Dev acceptance injection case | OK |
| 4 | Tool injection | No tools are exposed to the model; a plan names an intent from `Registry::COMMANDS` only; handlers are a fixed constant map | `Registry`, `Gateway#handler_for` (const_get on registry value only) | OK |
| 5 | Entity reference manipulation | Opaque per-request `acct_N` refs; ids only from clarification answers and only for asked fields (`apply_answer`); `record_id` params checked inside the owner's scope | gateway "another person's id never resolves" | **FIXED (medium)**: answered `transaction_id` was dropped by the validator, so ambiguous deletes/updates could not be resolved (functional, not a leak) |
| 6 | Cross-user rule leakage | Rules are global data derived only from seed/synthetic/human-reviewed or (when explicitly enabled) sanitized samples; personal aliases/defaults live in `billie_command_preferences` per user and are never read for another user | system_one test "another person's alias never is", learning tests | OK |
| 7 | Confirmation bypass | Server-side risk policy; confirmation level from the registry, never the plan; explicit acknowledgement for high risk; HMAC binding over user, execution, exact steps, operations and record content digests; recomputed under row locks | gateway stale-preview, acknowledgement, wrong-token tests | OK |
| 8 | Replay | One-time confirmation tokens stored as HMAC digests; a committed execution replays its stored result; same request id never re-interpreted | gateway "double confirmation, retries and a replayed request id" | OK |
| 9 | Idempotency / duplicate mutations | Row lock on the execution + status machine; unique `(user_id, idempotency_key)`; concurrent confirms → one write | gateway test; Dev acceptance (two concurrent confirms → one write, one replay) | OK |
| 10 | Unauthorized deletion | Only `transaction.delete` deletes (soft delete via `Ledger#delete`, restorable), high risk, explicit acknowledgement, single owned record | gateway delete test | OK |
| 11 | Sensitive data logging | Logs carry error classes only; raw text not stored by default (HMAC digest + length); retained text encrypted | `filter_parameters` test | **FIXED (medium)**: `input`, `answers`, desktop `entities`, `preview` were not in the parameter filter (request/SQL logs) |
| 12 | Administrator permissions | Command Intelligence shows metadata/aggregates, never command text; rule actions POST + CSRF + reason + RuleEvent audit + log line | admin integration tests | OK |
| 13 | Event-stream authorization | Interpret stream is the authenticated request itself (no separate subscription channel); recovery via `GET executions/:id` scoped to owner | integration tests | OK |
| 14 | API credential exposure | Provider keys only in the Rails process (Secret Manager); browser/desktop never receive them; System 2 refuses credential-like text (`ProviderPrivacy`) | code reading | OK |
| 15 | Desktop credential handling | Desktop calls `/api/client/v1/commands/interpret` with its existing session token; no server credentials in the client | client API tests, desktop tests | OK |
| 16 | Learning-data privacy | Cross-user learning off by default (`BILLIE_COMMAND_CROSS_USER_LEARNING`); sanitizer replaces amounts, dates, accounts, merchants, contact data and refuses templates that still contain long digit runs/emails/account names; personal samples expire after 90 days | learning tests | OK (residual risk: placeholder substitution is not a proof of anonymity — cross-user learning stays off) |
| 17 | Rule artifact safety | Rules are data: literal keywords (≤ 40 chars, ≤ 80), allowlisted features/slots/params, no regexes, mutation rules must forbid negation/hypothetical/quotation; invalid stored rules are ignored at load | system_one test "rule definitions are data" | OK |
| 18 | Resource exhaustion | Input ≤ 500 chars, body ≤ 16 KB, ≤ 5 steps, ≤ 20 batch items, fixed bounded regexes, System 2 ≤ 2 calls (900 output tokens, 60 s), retention bounded batches + advisory lock | code reading, tests | OK |
| 19 | Rate and concurrency abuse | 40 interprets/min and 120 other calls/min per person (abuse protection, not a quota); shared Ai circuit breaker; per-person S2 cache | controller | OK (low: a slow provider opens the shared 15 s breaker — documented) |
| 20 | Financial correctness | All writes through `Finance::Ledger` / `Finance::Budget` / existing SmartCommand handlers; decimal-only money; currency mismatch → question; loans never pay expenses; transfers never counted as spending | gateway + system_one tests | OK |

Residual risks accepted for this release (documented in the handoff): provider latency (Development S3), placeholder
anonymization limits (hence no cross-user learning), shared AI circuit breaker.
