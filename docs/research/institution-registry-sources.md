# Global Financial Institution Registry — data source evaluation

For [docs/architecture/accounts-redesign.md](../architecture/accounts-redesign.md) §Phase 2. The
current registry (`packages/finance-core/schema/institutions.json`) is a curated, hand-compiled seed
of ~45 institutions. This doc evaluates free/authoritative sources for extending it via a bulk-import
pipeline, and records what still needs owner/legal confirmation before any of them is actually
ingested — none of them have been ingested yet; the current registry has no external-source rows.

## Why no single free source is enough on its own

The registry needs three things together that no one dataset covers: (1) consumer-facing brand names
("Chase", "Alipay"), (2) multilingual aliases/translations, (3) coverage of digital wallets and crypto
exchanges alongside traditional banks. Legal entity registries have (1) in a legal, not brand, form and
lack (2)/(3) entirely; crowd-sourced knowledge bases have (2) but inconsistent, unverifiable coverage.

## Sources evaluated

| Source | License | Covers | Verdict |
| --- | --- | --- | --- |
| **GLEIF** (Global LEI Foundation) | Confirmed CC0 (public domain) | Legal entities with an LEI — mostly large/regulated institutions, by their **legal name**, not consumer brand name (e.g. "JPMORGAN CHASE BANK, NATIONAL ASSOCIATION", not "Chase") | Safe to use, but needs a legal-name→brand-name mapping layer we would have to build and maintain ourselves; good for *verifying* an institution is real, weak as the primary source of what a person types |
| **FDIC** (BankFind / institution directory, US) | Likely public domain (US federal government work) but **not confirmed** by the owner | US-insured banks, legal + some trade names, routing/charter metadata | Promising for US bank coverage once licensing is confirmed — do not ingest before that confirmation |
| **NCUA** (credit union directory, US) | Likely public domain, same caveat as FDIC | US credit unions | Same as FDIC: promising, not confirmed, not ingested |
| **Wikidata** | CC0 | Broad (banks, wallets, exchanges), including multilingual labels | Unreliable/unverifiable for a financial product (crowd-sourced, no authority backing a given row); useful as a *supplementary* alias source, not an authoritative primary one |
| **Clearbit Logo API** | N/A | Would have supplied institution logos | Dead/discontinued — not usable, dropped from consideration entirely |

## Recommendation

1. Treat GLEIF as the long-term authoritative spine for "is this a real, identifiable legal entity"
   once a brand-name mapping layer exists — not started.
2. Pursue FDIC/NCUA for US bank/credit-union *brand* coverage once the owner (or legal review)
   confirms their data's public-domain status for commercial redistribution. This is the fastest path
   to meaningfully expanding US coverage past the current curated 45.
3. Use Wikidata only as a secondary alias/translation hint on top of an already-admitted row, never as
   the sole source for adding a new institution.
4. Continue hand-curating digital wallets, payment platforms and crypto exchanges/wallet providers —
   no evaluated source covers this category at all.

## Pipeline shape (already built into the registry, not yet exercised)

Every seed entry carries a `source` field and a stable `id`, specifically so a future importer can:
add new rows with `source: "fdic:<fdic_cert_id>"` etc. without colliding with hand-curated ids;
re-run safely (importer keyed by source-provided external id, upsert not insert); and let a human
reviewer diff an import before it lands (the registry is a committed JSON file, not a live-synced
table, so every change is an ordinary, reviewable git diff). No importer script exists yet — this is
a design constraint satisfied by the current shape, not a built pipeline.

## Status

Research only. Nothing above has been ingested into `institutions.json`. Needs owner sign-off on
FDIC/NCUA licensing before Phase 2's "extensible bulk-import and incremental-update pipelines" can
include US regulator data; the Wikidata/GLEIF conclusions do not need further sign-off to proceed as
supplementary/verification sources, only engineering time that has not yet been spent.
