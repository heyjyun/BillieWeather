// Structured credit lines on the device's SQLite ledger (migration 0019; the website's equivalent is
// Finance::CreditFacilityProfile / CreditFacilityInstrument). One credit line is ONE liability account; its cards are
// payment instruments (created with the account by LedgerStore.createAccounts) linked here to the line, with the currency
// each one uses and how it settles. Unknown facts stay null / "unknown" — never 0 — and utilized credit is derived
// (limit − available), never stored or shown as the amount owed.
import { currencyExponent, decimalToMinor } from "@billie/finance-core";
import { fromMinor, toMinor } from "@billie/commands";
import { randomId } from "./ids";
import type { SqlDriver, SqlStatement } from "./store";

const now = () => new Date().toISOString();
const DECIMAL = /^\d{1,13}(?:\.\d{1,2})?$/;
const CURRENCY = /^[A-Z]{3}$/;

export type InstallmentStatus = "unknown" | "present" | "none";
export type CreditSource = "text" | "screenshot" | "ai" | "manual" | "statement" | "note";

export interface CreditCardLink { currency: string; label?: string | null; settlesInto?: string | null; settlementMode?: "full" | "partial" | null }

export interface CreditFacilityInput {
  accountId: number;
  shared: boolean;
  /** Decimal string in the account's currency, or null when not given (kept unknown). */
  availableCredit: string | null;
  availableCreditOn: string | null;
  outstandingKnown: boolean;
  installments: InstallmentStatus;
  source: CreditSource;
  cards: CreditCardLink[];
}

export interface CreditFacility {
  accountId: number;
  shared: boolean;
  availableCredit: string | null;
  availableCreditOn: string | null;
  /** limit − available; null when either is unknown or inconsistent. Not the amount owed. */
  utilizedCredit: string | null;
  outstandingStatus: "unknown" | "known";
  installmentStatus: InstallmentStatus;
  source: CreditSource;
  cards: Array<{ paymentInstrumentId: number; label: string | null; currency: string; settlesInto: string | null; settlementMode: "full" | "partial" | null }>;
}

export class CreditFacilityError extends Error {}

type ProfileRow = { id: number; account_id: number; shared: number; available_credit: string | null; available_credit_on: string | null; outstanding_status: "unknown" | "known";
  installment_status: InstallmentStatus; source: CreditSource; credit_limit_cents: number | null; type: string };

export function validateAvailableCredit(availableCredit: string | null, limit: number | null, currency: string): void {
  if (availableCredit !== null && (!DECIMAL.test(availableCredit) || !decimalToMinor(availableCredit, currencyExponent(currency)).ok)) throw new CreditFacilityError("Available credit must be a positive amount.");
  if (availableCredit !== null && limit !== null && toMinor(availableCredit)! > BigInt(limit)) {
    throw new CreditFacilityError("Available credit cannot be above the credit limit.");
  }
}

export class CreditFacilityStore {
  constructor(private db: SqlDriver) {}

