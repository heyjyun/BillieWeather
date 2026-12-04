import { isLiability, splitType, type DisplayType } from "@billie/finance-core";
import { CURRENCIES, type Currency } from "@billie/shared-types";
import { BackendError, type AccountBackend } from "./backend";
import { batchOrigins, exactStorageCents, localBackend } from "./localBackend";
import type { AccountInput, AccountCategoryRow } from "../services/ledger";

/**
 * Manual entries, reviewed text and reviewed screenshots can hold different native currencies in one private
 * book: each account keeps its own currency, and its amounts are converted exactly at that currency's
 * precision (exactStorageCents: JPY/KRW 0 decimals, USD 2, BHD/KWD 3; never a float, never rounded).
 */
export function bookAccountBackend(options: Parameters<typeof localBackend>[0]): AccountBackend {
  const backend = localBackend(options);
  const classification = backend.classification && { ...backend.classification, async categories() {
    let rows = await options.ledger.accountCategories();
    if (!rows.length) {
      await options.ledger.restoreAccountCategoryDefaults();
      rows = await options.ledger.accountCategories();
    }
    const hidden = new Set(rows.filter(row => (row as AccountCategoryRow).hidden).map(row => row.id));
    return rows.filter(row => !hidden.has(row.id) && (row.parentId == null || !hidden.has(row.parentId)));
  } };
  return { ...backend, classification, async createAccounts(rows, source, key) {
    const inputs: AccountInput[] = rows.map(row => {
      if (!CURRENCIES.includes(row.currency as Currency)) throw new BackendError("invalid");
      const type = row.type as DisplayType;
      const amount = exactStorageCents(row.amount, row.currency);
      const profile = row.type === "credit_card" && Boolean(row.availableCredit || row.sharedCredit || row.installments || row.cards?.length);
      if (row.cards?.some(card => card.settlement_mode && !["full", "partial"].includes(card.settlement_mode))) throw new BackendError("invalid");
      return {
        name: row.name, type, currency: row.currency, institution: row.institution || null, last4: row.last4 || null,
        openingBalanceCents: amount === null ? null : isLiability(splitType(type).type) ? -amount : amount,
        openingBalanceOn: amount === null ? null : row.date || options.today(), balanceSnapshot: amount !== null && source !== "manual",
        creditLimitCents: exactStorageCents(row.creditLimit, row.currency), includeInNetWorth: row.include !== false,
        note: profile ? null : row.note || null,
        creditProfile: profile ? { shared: Boolean(row.sharedCredit), availableCredit: row.availableCredit || null,
          availableCreditOn: row.availableCredit ? row.date || options.today() : null, outstandingKnown: Boolean(row.amount),
          installments: row.installments ? "present" : "unknown", source } : undefined,
        cards: row.cards?.map(card => ({ currency: card.currency, label: card.label, last4: card.last4, settlesInto: card.settles_into, settlementMode: card.settlement_mode as "full" | "partial" | undefined })),
        globalInstitutionId: row.globalInstitutionId, institutionPick: row.institutionPick, accountCategoryId: row.accountCategoryId,
        newCategoryName: row.newCategoryName, tagIds: row.tagIds, newTagName: row.newTagName, cryptoKind: row.cryptoKind, cryptoHoldings: row.cryptoHoldings,
      };
    });
    try {
      // Reviewed text and screenshots are keyed batches (idempotent) carrying the reviewed field provenance.
      const batch = source === "text" || source === "screenshot" ? { key, source, ...batchOrigins(rows, source) } : undefined;
      const created = await options.ledger.createAccounts(inputs, "user", batch);
      return { ids: created.map(account => String(account.id)) };
    } catch (error) {
      throw new BackendError((error as { code?: string }).code === "name_taken" ? "duplicate" : "invalid");
    }
  } };
}
