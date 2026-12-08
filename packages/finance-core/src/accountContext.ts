// What the semantic rules need to know about a person's own accounts (ADR-009 "AccountContext"). Port of
// app/services/finance/account_context.rb; fixture fixtures/account-context-cases.json. Read-only, never stored.
export interface AccountInfo {
  name: string;
  institution?: string | null;
  accountType?: string | null;
  accountSubtype?: string | null;
  hasLoanTerms?: boolean;
  archived?: boolean;
}

export interface LoanInfo { name: string; subtype: string | null; hasTerms: boolean }

export interface AccountContext {
  accountType: string | null;
  accountSubtype: string | null;
  hasCashAccount: boolean;
  paymentApps: string[];
  loans: LoanInfo[];
  /** Pairing evidence (organize.ts / TransferReview) for a stored row. */
  paired: boolean;
}

const LOAN_SUBTYPES = ["mortgage", "auto_loan", "personal_loan"];

export function isLoanAccountType(type: string | null | undefined, subtype: string | null | undefined): boolean {
  return type === "loan" || (subtype != null && LOAN_SUBTYPES.includes(subtype));
}

/** `accounts`: the person's own accounts; `account`: the one the line is on (or null/undefined when unknown). */
export function buildAccountContext(accounts: readonly AccountInfo[], account?: AccountInfo | null, paired = false): AccountContext {
  const live = accounts.filter((item) => !item.archived);
  const apps = live.filter((item) => item.accountType === "payment_app")
    .flatMap((item) => [item.name, item.institution ?? ""]).map((name) => name.trim()).filter((name) => name !== "");
  return {
    accountType: account?.accountType || null,
    accountSubtype: account?.accountSubtype || null,
    hasCashAccount: live.some((item) => item.accountType === "cash"),
    paymentApps: [...new Set(apps)].sort(),
    loans: live.filter((item) => isLoanAccountType(item.accountType, item.accountSubtype))
      .map((item) => ({ name: item.name, subtype: item.accountSubtype || null, hasTerms: item.hasLoanTerms === true })),
    paired,
  };
}

export const emptyAccountContext: AccountContext = { accountType: null, accountSubtype: null, hasCashAccount: false, paymentApps: [], loans: [], paired: false };

export function isLoanAccount(context: AccountContext): boolean {
  return isLoanAccountType(context.accountType, context.accountSubtype);
}

export function loanWithTerms(context: AccountContext): boolean {
  return context.loans.some((loan) => loan.hasTerms);
}

const squash = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Does the (folded) description name one of the person's own payment apps? */
export function paymentAppMentioned(context: AccountContext, folded: string): boolean {
  const text = squash(folded);
  return context.paymentApps.some((name) => { const token = squash(name); return token.length >= 3 && text.includes(token); });
}