  /** Saves (or replaces) the profile of one credit account and links its cards, in one transaction. Cards are matched
   * to the account's payment instruments by label, else in creation order. */
  async save(input: CreditFacilityInput): Promise<void> {
    const [account] = await this.db.select<{ id: number; type: string; credit_limit_cents: number | null; currency: string }>("SELECT id, account_type AS type, credit_limit_cents, currency FROM accounts WHERE id = ?", [input.accountId]);
    if (!account || account.type !== "credit_card") throw new CreditFacilityError("Only a credit account has a credit-line profile.");
    validateAvailableCredit(input.availableCredit, account.credit_limit_cents, account.currency);
    const instruments = await this.db.select<{ id: number; label: string | null }>("SELECT id, label FROM payment_instruments WHERE account_id = ? AND archived_at IS NULL ORDER BY id", [input.accountId]);
    const free = [...instruments];
    const links = input.cards.map((card) => {
      if (!CURRENCY.test(card.currency) || (card.settlesInto && !CURRENCY.test(card.settlesInto))) throw new CreditFacilityError("Invalid card currency.");
      const index = Math.max(0, free.findIndex((i) => card.label && i.label === card.label));
      const [instrument] = free.splice(index, 1);
      return instrument ? { card, instrument } : null;
    }).filter((link): link is { card: CreditCardLink; instrument: { id: number; label: string | null } } => link !== null);
    const stamp = now();
    const profile = "(SELECT id FROM credit_facility_profiles WHERE account_id = ?)";
    const plan: SqlStatement[] = [
      { sql: "DELETE FROM credit_facility_profiles WHERE account_id = ?", params: [input.accountId] },
      { sql: `INSERT INTO credit_facility_profiles (uuid,account_id,shared,available_credit,available_credit_on,outstanding_status,installment_status,source,created_at,updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?)`,
        params: [randomId(), input.accountId, input.shared || input.cards.length > 1 ? 1 : 0, input.availableCredit, input.availableCredit ? input.availableCreditOn : null,
          input.outstandingKnown ? "known" : "unknown", input.installments, input.source, stamp, stamp] },
      ...links.map(({ card, instrument }) => ({
        sql: `INSERT INTO credit_facility_instruments (credit_facility_profile_id,payment_instrument_id,currency_code,settles_into_currency,settlement_mode,created_at,updated_at)
              VALUES (${profile},?,?,?,?,?,?)`,
        params: [input.accountId, instrument.id, card.currency, card.settlesInto ?? null, card.settlesInto ? card.settlementMode ?? "full" : null, stamp, stamp],
      })),
    ];
    await this.db.transaction(plan);
  }

  /** Edits what is known (available credit and its date, instalments, whether the amount owed is known). */
  async update(accountId: number, patch: Partial<Pick<CreditFacilityInput, "availableCredit" | "availableCreditOn" | "installments" | "outstandingKnown">>): Promise<CreditFacility> {
    const current = await this.forAccount(accountId);
    if (!current) throw new CreditFacilityError("This account has no credit-line profile.");
    await this.save({
      accountId, shared: current.shared, source: current.source,
      availableCredit: patch.availableCredit !== undefined ? patch.availableCredit : current.availableCredit,
      availableCreditOn: patch.availableCreditOn !== undefined ? patch.availableCreditOn : current.availableCreditOn,
      installments: patch.installments ?? current.installmentStatus, outstandingKnown: patch.outstandingKnown ?? current.outstandingStatus === "known",
      cards: current.cards.map((c) => ({ currency: c.currency, label: c.label, settlesInto: c.settlesInto, settlementMode: c.settlementMode })),
    });
    return (await this.forAccount(accountId))!;
  }

  async forAccount(accountId: number): Promise<CreditFacility | null> {
    const [row] = await this.db.select<ProfileRow>(`SELECT p.*, a.credit_limit_cents, a.account_type AS type FROM credit_facility_profiles p JOIN accounts a ON a.id = p.account_id WHERE p.account_id = ?`, [accountId]);
    if (!row) return null;
    const cards = await this.db.select<{ payment_instrument_id: number; label: string | null; currency_code: string; settles_into_currency: string | null; settlement_mode: "full" | "partial" | null }>(
      `SELECT l.payment_instrument_id, i.label, l.currency_code, l.settles_into_currency, l.settlement_mode FROM credit_facility_instruments l
       JOIN payment_instruments i ON i.id = l.payment_instrument_id WHERE l.credit_facility_profile_id = ? ORDER BY i.id`, [row.id]);
    const available = toMinor(row.available_credit);
    const limit = row.credit_limit_cents === null ? null : BigInt(row.credit_limit_cents);
    return {
      accountId, shared: row.shared === 1, availableCredit: row.available_credit, availableCreditOn: row.available_credit_on,
      utilizedCredit: available !== null && limit !== null && available <= limit ? fromMinor(limit - available) : null,
      outstandingStatus: row.outstanding_status, installmentStatus: row.installment_status, source: row.source,
      cards: cards.map((c) => ({ paymentInstrumentId: c.payment_instrument_id, label: c.label, currency: c.currency_code, settlesInto: c.settles_into_currency, settlementMode: c.settlement_mode })),
    };
  }

