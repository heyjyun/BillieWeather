# Demo Data Studio synthetic library (generator 1.2.0)

These are the demo profiles D1–D7 of the BillieWeather Synthetic Financial Dataset, copied unchanged from
`BillieWeather-Synthetic-Data/01_Demo_Profiles/`, which billieweather-30 maintains. Every value is synthetic:
there are no real people, businesses, banks, account numbers, customers or suppliers. As of 2026-11-30, base
seed 20261201. Demo Data Studio (`DemoStudio::Library`, `DemoStudio::LibraryImporter`) imports a profile into
its own isolated synthetic workspace from the Studio page, with no upload and no Terminal.

Only these files are shipped per profile:

- `manifest.json` and `profile.md`.
- **Loaded:** `accounts.csv`, `bank_statements/`, `financial_ledger.csv`, `receivable_invoices.csv`,
  `receivable_payments.csv`, `recurring_bills.csv`, `budgets.csv`, `fixed_assets.csv`, `asset_valuations.csv`,
  and `assets_and_liabilities.csv` (balances of snapshot-only accounts).
- **Ground truth, evaluation only, never imported:** `evaluation/ground_truth_v1.json`,
  `evaluation/anomalies.csv`, `evaluation/expected_results.csv`.

The loader refuses any file that its profile's `manifest.json` does not list or whose SHA-256 differs from it.
It also refuses any profile that is not `synthetic`, `dataset_kind: demo`, `holdout: false` and generator 1.2.0.

**The test profiles T1–T6 (holdouts T1 and T4 included) are deliberately absent.** They must never be
copied here, imported into any database, or used in rules, merchant memory, prompts or learning.
`test/services/demo_studio/library_test.rb` fails if a T profile appears.

To update to a new generator version, copy the new D profiles with the same file list, then change
`DemoStudio::Library::GENERATOR_VERSION`. Then run `test/services/demo_studio` and
`test/integration/demo_studio_library_test.rb`.
