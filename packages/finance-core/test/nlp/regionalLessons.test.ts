// Lessons from the independent regional development set (tools/nlp-bench/corpus/regional, synthetic): each case is a
// class of line, not one line. Lexicon 2026.12.11.
import { sharedNlp } from "../../src/nlp";

const nlp = sharedNlp();
const key = (description: string, amountMinor: number, accountType: string) => nlp.classify({ description, amountMinor, accountType: accountType as never }).key;
const spend = (description: string) => key(description, -2500, "credit_card");

describe("regional lessons", () => {
  it.each([
    ["TESCO PFS 2271", "transport.fuel"],
    ["SAINSBURYS PFS 0412", "transport.fuel"],
    ["VIRGIN MEDIA PYMTS", "utilities.internet"],
    ["AFSCHRIJVING ZIGGO SERVICES", "utilities.internet"],
    ["HKT LIMITED PCCW", "utilities.internet"],
    ["BOOTS UK LTD 1442", "health.pharmacy"],
    ["DM-DROGERIE MARKT 1442", "health.personal_care"],
    ["ROSSMANN 0812 HAMBURG", "health.personal_care"],
    ["TRENITALIA SPA", "transport.transit"],
    ["WICKES BUILDING SUPPLIES 0332", "housing.maintenance"],
    ["SPIRIT AIRL 0372", "travel.flights"],
    ["OCTOPUS CARDS LTD ADD VALUE", "transport.transit"],
    ["PAGAMENTO POS COOP LOMBARDIA", "food.groceries"],
    ["SQ *DONUT SHOP", "food"],
  ])("spending %s is %s", (description, expected) => {
    expect(spend(description)).toBe(expected);
  });

  it("a legal form that is also a descriptive word does not decide the category of a known business", () => {
    expect(spend("RENFE VIAJEROS SPA")).toBe("transport.transit");
  });

  it("a name that is one edit away from an exact-only brand is not that brand", () => {
    expect(spend("WICKER PARK TAVERN CHICAGO IL")).not.toBe("housing.maintenance");
  });

  it.each([
    ["楽天カード 引落", "transfers.card_payment"],
    ["三井住友カード ご利用代金", "transfers.card_payment"],
    ["國泰世華 信用卡費", "transfers.card_payment"],
    ["신한카드 결제", "transfers.card_payment"],
    ["ＡＴＭ 出金", "transfers.cash"],
    ["현금인출 ATM", "transfers.cash"],
    ["MPFA MPF CONTRIBUTION", "transfers.investment_transfer"],
  ])("money out of a bank account %s is %s", (description, expected) => {
    expect(key(description, -100000, "checking")).toBe(expected);
  });

  it.each(["SERVICE CHARGE REFUNDED", "OVERDRAFT FEE REFUND", "FEE REVERSAL", "手续费退还"])("a refunded fee (%s) is a bank-fee reversal, not income", (description) => {
    expect(key(description, 500, "checking")).toBe("financial.bank_fees");
  });
});
