import {
  autoFillFor, findInstitution, institutionDisplayName, institutionSupports, INSTITUTIONS, searchInstitutions, supportedAccountTypes,
} from "../src/institutions";

describe("Global Financial Institution Registry (accounts-redesign §4/§5)", () => {
  it("finds a known institution by id", () => {
    expect(findInstitution("chase")?.display_name.en).toBe("Chase");
  });

  it("searches by alias and abbreviation", () => {
    expect(searchInstitutions("cmb").map((i) => i.id)).toContain("cmb");
    expect(searchInstitutions("jpmorgan").map((i) => i.id)).toContain("chase");
  });

  it("searches by localized name", () => {
    expect(searchInstitutions("支付宝", "zh-CN").map((i) => i.id)).toContain("alipay");
  });

  it("ranks an exact match above a substring match", () => {
    expect(searchInstitutions("citi")[0]?.id).toBe("citi");
  });

  it("falls back to the English display name when the locale is missing", () => {
    const chase = findInstitution("chase")!;
    expect(institutionDisplayName(chase, "zz")).toBe("Chase");
  });

  it("every seeded institution has a stable, unique id", () => {
    const ids = INSTITUTIONS.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("Alipay auto-fills Digital Wallet, CNY and the liquid category hint", () => {
    const hint = autoFillFor(findInstitution("alipay")!);
    expect(hint.accountTypeHint).toBe("payment_app");
    expect(hint.currency).toBe("CNY");
    expect(hint.categoryHint).toBe("liquid");
  });

  it("Chase has no account type hint — the person must choose", () => {
    expect(autoFillFor(findInstitution("chase")!).accountTypeHint).toBeNull();
  });

  it("Coinbase auto-fills an investment account with the exchange crypto kind", () => {
    const hint = autoFillFor(findInstitution("coinbase")!);
    expect(hint.accountTypeHint).toBe("investment");
    expect(hint.cryptoKind).toBe("exchange");
    expect(hint.categoryHint).toBe("crypto");
  });

  it("MetaMask auto-fills a self-custody wallet", () => {
    expect(autoFillFor(findInstitution("metamask")!).cryptoKind).toBe("self_custody");
  });
});

describe("supported account types (one rule, Ruby mirror: Finance::InstitutionDomain.supported_account_types)", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const schema = require("../schema/financial-schema.json") as { account_types: Record<string, unknown> };
  const data = require("../schema/institutions.json") as { institution_types: string[]; account_types_by_institution_type: Record<string, string[] | null> };

  it("every institution type has a list (or null) and every listed type is a platform account type", () => {
    expect(Object.keys(data.account_types_by_institution_type).sort()).toEqual([...data.institution_types].sort());
    const known = new Set(Object.keys(schema.account_types));
    for (const list of Object.values(data.account_types_by_institution_type)) for (const t of list ?? []) expect(known.has(t), t).toBe(true);
    for (const i of INSTITUTIONS) for (const t of i.supported_account_types ?? []) expect(known.has(t), `${i.id}:${t}`).toBe(true);
  });

  it("an institution's default type hint is always one of its supported types", () => {
    for (const i of INSTITUTIONS) if (i.default_account_type_hint) expect(institutionSupports(i, i.default_account_type_hint), i.id).toBe(true);
  });

  it("banks offer deposit, card and loan accounts; wallets only payment-app balances; card issuers override", () => {
    expect(supportedAccountTypes(findInstitution("cmb")!)).toEqual(["checking", "savings", "credit_card", "loan"]);
    expect(institutionSupports(findInstitution("alipay")!, "credit_card")).toBe(false);
    expect(supportedAccountTypes(findInstitution("amex")!)).toEqual(["credit_card", "savings"]);
  });

  it("finds Guangfa, Minsheng and Postal Savings Bank by their common English and Chinese names", () => {
    expect(searchInstitutions("Guangfa")[0]?.id).toBe("cgb");
    expect(searchInstitutions("Minsheng")[0]?.id).toBe("cmbc");
    expect(searchInstitutions("Postal Savings Bank")[0]?.id).toBe("psbc");
    expect(searchInstitutions("邮储", "zh-CN")[0]?.id).toBe("psbc");
  });
});
