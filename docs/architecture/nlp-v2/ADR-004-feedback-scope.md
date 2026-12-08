# ADR-004 — What a correction teaches, and to whom

Status: accepted (2026-12-08, campaign BW-F12).

## Context

When a person changes a category, `MerchantRule.remember!` (and `ruleFor` in the clients) saves a rule for
the line's merchant key, the first two words of the description without bank noise, and applies it to the
person's other Uncategorized rows with that key. That is right for "STARBUCKS STORE" and wrong for lines
whose first words are not a merchant: every "Zelle payment to …" shares the key "zelle to", every check
shares "check", every ATM withdrawal "atm withdrawal". One correction of one payment to a landlord would
file every later person-to-person payment as rent.

## Decision

1. Every classification says how far a correction of that line may reach (`correctionScope`):
   - `transaction`: the line is an accounting movement whose words name no merchant (person-to-person
     payment, check, transfer, cash, card payment, investment transfer), or it carries instruction-like
     text. A correction applies to that transaction only; no rule is saved.
   - `merchant`: everything else. The existing rule is saved, for that person, as before.
2. `MerchantRule.remember!` and `ruleFor` return "no rule" for `transaction` scope. The transaction itself
   is changed as the person asked. Rules that already exist keep working.
3. Corrections never leave the person's account. Nothing a person does writes to the lexicon. The existing
   path from repeated, independently reviewed evidence to public knowledge (`Finance::Knowledge`,
   `ReviewedKnowledge`) is unchanged and remains the only way anything becomes shared.
4. A person's rule outranks every layer of the engine, including accounting movements.

## Not done, on purpose

- No automatic global rule from any number of corrections.
- No rule keyed by the counterparty of a person-to-person payment ("Zelle to SAM → Rent"). It would be the
  useful next step and needs a new rule key, which means a migration; it is recorded as follow-up work.
- Phrase-level personal entries (`overrides`) are supported by the engine and tested for isolation, but
  nothing stores them yet, for the same reason.

## Consequences

Correcting a transfer-like line no longer silently re-files unrelated lines. A person who wants every
transfer to one account filed the same way has to wait for counterparty rules.
