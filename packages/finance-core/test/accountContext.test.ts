import cases from "../fixtures/account-context-cases.json";
import { buildAccountContext, paymentAppMentioned, type AccountInfo } from "../src";

const info = (item: Record<string, unknown>): AccountInfo => ({
  name: String(item.name), institution: (item.institution as string) ?? null, accountType: (item.account_type as string) ?? null,
  accountSubtype: (item.account_subtype as string) ?? null, hasLoanTerms: item.has_loan_terms === true, archived: item.archived === true,
});

describe("AccountContext (shared fixture)", () => {
  for (const c of cases.cases) {
    it(c.name, () => {
      const accounts = c.accounts.map(info);
      const context = buildAccountContext(accounts, c.account === null ? null : accounts[c.account], c.paired);
      const e = c.expected;
      expect(context).toEqual({
        accountType: e.account_type, accountSubtype: e.account_subtype, hasCashAccount: e.has_cash_account, paymentApps: e.payment_apps,
        loans: e.loans.map((l) => ({ name: l.name, subtype: l.subtype, hasTerms: l.has_terms })), paired: e.paired,
      });
    });
  }
  for (const m of cases.payment_app_mentions) {
    it(`payment app mention: ${m.payment_apps.join(",")} / ${m.folded}`, () => {
      const context = buildAccountContext(m.payment_apps.map((name) => ({ name, accountType: "payment_app" })));
      expect(paymentAppMentioned(context, m.folded)).toBe(m.mentioned);
    });
  }
});