  /**
   * Legacy notes: before 0019 the device kept a credit line's facts in the account note (facilityNote in
   * @billie/commands). Each credit account with such a note and no profile gets one, read from the note's own fixed
   * phrases only; nothing is guessed, the note is kept, and a rerun changes nothing. Returns how many were created.
   */
  async backfillFromNotes(): Promise<number> {
    const rows = await this.db.select<{ id: number; note: string | null; currency: string }>(
      `SELECT a.id, a.note, a.currency FROM accounts a LEFT JOIN credit_facility_profiles p ON p.account_id = a.id
       WHERE a.account_type = 'credit_card' AND p.id IS NULL AND a.note IS NOT NULL`);
    let created = 0;
    for (const row of rows) {
      const facts = parseFacilityNote(row.note ?? "");
      if (!facts) continue;
      const cards = await this.db.select<{ label: string | null }>("SELECT label FROM payment_instruments WHERE account_id = ? ORDER BY id", [row.id]);
      const currencies = await this.db.select<{ currency_code: string }>("SELECT currency_code FROM account_currency_ledgers WHERE account_id = ? ORDER BY id", [row.id]);
      try {
        await this.save({ accountId: row.id, shared: facts.shared, availableCredit: facts.availableCredit, availableCreditOn: facts.availableCreditOn, outstandingKnown: false,
          installments: facts.installments, source: "note",
          cards: cards.map((card, i) => ({ currency: facts.cardCurrencies[i] ?? currencies[i]?.currency_code ?? row.currency, label: card.label,
            settlesInto: facts.settlesInto[i] ?? null, settlementMode: facts.settlementModes[i] ?? null })) });
        created += 1;
      } catch {
        // An inconsistent legacy note (e.g. available credit above a limit changed since) is left as a note.
      }
    }
    return created;
  }
}

/** The facts facilityNote() wrote, in Chinese or English; null when the note is not one of those. */
export function parseFacilityNote(note: string): { shared: boolean; availableCredit: string | null; availableCreditOn: string | null; installments: InstallmentStatus;
  cardCurrencies: string[]; settlesInto: Array<string | null>; settlementModes: Array<"full" | "partial" | null> } | null {
  const shared = /共享信用额度|Shared credit line/.test(note);
  const available = note.match(/可用额度 (\d+(?:\.\d{1,2})?) [A-Z]{3}（(\d{4}-\d{2}-\d{2})?）|Available credit (\d+(?:\.\d{1,2})?) [A-Z]{3} on (\d{4}-\d{2}-\d{2})?/);
  const installments: InstallmentStatus = /有分期付款|Instalment plans: yes/.test(note) ? "present" : "unknown";
  const owedUnknown = /实际欠款：未知|Amount owed: unknown/.test(note);
  if (!shared && !available && installments === "unknown" && !owedUnknown) return null;
  const list = note.match(/卡：([^。]+)|cards: ([^.]+(?:\.\d+[^.]*)*)/)?.slice(1).find(Boolean) ?? "";
  const items = list ? list.split(/、|, /).map((s) => s.trim()).filter(Boolean) : [];
  const cardCurrencies: string[] = [];
  const settlesInto: Array<string | null> = [];
  const settlementModes: Array<"full" | "partial" | null> = [];
  for (const item of items) {
    const code = item.match(/^([A-Z]{3})/)?.[1];
    if (!code) continue;
    const into = item.match(/结算为([A-Z]{3})|settled in ([A-Z]{3})/);
    cardCurrencies.push(code);
    settlesInto.push(into ? into[1] ?? into[2] : null);
    settlementModes.push(into ? (/部分|partly/.test(item) ? "partial" : "full") : null);
  }
  return { shared, availableCredit: available ? available[1] ?? available[3] ?? null : null, availableCreditOn: available ? available[2] ?? available[4] ?? null : null,
    installments, cardCurrencies, settlesInto, settlementModes };
}
