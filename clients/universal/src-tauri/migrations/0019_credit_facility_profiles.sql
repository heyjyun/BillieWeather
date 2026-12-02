-- Structured credit lines on the device (docs/architecture/nl-intelligence-engine.md §Structured credit lines). Additive
-- mirror of the PostgreSQL migration 20261203090000 (finance_credit_facility_profiles / _instruments). One credit line is
-- ONE liability account; what is known beyond the account row lives here instead of the account note. Unknown values stay
-- NULL / 'unknown', never 0; utilized credit is derived (limit − available) and never stored as the amount owed. Decimal
-- values are TEXT (as in 0015/0017). Rows go with their account (ON DELETE CASCADE), so undoing a creation removes them.
CREATE TABLE credit_facility_profiles (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  remote_id INTEGER,
  account_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  shared INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
  available_credit TEXT CHECK (available_credit IS NULL OR length(available_credit) BETWEEN 1 AND 40),
  available_credit_on TEXT CHECK (available_credit_on IS NULL OR length(available_credit_on) = 10),
  outstanding_status TEXT NOT NULL DEFAULT 'unknown' CHECK (outstanding_status IN ('unknown','known')),
  installment_status TEXT NOT NULL DEFAULT 'unknown' CHECK (installment_status IN ('unknown','present','none')),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('text','screenshot','ai','manual','statement','note')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE credit_facility_instruments (
  id INTEGER PRIMARY KEY,
  credit_facility_profile_id INTEGER NOT NULL REFERENCES credit_facility_profiles(id) ON DELETE CASCADE,
  payment_instrument_id INTEGER NOT NULL UNIQUE REFERENCES payment_instruments(id) ON DELETE CASCADE,
  currency_code TEXT NOT NULL CHECK (length(currency_code) = 3),
  settles_into_currency TEXT CHECK (settles_into_currency IS NULL OR length(settles_into_currency) = 3),
  settlement_mode TEXT CHECK (settlement_mode IS NULL OR settlement_mode IN ('full','partial')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX credit_facility_instruments_profile ON credit_facility_instruments(credit_facility_profile_id);
