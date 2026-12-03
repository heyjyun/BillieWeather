// @vitest-environment jsdom
// Accounts & Assets → Financing Engine (the shared page used by the website and the apps): loan accounts get one
// entry, other accounts none; the website links to its loan by id, the desktop app opens the website instead.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FinancingEntry, isLoan, LOAN_TYPES } from "../src/accounts/AccountsPage";
import { pageMessages } from "../src/accounts/pageMessages";
import type { AccountRow } from "../src/accounts/model";

const row = (type: string, extra: Partial<AccountRow> = {}): AccountRow => ({
  id: "42", name: "Home mortgage", institution: null, last4: null, type, liability: true, currency: "USD", balance: -25_000_000, archived: false,
  includeInNetWorth: true, origin: "manual", confirmedOn: null, confirmedBy: null, lastEntryOn: null, statementDiffers: false, creditLimit: null,
  sortOrder: 0, canDelete: true, ...extra,
} as AccountRow);

afterEach(cleanup);

describe("Financing Engine entry in Accounts & Assets", () => {
  it("only loans (base loan and its subtypes) are offered the Financing Engine; credit cards are not loans", () => {
    expect(LOAN_TYPES).toEqual(["loan", "mortgage", "auto_loan", "personal_loan"]);
    expect(["credit_card", "checking", "investment", "other"].some(isLoan)).toBe(false);
  });

  it("the website links to the Financing Engine for that loan", () => {
    render(<FinancingEntry row={row("mortgage")} financing={{ url: "/app/financing?account_id=__ID__&tool=loans" }} label="Financing Engine" hint="hint" />);
    expect(screen.getByRole("link", { name: /Financing Engine/ }).getAttribute("href")).toBe("/app/financing?account_id=42&tool=loans");
  });

  it("the desktop app opens it through the platform (local ids are not website ids)", () => {
    const open = vi.fn();
    render(<FinancingEntry row={row("auto_loan")} financing={null} open={open} label="Financing Engine" hint="hint" />);
    fireEvent.click(screen.getByRole("link", { name: /Financing Engine/ }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: "42" }));
  });

  it("no entry for non-loans, archived or read-only rows, or without an entitlement/opener", () => {
    const url = { url: "/app/financing?account_id=__ID__" };
    for (const props of [{ row: row("credit_card"), financing: url }, { row: row("loan", { archived: true }), financing: url },
      { row: row("loan", { readonly: true } as Partial<AccountRow>), financing: url }, { row: row("loan"), financing: null }]) {
      const { container } = render(<FinancingEntry {...props} label="x" hint="y" />);
      expect(container.innerHTML).toBe("");
      cleanup();
    }
  });

  it("is labelled in every language with the website's own name for the Financing Engine", () => {
    const names = { en: "Financing Engine", es: "Motor de financiación", ja: "ファイナンスエンジン", ko: "파이낸싱 엔진", "zh-CN": "融资引擎", "zh-TW": "融資引擎" };
    for (const [locale, name] of Object.entries(names)) {
      expect(pageMessages[locale].drawer.financing, locale).toBe(name);
      expect(pageMessages[locale].drawer.financingHint.length, locale).toBeGreaterThan(10);
    }
  });
});
