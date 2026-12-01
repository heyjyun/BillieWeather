# Optional Country / Region, independent reporting currency

Owner decision, 2026-12-01. Country / Region and the reporting currency are separate settings, and neither one
blocks the application.

## Contract

| Setting | Stored in | Default for a new user | Required? |
| --- | --- | --- | --- |
| Reporting currency | `finance_books.base_currency`, falling back to `finance_profiles.currency` | `USD` | always has a value; the user can change it at any time |
| Country / Region | `users.usage_region` | unset | no |

- **Unset region** is `usage_region IS NULL` with `usage_region_pending = true`. `User#normalize_usage_region`
  keeps the flag equal to "region is NULL". This satisfies the existing `users_usage_region_required` check
  without a migration. Identity's schema guard still expects that check, so it stays.
  `users_usage_region_allowed` still limits a set region to `UsageRegion::CODES`.
- A region can be chosen, changed or cleared ("Not set") in Settings → Account, during sign-up, and on the
  Google sign-up completion step. A code that is not on the list is refused. A missing or malformed form value
  is also refused, so it never clears a saved choice by accident.
- No controller, API or client blocks a user without a region. Removed: the `require_usage_region` before
  actions (Finance, Account, `api/v1`), the JSON guard on the command bar, the receipt-capture
  `usage_region_required` 403, the post-sign-in redirect to the region panel, and the hidden command bar. The
  `usage_region_required` error code no longer exists in any API response.
- Currency conversion and valuations use currency codes and exchange rates only (`Finance::Fx`). The region is
  never derived from the currency, and the currency is never derived from the region.

## Where the region is still used (optional preference)

- Ask Billie and AI Insight tax answers: `Finance::Profile#tax_country` first, then a standard
  `usage_region` code. When neither is set, the assistant asks which jurisdiction applies. It asks only for the
  tax question at hand and never blocks other features.
- Statement import keeps its own per-import Country / Region choice ("Not specified" by default) for regional
  categorization hints.
- Account capture suggestions use the region as a hint when it is present.

## Existing users

No data changes. Users with a region keep it, users whose region was pending simply stop being redirected, and
every currency preference is untouched.
