# BillieWeather AI: pricing and limits

Owner instruction, 2026-12-01: Ask Billie and Production AI must run without hand-entered prices, fixed
quotas, or repeated activation steps. Authentication, tenant isolation, credential protection and abuse
prevention stay.

## Prices: automatic

- `Ai::PricingRegistry` (`app/services/ai/pricing_registry.rb`) is the maintained, provider-specific price
  list (micro-USD per million tokens). It has exact entries for the Gemini models BillieWeather routes to, and
  family patterns (`-flash-lite`, `-flash`, `-pro`, `gemini-decision`) for IDs it does not list yet. Each
  family uses its highest published price, so estimates overstate spend rather than understate it.
- Every environment seeds `ai_model_prices` automatically: on the first AI request in each process
  (`Ai::UsageMeter.reserve!`), and whenever Support Admin → BillieWeather AI opens. The sync creates missing
  rows only, so an administrator's edit is never overwritten.
- If no row is stored, cost estimation uses the registry directly. A row an administrator deactivated stays
  unpriced on purpose.
- Manual sync: `bin/rails ai:prices:sync` (add `FORCE=1` to reset rows to the registry, or `DRY_RUN=1` to
  list them).
- When a provider changes its prices, update `ENTRIES`/`FAMILIES` and `VERSION`, then run
  `ai:prices:sync FORCE=1` in each environment.

## Unknown prices: tracked, not blocked

A model with no price, from either the table or the registry, still runs. Its tokens and requests are recorded,
and Support Admin → BillieWeather AI lists it under "Models without a price". To refuse unpriced requests when
a spending cap is set, set `BILLIE_AI_BLOCK_UNPRICED=1` on the deployment.

## Limits: optional administrative settings

| Where | Setting | Default |
| --- | --- | --- |
| Deployment, per BAIE layer | `BILLIE_<ENV>_BAIE_<TIER>_REQUESTS_PER_MINUTE`, `_MONTHLY_REQUESTS`, `_MONTHLY_TOKENS`, `_MONTHLY_COST_MICROS` (`activate_prod.py settings --s3-limits RPM,REQ,TOKENS,MICROS`) | 0 = no limit |
| Support Admin → BillieWeather AI, per plan | requests per minute, monthly tokens, requests and cost cap | empty = no limit |
| Person's own AI settings | monthly token and spend limits | empty = no limit |

None of these is required for Production. A plan without a cost cap and a model without a stored price both
run in Production.

## What stays

- `BILLIE_PRODUCTION_AI_LIVE`: Production AI is on by default. Setting it to `0` is the operator's emergency
  off switch. `BILLIE_FEATURE_ASK_BILLIE_GLOBAL=0` turns off only Ask Billie.
- Per-person request throttles on the AI endpoints (`rate_limit` in `ClientApi::V1::AiController`, the web
  assistant and insights controllers). These protect against abuse and are not quotas.
- Sign-in, tenant scoping, the person's Ask Billie consent, and Secret Manager-only provider keys.

## Temporary open access (Ai::AccessPolicy)

`BILLIE_AI_OPEN_ACCESS_UNTIL=<ISO 8601 time>` on the Rails deployment opens BillieWeather AI to every registered
person until that time: no plan allowances, plan model lists, personal monthly limits or price requirement, and
ordinary Settings hide the AI usage-limit fields. Consent, the BillieWeather AI switch, Ask Billie's financial-data
permission, the Explore Demo exclusion, sensitive-content refusals, the per-person abuse rate limit on the ask
endpoints and the operator's layer budgets still apply, and every request is still metered. At the deadline (or with
the variable unset or unparseable) the normal policy applies again on the next request, with no redeploy. The owner
set a 24-hour window on 2026-12-01; extend or end it by changing the variable. A deadline more than 14 days after
the current time is ignored (`Ai::AccessPolicy::MAX_WINDOW`), so a far-future or mistyped value fails closed; set
the variable again for a longer window.

## Internal usage reporting

Support Admin › BillieWeather AI (`/supportadmin/ai`, operators only) shows usage and cost for the last 30 days and
all time: by day, feature (task), provider/model and person (user id, email, team), with failures by code.
`bin/rails ai:usage:report [DAYS=7] [USER_ID=42]` prints the same as JSON. The meter has no client-platform column.
