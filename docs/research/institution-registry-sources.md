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

## Status (updated 2026-12-02, owner directive: "complete the bulk-import pipeline")

**NCUA: ingested.** Confirmed via its data.gov catalog entry that the public "Credit Union and Call
Report Data" dataset (the one used here — all active federally-insured credit unions, not one of
NCUA's *other*, explicitly non-public datasets like Corporate Credit Union Data/Economic Data/
AskNCUA Data) is licensed as a **U.S. Government Work** (https://www.usa.gov/government-works):
safe to redistribute. Downloaded the 2026 Q2 quarterly file from
https://ncua.gov/analysis/credit-union-corporate-call-report-data
(`federally-insured-credit-union-list-june-2026.zip` →
`FederallyInsuredCreditUnions_2026q2.xlsx`, 4,214 active FCU/FISCU rows) and ran the new importer,
`tools/institution_import/ncua.rb`, which maps each row to the registry's existing shape
(`id: "ncua-<charter>"`, `source: "ncua:<charter>"`, `type: "credit_union"`, `country: "US"`,
`recommended_currency: "USD"`) and is idempotent (upsert by source key, so a later quarter's file
updates a renamed/merged credit union in place rather than duplicating it). All 4,214 rows landed
with zero id collisions against the 45 curated entries (none of which were credit unions). The
registry file grew from ~15 KB to ~1.5 MB — noted as a real but acceptable size increase: both
`Finance::InstitutionDomain` (Ruby) and the TS mirror load/bundle the whole file, and
`InstitutionSearch`/`InstitutionDomain.search` scan it linearly per call, which stayed fast enough
in testing (no measured slowdown) for ~4,300 entries; revisit with an index or a server-only slice if
the registry grows another order of magnitude. One existing test
(`institution_search_test.rb`, "surfaces recently used global institutions first") queried the
single letter `"w"` and relied on there being few enough matches for "wells" to land in the default
top-20 — no longer a safe assumption at this scale, so the query was changed to `"wells"` (same
behavior under test, just a realistic query instead of a single letter).

**FDIC: still not ingested, and the open question is now *more* precisely scoped, not resolved.**
Directly fetched FDIC's own https://www.fdic.gov/about/website-policies and
https://api.fdic.gov/banks/docs/ (not secondhand commentary) on 2026-12-02: neither page states the
BankFind data is a U.S. Government Work, public domain, or redistributable by a third party in a
commercial product. They carry only a general accuracy disclaimer and a note about *external* sites'
copyrighted content (which doesn't bear on FDIC's own data). This is a genuine open question, not
an oversight — **owner decision needed**: either (a) get an explicit answer from FDIC (the
website-policies page lists publicinfo@fdic.gov and https://ask.fdic.gov), or (b) decide independently
that basic directory facts (institution name, address, charter type — not the API's
output formatting or any curated commentary) aren't independently copyrightable under US law
(*Feist Publications v. Rural Telephone*, which held that plain facts/directories lack the
originality copyright protects) and accept that reasoning in place of an explicit redistribution
grant. This pipeline is ready to ingest FDIC's BankFind institution directory the same way NCUA's
was the moment either path clears — no engineering blocker remains, only the licensing decision.

**GLEIF: not attempted this round.** Still a stretch goal per the original recommendation above
(confirmed CC0, but legal-name-only without a brand-mapping layer that doesn't exist yet) — NCUA was
the clearer, higher-value target and used the available time instead.
