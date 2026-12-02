import {
  autoFillFor, findInstitution, institutionDisplayName, INSTITUTIONS, searchInstitutions,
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
