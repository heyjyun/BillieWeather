# Financial Data Hub — Connect API (spec §8)

Backend for the Connect tab of the Financial Data Hub. `Finance::ConnectionsController`
(`app/controllers/finance/connections_controller.rb`), namespaced under `/app/connections`
(`config/routes/finance_connect.rb`). Every response below is scoped to the signed-in user; a
connection belonging to someone else is a 404, not a 403.

No real financial connection provider (Plaid, MX, Finicity, TrueLayer, Salt Edge, a direct institution
API) is configured anywhere in this codebase. `Finance::Connect::ProviderRegistry.registered_providers`
is empty in every real environment (Development and Production both), so `create`/`reauthorize` below
answer `{status: "not_available", reason: "..."}` with an HTTP 200, not an error and never a fabricated
success. The frontend should render that as an honest "not yet available" state for whatever
`provider_key` it tried, the same way the existing `AddSync.tsx` Connect card already does today. The
only provider that ever resolves is `"mock"`, and only inside this app's own automated tests — it is
never reachable from a real signed-in session.

## GET /app/connections

List the signed-in user's connections. Always `200`, `connections: []` when there are none (empty-state
safe — never render this as an error).

```json
{"connections": [ConnectionSummary, ...]}
```

`ConnectionSummary`:

```json
{
  "id": 1,
  "provider_key": "mock",
  "status": "pending | connected | error | revoked",
  "health_status": "unknown | healthy | degraded | error | revoked",
  "institution": {"ref": "mock:bank", "name": "Mock Test Bank", "country": "US", "category": "bank"},
  "external_item_id": "item-123",
  "consent_scope": {},
  "consent_recorded_at": "2026-12-03T10:00:00Z",
  "last_synced_at": null,
  "last_error": null,
  "created_at": "2026-12-03T10:00:00Z",
  "accounts": [AccountSummary, ...]
}
```

`AccountSummary`:

```json
{
  "id": 1, "external_account_id": "item-123-checking", "account_type": "checking", "currency": "USD",
  "display_name": "Mock Checking", "mask": "0001", "current_balance": "1234.56",
  "available_balance": "1200.00", "last_balance_synced_at": null, "bank_account_id": null
}
```

Never includes `access_token`/`refresh_token` — those never leave the server.

## GET /app/connections/search?q=&country=&category=

Institution discovery (§8.1), delegating to the existing `Finance::InstitutionSearch` (the same registry
Quick Add Account already uses) rather than a second institution list.

```json
{"results": [{"id": "chase", "name": "Chase", "country": "US", "type": "bank", ...}]}
```

`country`/`category` are optional client-side filters over the same result set; their exact shape
follows whatever `Finance::InstitutionSearch::Result#to_h` already returns.

## POST /app/connections

Params: `provider_key`, `institution_ref`, `institution_name`, `country`, `category`, `redirect_uri`,
`idempotency_key` (optional — server generates one if omitted; resending the same key must not start a
second flow). Doubles as §8.2 "initiate consent".

- No provider registered for `provider_key` → `200 {"status": "not_available", "reason": "..."}`. This
  is the response in every real environment today — design the UI around it, not around the success
  case below.
- Blank `institution_ref` → `422 {"error": "institution_ref_required"}`.
- Otherwise → `201 {"connection": ConnectionSummary, "provider": {"status": "redirect", "redirect_url": "...", "provider_session_id": "...", "error": null}}`.
  The connection starts `status: "pending"`; follow `provider.redirect_url` to continue consent.

## GET /app/connections/callback

Provider redirect/webhook target. Verifies the signature before trusting anything (§8.4), then either
transitions the connection to `connected` and discovers its accounts, or marks it `error`.
`200 {"connection": ConnectionSummary}` either way; `401 {"error": "invalid_signature"}` if verification
fails.

## POST /app/connections/:id/disconnect

§8.4 revocation. Idempotent — disconnecting an already-revoked connection is still `200`.
`200 {"connection": ConnectionSummary}` (now `status: "revoked"`). `404` if `:id` isn't this user's.

## POST /app/connections/:id/reauthorize

Params: `redirect_uri`, `idempotency_key`. Same "not_available" honesty rule as `POST /app/connections`
when no provider is registered for this connection's `provider_key`. Otherwise
`200 {"connection": ConnectionSummary, "provider": {...same shape as initiate consent...}}`, connection
moves back to `status: "pending"`. `404` if `:id` isn't this user's.

## What the Hub UI should actually show today

Since no real provider is configured, every `POST /app/connections` the UI makes (for any institution,
any real provider key a person might eventually pick) will answer `not_available`. The Connect tab
should still implement the full workspace (search, country/category filters, the existing connected-list
UI above) — it's just that the "connect" action itself currently always explains that connections aren't
available yet, consistently with `AddSync.tsx`'s current copy. Do not special-case "mock" in the UI; it
only exists for this backend's own tests and is never registered outside them.
