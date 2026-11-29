CREATE TABLE fx_currency_balances (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  currency TEXT NOT NULL CHECK(length(currency)=3),
  observed_on TEXT NOT NULL CHECK(length(observed_on)=10),
  amount TEXT NOT NULL CHECK(length(amount) BETWEEN 1 AND 40),
  PRIMARY KEY(account_id,currency,observed_on)
);
